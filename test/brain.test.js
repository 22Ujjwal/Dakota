const test = require('node:test');
const assert = require('node:assert');
const { runChat, normalizePlan } = require('../lib/agents');
const { createGate } = require('../lib/agents/stream');
const { applyEdits, checkHtml, chartArtifact } = require('../lib/agents/build');

const plan = (tasks) => `@@PLAN\n${JSON.stringify({ tasks })}\n@@END`;
const PAGE = '<!doctype html><html><title>T</title><body><script>let a = 1;</script></body></html>';

/** Scripted brain. `script(call)` returns the reply; tokens arrive two characters at a time. */
function fakeLLM(script, { delays = {} } = {}) {
  const calls = [];
  return {
    calls,
    async chat({ system, messages, stream, signal }) {
      const role = /^You are (\w+)/.exec(system)[1];
      const call = { role, content: messages.at(-1).content };
      calls.push(call);
      await new Promise((r) => setTimeout(r, delays[role] || 1));
      signal?.throwIfAborted();
      const reply = await script(call, signal);
      for (let i = 0; stream && i < reply.length; i += 2) stream(reply.slice(i, i + 2));
      return reply;
    },
    async search() { return { text: 'found it', sources: [{ title: 'S', url: 'https://example.com/a' }] }; },
  };
}

async function run(llm, payload = {}, signal) {
  const events = [];
  const result = await runChat({ llm, signal, payload: { runId: 'r', text: 'hi', ...payload }, emit: (e, d) => events.push([e, d]) });
  return { result, events, of: (name) => events.filter(([e]) => e === name).map(([, d]) => d) };
}

test('a simple answer streams and never leaks the metadata line', async () => {
  const llm = fakeLLM(() => 'Hello there.\n@@META {"memory":["Name is Sam"],"suggest":["Tell me more"]}');
  const { result, of } = await run(llm);
  assert.strictEqual(result.text, 'Hello there.');
  assert.ok(of('run:token').length > 1);
  assert.deepStrictEqual(of('run:memory')[0].facts, ['Name is Sam']);
  assert.deepStrictEqual(of('run:suggest')[0].items, ['Tell me more']);
  assert.strictEqual(of('run:plan').length, 0);
});

test('the plan sentinel is detected however the tokens are split', () => {
  for (const size of [1, 3, 7, 500]) {
    let shown = '';
    const gate = createGate((t) => { shown += t; });
    const raw = `\n\`\`\`\n${plan([{ id: 'a', agent: 'forge' }])}`;
    for (let i = 0; i < raw.length; i += size) gate.push(raw.slice(i, i + size));
    const out = gate.end();
    assert.strictEqual(shown, '', `size ${size} leaked ${JSON.stringify(shown)}`);
    assert.strictEqual(out.plan.tasks[0].agent, 'forge');
  }
});

test('an @ in ordinary text is not held back for good', () => {
  let shown = '';
  const gate = createGate((t) => { shown += t; });
  for (const t of ['mail a', '@', 'b.com or type @@']) gate.push(t);
  gate.end();
  assert.strictEqual(shown, 'mail a@b.com or type @@');
});

test('plans drop unknown experts and forward or circular dependencies', () => {
  const tasks = normalizePlan({ tasks: [
    { id: 'x', agent: 'scout', dependsOn: ['y'] },
    { id: 'z', agent: 'wizard' },
    { id: 'y', agent: 'analyst', dependsOn: ['x', 'nope'] },
  ] });
  assert.deepStrictEqual(tasks.map((t) => [t.id, t.agent, t.dependsOn]), [['t1', 'scout', []], ['t2', 'analyst', ['t1']]]);
});

test('tasks run in dependency order, independent ones in parallel', async () => {
  const log = [];
  const llm = fakeLLM(({ role, content }) => {
    if (role === 'Dakota') {
      return content.includes('<result') ? 'Merged.' : plan([
        { id: 'a', agent: 'scout', brief: 'look' },
        { id: 'b', agent: 'eye', brief: 'see' },
        { id: 'c', agent: 'analyst', brief: 'count', dependsOn: ['a'] },
      ]);
    }
    log.push(role);
    if (role === 'Analyst') {
      assert.match(content, /found it/);
      return 'Verdict.\n```chart\n{"type":"bar","title":"C","x":["a"],"series":[{"name":"n","data":[1]}]}\n```';
    }
    return 'seen';
  });
  const { result, events, of } = await run(llm, { attachments: [{ kind: 'image', data: 'data:image/png;base64,AAAA' }] });
  assert.strictEqual(result.text, 'Scout, Eye and Analyst are on it.\n\nMerged.');
  const at = (name, taskId) => events.findIndex(([e, d]) => e === name && d.taskId === taskId);
  assert.ok(at('agent:start', 't2') < at('agent:done', 't1'), 'scout and eye overlap');
  assert.ok(at('agent:done', 't1') < at('agent:start', 't3'));
  assert.strictEqual(of('run:artifact')[0].artifact.kind, 'chart');
  assert.strictEqual(of('run:sources')[0].sources.length, 1);
  assert.deepStrictEqual(of('run:plan')[0].tasks.map((t) => t.id), ['t1', 't2', 't3']);
});

test('the critic sends real defects back and the revision keeps the artifact id', async () => {
  let reviews = 0;
  const llm = fakeLLM(({ role, content }) => {
    if (role === 'Dakota') return content.includes('<result') ? 'Done.' : plan([{ id: 'a', agent: 'forge', brief: 'app' }]);
    if (role === 'Critic') return ++reviews === 1 ? '{"verdict":"revise","defects":["a should be 2"]}' : '{"verdict":"ship"}';
    if (content.includes('Required changes')) return '<<<<<<< SEARCH\nlet a = 1;\n=======\nlet a = 2;\n>>>>>>> REPLACE';
    return `TITLE: T\n\`\`\`html\n${PAGE}\n\`\`\`\nPress it.`;
  });
  const { of } = await run(llm);
  const [v1, v2] = of('run:artifact').map((d) => d.artifact);
  assert.strictEqual(v2.id, v1.id);
  assert.deepStrictEqual([v1.version, v2.version], [1, 2]);
  assert.match(v2.content, /let a = 2/);
  assert.ok(of('agent:link').some((l) => l.from === 'critic' && l.to === 'forge' && l.kind === 'revise'));
});

test('the answer does not wait for the critic', async () => {
  const llm = fakeLLM(({ role, content }) => {
    if (role === 'Dakota') return content.includes('<result') ? 'Ready.' : `Forge is building it.\n${plan([{ id: 'a', agent: 'forge', brief: 'app' }])}`;
    if (role === 'Critic') return '{"verdict":"ship"}';
    return `TITLE: T\n\`\`\`html\n${PAGE}\n\`\`\``;
  }, { delays: { Critic: 40 } });
  const { result, events } = await run(llm);
  assert.strictEqual(result.text, 'Forge is building it.\n\nReady.');
  const merged = events.findIndex(([e, d]) => e === 'run:token' && d.text.startsWith('Rea'));
  assert.ok(merged < events.findIndex(([e, d]) => e === 'agent:done' && d.agent === 'critic'));
  assert.ok(events.filter(([e]) => e === 'agent:step').every(([, d]) => d.text.length <= 34 && !/\d characters/.test(d.text)));
});

test('spoken mode gets one true progress line when experts are slow', async () => {
  process.env.DAKOTA_PROGRESS_MS = '15';
  delete require.cache[require.resolve('../lib/agents')];
  const slow = require('../lib/agents');
  const llm = fakeLLM(({ role, content }) => {
    if (role === 'Dakota') return content.includes('<result') ? 'Done.' : plan([{ id: 'a', agent: 'analyst', brief: 'x' }]);
    return 'Numbers.';
  }, { delays: { Analyst: 60 } });
  const result = await slow.runChat({ llm, payload: { runId: 'r', text: 'q', spoken: true }, emit() {} });
  assert.strictEqual(result.text, 'Analyst is on it.\n\nAnalyst is still working.\n\nDone.');
});

test('opening a website needs no model call', async () => {
  const llm = fakeLLM(() => assert.fail('no model call expected'));
  const said = [];
  const pilot = () => ({ say: async (t) => { said.push(t); return { ok: true, message: 'Opened' }; } });
  const result = await runChat({ llm, pilot, payload: { runId: 'r', text: 'Hey Dakota, open Wikipedia please.' }, emit() {} });
  assert.strictEqual(result.text, 'Opening Wikipedia.');
  assert.deepStrictEqual(said, ['open Wikipedia']);
  const { siteIntent } = require('../lib/agents/intent');
  assert.strictEqual(siteIntent('go to hacker news').line, 'Opening Hacker News');
  for (const no of ['open the second one', 'open a drum machine', 'what is wikipedia', 'show me a chart of sales']) assert.strictEqual(siteIntent(no), null, no);
});

test('a user revision edits the existing artifact without a critic pass', async () => {
  const llm = fakeLLM(({ role, content }) => {
    if (role === 'Dakota') return content.includes('<result') ? 'Blue now.' : plan([{ id: 'a', agent: 'forge', brief: 'blue', artifactId: 'a-1' }]);
    return '<<<<<<< SEARCH\nlet a = 1;\n=======\nlet a = 3;\n>>>>>>> REPLACE';
  });
  const { of } = await run(llm, { artifacts: [{ id: 'a-1', kind: 'html', title: 'T', content: PAGE, version: 4 }] });
  assert.deepStrictEqual([of('run:artifact')[0].artifact.id, of('run:artifact')[0].artifact.version], ['a-1', 5]);
  assert.ok(!llm.calls.some((c) => c.role === 'Critic'));
});

test('abort stops the run and emits nothing afterwards', async () => {
  const controller = new AbortController();
  const llm = fakeLLM(({ role }, signal) => {
    if (role === 'Dakota') return plan([{ id: 'a', agent: 'forge', brief: 'x' }]);
    setTimeout(() => controller.abort(), 5);
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  });
  const events = [];
  await assert.rejects(runChat({ llm, signal: controller.signal, payload: { runId: 'r', text: 'go' }, emit: (e) => events.push(e) }), { name: 'AbortError' });
  assert.ok(!events.includes('run:done') && !events.includes('agent:done'));
});

test('mechanical checks and edit blocks', () => {
  assert.strictEqual(checkHtml(PAGE).length, 0);
  assert.match(checkHtml('<html><script>let = ;</script></html>')[0], /syntax/);
  assert.match(checkHtml('<html><script>localStorage.x=1</script></html>')[0], /sandbox/);
  assert.strictEqual(applyEdits('abc', '<<<<<<< SEARCH\nzzz\n=======\ny\n>>>>>>> REPLACE'), null);
  assert.strictEqual(chartArtifact('```chart\n{"type":"pie","x":[],"series":[]}\n```').artifact, null);
});
