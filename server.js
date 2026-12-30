require('dotenv').config({ quiet: true });

const http = require('node:http');
const path = require('node:path');
const express = require('express');
const { Server } = require('socket.io');
const { getLLM } = require('./lib/llm');
const { runChat } = require('./lib/agents');
const P = require('./lib/agents/prompts');
const { securityHeaders, limiter, passcodeGate } = require('./lib/http');

function optional(name) {
  try {
    return require(name);
  } catch (error) {
    console.warn(`${name} unavailable: ${error.message.split('\n')[0]}`);
    return null;
  }
}

// Without a passcode or a production setting, Dakota answers this computer only:
// he can spend your credits and drive a browser, so nobody else on the network should reach him.
const HOST = process.env.HOST || (process.env.DAKOTA_PASSCODE || process.env.NODE_ENV === 'production' ? undefined : '127.0.0.1');
const LOCAL_ONLY = HOST === '127.0.0.1';
const localHost = (host) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host || '');

function createServer({ llm = getLLM(), localOnly = false } = {}) {
  const voice = optional('./lib/voice');
  const pilotModule = optional('./lib/pilot');
  const app = express();
  const server = http.createServer(app);
  const gate = passcodeGate(process.env.DAKOTA_PASSCODE);
  const chatLimit = limiter(Number(process.env.DAKOTA_CHAT_PER_MINUTE) || 30);
  const apiLimit = limiter(Number(process.env.DAKOTA_API_PER_MINUTE) || 240);

  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);
  app.use(securityHeaders);
  // A website cannot point its own name at this computer and get in.
  if (localOnly) app.use((req, res, next) => (localHost(req.headers.host) ? next() : res.status(403).end()));
  app.get('/healthz', (req, res) => res.json({ ok: true, brain: llm?.name || null }));
  gate.install(app, express);
  app.use('/api', (req, res, next) => (apiLimit(req.ip) ? next() : res.status(429).json({ error: 'Too many requests. Wait a moment.' })));

  app.get('/api/status', (req, res) => {
    let speech = {};
    try { speech = voice?.voiceStatus?.() || {}; } catch { /* reported as unavailable */ }
    res.json({
      brain: llm?.name || null,
      model: llm?.model || null,
      images: Boolean(llm?.image),
      browser: pilotModule ? pilotModule.browserKind?.() || 'local' : null,
      tts: Boolean(speech.tts),
      stt: Boolean(speech.stt),
    });
  });

  // Optional separate vision service: forwarded as is, or said to be absent.
  app.post('/api/vision/analyze', async (req, res) => {
    const base = process.env.VISION_SERVICE_URL;
    if (!base) return res.status(503).json({ success: false, error: 'No vision service is configured.' });
    if (Number(req.headers['content-length'] || 0) > 10 * 1024 * 1024) return res.status(413).json({ success: false, error: 'Image is too large.' });
    try {
      const upstream = await fetch(new URL('/process_image', base), {
        method: 'POST',
        headers: { 'content-type': req.headers['content-type'] || 'application/octet-stream' },
        body: req,
        duplex: 'half',
        signal: AbortSignal.timeout(30_000),
      });
      res.status(upstream.status).type(upstream.headers.get('content-type') || 'application/json');
      return res.send(Buffer.from(await upstream.arrayBuffer()));
    } catch {
      return res.status(502).json({ success: false, error: 'The vision service did not respond.' });
    }
  });

  try {
    voice?.mountVoice(app);
  } catch (error) {
    console.warn('Voice not mounted:', error.message);
  }

  const modules = path.join(__dirname, 'node_modules');
  const vendor = {
    three: 'three',
    marked: 'marked',
    dompurify: 'dompurify',
    highlight: '@highlightjs/cdn-assets',
    mediapipe: '@mediapipe/tasks-vision',
  };
  for (const [name, dir] of Object.entries(vendor)) app.use(`/vendor/${name}`, express.static(path.join(modules, dir), { maxAge: '1d' }));
  app.use(express.static(path.join(__dirname, 'public')));

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status || error.statusCode || 500;
    if (status >= 500) console.error(error.message);
    return res.status(status).json({ error: status === 413 ? 'That is too large.' : 'Something went wrong.' });
  });

  const io = new Server(server, {
    maxHttpBufferSize: 25 * 1024 * 1024,
    // Same-origin only: a WebSocket is not protected by CORS, so check it here.
    allowRequest: (req, done) => {
      let sameOrigin = !req.headers.origin;
      try { sameOrigin ||= new URL(req.headers.origin).host === req.headers.host; } catch { /* bad origin */ }
      done(null, sameOrigin && (!localOnly || localHost(req.headers.host)) && gate.allowed(req.headers.cookie));
    },
  });

  const versions = new Map(); // artifact id -> latest version
  const open = new Set(); // per-socket cleanup

  io.on('connection', (socket) => {
    const ip = (process.env.TRUST_PROXY && socket.handshake.headers['x-forwarded-for']?.split(',')[0].trim()) || socket.handshake.address;
    const runs = new Map();
    let pilot = null;
    const getPilot = () => {
      if (!pilot && pilotModule) pilot = pilotModule.createPilot({ emit: (event, data) => socket.emit(event, data), llm });
      return pilot;
    };
    const on = (event, handler) => socket.on(event, async (data) => {
      try {
        await handler(data && typeof data === 'object' ? data : {});
      } catch (error) {
        console.error(`${event}:`, error.message);
      }
    });

    on('chat:send', async (data) => {
      const runId = String(data.runId || '');
      if (!runId || runs.has(runId)) return;
      const fail = (message) => socket.emit('run:error', { runId, message });
      if (!llm) return fail('No model is connected. Sign in with the claude CLI, or set OPENAI_API_KEY or ANTHROPIC_API_KEY.');
      if (!chatLimit(ip) || runs.size >= 3) return fail('That is a lot at once. Give me a moment.');
      const controller = new AbortController();
      const entry = { controller, text: '', started: Date.now() };
      runs.set(runId, entry);
      socket.emit('run:start', { runId, chatId: data.chatId });
      const list = (v) => (Array.isArray(v) ? v : []);
      const payload = {
        ...data, runId,
        text: String(data.text || '').slice(0, 100_000),
        history: list(data.history), memory: list(data.memory), artifacts: list(data.artifacts),
        attachments: list(data.attachments).filter((a) => a && typeof a.data === 'string').slice(0, 8),
      };
      try {
        await runChat({
          llm, payload, versions, signal: controller.signal, pilot: getPilot,
          emit: (event, body) => {
            if (event === 'run:token') entry.text += body.text;
            socket.emit(event, body);
          },
        });
      } catch (error) {
        if (controller.signal.aborted) {
          socket.emit('run:done', { runId, text: entry.text, ms: Date.now() - entry.started });
        } else {
          console.error('run failed:', error.message);
          fail(error.public ? error.message : 'Something went wrong while answering. Try again.');
        }
      } finally {
        runs.delete(runId);
      }
    });

    on('chat:stop', ({ runId }) => runs.get(runId)?.controller.abort());

    on('pilot:open', ({ url }) => {
      const driver = getPilot();
      if (!driver) return socket.emit('pilot:state', { open: false, url: '', title: '', busy: false, step: 'The browser is not available.' });
      return driver.open(url);
    });
    on('pilot:close', () => pilot?.close());
    on('pilot:say', ({ text }) => getPilot()?.say(String(text || '').slice(0, 1000)));
    on('pilot:input', (event) => pilot?.input(event));
    on('pilot:answer', ({ id, allow }) => pilot?.answer(id, allow));

    const cleanup = () => {
      for (const run of runs.values()) run.controller.abort();
      runs.clear();
      const closing = pilot?.close();
      pilot = null;
      open.delete(cleanup);
      return closing;
    };
    open.add(cleanup);
    socket.on('disconnect', () => Promise.resolve(cleanup()).catch((e) => console.error('cleanup:', e.message)));
  });

  async function close() {
    await Promise.allSettled([...open].map((c) => c()));
    llm?.close?.();
    await new Promise((resolve) => io.close(resolve));
  }

  return { app, server, io, close };
}

if (require.main === module) {
  const llm = getLLM();
  const { server, close } = createServer({ llm, localOnly: LOCAL_ONLY });
  const port = Number(process.env.PORT) || 3000;
  server.listen(port, HOST, () => {
    console.log(`Dakota on http://localhost:${port} (brain: ${llm ? `${llm.name}, ${llm.model}` : 'none'})`);
    llm?.prewarm?.(P.lead(), 'smart');
    llm?.prewarm?.(P.lead(), 'fast'); // merges the experts' results
  });
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(1), 5000).unref();
    close().finally(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

module.exports = { createServer };
