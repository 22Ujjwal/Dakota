// Turns per-frame recogniser output into deliberate gestures: stability, cooldown and waving.

const NAMES = { Open_Palm: 'palm', Thumb_Up: 'thumbs-up', Thumb_Down: 'thumbs-down' };

export class GestureFilter {
  constructor({ holdMs = 400, cooldownMs = 2000, windowMs = 1300 } = {}) {
    Object.assign(this, { holdMs, cooldownMs, windowMs });
    this.trail = [];
    this.current = null;
    this.since = 0;
    this.fired = false;
    this.last = {};
  }

  /**
   * @param {{name?:string, score?:number, x?:number}|null} hand category and wrist x (0..1)
   * @returns {'palm'|'thumbs-up'|'thumbs-down'|'wave'|null}
   */
  update(hand, now) {
    const name = hand && (hand.score ?? 1) >= 0.55 ? NAMES[hand.name] || null : null;
    if (!hand) this.trail = [];
    else {
      this.trail.push({ x: hand.x, t: now, open: hand.name === 'Open_Palm' });
      while (this.trail.length && now - this.trail[0].t > this.windowMs) this.trail.shift();
    }
    const motion = this._motion();
    if (motion.wave) {
      this.current = null;
      return this._fire('wave', now, () => { this.trail = []; });
    }
    if (name !== this.current) {
      this.current = name;
      this.since = now;
      this.fired = false;
    }
    if (!name || this.fired || now - this.since < this.holdMs) return null;
    // A palm that is sweeping is the start of a wave, not "stop".
    if (name === 'palm' && motion.moving) { this.since = now; return null; }
    this.fired = true;
    return this._fire(name, now);
  }

  _fire(name, now, after) {
    if (now - (this.last[name] ?? -Infinity) < this.cooldownMs) return null;
    this.last[name] = now;
    after?.();
    return name;
  }

  _motion() {
    const t = this.trail;
    if (t.length < 5) return { wave: false, moving: false };
    const recent = t.filter((p) => t[t.length - 1].t - p.t <= 400).map((p) => p.x);
    const moving = Math.max(...recent) - Math.min(...recent) > 0.05;
    let dir = 0, anchor = t[0].x, turns = 0, swings = 0;
    for (const p of t) {
      const d = p.x - anchor;
      if (Math.abs(d) < 0.045) {
        continue;
      }
      const next = Math.sign(d);
      if (dir && next !== dir) turns++;
      dir = next;
      swings++;
      anchor = p.x;
    }
    const open = t.filter((p) => p.open).length / t.length;
    return { wave: turns >= 2 && swings >= 3 && open > 0.4, moving };
  }
}
