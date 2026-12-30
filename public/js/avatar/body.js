// Dakota's body: loads the point model, poses its skeleton and face, and
// writes the deformed surface into two float textures the shaders read.
import * as THREE from 'three';

const TEX_W = 256;
const Q = () => new THREE.Quaternion();
const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

export async function loadBody(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load the avatar model (${res.status})`);
  const buf = await res.arrayBuffer();
  const head = new DataView(buf);
  const metaLen = head.getUint32(4, true);
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, metaLen)));
  const at = 8 + metaLen;
  const types = { float32: Float32Array, int8: Int8Array, uint8: Uint8Array, uint16: Uint16Array, int16: Int16Array };
  const view = (name) => {
    const [off, bytes, type] = meta.views[name];
    const T = types[type];
    return new T(buf, at + off, bytes / T.BYTES_PER_ELEMENT);
  };
  return new Body(meta, view);
}

class Body {
  constructor(meta, view) {
    this.meta = meta;
    this.view = view;
    this.count = meta.verts;
    this.rest = view('position');
    this.restN = view('normal');
    this.boneIx = view('bone');
    this.boneW = view('weight');
    this.keyIndex = view('keyIndex');
    this.keyDelta = view('keyDelta');
    this.keys = new Map(meta.keys.map(([name, off, n]) => [name, { off, n, w: 0 }]));

    // Bones rest with world-aligned axes, so every rotation reads as plain x/y/z.
    this.bones = meta.bones.map((b) => ({ name: b.n, parent: b.p, head: V3(...b.h), q: Q(), t: V3(), wq: Q(), wp: V3(), m: new Float32Array(12) }));
    this.bone = Object.fromEntries(this.bones.map((b) => [b.name, b]));

    const rows = Math.ceil(this.count / TEX_W);
    this.texSize = [TEX_W, rows];
    this.pos = new Float32Array(TEX_W * rows * 4);
    this.nor = new Float32Array(TEX_W * rows * 4);
    this.morphed = new Float32Array(this.rest);
    const tex = (data) => {
      const t = new THREE.DataTexture(data, TEX_W, rows, THREE.RGBAFormat, THREE.FloatType);
      t.needsUpdate = true;
      return t;
    };
    this.posTex = tex(this.pos);
    this.norTex = tex(this.nor);
    this.chains = { L: this.#arm('Left'), R: this.#arm('Right') };
  }

  #arm(side) {
    const [u, f, h] = [this.bone[`${side}Arm`], this.bone[`${side}ForeArm`], this.bone[`${side}Hand`]];
    const du = f.head.clone().sub(u.head);
    const df = h.head.clone().sub(f.head);
    return { u, f, h, a: du.length(), b: df.length(), du: du.normalize(), df: df.normalize(), sign: side === 'Left' ? 1 : -1 };
  }

  key(name, w) {
    const k = this.keys.get(name);
    if (k) k.w = w;
  }

  /** Two-bone reach. target and pole are in body space; hand is an extra rotation. */
  reach(side, target, pole, hand) {
    const c = this.chains[side];
    const parent = this.bones[c.u.parent];
    this.#world(parent);
    const S = c.u.head.clone().sub(parent.head).applyQuaternion(parent.wq).add(parent.wp);
    const to = target.clone().sub(S);
    const d = THREE.MathUtils.clamp(to.length(), 0.08, (c.a + c.b) * 0.995);
    to.normalize();
    const bend = pole.clone().addScaledVector(to, -pole.dot(to)).normalize();
    const cosA = THREE.MathUtils.clamp((c.a * c.a + d * d - c.b * c.b) / (2 * c.a * d), -1, 1);
    const elbow = S.clone().addScaledVector(to, c.a * cosA).addScaledVector(bend, c.a * Math.sqrt(1 - cosA * cosA));
    const wrist = S.clone().addScaledVector(to, d);
    const uw = Q().setFromUnitVectors(c.du, elbow.clone().sub(S).normalize());
    const fw = Q().setFromUnitVectors(c.df, wrist.sub(elbow).normalize());
    c.u.q.copy(parent.wq).invert().multiply(uw);
    c.f.q.copy(uw).invert().multiply(fw);
    c.h.q.copy(hand);
  }

  #world(b) {
    if (b.parent < 0) {
      b.wq.copy(b.q);
      b.wp.copy(b.head).add(b.t);
      return;
    }
    const p = this.bones[b.parent];
    this.#world(p);
    b.wq.copy(p.wq).multiply(b.q);
    b.wp.copy(b.head).sub(p.head).add(b.t).applyQuaternion(p.wq).add(p.wp);
  }

  /** Where a bone head currently is, in body space. */
  where(name, out = V3()) {
    return out.copy(this.bone[name].wp);
  }

  update() {
    // Skeleton (parents always precede children in the file).
    for (const b of this.bones) {
      if (b.parent < 0) { b.wq.copy(b.q); b.wp.copy(b.head).add(b.t); } else {
        const p = this.bones[b.parent];
        b.wq.copy(p.wq).multiply(b.q);
        b.wp.copy(b.head).sub(p.head).add(b.t).applyQuaternion(p.wq).add(p.wp);
      }
      const { x, y, z, w } = b.wq, m = b.m, h = b.head;
      m[0] = 1 - 2 * (y * y + z * z); m[1] = 2 * (x * y - z * w); m[2] = 2 * (x * z + y * w);
      m[4] = 2 * (x * y + z * w); m[5] = 1 - 2 * (x * x + z * z); m[6] = 2 * (y * z - x * w);
      m[8] = 2 * (x * z - y * w); m[9] = 2 * (y * z + x * w); m[10] = 1 - 2 * (x * x + y * y);
      m[3] = b.wp.x - (m[0] * h.x + m[1] * h.y + m[2] * h.z);
      m[7] = b.wp.y - (m[4] * h.x + m[5] * h.y + m[6] * h.z);
      m[11] = b.wp.z - (m[8] * h.x + m[9] * h.y + m[10] * h.z);
    }
    // Face: only the vertices each shape touches.
    const v = this.morphed;
    v.set(this.rest);
    const scale = this.meta.keyScale / 32767;
    for (const k of this.keys.values()) {
      if (Math.abs(k.w) < 0.002) continue;
      const s = k.w * scale, ix = this.keyIndex, d = this.keyDelta;
      for (let i = k.off, e = k.off + k.n; i < e; i++) {
        const j = ix[i] * 3, l = i * 3;
        v[j] += d[l] * s; v[j + 1] += d[l + 1] * s; v[j + 2] += d[l + 2] * s;
      }
    }
    // Skinning.
    const { restN: n, boneIx: bi, boneW: bw, pos, nor, bones } = this;
    for (let i = 0, c = this.count; i < c; i++) {
      const a = i * 4, r = i * 3;
      let m0 = 0, m1 = 0, m2 = 0, m3 = 0, m4 = 0, m5 = 0, m6 = 0, m7 = 0, m8 = 0, m9 = 0, m10 = 0, m11 = 0;
      for (let j = 0; j < 4; j++) {
        const w = bw[a + j];
        if (!w) break;
        const s = w / 255, m = bones[bi[a + j]].m;
        m0 += m[0] * s; m1 += m[1] * s; m2 += m[2] * s; m3 += m[3] * s;
        m4 += m[4] * s; m5 += m[5] * s; m6 += m[6] * s; m7 += m[7] * s;
        m8 += m[8] * s; m9 += m[9] * s; m10 += m[10] * s; m11 += m[11] * s;
      }
      const x = v[r], y = v[r + 1], z = v[r + 2], nx = n[r], ny = n[r + 1], nz = n[r + 2];
      pos[a] = m0 * x + m1 * y + m2 * z + m3;
      pos[a + 1] = m4 * x + m5 * y + m6 * z + m7;
      pos[a + 2] = m8 * x + m9 * y + m10 * z + m11;
      nor[a] = m0 * nx + m1 * ny + m2 * nz;
      nor[a + 1] = m4 * nx + m5 * ny + m6 * nz;
      nor[a + 2] = m8 * nx + m9 * ny + m10 * nz;
    }
    this.posTex.needsUpdate = true;
    this.norTex.needsUpdate = true;
  }
}
