// POST /api/speak and /api/transcribe: hosted speech with a key, local models without.
const express = require('express');
const { Engine } = require('./local');
const hosted = require('./openai');

const MAX_TEXT = 600;
const MAX_WAV = 6 * 1024 * 1024; // about 3 minutes of 16 kHz PCM16
const CACHE_BYTES = 16 * 1024 * 1024;

const tts = new Engine('tts');
const stt = new Engine('stt', { idleMs: Number(process.env.DAKOTA_STT_IDLE_MS) || 180_000 });
const cache = new Map();
let cacheBytes = 0;

const lib = () => Promise.all([import('../../public/js/voice/wav.js'), import('../../public/js/voice/filter.js')]);
const hasKey = () => !!process.env.OPENAI_API_KEY && process.env.DAKOTA_LOCAL_VOICE !== '1';

function installed(name) {
  try { require.resolve(name); return true; } catch { return false; }
}

function voiceStatus() {
  return {
    tts: hasKey() || (installed('kokoro-js') && !tts.broken),
    stt: hasKey() || (installed('@huggingface/transformers') && !stt.broken),
  };
}

// Model outputs carry ~0.3 s of silence at each end, which is heard as lag between sentences.
function trim(audio, rate) {
  let a = 0, b = audio.length;
  while (a < b && Math.abs(audio[a]) < 0.008) a++;
  while (b > a && Math.abs(audio[b - 1]) < 0.008) b--;
  const out = audio.slice(Math.max(0, a - Math.round(rate * 0.02)), Math.min(audio.length, b + Math.round(rate * 0.09)));
  const fade = Math.min(Math.round(rate * 0.006), out.length >> 1);
  for (let i = 0; i < fade; i++) { out[i] *= i / fade; out[out.length - 1 - i] *= i / fade; }
  return out;
}

async function synthesize(text, signal) {
  const hit = cache.get(text);
  if (hit) {
    cache.delete(text);
    cache.set(text, hit);
    return hit;
  }
  let out;
  if (hasKey()) {
    try { out = await hosted.realtimeSpeak(text); } catch (error) { console.warn('Hosted speech failed, using local voice:', error.message); }
  }
  out ||= await tts.run(text, signal);
  const [{ encodeWav }] = await lib();
  const wav = Buffer.from(encodeWav(trim(out.audio, out.rate), out.rate));
  if (!cache.has(text)) {
    cache.set(text, wav);
    cacheBytes += wav.length;
    for (const [key, value] of cache) {
      if (cacheBytes <= CACHE_BYTES) break;
      cache.delete(key);
      cacheBytes -= value.length;
    }
  }
  return wav;
}

async function transcribeWav(body) {
  const [{ decodeWav, resample, rms }, { cleanTranscript }] = await lib();
  let decoded;
  try { decoded = decodeWav(body); } catch (error) { throw Object.assign(error, { status: 400 }); }
  const samples = resample(decoded.samples, decoded.sampleRate, 16000);
  if (samples.length < 1600 || rms(samples) < 0.0015) {
    // The page sends silence when the mic opens: load the model before the first real sentence.
    if (!hasKey()) stt.run(null).catch(() => {});
    return '';
  }
  let out;
  if (hasKey()) {
    try { out = await hosted.transcribe(body); } catch (error) { console.warn('Hosted transcription failed, using local model:', error.message); }
  }
  out ||= await stt.run(samples);
  return cleanTranscript(out.text);
}

function mountVoice(app) {
  app.post('/api/speak', express.json({ limit: '32kb' }), async (req, res) => {
    const text = String(req.body?.text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
    if (!/[\p{L}\p{N}]/u.test(text)) return res.status(400).json({ error: 'There is nothing to say.' });
    const gone = new AbortController();
    res.on('close', () => { if (!res.writableFinished) gone.abort(); });
    try {
      const wav = await synthesize(text, gone.signal);
      return res.type('audio/wav').set('Cache-Control', 'no-store').send(wav);
    } catch (error) {
      if (gone.signal.aborted) return undefined;
      console.warn('Speech failed:', error.message);
      return res.status(503).json({ error: 'My voice is not available right now.' });
    }
  });

  app.post('/api/transcribe', express.raw({ type: () => true, limit: MAX_WAV }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'No audio received.' });
    try {
      return res.json({ text: await transcribeWav(req.body) });
    } catch (error) {
      if (error.status === 400) return res.status(400).json({ error: 'That audio could not be read.' });
      console.warn('Transcription failed:', error.message);
      return res.status(503).json({ error: 'Transcription is not available right now.' });
    }
  });

  // Load the voice now so the first reply is not late.
  if (!hasKey() && process.env.DAKOTA_VOICE_WARM !== '0') {
    tts.run(null).catch((error) => console.warn('Local voice unavailable:', error.message));
  }
}

function shutdownVoice() {
  tts.stop();
  stt.stop();
}

module.exports = { mountVoice, voiceStatus, shutdownVoice, synthesize, transcribeWav };
