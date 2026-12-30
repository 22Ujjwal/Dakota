// The experts: each is its own small shape made of points, and work between
// them is light travelling along a thread.
import * as THREE from 'three';

export const EXPERTS = [
  { id: 'scout', name: 'Scout' }, { id: 'eye', name: 'Eye' }, { id: 'analyst', name: 'Analyst' }, { id: 'scribe', name: 'Scribe' },
  { id: 'critic', name: 'Critic' }, { id: 'artist', name: 'Artist' }, { id: 'forge', name: 'Forge' }, { id: 'pilot', name: 'Pilot' },
];
const PER = 900, SLOTS = 14, FLOW = 260, R = 0.082;
const TAU = Math.PI * 2;
const rnd = Math.random;
const clampScale = (halfW) => Math.min(0.62, Math.max(0.42, halfW * 1.25));

const SHAPES = {
  scout() { // a globe with a scanning orbit
    if (rnd() < 0.35) { const a = rnd() * TAU; return [Math.cos(a) * 1.15, Math.sin(a) * 0.32, Math.sin(a) * 1.1]; }
    const la = Math.round((rnd() - 0.5) * 8) / 8 * Math.PI, lo = rnd() * TAU; const k = 0.72; return [Math.cos(la) * Math.cos(lo) * k, Math.sin(la) * k, Math.cos(la) * Math.sin(lo) * k];
  },
  eye() { // an iris
    const t = rnd(), a = rnd() * TAU; if (t < 0.45) { const s = Math.floor(rnd() * 36) / 36 * TAU, r = 0.34 + rnd() * 0.36; return [Math.cos(s) * r, Math.sin(s) * r, 0]; }
    if (t < 0.65) return [Math.cos(a) * 0.32, Math.sin(a) * 0.32, 0.02]; const x = rnd() * 2 - 1; return [x * 1.15, (1 - x * x) * 0.78 * (rnd() < 0.5 ? 1 : -1), 0];
  },
  analyst() { // rising bars
    const i = Math.floor(rnd() * 5), h = [0.5, 0.85, 0.65, 1.2, 1.6][i], w = 0.13; const f = Math.floor(rnd() * 4), u = rnd() * 2 - 1;
    return [(i - 2) * 0.4 + (f < 2 ? u : f === 2 ? 1 : -1) * w, rnd() * h - 0.8, (f < 2 ? (f ? 1 : -1) : u) * w];
  },
  scribe() { // lines of text
    const i = Math.floor(rnd() * 6), len = [1, 0.92, 1, 0.78, 0.96, 0.5][i]; return [-0.8 + rnd() * 1.6 * len, 0.75 - i * 0.3, Math.sin(i) * 0.05];
  },
  critic() { // a cut diamond
    const v = [[0, 1.05, 0], [0, -1.05, 0], [0.72, 0, 0], [-0.72, 0, 0], [0, 0, 0.72], [0, 0, -0.72]];
    const e = [[0, 2], [0, 3], [0, 4], [0, 5], [1, 2], [1, 3], [1, 4], [1, 5], [2, 4], [4, 3], [3, 5], [5, 2]][Math.floor(rnd() * 12)], t = rnd();
    return [0, 1, 2].map((k) => v[e[0]][k] * (1 - t) + v[e[1]][k] * t);
  },
  artist() { // one unbroken brush loop
    const t = rnd() * TAU; const r = 0.62 + 0.3 * Math.cos(3 * t); const j = (rnd() - 0.5) * 0.09; return [(r + j) * Math.cos(2 * t), (r + j) * Math.sin(2 * t), 0.35 * Math.sin(3 * t)];
  },
  forge() { // a cube frame with a core
    if (rnd() < 0.2) return [0, 1, 2].map(() => (rnd() - 0.5) * 0.44);
    const a = Math.floor(rnd() * 3), p = [0, 0, 0]; p[a] = rnd() * 1.36 - 0.68; p[(a + 1) % 3] = rnd() < 0.5 ? 0.68 : -0.68; p[(a + 2) % 3] = rnd() < 0.5 ? 0.68 : -0.68; return p;
  },
  pilot() { // a cursor
    const v = [[-0.6, 0.95], [-0.6, -0.7], [-0.2, -0.32], [0.08, -0.95], [0.36, -0.82], [0.08, -0.22], [0.62, -0.2]];
    const i = Math.floor(rnd() * 7), a = v[i], b = v[(i + 1) % 7], t = rnd(); return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, (rnd() - 0.5) * 0.16];
  },
};

export class Constellation {
  constructor(labelHost, onClick) {
    this.nodes = Object.fromEntries(EXPERTS.map((e, i) => [e.id, { ...e, i, heat: 0, to: 0, pos: new THREE.Vector3(), aim: new THREE.Vector3(), screen: { x: 0, y: 0 }, text: '', ok: true, hot: 0 }]));
    this.slots = Array.from({ length: SLOTS }, () => ({ a: null, b: null, age: 9, life: 1, warm: 1 }));
    this.group = new THREE.Group();
    this.shared = { uTime: { value: 0 }, uPx: { value: 1000 }, uShow: { value: 0 }, uDot: { value: 1 }, uScale: { value: 1 } };
    this.#buildNodes();
    this.#buildThreads();
    this.labels = labelHost;
    for (const n of Object.values(this.nodes)) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'expert';
      el.innerHTML = '<b></b><span></span>';
      el.firstChild.textContent = n.name;
      el.setAttribute('aria-label', `${n.name}, idle`);
      el.addEventListener('click', () => onClick(n.id));
      labelHost.append(el);
      n.el = el;
    }
  }

  #buildNodes() {
    const n = EXPERTS.length * PER, p = new Float32Array(n * 3), id = new Float32Array(n), s = new Float32Array(n);
    EXPERTS.forEach((e, i) => { for (let j = 0; j < PER; j++) { const k = i * PER + j; p.set(SHAPES[e.id](), k * 3); id[k] = i; s[k] = rnd(); } });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setAttribute('aId', new THREE.BufferAttribute(id, 1)); g.setAttribute('aSeed', new THREE.BufferAttribute(s, 1));
    this.uNode = { ...this.shared, uAt: { value: EXPERTS.map(() => new THREE.Vector3()) }, uHeat: { value: new Float32Array(EXPERTS.length) }, uFlash: { value: new Float32Array(EXPERTS.length) } };
    const m = new THREE.ShaderMaterial({
      uniforms: this.uNode, transparent: true, depthWrite: false,
      vertexShader: `uniform float uTime,uPx,uShow,uDot,uScale; uniform vec3 uAt[${EXPERTS.length}]; uniform float uHeat[${EXPERTS.length}],uFlash[${EXPERTS.length}];
attribute float aId,aSeed; varying vec4 vC; varying float vS;
void main(){ int i=int(aId+.5); float h=uHeat[i], f=uFlash[i]; vec3 p=position;
  float w=uTime*(.25+h*.9)+aId; bool flat_=(i==3||i==1||i==7||i==2); float a=flat_? sin(w)*.45 : w; float c=cos(a),s=sin(a); p.xz=mat2(c,-s,s,c)*p.xz;
  float wob=sin(uTime*(2.+aSeed*4.)+aSeed*50.); p+=normalize(position+.001)*(wob*.02*(1.+h*2.)+f*aSeed*1.4);
  float k=${R}*uScale*(.62+.5*h+.12*f)*uShow; vec4 mv=viewMatrix*vec4(uAt[i]+p*k,1.); gl_Position=projectionMatrix*mv;
  float px=uPx/-mv.z; gl_PointSize=max(1.,.0019*uDot*mix(.75,1.35,aSeed)*(1.+h*.55+f)*px); vS=gl_PointSize;
  vec3 cool=vec3(.80,.83,.88), amber=vec3(1.,.69,.40); float depth=.65+.35*smoothstep(-1.,1.,p.z);
  vC=vec4(mix(cool,mix(amber,vec3(1.,.93,.82),aSeed*aSeed*.8),clamp(h+f,0.,1.))*depth,(.5+.46*h+f)*uShow*(.65+.35*wob*h+.35*(1.-h))); }`,
      fragmentShader: `varying vec4 vC; varying float vS; void main(){ float d=length(gl_PointCoord-.5)*2.; float a=vS<2.2?1.:1.-smoothstep(1.-2.4/vS,1.,d); if(a<.02) discard; gl_FragColor=vec4(vC.rgb,vC.a*a); }`,
    });
    const o = new THREE.Points(g, m); o.frustumCulled = false; o.renderOrder = 3; this.group.add(o); this.nodePoints = o;
  }

  #buildThreads() {
    const idle = EXPERTS.length, total = (SLOTS + idle) * FLOW, id = new Float32Array(total), t = new Float32Array(total), s = new Float32Array(total * 3);
    for (let i = 0; i < total; i++) { id[i] = Math.floor(i / FLOW); t[i] = (i % FLOW) / FLOW; s[i * 3] = rnd() * 2 - 1; s[i * 3 + 1] = rnd() * 2 - 1; s[i * 3 + 2] = rnd(); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(s, 3)); g.setAttribute('aId', new THREE.BufferAttribute(id, 1)); g.setAttribute('aT', new THREE.BufferAttribute(t, 1));
    const n = SLOTS + idle, vec = () => Array.from({ length: n }, () => new THREE.Vector3());
    this.uThread = { ...this.shared, uA: { value: vec() }, uB: { value: vec() }, uC: { value: vec() }, uE: { value: Array.from({ length: n }, () => new THREE.Vector4()) } };
    const m = new THREE.ShaderMaterial({
      uniforms: this.uThread, transparent: true, depthWrite: false,
      // uE: x = packet head 0..1 (or -1 for a resting thread), y = strength, z = warmth
      vertexShader: `uniform float uTime,uPx,uShow,uDot; uniform vec3 uA[${n}],uB[${n}],uC[${n}]; uniform vec4 uE[${n}]; attribute float aId,aT; varying vec4 vC; varying float vS;
void main(){ int i=int(aId+.5); vec4 e=uE[i]; float t=aT, a, sz=1.;
  if(e.x<0.){ t=fract(aT+uTime*.012); a=.17*e.y*smoothstep(0.,.18,t)*smoothstep(1.,.86,t); sz=.7; }
  else { float lag=aT*.42; t=clamp(e.x*1.42-lag,0.,1.); float live=step(.0001,t)*step(t,.9999); a=live*(1.-aT*.85)*e.y; sz=1.9-aT*1.2; }
  float u=1.-t; vec3 p=uA[i]*u*u+uC[i]*2.*u*t+uB[i]*t*t; float spread=(e.x<0.? .0012 : .004+.016*aT)*sin(t*3.1416);
  p+=vec3(position.xy,position.x*position.y)*spread; vec4 mv=viewMatrix*vec4(p,1.); gl_Position=projectionMatrix*mv; float px=uPx/-mv.z;
  gl_PointSize=max(1.,.0018*uDot*sz*px); vS=gl_PointSize; vC=vec4(mix(vec3(.86,.89,.94),mix(vec3(1.,.66,.36),vec3(1.,.95,.86),(1.-aT)*(1.-aT)),e.z),a*uShow); if(a<.004) gl_Position=vec4(2.,2.,2.,1.); }`,
      fragmentShader: `varying vec4 vC; varying float vS; void main(){ float d=length(gl_PointCoord-.5)*2.; float a=vS<2.2?1.:1.-smoothstep(1.-2.4/vS,1.,d); if(a<.02) discard; gl_FragColor=vec4(vC.rgb,vC.a*a); }`,
    });
    const o = new THREE.Points(g, m); o.frustumCulled = false; o.renderOrder = 1; this.group.add(o); this.threads = o;
  }

  start(id, text) { const n = this.nodes[id]; if (!n) return; n.to = 1; n.text = text || ''; n.ok = true; this.#label(n); }
  step(id, text) { const n = this.nodes[id]; if (!n) return; n.to = 1; n.text = text || n.text; this.#label(n); }
  done(id, ok = true) { const n = this.nodes[id]; if (!n) return; n.to = 0; n.ok = ok; n.hot = ok ? 1 : 0; n.text = ''; this.#label(n); }
  clear() { for (const n of Object.values(this.nodes)) { n.to = 0; n.text = ''; this.#label(n); } }
  #label(n) { n.wide = undefined; n.el.lastChild.textContent = n.text; n.el.classList.toggle('on', n.to > 0); n.el.setAttribute('aria-label', n.to > 0 ? `${n.name}: ${n.text}` : `${n.name}, idle`); }

  link(from, to, kind) {
    const s = this.slots.reduce((a, b) => (b.age / b.life > a.age / a.life ? b : a));
    Object.assign(s, { a: from, b: to, age: 0, life: kind === 'critique' ? 1.0 : 1.25, warm: kind === 'critique' ? 0.15 : 1, repeat: 0 });
  }

  /** Place the experts on an arc that always fits the frame. */
  arrange(halfW, halfH, centerY, headY) {
    const narrow = halfW < 0.62;
    this.shared.uScale.value = narrow ? clampScale(halfW) : 1;
    EXPERTS.forEach((e, i) => {
      const n = this.nodes[e.id];
      if (narrow) {
        const u = i / 7 * 2 - 1; const a = Math.sign(u) * (0.46 + (Math.abs(u) - 1 / 7) * 1.24); // leave room for his head
        n.aim.set(Math.sin(a) * Math.min(halfW * 0.86, 0.52), Math.min(headY + 0.19, centerY + halfH - 0.08) - (1 - Math.cos(a)) * 0.4, -0.12);
      } else {
        const left = i < 4, k = left ? i : 7 - i; const rx = Math.min(halfW * 0.8, 0.98);
        const y = [0.31, 0.12, -0.07, -0.25][k], x = [0.6, 0.84, 0.98, 0.9][k];
        n.aim.set((left ? -1 : 1) * rx * x, centerY + y * halfH * 1.75 + halfH * 0.12, -0.1 - 0.12 * (1 - x));
      }
    });
  }

  update(dt, t, heart, camera, size, snap) {
    this.shared.uTime.value = t;
    const v = new THREE.Vector3();
    for (const n of Object.values(this.nodes)) {
      n.heat += (n.to - n.heat) * (1 - Math.exp(-dt * 5)); n.hot *= Math.exp(-dt * 3.2);
      v.copy(n.aim).add({ x: Math.sin(t * 0.31 + n.i * 1.7) * 0.012, y: Math.sin(t * 0.43 + n.i * 2.3) * 0.014, z: 0 });
      snap ? n.pos.copy(v) : n.pos.lerp(v, 1 - Math.exp(-dt * 4));
      this.uNode.uAt.value[n.i].copy(n.pos); this.uNode.uHeat.value[n.i] = n.heat; this.uNode.uFlash.value[n.i] = n.hot;
      v.copy(n.pos); v.y -= R * this.shared.uScale.value * (0.72 + n.heat * 0.5); v.project(camera);
      n.screen.x = v.x; n.screen.y = v.y;
      const half = (n.wide ??= n.el.offsetWidth / 2);
      n.el.style.transform = `translate(-50%,0) translate(${Math.min(size.w - half, Math.max(half, (v.x + 1) / 2 * size.w)).toFixed(1)}px,${((1 - v.y) / 2 * size.h).toFixed(1)}px)`;
    }
    const bow = (a, b, c) => { c.copy(a).add(b).multiplyScalar(0.5); c.y += a.distanceTo(b) * 0.22; c.z += 0.1; };
    const at = (id) => (id === 'dakota' ? heart : this.nodes[id]?.pos);
    this.slots.forEach((s, i) => {
      s.age += dt; const e = this.uThread.uE.value[i]; const a = s.a && at(s.a), b = s.b && at(s.b);
      if (!a || !b || s.age > s.life) { e.set(0, 0, 0, 0); return; }
      this.uThread.uA.value[i].copy(a); this.uThread.uB.value[i].copy(b); bow(a, b, this.uThread.uC.value[i]);
      const k = s.age / s.life; e.set(k * k * (3 - 2 * k), 1, s.warm, 0);
    });
    for (const n of Object.values(this.nodes)) {
      const i = SLOTS + n.i, e = this.uThread.uE.value[i];
      this.uThread.uA.value[i].copy(heart); this.uThread.uB.value[i].copy(n.pos); bow(heart, n.pos, this.uThread.uC.value[i]);
      e.set(-1, 0.75 + n.heat * 3.6, n.heat, 0);
      // While an expert works, light keeps coming and going.
      if (n.to > 0 && (n.beat = (n.beat ?? 0.7) - dt) <= 0) { n.beat = 1.5 + rnd(); rnd() < 0.5 ? this.link('dakota', n.id, 'brief') : this.link(n.id, 'dakota', 'result'); }
    }
  }

  dispose() { this.group.children.forEach((c) => { c.geometry.dispose(); c.material.dispose(); }); }
}
