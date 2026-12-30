import * as THREE from 'three';
import { loadBody } from './body.js';
import { Figure } from './figure.js';
import { Motion } from './motion.js';
import { Constellation } from './constellation.js';

const { clamp, lerp } = THREE.MathUtils;
const FOV = 24;
// height: metres of world visible top to bottom. y: what the frame centres on.
const SHOT = {
  hero: { height: 1.2, y: 1.415, minW: 0.8 },
  dock: { height: 1.3, y: 1.56, minW: 0.86 },
  stage: { height: 0.98, y: 1.52, minW: 0.8 },
  face: { height: 0.4, y: 1.71, minW: 0.32 },
};
const CSS = `
.avatar-canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
.avatar-experts{position:absolute;inset:0;pointer-events:none;overflow:hidden;transition:opacity .4s}
.expert{position:absolute;left:0;top:0;padding:4px 10px 10px;min-width:44px;border:0;background:none;color:#afafaf;font:500 clamp(12px,1.05vmin + 3px,30px)/1.35 ui-sans-serif,-apple-system,"Segoe UI",sans-serif;text-align:center;pointer-events:auto;cursor:pointer;opacity:.62;transition:opacity .3s,color .3s;white-space:nowrap}
.expert b{display:block;font-weight:500}.expert span{display:block;max-width:15em;overflow:hidden;text-overflow:ellipsis;font-weight:400;font-size:.88em;color:#afafaf}
.expert:hover,.expert:focus-visible,.expert.on{opacity:1}.expert.on b{color:#ffb066}
.expert:focus-visible{outline:2px solid #ffb066;outline-offset:2px;border-radius:8px}
.avatar-stage .expert{font-size:clamp(17px,2.1vmin,72px);opacity:.75}.avatar-stage .expert.on{opacity:1}
.avatar-stage.avatar-narrow .expert{font-size:clamp(12px,1.45vmin,46px)}
.avatar-narrow .expert span{display:none}
.avatar-small .avatar-experts{opacity:0;visibility:hidden}`;

export class Avatar {
  constructor(container) {
    this.container = container;
    this.onAgentClick = () => {};
    this.layout = 'hero';
    this.state = 'idle';
    this.t = 0;
    this.pulse = -1;
    this.calm = matchMedia('(prefers-reduced-motion: reduce)');
    if (!document.getElementById('avatar-css')) {
      const s = document.createElement('style'); s.id = 'avatar-css'; s.textContent = CSS; document.head.append(s);
    }
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'avatar-canvas';
    this.canvas.setAttribute('role', 'img');
    this.canvas.setAttribute('aria-label', 'Dakota');
    const labels = document.createElement('div');
    labels.className = 'avatar-experts';
    container.append(this.canvas, labels);
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // shaders already write display values
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 12);
    this.shot = { ...SHOT.hero };
    this.heart = new THREE.Vector3(0, 1.4, 0.12);
    this.sky = new Constellation(labels, (id) => this.onAgentClick(id));
    this.scene.add(this.sky.group);
    this.pointer = { x: 0, y: 0 };
    this.ratio = 1;
    this.slow = 0;
    this.ro = new ResizeObserver(() => this.#size());
    this.ro.observe(container);
    this.#size();
    this.onVisible = () => { this.last = performance.now(); };
    document.addEventListener('visibilitychange', this.onVisible);
    this.ready = loadBody(new URL('../../models/dakota.bin', import.meta.url)).then((body) => {
      this.body = body;
      this.figure = new Figure(body);
      this.motion = new Motion(body);
      this.motion.set(this.state);
      if (this.analyser) this.motion.analyser = this.analyser;
      this.scene.add(this.figure.group);
      this.last = performance.now();
      this.snap = true;
      this.renderer.setAnimationLoop((now) => this.#frame(now));
    });
  }

  setLayout(name) {
    if (!SHOT[name]) return;
    this.layout = name;
    this.container.classList.toggle('avatar-stage', name === 'stage');
    for (const n of Object.values(this.sky.nodes)) n.wide = undefined;
  }
  setState(state) { this.state = state; this.motion?.set(state); }
  setAudio(node) { this.analyser = node; if (this.motion) this.motion.analyser = node; }
  /** Screen directions: x right, y down, each -1..1. */
  lookAt(x, y) { this.pointer = { x, y }; this.motion?.look(x, -y); }
  setMood(v) { if (this.motion) this.motion.mood.to = clamp(0.45 + v * 0.7, -1, 1); }
  gesture(name) { this.motion?.gesture(name); }
  planAgents(tasks) { this.#stagger(tasks.map((k) => () => this.sky.link('dakota', k.agent, 'brief'))); this.gesture('nod'); }
  agentStart(id, title) { this.sky.start(id, title); this.#attend(id); }
  agentStep(id, text) { this.sky.step(id, text); this.#attend(id); }
  agentDone(id, ok) { this.sky.done(id, ok); if (ok) { this.sky.link(id, 'dakota', 'result'); setTimeout(() => { this.pulse = 0; }, 1100); } }
  link(from, to, kind) { this.sky.link(from, to, kind); }
  clearAgents() { this.sky.clear(); }

  #stagger(list) { list.forEach((f, i) => setTimeout(f, i * 160)); }
  #attend(id) { const n = this.sky.nodes[id]; if (n && this.motion) this.motion.attend = { x: n.screen.x * 1.1, y: n.screen.y - 0.2 }; }

  #size() {
    const w = Math.max(1, this.container.clientWidth), h = Math.max(1, this.container.clientHeight);
    this.size = { w, h };
    this.small = Math.min(w, h) < 170;
    this.container.classList.toggle('avatar-small', this.small);
    this.container.classList.toggle('avatar-narrow', w < h * 1.05);
    for (const n of Object.values(this.sky.nodes)) n.wide = undefined;
    this.dirty = true;
  }

  #frame(now) {
    if (document.hidden) return;
    const raw = (now - this.last) / 1000;
    this.last = now;
    const dt = Math.min(raw, 0.05);
    this.t += dt;
    // Stay smooth: trade resolution, never motion.
    this.slow = lerp(this.slow, raw > 0.024 ? 1 : 0, 0.02);
    if (this.slow > 0.7 && this.ratio > 0.55) { this.ratio *= 0.85; this.slow = 0.2; this.dirty = true; }

    const { w, h } = this.size, aspect = w / h;
    const to = SHOT[this.small ? 'face' : aspect < 1.1 && this.layout === 'stage' ? 'dock' : this.layout];
    const k = this.snap ? 1 : 1 - Math.exp(-dt * 5);
    for (const key in to) this.shot[key] = lerp(this.shot[key], to[key], k);
    const height = Math.max(this.shot.height, this.shot.minW / aspect);
    const y = this.shot.y - (height - this.shot.height) * 0.12;
    const dist = height / 2 / Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const drift = this.calm.matches ? 0 : 1;
    this.camera.position.set((Math.sin(this.t * 0.17) * 0.05 + this.pointer.x * 0.03) * drift * dist * 0.5, y + 0.02 + Math.sin(this.t * 0.13) * 0.012 * drift, dist);
    this.camera.lookAt(0, y, 0);
    if (this.dirty) {
      this.dirty = false;
      this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2) * this.ratio);
      this.renderer.setSize(w, h, false);
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
    }
    const px = this.renderer.domElement.height;
    const projection = px / (2 * Math.tan(THREE.MathUtils.degToRad(FOV / 2)));

    this.motion.step(dt);
    const u = this.figure.uniforms;
    u.uTime.value = this.t;
    u.uForm.value = Math.min(1.6, u.uForm.value + dt / (this.calm.matches ? 0.4 : 2.3));
    u.uFloor.value = this.small ? y - height / 2 - 0.1 : Math.max(1.0, y - height / 2 + height * 0.13);
    u.uVoice.value = this.motion.voice.level;
    const active = this.state === 'speaking' || this.state === 'listening' || this.state === 'working' ? 1 : 0;
    u.uWarm.value = lerp(u.uWarm.value, active, 1 - Math.exp(-dt * 3));
    if (this.pulse >= 0) { this.pulse += dt * 0.95; if (this.pulse > 1.2) this.pulse = -1; }
    u.uPulse.value = this.pulse;
    this.body.where('Spine2', this.heart); this.heart.y -= 0.02; this.heart.z += 0.14;
    u.uHeart.value.copy(this.heart);
    this.figure.resolve(projection / dist, projection);

    this.sky.group.visible = !this.small;
    if (!this.small) {
      this.sky.shared.uPx.value = projection;
      this.sky.shared.uDot.value = clamp(1500 / (projection / dist), 0.8, 2);
      this.sky.shared.uShow.value = clamp((u.uForm.value - 0.8) * 2, 0, 1);
      this.sky.arrange(height * aspect / 2, height / 2, y, 1.87);
      this.sky.update(dt, this.t, this.heart, this.camera, this.size, this.snap);
    }
    this.snap = false;
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.renderer.setAnimationLoop(null);
    this.ro.disconnect();
    document.removeEventListener('visibilitychange', this.onVisible);
    this.figure?.dispose(); this.sky.dispose(); this.renderer.dispose();
    this.container.replaceChildren();
  }
}
