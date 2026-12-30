// Brain that uses the locally signed-in `claude` CLI: real token streaming, images, web search.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { abortError, semaphore, splitDataUrl, uniqueSources, SEARCH_SYSTEM } = require('./util');

const BIN = process.env.CLAUDE_CODE_BIN || 'claude';
const MODELS = {
  fast: process.env.DAKOTA_FAST_MODEL || 'haiku',
  smart: process.env.DAKOTA_SMART_MODEL || 'sonnet',
};
const EFFORT = process.env.DAKOTA_EFFORT || 'low';
const TIMEOUT_MS = Number(process.env.DAKOTA_CALL_TIMEOUT_MS) || 240_000;
const acquire = semaphore(Number(process.env.DAKOTA_CLI_CONCURRENCY) || 3);
const WARM_TTL_MS = 10 * 60_000;

function childEnv() {
  const env = { ...process.env };
  // Do not let a parent Claude Code session leak into the child.
  for (const key of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT', 'CLAUDE_CODE_SESSION_ID']) delete env[key];
  env.MAX_THINKING_TOKENS = '0';
  return env;
}

function start({ model, system, search }) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dakota-brain-'));
  const tools = search ? ['--tools', 'WebSearch', '--allowedTools', 'WebSearch'] : ['--tools', ''];
  const child = spawn(BIN, [
    '--print',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--include-partial-messages', '--verbose',
    '--model', model,
    ...(model === MODELS.fast ? [] : ['--effort', EFFORT]),
    '--system-prompt', system,
    ...tools,
    '--no-session-persistence',
    '--setting-sources', '',
    '--safe-mode', '--strict-mcp-config', '--disable-slash-commands',
  ], { cwd, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
  const proc = { child, cwd, stderr: '', dead: false, born: Date.now() };
  child.stderr.setEncoding('utf8').on('data', (d) => { proc.stderr = (proc.stderr + d).slice(-2000); });
  child.stdin.on('error', () => {});
  const clean = () => { proc.dead = true; fs.rm(cwd, { recursive: true, force: true }, () => {}); };
  child.on('error', (e) => { proc.stderr += e.message; clean(); });
  child.on('close', clean);
  return proc;
}

// One spare process per prewarmed (model, system) pair: cuts first-token time from ~3 s to ~0.6 s.
const warm = new Map();
const warmable = new Set();
const keyOf = (o) => `${o.model}\n${o.search ? 1 : 0}\n${o.system}`;

function refill(opts) {
  const key = keyOf(opts);
  if (!warmable.has(key) || warm.has(key)) return;
  warm.set(key, start(opts));
}

function take(opts) {
  const key = keyOf(opts);
  const spare = warm.get(key);
  warm.delete(key);
  if (spare && !spare.dead && spare.child.exitCode === null && Date.now() - spare.born < WARM_TTL_MS) return spare;
  spare?.child.kill('SIGKILL');
  return start(opts);
}

function killWarm() {
  for (const p of warm.values()) p.child.kill('SIGKILL');
  warm.clear();
  warmable.clear();
}
process.once('exit', killWarm);

function failure(detail) {
  const text = String(detail || '');
  let message = `Claude Code could not answer (${text.trim().slice(0, 160) || 'no output'}).`;
  if (/not logged in|\/login|authenticat|api key|401|403/i.test(text)) message = 'Claude Code is not signed in. Run `claude` in a terminal and sign in.';
  else if (/rate.?limit|usage limit|quota|429|credit/i.test(text)) message = 'Claude Code has hit its usage limit. Try again after it resets.';
  const err = new Error(message);
  err.public = true;
  return err;
}

/** Run one turn. onEvent sees tool use and tool results (used by search). */
async function turn({ model, system, content, search = false, signal, onToken, onEvent }) {
  const release = await acquire(signal);
  const opts = { model, system, search };
  try {
    if (signal?.aborted) throw abortError();
    const proc = take(opts);
    return await new Promise((resolve, reject) => {
      const { child } = proc;
      let buf = '';
      let streamed = '';
      let done = false;
      const finish = (err, value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        child.kill('SIGKILL');
        if (err) reject(err); else resolve(value);
      };
      const onAbort = () => finish(abortError());
      const timer = setTimeout(() => finish(failure('timed out')), TIMEOUT_MS);
      signal?.addEventListener('abort', onAbort, { once: true });

      const handle = (line) => {
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (msg.type === 'stream_event') {
          const d = msg.event?.delta;
          if (d?.type === 'text_delta') {
            streamed += d.text;
            onToken?.(d.text);
          }
        } else if (msg.type === 'assistant' || msg.type === 'user') {
          onEvent?.(msg);
        } else if (msg.type === 'result') {
          if (msg.is_error) return finish(failure(msg.result || proc.stderr));
          finish(null, search ? String(msg.result || streamed) : streamed || String(msg.result || ''));
        }
      };
      child.stdout.setEncoding('utf8').on('data', (chunk) => {
        buf += chunk;
        let i;
        while (!done && (i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          try { handle(line); } catch (e) { finish(e); }
        }
      });
      child.on('close', () => finish(failure(proc.stderr || 'the process ended early')));
      child.on('error', (e) => finish(failure(e.message)));
      if (proc.dead) return finish(failure(proc.stderr));
      child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n');
    });
  } finally {
    release();
    refill(opts);
  }
}

// The CLI takes a single user turn, so earlier turns are passed as a transcript.
function toContent(messages, images) {
  const last = messages[messages.length - 1];
  const earlier = messages.slice(0, -1);
  const transcript = earlier.length
    ? `<conversation_so_far>\n${earlier.map((m) => `[${m.role}] ${m.content}`).join('\n\n')}\n</conversation_so_far>\n\n`
    : '';
  const blocks = [];
  for (const url of images || []) {
    const img = splitDataUrl(url);
    if (img) blocks.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } });
  }
  blocks.push({ type: 'text', text: transcript + (last?.content || '') });
  return blocks;
}

function parseLinks(msg) {
  const found = [];
  for (const block of msg.message?.content || []) {
    if (block.type !== 'tool_result') continue;
    const text = typeof block.content === 'string' ? block.content : (block.content || []).map((c) => c.text || '').join('\n');
    const m = /Links: (\[.*?\])\s*(?:\n|$)/s.exec(text);
    if (!m) continue;
    try { found.push(...JSON.parse(m[1])); } catch { /* not the shape we expected */ }
  }
  return found;
}

function create() {
  return {
    name: 'claude-code',
    model: MODELS.smart,
    models: MODELS,
    images: true,
    async chat({ system = '', messages, stream, json, images, signal, tier = 'smart' }) {
      const sys = json ? `${system}\n\nReply with one valid JSON value only. No prose, no code fence.` : system;
      return turn({ model: MODELS[tier] || MODELS.smart, system: sys, content: toContent(messages, images), signal, onToken: stream });
    },
    async search(query, { signal, onStep } = {}) {
      const links = [];
      const text = await turn({
        model: MODELS.fast,
        system: `${SEARCH_SYSTEM}\nToday is ${new Date().toDateString()}.`,
        content: [{ type: 'text', text: query }],
        search: true,
        signal,
        onEvent: (msg) => {
          if (msg.type === 'assistant') {
            for (const b of msg.message?.content || []) {
              if (b.type === 'tool_use' && b.input?.query) onStep?.(`Searching: ${b.input.query}`);
            }
          } else {
            const got = parseLinks(msg);
            if (got.length) onStep?.(`Reading ${got.length} results`);
            links.push(...got);
          }
        },
      });
      // Sources the report actually cites come first.
      const cited = links.filter((l) => text.includes(l.url));
      const inline = [...text.matchAll(/https?:\/\/[^\s)\]]+/g)].map((m) => ({ url: m[0].replace(/[.,;]+$/, '') }));
      return { text, sources: uniqueSources([...cited, ...inline, ...links]) };
    },
    /** Keep a spare process ready for a system prompt that will be used often. */
    prewarm(system, tier = 'smart') {
      const opts = { model: MODELS[tier], system, search: false };
      warmable.add(keyOf(opts));
      refill(opts);
    },
    close: killWarm,
  };
}

function available() {
  try {
    return spawnSync(BIN, ['--version'], { timeout: 10_000, env: childEnv() }).status === 0;
  } catch {
    return false;
  }
}

module.exports = { create, available };
