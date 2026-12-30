// Dakota's ears and mouth.
import { VAD } from './voice/vad.js';
import { encodeWav } from './voice/wav.js';
import { cleanTranscript, isEcho } from './voice/filter.js';
import { SentenceSplitter } from './voice/sentences.js';
import { Speaker } from './voice/speaker.js';

const Recognition = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
// Safari's recogniser takes over the audio session, so interim text is Chrome-only.
const isChrome = /Chrome\//.test(globalThis.navigator?.userAgent || '') && !/Edg\/|OPR\//.test(navigator.userAgent);

export class Voice extends EventTarget {
  constructor({ status } = {}) {
    super();
    this.status = status || {};
    this._handsFree = false;
    this._once = null;
    this._state = 'off';
    this._hearing = false;
    this._pending = 0;
    this._held = [];
    this._muted = false;
    this._splitter = new SentenceSplitter();
    this._vad = new VAD();
    this._chain = Promise.resolve();

    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    this.ctx = AC ? new AC({ latencyHint: 'interactive' }) : null;
    this.speaker = new Speaker({
      ctx: this.ctx,
      useServer: () => !!this.ctx && this.status.tts !== false,
      onStart: () => { this._interimStop(); this._update(); },
      onEnd: () => { this._spokeUntil = performance.now(); this._ducked = false; this.speaker.duck(false); this._update(); this._interimStart(); },
      onCaption: (text, at) => this._emit('caption', { text, at }),
      onLevel: (value) => { if (this.speaker.speaking || value === 0) this._emit('level', { value }); },
      onProblem: (message) => this._problem(message),
    });
    this.analyser = this.speaker.analyser;

    // Autoplay unlock: browsers keep audio suspended until a gesture.
    this._unlock = () => { if (this.ctx?.state === 'suspended') this.ctx.resume().catch(() => {}); };
    for (const e of ['pointerdown', 'keydown', 'touchend']) globalThis.addEventListener?.(e, this._unlock, { capture: true, passive: true });
    globalThis.document?.addEventListener('visibilitychange', () => {
      if (document.hidden) this._interimStop();
      else { this._unlock(); this._interimStart(); }
    });
    navigator.mediaDevices?.addEventListener?.('devicechange', () => {
      if (this._stream && this._stream.getAudioTracks()[0]?.readyState !== 'live') this._restartMic();
    });
  }

  get handsFree() { return this._handsFree; }
  get speaking() { return this.speaker.speaking; }
  get state() { return this._state; }

  _emit(type, detail = {}) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  _problem(message) { this._emit('problem', { message }); }
  _update() {
    const s = this.speaker.speaking && !this._hearing ? 'speaking'
      : this._hearing ? 'hearing'
        : this._pending ? 'transcribing'
          : this._stream ? 'listening' : 'off';
    if (s !== this._state) { this._state = s; this._emit('state', { state: s }); }
  }

  /* ---------- speech out ---------- */

  say(textChunk) {
    if (this._muted) return;
    this._unlock();
    for (const s of this._splitter.push(textChunk)) this.speaker.push(s);
  }
  flush() {
    if (!this._muted) for (const s of this._splitter.flush()) this.speaker.push(s);
    this._muted = false;
    this._splitter.reset();
  }
  hush() {
    this._muted = false;
    this._splitter.reset();
    this.speaker.stop();
    this._update();
  }

  /* ---------- listening ---------- */

  async setHandsFree(on) {
    this._handsFree = !!on;
    if (on) {
      if (!(await this._startMic())) this._handsFree = false;
    } else if (!this._once) this._stopMic();
    this._update();
  }

  /** Captures one utterance. Resolves with its text ('' if stopped or nothing was heard). */
  async listenOnce() {
    if (this.speaker.speaking) this.hush();
    if (this._once) return this._once.promise;
    const once = {};
    once.promise = new Promise((resolve) => { once.resolve = resolve; });
    this._once = once;
    if (!(await this._startMic())) this._endOnce('');
    return once.promise;
  }

  stopListening() {
    // Send what is already being said rather than throwing it away.
    if (this._vad.active && this._vad.voiced * 32 >= this._vad.o.minMs) this._segment(this._vad.take());
    this._vad.reset();
    this._hearing = false;
    this._handsFree = false;
    this._releaseMic();
    if (!this._pending) this._endOnce('');
    this._update();
  }

  _endOnce(text) {
    const once = this._once;
    if (!once) return;
    this._once = null;
    once.resolve(text);
  }

  async _startMic() {
    if (this._stream) return true;
    if (this._starting) return this._starting;
    this._starting = this._openMic().finally(() => { this._starting = null; });
    return this._starting;
  }

  async _openMic() {
    if (!this.status.stt && !(Recognition && isChrome)) { this._problem('Voice input is not available in this browser right now.'); return false; }
    if (!navigator.mediaDevices?.getUserMedia || !this.ctx?.audioWorklet) { this._problem('The microphone needs a secure page (https or localhost).'); return false; }
    this._unlock();
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (e) {
      this._problem(e.name === 'NotAllowedError' || e.name === 'SecurityError' ? 'Microphone access is blocked. Allow it in the address bar.'
        : e.name === 'NotFoundError' ? 'No microphone was found.' : 'The microphone could not be opened.');
      return false;
    }
    try {
      this._worklet ||= this.ctx.audioWorklet.addModule(new URL('./voice/capture-worklet.js', import.meta.url));
      await this._worklet;
      await Promise.race([this.ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
      this._stream = stream;
      this._source = this.ctx.createMediaStreamSource(stream);
      this._node = new AudioWorkletNode(this.ctx, 'dakota-capture');
      this._node.port.onmessage = (e) => this._frame(e.data);
      this._source.connect(this._node);
      this._node.connect(this.ctx.destination); // the node outputs silence; this keeps it pulled
    } catch (e) {
      this._worklet = null;
      stream.getTracks().forEach((t) => t.stop());
      this._stream = null;
      this._problem('Audio capture could not start.');
      return false;
    }
    stream.getAudioTracks()[0].onended = () => this._restartMic();
    this._vad.reset();
    this._interimStart();
    this._update();
    if (this.status.stt) {
      fetch('/api/transcribe', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: encodeWav(new Float32Array(800), 16000) }).catch(() => {});
    }
    return true;
  }

  _releaseMic() {
    this._interimStop();
    if (this._node) { this._node.port.onmessage = null; this._node.disconnect(); this._node = null; }
    this._source?.disconnect();
    this._source = null;
    this._stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    this._stream = null;
  }

  _stopMic() {
    this._vad.reset();
    this._hearing = false;
    this._releaseMic();
    if (!this.speaker.speaking) this._emit('level', { value: 0 });
    this._update();
  }

  async _restartMic() {
    this._releaseMic();
    if ((this._handsFree || this._once) && !(await this._startMic())) {
      this._handsFree = false;
      this._endOnce('');
    }
    this._update();
  }

  _frame(frame) {
    const speaking = this.speaker.speaking;
    // Right after he stops, the room still rings.
    const tail = !speaking && performance.now() - (this._spokeUntil || 0) < 300;
    const mode = speaking ? { boost: 2.4, need: 6, adapt: false } : tail ? { boost: 1.8, need: 5, adapt: false } : undefined;
    const r = this._vad.process(frame, mode);
    if (!speaking) this._emit('level', { value: Math.min(1, r.level * 8) });

    if (r.type === 'start') {
      this._overSpeech = speaking;
      if (!speaking) { this._hearing = true; this._interimStart(); this._update(); }
    }
    if (this._overSpeech && this._vad.active && this.speaker.speaking) {
      // Barge-in: duck quickly, stop once it is clearly someone talking.
      if (r.voicedMs >= 250 && !this._ducked) { this._ducked = true; this.speaker.duck(true); }
      if (r.voicedMs >= 520) {
        this._overSpeech = false;
        this._bargedIn = true;
        this._muted = true;
        this._splitter.reset();
        this.speaker.stop();
        this._hearing = true;
        this._emit('bargein');
        this._interimStart();
        this._update();
      }
    }
    if (r.type === 'end' || r.type === 'cancel') {
      this._hearing = false;
      if (this._ducked) { this._ducked = false; this.speaker.duck(false); }
      // A blip over his own voice that never became a barge-in is echo or a cough.
      const drop = this._overSpeech && this.speaker.speaking;
      this._overSpeech = false;
      if (r.type === 'end' && !drop) this._segment(r.audio);
      else { this._bargedIn = false; this._release(); }
      this._update();
    }
  }

  _segment(audio) {
    const barged = this._bargedIn;
    this._bargedIn = false;
    const said = barged || performance.now() - (this._spokeUntil || 0) < 1500 ? this.speaker.saidLately : '';
    const interim = this._interimText || '';
    this._interimText = '';
    this._pending++;
    this._update();
    const job = this._transcribe(audio, interim);
    this._chain = this._chain.then(async () => {
      const text = cleanTranscript(await job);
      this._pending--;
      if (text && !isEcho(text, said)) this._held.push(text);
      this._release();
      this._update();
    });
  }

  // Someone who pauses mid-thought gets one message, not two.
  _release() {
    if (this._pending || this._vad.active) return;
    const text = this._held.join(' ');
    this._held = [];
    if (text) {
      this._muted = false;
      this._emit('final', { text });
    }
    if (this._once && (text || !this._stream)) {
      this._endOnce(text);
      if (!this._handsFree) this._stopMic();
    }
  }

  async _transcribe(audio, interim) {
    if (!this.status.stt) return interim;
    try {
      const res = await fetch('/api/transcribe', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: encodeWav(audio, 16000) });
      if (!res.ok) throw new Error(String(res.status));
      return (await res.json()).text || '';
    } catch {
      if (!interim) this._problem('I could not transcribe that. Please try again.');
      return interim;
    }
  }

  /* ---------- instant interim text (Chrome) ---------- */

  _interimStart() {
    if (!Recognition || !isChrome || this._rec || this._recBroken || !this._stream || this.speaker.speaking || document.hidden) return;
    const rec = new Recognition();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = 'en-US';
    rec.onresult = (e) => {
      let text = '';
      for (let i = e.resultIndex; i < e.results.length; i++) text += e.results[i][0].transcript;
      text = text.trim();
      if (!text || this.speaker.speaking || !this._vad.active) return;
      this._interimText = text;
      this._emit('partial', { text });
    };
    rec.onerror = (e) => { if (!['no-speech', 'aborted'].includes(e.error)) this._recBroken = true; };
    rec.onend = () => {
      if (this._rec !== rec) return;
      this._rec = null;
      setTimeout(() => this._interimStart(), 300);
    };
    try { rec.start(); this._rec = rec; } catch { this._recBroken = true; }
  }

  _interimStop() {
    const rec = this._rec;
    this._rec = null;
    try { rec?.abort(); } catch { /* already stopped */ }
  }
}
