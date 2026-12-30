// Energy voice activity detector with an adaptive noise floor. One frame = 32 ms at 16 kHz.
import { rms } from './wav.js';

export const FRAME = 512;
const FRAME_MS = 32;

export class VAD {
  constructor(opts = {}) {
    this.o = { endMs: 750, preMs: 350, minMs: 220, maxMs: 20000, floorMin: 0.006, ratio: 3.2, ...opts };
    this.history = [];
    this.floor = 0.002;
    this.reset();
  }
  reset() {
    this.active = false; this.pre = []; this.frames = []; this.recent = [];
    this.silent = 0; this.voiced = 0;
  }
  get threshold() { return Math.max(this.o.floorMin, this.floor * this.o.ratio); }

  /**
   * @param {Float32Array} frame
   * @param {{boost?:number, need?:number, adapt?:boolean}} [mode] stricter while Dakota talks
   * @returns {{type:'start'|'end'|'cancel'|null, level:number, voiced:boolean, voicedMs:number, audio?:Float32Array}}
   */
  process(frame, { boost = 1, need = 4, adapt = true } = {}) {
    const level = rms(frame);
    if (adapt) {
      // Low percentile of the last 3 s: speech has gaps, steady noise does not.
      this.history.push(level);
      if (this.history.length > 96) this.history.shift();
      if (this.history.length % 4 === 0) {
        const sorted = [...this.history].sort((a, b) => a - b);
        const p = Math.min(0.04, sorted[Math.floor(sorted.length * 0.1)]);
        this.floor += (p - this.floor) * (p < this.floor ? 0.5 : 0.12);
      }
    }
    const th = this.threshold * boost;
    const voiced = level > (this.active ? th * 0.6 : th);
    let type = null, audio;

    if (!this.active) {
      this.pre.push(frame);
      if (this.pre.length > Math.ceil(this.o.preMs / FRAME_MS) + need) this.pre.shift();
      this.recent.push(voiced);
      if (this.recent.length > need + 2) this.recent.shift();
      if (this.recent.filter(Boolean).length >= need) {
        this.active = true; type = 'start';
        this.frames = this.pre; this.pre = []; this.recent = [];
        this.silent = 0; this.voiced = need;
      }
    } else {
      this.frames.push(frame);
      if (voiced) { this.voiced++; this.silent = 0; } else this.silent++;
      if (this.silent * FRAME_MS >= this.o.endMs || this.frames.length * FRAME_MS >= this.o.maxMs) {
        if (this.voiced * FRAME_MS >= this.o.minMs) { type = 'end'; audio = this.take(); }
        else type = 'cancel';
        this.reset();
      }
    }
    return { type, level, voiced, voicedMs: this.active ? this.voiced * FRAME_MS : 0, audio };
  }

  take() {
    // keep a little trailing silence only
    const keep = this.frames.length - Math.max(0, this.silent - 6);
    const out = new Float32Array(keep * FRAME);
    for (let i = 0; i < keep; i++) out.set(this.frames[i], i * FRAME);
    return out;
  }
}
