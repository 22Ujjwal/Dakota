// Dakota's eyes: camera or screen, plus on-device face and hand tracking.
import { GestureFilter } from './voice/gestures.js';

const VISION = '/vendor/mediapipe/vision_bundle.mjs';
const WASM = '/vendor/mediapipe/wasm';
const clamp = (v) => Math.max(-1, Math.min(1, v));

export class Sight extends EventTarget {
  constructor() {
    super();
    this._stream = null;
    this._video = null;
    this._source = null;
    this._gen = 0;
    this._tracking = null;
  }

  get source() { return this._source; }

  _emit(type, detail = {}) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  _problem(message) { this._emit('problem', { message }); }

  async startCamera(videoEl) {
    const ok = await this._start('camera', videoEl, () => navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' } }));
    if (ok) this._track(this._gen);
    return ok;
  }

  startScreen(videoEl) {
    return this._start('screen', videoEl, () => navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15 } }, audio: false }));
  }

  async _start(source, videoEl, open) {
    this.stop();
    const gen = this._gen;
    if (!navigator.mediaDevices?.getUserMedia || (source === 'screen' && !navigator.mediaDevices.getDisplayMedia)) {
      this._problem(source === 'screen' ? 'Screen sharing is not available in this browser.' : 'The camera needs a secure page (https or localhost).');
      return false;
    }
    let stream;
    try {
      stream = await open();
    } catch (e) {
      const what = source === 'screen' ? 'Screen sharing' : 'Camera access';
      this._problem(e.name === 'NotAllowedError' ? `${what} was not allowed.` : e.name === 'NotFoundError' ? 'No camera was found.' : `${what} could not start.`);
      return false;
    }
    if (gen !== this._gen) { stream.getTracks().forEach((t) => t.stop()); return false; }
    this._stream = stream;
    this._source = source;
    this._video = videoEl || document.createElement('video');
    this._video.muted = true;
    this._video.playsInline = true;
    this._video.srcObject = stream;
    stream.getVideoTracks()[0].onended = () => {
      if (this._stream !== stream) return;
      this.stop();
      this._emit('ended', { source });
    };
    await this._video.play().catch(() => {});
    return true;
  }

  stop() {
    this._gen++;
    clearTimeout(this._timer);
    this._stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    if (this._video) this._video.srcObject = null;
    const wasCamera = this._source === 'camera';
    this._stream = null;
    this._source = null;
    if (wasCamera) this._emit('face', { x: 0, y: 0, present: false, mood: 0 });
  }

  capture() {
    const v = this._video;
    if (!this._stream || !v?.videoWidth) return null;
    const k = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(v.videoWidth * k);
    c.height = Math.round(v.videoHeight * k);
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85);
  }

  async _load() {
    const { FilesetResolver, FaceLandmarker, GestureRecognizer } = await import(VISION);
    const files = await FilesetResolver.forVisionTasks(WASM);
    const make = async (Task, model, extra) => {
      const options = (delegate) => ({ baseOptions: { modelAssetPath: model, delegate }, runningMode: 'VIDEO', ...extra });
      try { return await Task.createFromOptions(files, options('GPU')); } catch { return Task.createFromOptions(files, options('CPU')); }
    };
    const [face, hands] = await Promise.all([
      make(FaceLandmarker, '/models/face_landmarker.task', { outputFaceBlendshapes: true, numFaces: 1 }),
      make(GestureRecognizer, '/models/gesture_recognizer.task', { numHands: 1 }),
    ]);
    return { face, hands };
  }

  async _track(gen) {
    let tasks;
    try {
      this._tracking ||= this._load();
      tasks = await this._tracking;
    } catch (e) {
      this._tracking = null;
      console.warn('Tracking unavailable:', e);
      this._problem('I can see, but I cannot follow faces or gestures here.');
      return;
    }
    const filter = new GestureFilter();
    let mood = 0, present = false, seen = 0, last = -1, slow = false, turn = 0, failures = 0;
    const tick = () => {
      if (gen !== this._gen) return;
      const started = performance.now();
      const v = this._video;
      if (v.readyState >= 2 && v.currentTime !== last) {
        last = v.currentTime;
        turn++;
        try {
          if (!slow || turn % 2) {
            const r = tasks.face.detectForVideo(v, started);
            const points = r.faceLandmarks?.[0];
            if (points) {
              seen = started;
              present = true;
              const b = Object.fromEntries((r.faceBlendshapes?.[0]?.categories || []).map((c) => [c.categoryName, c.score]));
              const both = (n) => ((b[`${n}Left`] || 0) + (b[`${n}Right`] || 0)) / 2;
              const raw = both('mouthSmile') * 1.4 - both('browDown') * 1.2 - both('mouthFrown') * 1.5;
              mood += (clamp(raw) - mood) * 0.25;
              const nose = points[1];
              // x is mirrored so that positive means the right-hand side of the screen; y is positive downwards.
              this._emit('face', { x: clamp((0.5 - nose.x) * 2), y: clamp((nose.y - 0.5) * 2), present: true, mood });
            } else if (present && started - seen > 700) {
              present = false;
              this._emit('face', { x: 0, y: 0, present: false, mood: 0 });
            }
          }
          if (!slow || !(turn % 2)) {
            const r = tasks.hands.recognizeForVideo(v, started);
            const top = r.gestures?.[0]?.[0];
            const wrist = r.landmarks?.[0]?.[0];
            const name = filter.update(wrist ? { name: top?.categoryName, score: top?.score, x: wrist.x } : null, started);
            if (name) this._emit('gesture', { name });
          }
          failures = 0;
        } catch (e) {
          if (++failures > 20) { console.warn('Tracking stopped:', e); return; }
        }
      }
      const took = performance.now() - started;
      // On a slow machine alternate face and hands instead of starving the page.
      slow = slow ? took > 25 : took > 60;
      this._timer = setTimeout(tick, Math.max(15, 83 - took));
    };
    tick();
  }
}
