const test = require('node:test');
const assert = require('node:assert/strict');

const load = (name) => import(`../public/js/voice/${name}.js`);
const split = async (chunks) => {
  const { SentenceSplitter } = await load('sentences');
  const s = new SentenceSplitter();
  return [...chunks.flatMap((c) => s.push(c)), ...s.flush()];
};

test('splits a token stream into sentences', async () => {
  const text = 'Dr. Lee paid $4.5M, e.g. in the U.S. today. That is a lot! Right?';
  const expected = ['Dr. Lee paid $4.5M, e.g. in the U.S. today.', 'That is a lot!', 'Right?'];
  assert.deepEqual(await split([text]), expected);
  assert.deepEqual(await split([...text]), expected);
});

test('strips markdown, code, links and urls', async () => {
  const out = await split([...'## Plan\n\n1. **Open** the [shop](https://a.com/x).\n2. Run `npm test`.\n```js\nconst a = 1. 2;\n```\nSee https://example.com/a for more.\n']);
  assert.deepEqual(out, ['Plan', 'Open the shop.', 'Run npm test.', 'See for more.']);
});

test('starts speaking at a clause break when the first sentence is long', async () => {
  const { SentenceSplitter } = await load('sentences');
  const out = new SentenceSplitter().push('I looked through all of the listings you asked about, and the best one');
  assert.deepEqual(out, ['I looked through all of the listings you asked about,']);
});

test('WAV round trip', async () => {
  const { encodeWav, decodeWav } = await load('wav');
  const input = Float32Array.from({ length: 1600 }, (_, i) => Math.sin(i / 7) * 0.8);
  const { samples, sampleRate } = decodeWav(Buffer.from(encodeWav(input, 16000)));
  assert.equal(sampleRate, 16000);
  assert.equal(samples.length, input.length);
  assert.ok(samples.every((v, i) => Math.abs(v - input[i]) < 1e-3));
  assert.throws(() => decodeWav(Buffer.from('nonsense')));
});

async function runVad(segments) {
  const { VAD, FRAME } = await load('vad');
  const vad = new VAD();
  const events = [];
  let n = 0, seed = 1;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const [seconds, noise, speech] of segments) {
    for (let f = 0; f < seconds * 16000 / FRAME; f++, n++) {
      // syllable-like 4 Hz envelope on the "speech" tone
      const env = Math.max(0.1, Math.sin(n * 0.032 * 2 * Math.PI * 4));
      const frame = Float32Array.from({ length: FRAME }, (_, i) => random() * noise + Math.sin(i / 3) * speech * env);
      const r = vad.process(frame);
      if (r.type) events.push([r.type, n * 0.032]);
    }
  }
  return events;
}

test('VAD finds one utterance in room noise', async () => {
  const events = await runVad([[2, 0.004, 0], [1.5, 0.004, 0.2], [2, 0.004, 0]]);
  assert.deepEqual(events.map((e) => e[0]), ['start', 'end']);
  assert.ok(events[0][1] > 1.9 && events[0][1] < 2.4);
});

test('VAD adapts to loud steady noise and ignores silence', async () => {
  assert.deepEqual(await runVad([[4, 0.0005, 0]]), []);
  const events = await runVad([[6, 0.05, 0], [1.5, 0.05, 0.4], [2, 0.05, 0]]);
  const last = events.slice(-2);
  assert.deepEqual(last.map((e) => e[0]), ['start', 'end']);
  assert.ok(last[0][1] > 5.9);
});

test('drops hallucinated transcripts and echo', async () => {
  const { cleanTranscript, isEcho } = await load('filter');
  for (const junk of ['Thank you.', '[Music]', ' (applause) ', 'you', '...', 'the the the the the the']) assert.equal(cleanTranscript(junk), '', junk);
  assert.equal(cleanTranscript('Thank you, now open it.'), 'Thank you, now open it.');
  assert.equal(cleanTranscript('Stop.'), 'Stop.');
  assert.ok(isEcho('the best lamp is', 'The best lamp is the second one.'));
  assert.ok(!isEcho('stop, show me chairs', 'The best lamp is the second one.'));
});

test('gestures need stability, cool down, and waving is detected', async () => {
  const { GestureFilter } = await load('gestures');
  const g = new GestureFilter();
  const run = (from, ms, hand) => {
    const out = [];
    for (let t = from; t < from + ms; t += 80) { const r = g.update(hand(t), t); if (r) out.push(r); }
    return out;
  };
  assert.deepEqual(run(0, 240, () => ({ name: 'Thumb_Up', x: 0.5 })), []);
  assert.deepEqual(run(1000, 1200, () => ({ name: 'Thumb_Up', x: 0.5 })), ['thumbs-up']);
  run(3000, 400, () => null);
  assert.deepEqual(run(5000, 1200, (t) => ({ name: 'Open_Palm', x: 0.5 + 0.12 * Math.sin(t / 110) })), ['wave']);
  run(7000, 400, () => null);
  assert.deepEqual(run(9000, 800, () => ({ name: 'Open_Palm', x: 0.5 })), ['palm']);
});

test('speech routes reject bad input', async () => {
  const express = require('express');
  process.env.DAKOTA_VOICE_WARM = '0';
  const { mountVoice, voiceStatus } = require('../lib/voice');
  const app = express();
  mountVoice(app);
  const server = app.listen(0);
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal(typeof voiceStatus().tts, 'boolean');
    const speak = await fetch(`${url}/api/speak`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"  ?! "}' });
    assert.equal(speak.status, 400);
    const bad = await fetch(`${url}/api/transcribe`, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: 'not audio' });
    assert.equal(bad.status, 400);
  } finally {
    server.close();
  }
});
