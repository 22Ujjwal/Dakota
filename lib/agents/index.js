// The lead and its experts. One call decides; a plan runs as a dependency graph; the lead merges.
const { randomUUID } = require('node:crypto');
const P = require('./prompts');
const { createGate, parseJson } = require('./stream');
const B = require('./build');
const { siteIntent } = require('./intent');

const NAMES = { dakota: 'Dakota', scout: 'Scout', pilot: 'Pilot', forge: 'Forge', analyst: 'Analyst', artist: 'Artist', scribe: 'Scribe', eye: 'Eye', critic: 'Critic' };
const EXPERTS = ['scout', 'pilot', 'forge', 'analyst', 'artist', 'scribe', 'eye'];
const REVIEWED = ['forge', 'scribe']; // charts are checked structurally, not by a second model
const MERGE_TIER = process.env.DAKOTA_MERGE_TIER || 'fast';
const PROGRESS_MS = Number(process.env.DAKOTA_PROGRESS_MS) || 15_000;
const MAX_STEP = 34;

const clip = (s, n) => {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
/** A short status line, cut at a word so it never ends mid-syllable. */
function step(s) {
  const t = String(s).replace(/\s+/g, ' ').trim();
  if (t.length <= MAX_STEP) return t;
  const cut = t.slice(0, MAX_STEP + 1);
  return cut.slice(0, cut.lastIndexOf(' ') > 12 ? cut.lastIndexOf(' ') : MAX_STEP).replace(/[\s,.;:–-]+$/, '');
}
const host = (url) => {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
};
const list = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

function buildContext(payload) {
  const history = (payload.history || []).filter((m) => m && m.text && (m.role === 'user' || m.role === 'assistant'))
    .slice(-20).map((m) => ({ role: m.role, content: clip(m.text, 4000) }));
  while (history[0]?.role === 'assistant') history.shift();

  const parts = [];
  if (payload.memory?.length) parts.push(`<memory>\n${payload.memory.slice(0, 40).map((f) => `- ${clip(f, 200)}`).join('\n')}\n</memory>`);
  const artifacts = (payload.artifacts || []).slice(-6);
  if (artifacts.length) {
    parts.push(`<artifacts>\n${artifacts.map((a) => `- id=${a.id} kind=${a.kind} title="${clip(a.title, 80)}" starts: ${a.kind === 'image' ? '(picture)' : clip(a.content, 300).replace(/\s+/g, ' ')}`).join('\n')}\n</artifacts>`);
  }
  const files = (payload.attachments || []).filter((a) => a.kind === 'text');
  for (const f of files) parts.push(`<file name="${clip(f.name, 100)}">\n${clip(f.data, 40_000)}\n</file>`);
  const images = (payload.attachments || []).filter((a) => a.kind === 'image').slice(0, 4).map((a) => a.data);
  if (payload.spoken) parts.push('<spoken/>');
  const request = String(payload.text || '').trim() || (images.length ? 'Look at this.' : 'Read this.');
  parts.push(request);
  return { history, request, images, artifacts, files, message: parts.join('\n\n') };
}

/** Keeps the lead honest: known experts, unique ids, dependencies only on earlier tasks. */
function normalizePlan(plan) {
  const tasks = [];
  const ids = new Map();
  for (const raw of (plan?.tasks || []).slice(0, 5)) {
    const agent = String(raw?.agent || '').toLowerCase();
    if (!EXPERTS.includes(agent)) continue;
    const id = `t${tasks.length + 1}`;
    const dependsOn = [...new Set((raw.dependsOn || []).map((d) => ids.get(String(d))).filter(Boolean))];
    ids.set(String(raw.id ?? id), id);
    tasks.push({
      id, agent, dependsOn,
      title: clip(raw.title || NAMES[agent], 70),
      brief: String(raw.brief || raw.title || ''),
      artifactId: raw.artifactId ? String(raw.artifactId) : null,
    });
  }
  return tasks;
}

async function runChat({ llm, payload, emit, signal, pilot, versions = new Map() }) {
  const started = Date.now();
  const runId = payload.runId;
  const send = (event, data) => { if (!signal?.aborted) emit(event, { runId, ...data }); };
  const ctx = buildContext(payload);
  let answer = '';
  const token = (text) => { answer += text; send('run:token', { text }); };
  const sources = [];
  const addSources = (found) => {
    const before = sources.length;
    for (const s of found || []) {
      if (sources.length < 5 && !sources.some((x) => host(x.url) === host(s.url))) sources.push(s);
    }
    if (sources.length === before) return;
    send('run:sources', { sources: [...sources] });
  };

  /** One lead turn. Returns the gate result. */
  async function leadCall(content, images, { prefix = '', tier = 'smart' } = {}) {
    const early = new AbortController();
    const combined = signal ? AbortSignal.any([signal, early.signal]) : early.signal;
    let first = prefix;
    const gate = createGate((t) => { token(first + t); first = ''; }, () => early.abort());
    try {
      await llm.chat({
        system: P.lead(),
        messages: [...ctx.history, { role: 'user', content }],
        images, stream: gate.push, signal: combined, tier,
      });
    } catch (error) {
      if (!early.signal.aborted || signal?.aborted) throw error;
    }
    signal?.throwIfAborted();
    return gate.end();
  }

  function emitExtras(meta) {
    const facts = (meta?.memory || []).filter((f) => typeof f === 'string' && f.trim()).slice(0, 5);
    if (facts.length) send('run:memory', { facts });
    const items = (meta?.suggest || []).filter((f) => typeof f === 'string' && f.trim()).slice(0, 3).map((s) => clip(s, 60));
    if (items.length) send('run:suggest', { items });
  }

  const finish = () => {
    signal?.throwIfAborted();
    const result = { text: answer.trim(), ms: Date.now() - started };
    send('run:done', result);
    return result;
  };

  const intent = !payload.webTask && !ctx.images.length && !ctx.files.length && pilot && siteIntent(ctx.request);
  const driver = intent && pilot();
  if (driver) {
    // No model call: say it, then drive the browser.
    const task = { id: 't1', agent: 'pilot', title: intent.line, dependsOn: [] };
    token(`${intent.line}.\n\n`); // the paragraph break lets the voice start at once
    send('run:plan', { tasks: [task] });
    send('agent:start', { taskId: 't1', agent: 'pilot', title: task.title });
    send('agent:link', { from: 'dakota', to: 'pilot', kind: 'brief' });
    const outcome = await driver.say(intent.command);
    signal?.throwIfAborted();
    send('agent:done', { taskId: 't1', agent: 'pilot', ok: outcome.ok, summary: clip(outcome.message || task.title, 140) });
    send('agent:link', { from: 'pilot', to: 'dakota', kind: 'result' });
    if (!outcome.ok && outcome.message) token(outcome.message);
    return finish();
  }

  let tasks;
  if (payload.webTask) {
    tasks = [{ id: 't1', agent: 'pilot', title: clip(ctx.request, 70), brief: ctx.request, dependsOn: [], artifactId: null }];
  } else {
    const first = await leadCall(ctx.message, ctx.images);
    tasks = first.planned ? normalizePlan(first.plan) : [];
    if (!tasks.length) {
      if (!answer.trim()) {
        // A plan we could not read: answer directly instead of showing nothing.
        const retry = await leadCall(`${ctx.message}\n\n(Answer this yourself now, without a plan.)`, ctx.images);
        emitExtras(retry.meta);
        if (!answer.trim()) throw Object.assign(new Error('The model returned an empty answer. Try again.'), { public: true });
      } else {
        emitExtras(first.meta);
      }
      return finish();
    }
  }

  // Never dead air: the lead's own opening sentence, or a plain true one.
  if (!answer.trim()) {
    const who = [...new Set(tasks.map((t) => NAMES[t.agent]))];
    token(payload.webTask ? 'Opening the browser for that.' : `${list(who)} ${who.length > 1 ? 'are' : 'is'} on it.`);
  }
  token('\n\n');

  // Critics guard work that is already on screen, so nothing waits for them.
  const graph = [];
  for (const task of tasks) {
    graph.push(task);
    const revisionOnly = task.artifactId && ctx.artifacts.some((a) => a.id === task.artifactId);
    if (REVIEWED.includes(task.agent) && !revisionOnly) {
      graph.push({ id: `${task.id}c`, agent: 'critic', title: clip(`Check: ${task.title}`, 70), dependsOn: [task.id], reviews: task });
    }
  }
  send('run:plan', { tasks: graph.map(({ id, agent, title, dependsOn }) => ({ id, agent, title, dependsOn })) });

  const results = new Map();
  const byId = new Map(graph.map((t) => [t.id, t]));

  const link = (from, to, kind) => send('agent:link', { from, to, kind });
  const begin = (task, title = task.title) => send('agent:start', { taskId: task.id, agent: task.agent, title });
  const note = (task, text) => send('agent:step', { taskId: task.id, agent: task.agent, text: step(text) });
  const done = (task, ok, summary) => send('agent:done', { taskId: task.id, agent: task.agent, ok, summary: clip(summary, 140) });

  /** Turns a maker's real output stream into a few plain phases. */
  function meter(task, phases) {
    let text = '';
    let next = 0;
    return (t) => {
      text += t;
      while (next < phases.length && phases[next][0].test(text)) note(task, phases[next++][1]);
    };
  }
  const PHASES = {
    forge: [[/\S/, 'Writing the code'], [/<style/i, 'Designing the look'], [/<script/i, 'Wiring up the controls'], [/<\/html>/i, 'Finishing the app']],
    analyst: [[/\S/, 'Writing the comparison'], [/```chart/, 'Drawing the chart']],
    artist: [[/<svg/i, 'Drawing the picture']],
    scribe: [[/\S/, 'Writing the draft']],
  };
  const OPENING = { forge: 'Planning the build', analyst: 'Working out the numbers', artist: 'Choosing a direction', scribe: 'Outlining' };

  function publish(artifact) {
    send('run:artifact', { artifact });
    versions.set(artifact.id, artifact.version);
    if (versions.size > 200) versions.delete(versions.keys().next().value);
  }

  const material = (task) => task.dependsOn.map((d) => {
    const dep = byId.get(d);
    const maker = dep.reviews || dep;
    const r = results.get(maker.id);
    return r ? `<findings from="${maker.agent}" task="${maker.title}">\n${clip(r.detail, 8000)}\n</findings>` : '';
  }).join('\n');

  const prompt = (task) => [
    `User request: ${ctx.request}`,
    ctx.history.length ? `Earlier in the conversation:\n${ctx.history.slice(-4).map((m) => `[${m.role}] ${clip(m.content, 600)}`).join('\n')}` : '',
    ...ctx.files.map((f) => `<file name="${clip(f.name, 100)}">\n${clip(f.data, 30_000)}\n</file>`),
    material(task),
    `Your task: ${task.brief}`,
  ].filter(Boolean).join('\n\n');

  const ask = (system, content, { images, onToken } = {}) =>
    llm.chat({ system, messages: [{ role: 'user', content }], images, stream: onToken, signal, tier: 'smart' });

  async function revise(task, system, artifact, changes) {
    const content = `User request: ${ctx.request}\n\n<current_version title="${artifact.title}">\n${artifact.content}\n</current_version>\n\nRequired changes:\n${changes}\n\n${P.PATCH}`;
    const reply = await ask(system, content, { onToken: meter(task, [[/\S/, 'Editing']]) });
    let next = B.applyEdits(artifact.content, reply);
    let note_ = B.noteOf(reply);
    if (next === null) {
      // Edits did not apply cleanly: rewrite the whole thing.
      note(task, 'Rewriting it');
      const full = await ask(system, `${content.replace(P.PATCH, '')}\nOutput the complete new version in your normal output format.`, { onToken: meter(task, PHASES[task.agent] || []) });
      const parsed = artifact.kind === 'svg' ? B.svgArtifact(full) : artifact.kind === 'chart' ? B.chartArtifact(full).artifact
        : artifact.kind === 'document' ? { content: full.trim() } : B.htmlArtifact(full);
      next = parsed?.content || null;
      note_ = B.noteOf(full);
    }
    if (next === null) throw new Error('could not apply the change');
    if (artifact.kind === 'svg') next = B.sanitizeSvg(next);
    return { artifact: { ...artifact, content: next, version: artifact.version + 1 }, note: note_ };
  }

  const systemFor = (agent) => ({ forge: P.forge, analyst: P.analyst, artist: P.artistSvg, scribe: P.scribe }[agent])();

  const run = {
    async scout(task) {
      const deps = material(task);
      const found = await llm.search(`${P.scout(task.brief, ctx.request)}${deps ? `\n\n${clip(deps, 2000)}` : ''}`, { signal, onStep: (s) => note(task, s) });
      addSources(found.sources);
      return { detail: `${found.text}\n${found.sources.map((s) => `${s.title}: ${s.url}`).join('\n')}`, summary: `${found.sources.length} sources` };
    },

    async pilot(task) {
      const driver = pilot?.();
      if (!driver) throw new Error('the browser is not available');
      const found = await driver.run(task.brief, { signal, onStep: (s) => note(task, typeof s === 'string' ? s : s?.text || 'Working in the browser') });
      addSources(found?.sources);
      return { detail: found?.summary || '', summary: found?.summary || 'Done' };
    },

    async eye(task) {
      if (!ctx.images.length) throw new Error('there is no image attached');
      note(task, ctx.images.length > 1 ? `Looking at ${ctx.images.length} images` : 'Looking at the image');
      const text = await ask(P.eye(), prompt(task), { images: ctx.images });
      return { detail: text, summary: clip(text, 100) };
    },

    async maker(task) {
      const existing = task.artifactId && ctx.artifacts.find((a) => a.id === task.artifactId);
      if (existing && existing.kind !== 'image') {
        note(task, 'Reading the current version');
        const current = { ...existing, version: Number(existing.version) || versions.get(existing.id) || 1 };
        const { artifact, note: said } = await revise(task, systemFor(task.agent), current, task.brief);
        const problems = artifact.kind === 'html' ? B.checkHtml(artifact.content) : [];
        const fixed = problems.length ? (await revise(task, systemFor(task.agent), artifact, problems.join('\n'))).artifact : artifact;
        publish(fixed);
        return { detail: `Delivered: ${fixed.title} (updated, version ${fixed.version}). ${said}`, summary: `Updated ${fixed.title}` };
      }

      const id = `a-${randomUUID().slice(0, 8)}`;

      if (task.agent === 'artist' && llm.image) {
        note(task, 'Painting with the image model');
        const content = await llm.image(P.artistImagePrompt(task.brief), { signal });
        publish({ id, kind: 'image', title: task.title, content, version: 1 });
        return { detail: `Delivered: picture "${task.title}".`, summary: task.title };
      }

      note(task, OPENING[task.agent]);
      const images = task.agent === 'forge' || task.agent === 'artist' ? ctx.images : undefined;
      const reply = await ask(systemFor(task.agent), prompt(task), { images, onToken: meter(task, PHASES[task.agent]) });

      let made;
      let detail;
      if (task.agent === 'analyst') {
        const { artifact, prose } = B.chartArtifact(reply);
        made = artifact;
        detail = `${prose}${artifact ? `\nDelivered: chart "${artifact.title}".` : ''}`;
      } else if (task.agent === 'scribe') {
        const title = /^#\s+(.+)$/m.exec(reply)?.[1] || task.title;
        made = { kind: 'document', title: clip(title, 80), content: reply.trim() };
        detail = `Delivered: document "${made.title}". It opens: ${clip(reply, 1200)}`;
      } else {
        made = task.agent === 'artist' ? B.svgArtifact(reply) : B.htmlArtifact(reply);
        if (!made) throw new Error('the output was incomplete');
        detail = `Delivered: ${made.kind} "${made.title}". ${B.noteOf(reply)}`;
      }
      const artifact = made && { id, version: 1, ...made };
      if (artifact) publish(artifact);
      return { detail, artifact, draft: reply, summary: artifact ? artifact.title : clip(detail, 100) };
    },

    async critic(task) {
      const maker = task.reviews;
      const result = results.get(maker.id);
      let artifact = result?.artifact;
      // Short documents and plain code are not worth a second model call.
      if (!result || result.failed || !artifact || (artifact.kind === 'document' && artifact.content.length < 2500)) {
        return { summary: 'Looks right' };
      }
      link(maker.agent, 'critic', 'brief');
      note(task, 'Checking the work');
      let defects = artifact.kind === 'html' ? B.checkHtml(artifact.content) : [];
      if (!defects.length) {
        const reply = await llm.chat({
          system: P.critic(),
          messages: [{ role: 'user', content: `Request: ${ctx.request}\nTask: ${maker.brief}\n\n<draft>\n${clip(artifact.content, 60_000)}\n</draft>` }],
          signal, json: true, tier: 'smart',
        });
        const parsed = parseJson(reply);
        defects = parsed?.verdict === 'revise' ? (parsed.defects || []).map(String).filter(Boolean).slice(0, 3) : [];
      }
      if (!defects.length) return { summary: 'Looks right' };

      // The revision is its own task so the first draft stays marked done.
      const fix = { id: `${maker.id}r`, agent: maker.agent, title: 'Polishing the draft' };
      link('critic', maker.agent, 'critique');
      note(task, defects.length === 1 ? 'Found one problem' : `Found ${defects.length} problems`);
      begin(fix);
      link('critic', maker.agent, 'revise');
      try {
        for (let round = 0; round < 2 && defects.length; round++) {
          artifact = (await revise(fix, systemFor(maker.agent), artifact, defects.map((d) => `- ${d}`).join('\n'))).artifact;
          publish(artifact);
          // A second round only for something mechanically broken.
          defects = artifact.kind === 'html' ? B.checkHtml(artifact.content) : [];
        }
        done(fix, true, 'Updated on screen');
        return { summary: defects.length ? 'Issues remain' : 'Fixes applied' };
      } catch (error) {
        signal?.throwIfAborted();
        done(fix, false, 'Could not apply the fix');
        return { summary: 'Issues remain' };
      }
    },
  };

  const pending = new Map();
  const active = new Set();
  async function execute(task) {
    await Promise.all(task.dependsOn.map((d) => pending.get(d)));
    signal?.throwIfAborted();
    active.add(task.id);
    begin(task);
    if (!task.reviews) link('dakota', task.agent, 'brief');
    for (const d of task.dependsOn) {
      const from = byId.get(d);
      if (!task.reviews && from.agent !== task.agent) link((from.reviews || from).agent, task.agent, 'result');
    }
    try {
      const handler = run[task.agent] || run.maker;
      const result = await handler(task);
      results.set(task.id, result);
      done(task, true, result.summary);
    } catch (error) {
      signal?.throwIfAborted();
      console.error(`${task.agent} failed:`, error.message);
      if (!task.reviews) results.set(task.id, { detail: `This task failed: ${error.message}`, summary: error.message, failed: true });
      done(task, false, error.message);
    }
    active.delete(task.id);
    link(task.agent, 'dakota', 'result');
  }
  // Spoken mode: one progress line, built from what has really happened, if the experts take a while.
  const progress = payload.spoken && setTimeout(() => {
    const back = tasks.filter((t) => results.has(t.id) && !results.get(t.id).failed);
    const busy = tasks.filter((t) => active.has(t.id));
    if (!busy.length) return;
    const names = [...new Set(busy.map((t) => NAMES[t.agent]))];
    const doneNames = [...new Set(back.map((t) => NAMES[t.agent]))];
    token(`${doneNames.length ? `${list(doneNames)} ${doneNames.length > 1 ? 'are' : 'is'} back. ` : ''}${list(names)} ${names.length > 1 ? 'are' : 'is'} still working.\n\n`);
  }, PROGRESS_MS);
  const stopProgress = () => clearTimeout(progress);
  signal?.addEventListener('abort', stopProgress, { once: true });

  for (const task of graph) pending.set(task.id, execute(task));
  const reviews = Promise.all(graph.filter((t) => t.reviews).map((t) => pending.get(t.id)));
  reviews.catch(() => {}); // awaited below; an abort must not surface as unhandled meanwhile
  try {
    await Promise.all(tasks.map((t) => pending.get(t.id)));
  } finally {
    stopProgress();
  }
  signal?.throwIfAborted();

  const report = tasks.map((t) => {
    const r = results.get(t.id);
    return `<result from="${t.agent}" task="${t.title}"${r?.failed ? ' failed="true"' : ''}>\n${clip(r?.detail, 7000)}\n</result>`;
  }).join('\n');
  const merged = await leadCall(`${ctx.message}\n\nYou already told the user: "${answer.trim()}"\n\n${report}\n\n${P.merge(payload.spoken)}`, undefined, { tier: MERGE_TIER });
  token('\n'); // lets a speech splitter close the last sentence while the critic is still busy
  emitExtras(merged.meta);
  await reviews;
  answer = answer.trimEnd();
  return finish();
}

module.exports = { runChat, normalizePlan, buildContext, NAMES };
