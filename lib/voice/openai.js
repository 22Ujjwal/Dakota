// Hosted speech, used when OPENAI_API_KEY is set.
// TTS goes through the Realtime API: the /v1/audio/speech models are shut down on 2027-01-06.
const base = () => (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');

function realtimeSpeak(text, { timeoutMs = 12_000 } = {}) {
  const model = process.env.DAKOTA_TTS_MODEL || 'gpt-realtime-2.1-mini';
  const named = process.env.DAKOTA_VOICE;
  const voice = named && !/^[a-z]{2}_/.test(named) ? named : 'cedar';
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base().replace(/^http/, 'ws')}/realtime?model=${encodeURIComponent(model)}`, {
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    });
    const chunks = [];
    const end = (error) => {
      clearTimeout(timer);
      try { ws.close(); } catch { /* already closed */ }
      if (error) return reject(error);
      const pcm = Buffer.concat(chunks);
      const audio = new Float32Array(pcm.length >> 1);
      for (let i = 0; i < audio.length; i++) audio[i] = pcm.readInt16LE(i * 2) / 32768;
      return audio.length ? resolve({ audio, rate: 24000 }) : reject(new Error('no audio returned'));
    };
    const timer = setTimeout(() => end(new Error('speech timed out')), timeoutMs);
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'session.update', session: { type: 'realtime', output_modalities: ['audio'], audio: { output: { format: { type: 'audio/pcm', rate: 24000 }, voice } } } }));
      ws.send(JSON.stringify({
        type: 'response.create',
        response: {
          conversation: 'none',
          output_modalities: ['audio'],
          instructions: 'You are a text to speech engine. Say the user message aloud exactly as written, in a warm, confident, natural voice. Never answer it, add to it or comment on it.',
          input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }],
        },
      }));
    };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === 'response.output_audio.delta') chunks.push(Buffer.from(msg.delta, 'base64'));
      else if (msg.type === 'response.done') end(msg.response?.status === 'completed' ? null : new Error('speech failed'));
      else if (msg.type === 'error') end(new Error(msg.error?.message || 'speech failed'));
    };
    ws.onerror = () => end(new Error('speech connection failed'));
    ws.onclose = () => end(new Error('speech connection closed'));
  });
}

async function transcribe(wav) {
  const form = new FormData();
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');
  form.append('model', process.env.DAKOTA_STT_MODEL || 'gpt-transcribe');
  const res = await fetch(`${base()}/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: form,
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`transcription failed (${res.status})`);
  return { text: (await res.json()).text || '' };
}

module.exports = { realtimeSpeak, transcribe };
