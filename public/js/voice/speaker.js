// Speech output: server audio played gaplessly through an analyser, speechSynthesis as fallback.

export class Speaker {
  constructor({ ctx, useServer, onStart, onEnd, onCaption, onLevel, onProblem }) {
    this.ctx = ctx;
    this.useServer = useServer;
    this.cb = { onStart, onEnd, onCaption, onLevel, onProblem };
    this.analyser = null;
    if (ctx) {
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.55;
      this.gain = ctx.createGain();
      this.gain.connect(this.analyser);
      this.analyser.connect(ctx.destination);
      this.data = new Uint8Array(this.analyser.fftSize);
    }
    this.queue = [];
    this.sources = new Set();
    this.timers = new Set();
    this.gen = 0;
    this.nextTime = 0;
    this.speaking = false;
    this.pumping = false;
    this.level = 0;
    this.recent = [];
  }

  /** Everything said in the last few seconds, for echo rejection. */
  get saidLately() {
    const cut = performance.now() - 15000;
    this.recent = this.recent.filter((r) => r.at > cut);
    return this.recent.map((r) => r.text).join(' ');
  }

  push(text) {
    this.queue.push({ text, audio: null });
    this._prefetch();
    this._pump();
  }

  _prefetch() {
    if (!this.useServer()) return;
    for (const item of this.queue.slice(0, 2)) if (!item.audio) item.audio = this._fetch(item.text);
  }

  async _fetch(text) {
    this.abort ||= new AbortController();
    const signal = this.abort.signal;
    try {
      const res = await fetch('/api/speak', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), signal });
      if (!res.ok) return null;
      return await this.ctx.decodeAudioData(await res.arrayBuffer());
    } catch { return null; }
  }

  async _pump() {
    if (this.pumping) return;
    this.pumping = true;
    const gen = this.gen;
    while (this.queue.length && gen === this.gen) {
      const item = this.queue[0];
      this._prefetch();
      const buffer = this.useServer() ? await item.audio : null;
      if (gen !== this.gen) break;
      // resume() never settles without a user gesture, so do not wait on it for long.
      if (buffer && this.ctx.state !== 'running') await Promise.race([this.ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
      if (gen !== this.gen) break;
      this.queue.shift();
      if (buffer && this.ctx.state === 'running') this._schedule(item.text, buffer, gen);
      else await this._native(item.text, gen);
      // Stay a sentence or so ahead of the playhead, no further.
      while (gen === this.gen && this.ctx && this.nextTime - this.ctx.currentTime > 6) await new Promise((r) => setTimeout(r, 200));
    }
    if (gen === this.gen) { this.pumping = false; this._maybeEnd(); }
  }

  _begin(text) {
    this.recent.push({ text, at: performance.now() });
    if (!this.speaking) {
      this.speaking = true;
      this.cb.onStart();
      this.meter = setInterval(() => this._meter(), 50);
    }
  }

  _schedule(text, buffer, gen) {
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.gain);
    const at = Math.max(this.ctx.currentTime + 0.02, this.nextTime);
    this.nextTime = at + buffer.duration;
    this.sources.add(src);
    this._begin(text);
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (gen === this.gen) this.cb.onCaption(text, at);
    }, Math.max(0, (at - this.ctx.currentTime) * 1000));
    this.timers.add(t);
    src.onended = () => { this.sources.delete(src); if (gen === this.gen) this._maybeEnd(); };
    src.start(at);
  }

  _native(text, gen) {
    const synth = globalThis.speechSynthesis;
    if (!synth) {
      this.cb.onProblem('Speech output is not available here.');
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 1.03;
      const voices = synth.getVoices();
      u.voice = voices.find((v) => /^(Daniel|Aaron|Alex|Google UK English Male|Microsoft Guy)/.test(v.name)) || voices.find((v) => v.lang === 'en-US') || null;
      let done = false;
      const finish = () => { if (done) return; done = true; clearTimeout(watchdog); this.nativeActive = false; resolve(); };
      // Some browsers never fire onend.
      const watchdog = setTimeout(finish, 3000 + text.length * 110);
      this.cancelNative = finish;
      u.onstart = () => {
        if (gen !== this.gen) return;
        this.nativeActive = true; this.level = 0.5;
        this._begin(text);
        this.cb.onCaption(text, performance.now() / 1000);
      };
      u.onboundary = (e) => { this.level = Math.min(1, 0.45 + (e.charLength || 4) / 14); };
      u.onend = finish;
      u.onerror = finish;
      synth.speak(u);
    });
  }

  _meter() {
    if (this.nativeActive) {
      // no audio samples from speechSynthesis: a pulse per word boundary that decays
      this.level *= 0.82;
    } else if (this.analyser) {
      this.analyser.getByteTimeDomainData(this.data);
      let s = 0;
      for (let i = 0; i < this.data.length; i++) { const v = (this.data[i] - 128) / 128; s += v * v; }
      this.level = Math.min(1, Math.sqrt(s / this.data.length) * 4.5);
    }
    this.cb.onLevel(this.level);
  }

  _maybeEnd() {
    if (!this.speaking || this.pumping || this.queue.length || this.sources.size) return;
    this._finish();
  }

  _finish() {
    clearInterval(this.meter);
    this.speaking = false;
    this.level = 0;
    this.cb.onLevel(0);
    this.cb.onEnd();
  }

  duck(on) {
    if (this.gain) this.gain.gain.setTargetAtTime(on ? 0.2 : 1, this.ctx.currentTime, 0.04);
    // speechSynthesis has no live volume control
  }

  stop() {
    this.gen++;
    this.abort?.abort();
    this.abort = null;
    this.queue = [];
    this.timers.forEach(clearTimeout);
    this.timers.clear();
    if (this.gain) {
      const t = this.ctx.currentTime;
      this.gain.gain.cancelScheduledValues(t);
      this.gain.gain.setTargetAtTime(0, t, 0.02);
      this.gain.gain.setValueAtTime(1, t + 0.12);
      this.sources.forEach((s) => { s.onended = null; try { s.stop(t + 0.1); } catch { /* not started */ } });
    }
    this.sources.clear();
    this.nextTime = 0;
    globalThis.speechSynthesis?.cancel();
    this.cancelNative?.();
    this.pumping = false;
    if (this.speaking) this._finish();
  }
}
