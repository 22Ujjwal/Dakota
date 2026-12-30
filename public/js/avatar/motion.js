// How Dakota behaves: breathing, glances, blinks, speech and gestures, all
// layered on springs so any state can flow into any other without a cut.
import * as THREE from 'three';

const { clamp, lerp } = THREE.MathUtils;
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const E = new THREE.Euler();
const rot = (q, x, y, z) => q.setFromEuler(E.set(x, y, z, 'YXZ'));
const rand = (a, b) => a + Math.random() * (b - a);
const wave = (t, a, b, c) => Math.sin(t * a) * 0.5 + Math.sin(t * b + 1.3) * 0.32 + Math.sin(t * c + 4.1) * 0.18;

class Spring {
  constructor(v = 0, k = 60, d = 1) { this.v = v; this.to = v; this.s = 0; this.k = k; this.d = d; }
  step(dt) {
    const w = Math.sqrt(this.k);
    this.s += (this.k * (this.to - this.v) - 2 * this.d * w * this.s) * dt;
    this.v += this.s * dt;
    return this.v;
  }
}

// Mouth shapes for each vowel family, built from the face units.
const MOUTH = {
  aa: { jawOpen: 0.62, mouthLowerDownLeft: 0.25, mouthLowerDownRight: 0.25, mouthUpperUpLeft: 0.12, mouthUpperUpRight: 0.12 },
  ee: { jawOpen: 0.2, mouthStretchLeft: 0.28, mouthStretchRight: 0.28, mouthSmileLeft: 0.2, mouthSmileRight: 0.2, mouthLowerDownLeft: 0.22, mouthLowerDownRight: 0.22 },
  oo: { jawOpen: 0.26, mouthFunnel: 0.5, mouthPucker: 0.42 },
  ss: { jawOpen: 0.07, mouthStretchLeft: 0.2, mouthStretchRight: 0.2, mouthLowerDownLeft: 0.24, mouthLowerDownRight: 0.24, mouthShrugUpper: 0.1 },
  pp: { mouthPressLeft: 0.4, mouthPressRight: 0.4, mouthRollLower: 0.25, mouthRollUpper: 0.2 },
};
const MOUTH_KEYS = [...new Set(Object.values(MOUTH).flatMap(Object.keys))];

export class Motion {
  constructor(body) {
    this.body = body;
    this.t = Math.random() * 50;
    this.state = 'idle';
    this.since = 0;
    this.analyser = null;
    this.voice = { aa: 0, ee: 0, oo: 0, ss: 0, pp: 0, level: 0, peak: 0.12 };
    this.s = {};
    this.gaze = { x: 0, y: 0, tx: 0, ty: 0, next: 1, ext: null, extAt: 0 };
    this.blink = { next: 1.5, p: -1 };
    this.mood = new Spring(0.5, 12);
    this.hands = { L: this.#hand(1), R: this.#hand(-1) };
    this.beat = { next: 0, side: 'R', shape: 0 };
    this.act = null;
    this.attend = null; // {x,y} of the expert he is watching
  }

  #hand(sign) {
    return { sign, x: new Spring(0.33 * sign, 34, 0.9), y: new Spring(0.98, 34, 0.9), z: new Spring(0.1, 34, 0.9), r: [new Spring(0, 40, 0.9), new Spring(0, 40, 0.9), new Spring(0, 40, 0.9)], curl: new Spring(0.35, 50) };
  }

  spring(name, to, k = 40, d = 1) {
    const s = (this.s[name] ??= new Spring(to, k, d));
    s.to = to; s.k = k; s.d = d;
    return s;
  }

  set(state) {
    if (state === this.state) return;
    this.state = state;
    this.since = 0;
    this.beat.next = 0.25;
  }

  look(x, y) { this.gaze.ext = { x: clamp(x, -1, 1), y: clamp(y, -1, 1) }; this.gaze.extAt = this.t; }

  gesture(name) {
    const len = { nod: 1.1, shake: 1.2, wave: 2.4, celebrate: 2.6, point: 1.8 }[name];
    if (len) this.act = { name, p: 0, len };
  }

  #listen(dt) {
    const v = this.voice;
    let to = { aa: 0, ee: 0, oo: 0, ss: 0, pp: 0 }, level = 0;
    if (this.state === 'speaking') {
      if (this.analyser) {
        const a = this.analyser;
        if (this.freq?.length !== a.frequencyBinCount) this.freq = new Uint8Array(a.frequencyBinCount);
        a.getByteFrequencyData(this.freq);
        const hz = a.context.sampleRate / a.fftSize;
        const band = (lo, hi) => {
          let s = 0; const i0 = Math.max(1, Math.round(lo / hz)), i1 = Math.max(i0 + 1, Math.round(hi / hz));
          for (let i = i0; i < i1; i++) s += (this.freq[i] / 255) ** 2;
          return Math.sqrt(s / (i1 - i0));
        };
        const f1 = band(300, 900), low = band(120, 420), f2 = band(1500, 2900), hiss = band(4500, 8500);
        const loud = Math.max(low, f1, f2 * 0.9);
        v.peak = Math.max(0.12, v.peak * (1 - dt * 0.25), loud);
        level = clamp((loud / v.peak - 0.22) / 0.72, 0, 1);
        const sum = low + f1 + f2 + 1e-4;
        const sib = clamp((hiss / (loud + 0.02) - 0.55) * 2.2, 0, 1);
        to.aa = level * clamp((f1 / sum - 0.26) * 5, 0.15, 1) * (1 - sib);
        to.ee = level * clamp((f2 / sum - 0.22) * 4.5, 0, 1) * (1 - sib);
        to.oo = level * clamp((low / sum - 0.42) * 4.5, 0, 1) * (1 - sib);
        to.ss = sib * clamp(hiss * 3, 0, 1);
        to.pp = level < 0.06 && v.level > 0.12 ? 0.9 : 0;
      } else {
        // No audio stream to read (system voice): keep a plain syllable rhythm.
        const syl = Math.max(0, Math.sin(this.t * 13 + Math.sin(this.t * 3.1) * 2)) * (Math.sin(this.t * 1.9) > -0.75 ? 1 : 0);
        level = syl * 0.75; const m = (Math.sin(this.t * 4.7) + 1) / 2;
        to.aa = level * m; to.ee = level * (1 - m) * 0.8; to.oo = level * Math.max(0, Math.sin(this.t * 2.9)) * 0.7;
      }
    }
    for (const k in to) v[k] = lerp(v[k], to[k], 1 - Math.exp(-dt * (to[k] > v[k] ? 34 : 19)));
    v.level = lerp(v.level, level, 1 - Math.exp(-dt * 16));
  }

  step(dt) {
    dt = Math.min(dt, 0.05);
    this.t += dt; this.since += dt;
    this.#listen(dt);
    const { t, state, body, voice } = this;
    const on = (s) => (state === s ? 1 : 0);
    const act = this.act;
    if (act && (act.p += dt / act.len) >= 1) this.act = null;
    const env = act ? Math.sin(Math.PI * clamp(act.p, 0, 1)) : 0;
    const is = (n) => (act?.name === n ? 1 : 0);

    // Eyes: a person's gaze holds, then jumps. Never a smooth sweep.
    const g = this.gaze;
    if ((g.next -= dt) <= 0) {
      const wide = on('thinking') ? 1 : on('listening') ? 0.12 : 0.3;
      g.tx = rand(-0.34, 0.34) * wide; g.ty = rand(-0.12, 0.12) * wide;
      if (on('thinking')) { g.tx = (Math.random() < 0.7 ? 1 : -1) * rand(0.4, 0.75); g.ty = rand(0.25, 0.55); }
      if (on('working') && this.attend) { const a = this.attend; if (Math.random() < 0.75) { g.tx = clamp(a.x, -1, 1) * 0.9; g.ty = clamp(a.y, -1, 1) * 0.6; } }
      g.next = on('thinking') ? rand(0.9, 2.2) : rand(0.7, 3.2);
      if (Math.random() < 0.3) this.blink.next = 0;
    }
    let ex = g.tx, ey = g.ty;
    if (g.ext && t - g.extAt < 2.5 && !on('thinking')) { ex = g.ext.x * 0.8 + g.tx * 0.25; ey = g.ext.y * 0.6 + g.ty * 0.25; }
    const hx = this.spring('hx', ex, 22, 1).step(dt), hy = this.spring('hy', ey, 22, 1).step(dt);
    const sac = 1 - Math.exp(-dt * 38);
    g.x = lerp(g.x, ex, sac); g.y = lerp(g.y, ey, sac);

    // Blink.
    const b = this.blink;
    if ((b.next -= dt) <= 0 && b.p < 0) { b.p = 0; b.next = Math.random() < 0.16 ? 0.24 : rand(1.8, on('listening') ? 6 : 4.6); }
    let lid = 0;
    if (b.p >= 0) { b.p += dt / 0.19; lid = b.p < 0.35 ? b.p / 0.35 : 1 - (b.p - 0.35) / 0.65; if (b.p >= 1) { b.p = -1; lid = 0; } lid = clamp(lid, 0, 1); }

    const breath = Math.sin(t * (1.35 + on('speaking') * 0.5));
    const talk = this.spring('talk', on('speaking'), 18).step(dt), hear = this.spring('hear', on('listening'), 18).step(dt);
    const think = this.spring('think', on('thinking'), 14).step(dt), work = this.spring('work', on('working'), 14).step(dt);
    const stress = this.spring('stress', voice.level, 90, 0.8).step(dt);
    const nodp = is('nod') * Math.sin(act?.p * Math.PI * 4 || 0) * env * 0.2 + (hear > 0.5 ? Math.max(0, Math.sin(t * 0.9) - 0.93) * 1.6 : 0);
    const shake = is('shake') * Math.sin((act?.p || 0) * Math.PI * 5) * env * 0.3;
    const cheer = is('celebrate') * env;

    // Torso.
    const B = body.bone;
    B.Hips.t.set(wave(t, 0.31, 0.53, 0.83) * 0.008, 0, 0);
    rot(B.Spine.q, 0.02 + hear * 0.035 - cheer * 0.04, wave(t, 0.27, 0.41, 0.6) * 0.03 + hx * 0.05, wave(t, 0.23, 0.37, 0.71) * 0.014);
    rot(B.Spine1.q, 0.012 * breath + hear * 0.03, hx * 0.05, 0);
    rot(B.Spine2.q, -0.018 * breath + stress * talk * 0.03, hx * 0.06 + wave(t, 0.7, 1.1, 1.9) * 0.03 * talk, hear * 0.02);
    for (const [n, s] of [['LeftShoulder', 1], ['RightShoulder', -1]]) rot(B[n].q, 0, 0, s * (0.012 * breath - 0.03 + cheer * 0.12));

    // Head and neck share the turn; the eyes lead it.
    const yaw = hx * 0.44 + shake + wave(t, 0.43, 0.77, 1.31) * (0.03 + talk * 0.05);
    const pitch = -hy * 0.24 + nodp + wave(t, 0.37, 0.69, 1.17) * 0.02 - stress * talk * 0.075 + hear * 0.03 - think * 0.03;
    const roll = wave(t, 0.29, 0.47, 0.9) * (0.018 + talk * 0.03) + hear * 0.07 - think * 0.07;
    rot(B.Neck.q, pitch * 0.4, yaw * 0.4, roll * 0.4);
    rot(B.Head.q, pitch * 0.6, yaw * 0.6, roll * 0.6);

    // Face.
    const mood = this.mood.step(dt);
    const happy = clamp(mood, 0, 1) * 0.42 + cheer * 0.55 + is('wave') * env * 0.4 + talk * 0.07;
    const sad = clamp(-mood, 0, 1) * 0.35;
    const brow = this.spring('brow', on('listening') * 0.32 + cheer * 0.5 + (talk > 0.5 && voice.level > 0.72 ? 0.42 : 0), 70, 0.9).step(dt);
    const K = (n, w) => body.key(n, w);
    for (const s of ['Left', 'Right']) {
      const m = s === 'Left' ? 1 : -1;
      const inn = (g.x - hx * 0.55) * -m, up = g.y - hy * 0.3;
      K(`eyeLookIn${s}`, clamp(inn, 0, 1) * 0.8); K(`eyeLookOut${s}`, clamp(-inn, 0, 1) * 0.8);
      K(`eyeLookUp${s}`, clamp(up, 0, 1) * 0.8); K(`eyeLookDown${s}`, clamp(-up, 0, 1) * 0.8);
      K(`eyeBlink${s}`, clamp(lid + clamp(-up, 0, 1) * 0.2, 0, 1) * 0.97);
      K(`eyeSquint${s}`, happy * 0.5 + think * 0.16); K(`eyeWide${s}`, (0.12 + brow * 0.3) * (1 - lid));
      K(`cheekSquint${s}`, happy * 0.6);
      K(`browOuterUp${s}`, 0.04 + brow * 0.55 + (m > 0 ? think * 0.42 : 0)); K(`browDown${s}`, think * (m > 0 ? 0.08 : 0.4) + work * 0.16);
      K(`mouthFrown${s}`, sad); K(`mouthDimple${s}`, happy * 0.25);
    }
    K('browInnerUp', 0.5 + brow * 0.5 + sad * 0.6);
    for (const k of MOUTH_KEYS) {
      let w = 0;
      for (const v of ['aa', 'ee', 'oo', 'ss', 'pp']) w += (MOUTH[v][k] || 0) * voice[v];
      if (k === 'mouthSmileLeft' || k === 'mouthSmileRight') w += happy;
      if (k === 'mouthPressLeft' || k === 'mouthPressRight') w += think * 0.22;
      if (k === 'jawOpen') w += cheer * 0.16;
      K(k, clamp(w, 0, 1));
    }

    this.#arms(dt, { talk, think, work, hear, stress, env, act, is });
    body.update();
  }

  #arms(dt, { talk, think, work, env, act, is }) {
    const { t, hands, voice, beat } = this;
    // Talking hands: a new pose lands on a stressed syllable, then rests.
    if (this.state === 'speaking' && (beat.next -= dt) <= 0 && (voice.level > 0.5 || beat.next < -0.8)) {
      beat.side = Math.random() < 0.34 ? 'both' : beat.side === 'R' ? 'L' : 'R';
      beat.shape = Math.floor(Math.random() * 4);
      beat.dx = rand(-0.04, 0.06); beat.dy = rand(-0.05, 0.07);
      beat.next = rand(0.8, 2.1);
    }
    for (const side of ['L', 'R']) {
      const h = hands[side], s = h.sign;
      let x = 0.285 * s, y = 0.975 + Math.sin(t * 1.35) * 0.004, z = 0.08, rx = 0, ry = 0, rz = 0, curl = 0.42;
      if (talk > 0.4) {
        const mine = beat.side === 'both' || beat.side === side;
        const lift = mine ? 1 : 0.35;
        x = (0.23 + (beat.dx || 0)) * s; y = 1.13 + 0.15 * lift + (beat.dy || 0) * lift; z = 0.3 + 0.05 * lift;
        const open = [[-0.5, -0.5, 0.3], [-0.9, -0.2, 0.1], [-0.3, -0.9, 0.5], [-0.7, 0.1, 0.0]][beat.shape];
        rx = open[0] * lift; ry = open[1] * s; rz = open[2] * s; curl = mine ? [0.12, 0.2, 0.5, 0.28][beat.shape] : 0.45;
        y += voice.level * 0.022 * lift;
      }
      if (think > 0.4 && side === 'R') { x = -0.075; y = 1.525; z = 0.215; rx = -0.35; ry = 0.35; rz = 0.35; curl = 1.05; }
      if (think > 0.4 && side === 'L') { x = 0.02; y = 1.2; z = 0.27; rx = 0; ry = -0.6; rz = -0.4; curl = 0.6; }
      if (work > 0.4) { const p = Math.sin(t * 5.3 + s) * 0.012 + Math.sin(t * 8.1 + s * 2) * 0.007; x = 0.15 * s; y = 1.25 + p; z = 0.33; rx = 0.15; ry = -0.25 * s; rz = 0; curl = 0.4 + Math.sin(t * 9 + s) * 0.12; }
      if (act) {
        if (is('wave') && side === 'R') { x = -0.36 + Math.sin(act.p * Math.PI * 7) * 0.055 * env; y = 1.55; z = 0.2; rx = -1.35; rz = Math.sin(act.p * Math.PI * 7) * -0.3; curl = 0.05; }
        if (is('celebrate')) { x = 0.36 * s; y = 1.24 + Math.sin(act.p * Math.PI) * 0.03; z = 0.3; rx = -0.5; ry = -0.5 * s; rz = 0.3 * s; curl = 0.1; } // here it is: open palms
        if (is('point') && side === 'R') { x = -0.4; y = 1.42; z = 0.32; rx = -0.2; curl = 0.7; }
      }
      h.x.to = x; h.y.to = y; h.z.to = z; h.curl.to = curl;
      const r = [rx, ry, rz].map((v, i) => { h.r[i].to = v; return h.r[i].step(dt); });
      const q = rot(new THREE.Quaternion(), r[0], r[1], r[2]);
      this.body.reach(side, V(h.x.step(dt), h.y.step(dt), h.z.step(dt)), think > 0.4 && side === 'R' ? V(0.12 * s, -1, 0.5) : V(0.42 * s, -1, -0.55), q);
      this.#fingers(side === 'L' ? 'Left' : 'Right', h.curl.step(dt), s);
    }
  }

  #fingers(side, curl, s) {
    const f = this.body.chains[side === 'Left' ? 'L' : 'R'];
    // Fingers fold around the axis across the palm.
    const axis = (this.axis ??= {})[side] ??= new THREE.Vector3().crossVectors(f.df, new THREE.Vector3(0, 0, 1)).normalize().multiplyScalar(1);
    ['Index', 'Middle', 'Ring', 'Pinky'].forEach((n, i) => {
      for (let j = 1; j <= 3; j++) this.body.bone[`${side}Hand${n}${j}`].q.setFromAxisAngle(axis, curl * (0.75 + i * 0.1 + j * 0.1));
    });
    for (let j = 2; j <= 3; j++) this.body.bone[`${side}HandThumb${j}`].q.setFromAxisAngle(axis, curl * 0.35);
    void s;
  }
}
