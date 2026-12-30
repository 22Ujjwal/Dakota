// Downloads the local speech models ahead of time (for a container build): node lib/voice/prefetch.js
const { Engine } = require('./local');

(async () => {
  for (const kind of ['tts', 'stt']) {
    const engine = new Engine(kind);
    await engine.run(null);
    engine.stop();
    console.log(`${kind} model ready`);
  }
})().catch((error) => { console.error(error.message); process.exit(1); });
