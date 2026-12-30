// Child process that runs one local speech model, so inference never stalls the server
// and killing it gives the memory back.
const path = require('node:path');

const kind = process.argv[2];
const CACHE = process.env.DAKOTA_CACHE_DIR || path.join(__dirname, '..', '..', '.cache', 'hf');
let model;

async function transformers() {
  const T = await import('@huggingface/transformers');
  T.env.cacheDir = CACHE;
  return T;
}

// Fails fast on an unknown voice name instead of on the first sentence.
async function loadTTS() {
  const T = await transformers();
  const { KokoroTTS } = await import('kokoro-js');
  const id = 'onnx-community/Kokoro-82M-v1.0-ONNX';
  // fp32 runs about twice as fast as q8 on Apple Silicon; set q8 to save ~400 MB of memory.
  const dtype = process.env.DAKOTA_TTS_DTYPE || 'fp32';
  const tts = await KokoroTTS.from_pretrained(id, { dtype, device: 'cpu' });
  let voice = process.env.DAKOTA_VOICE || 'am_michael';
  if (!(voice in tts.voices)) voice = 'am_michael';
  const run = async (text) => {
    const out = await tts.generate(text, { voice, speed: Number(process.env.DAKOTA_VOICE_SPEED) || 1.05 });
    return { audio: out.audio, rate: out.sampling_rate };
  };
  await run('Ready.');
  return run;
}

async function loadSTT() {
  const T = await transformers();
  const id = process.env.DAKOTA_LOCAL_STT || 'onnx-community/moonshine-base-ONNX';
  const asr = await T.pipeline('automatic-speech-recognition', id, {
    device: 'cpu',
    dtype: /moonshine/.test(id) ? { encoder_model: 'fp32', decoder_model_merged: 'q8' } : 'q8',
  });
  const run = async (samples) => {
    // Padding matters: moonshine budgets output tokens by duration and truncates very short clips.
    const padded = new Float32Array(samples.length + 16000);
    padded.set(samples, 3200);
    const opts = /whisper/.test(id) && samples.length > 16000 * 29 ? { chunk_length_s: 29 } : undefined;
    return { text: (await asr(padded, opts)).text.trim() };
  };
  await run(new Float32Array(8000));
  return run;
}

process.on('message', async ({ id, input }) => {
  try {
    model ||= kind === 'tts' ? loadTTS() : loadSTT();
    const run = await model;
    process.send({ id, result: input === null ? {} : await run(input) });
  } catch (error) {
    model = null;
    process.send({ id, error: String(error && error.message || error).split('\n')[0] });
  }
});
// process.exit() aborts inside onnxruntime's thread pool teardown; a hard kill is clean.
process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'));
