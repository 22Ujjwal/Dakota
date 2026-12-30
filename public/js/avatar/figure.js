// Draws the body twice from the same live surface: a dim solid that gives him
// weight and hides his far side, and the points of light that give him form.
import * as THREE from 'three';

const common = /* glsl */ `
precision highp float; precision highp int; precision highp sampler2D;
uniform sampler2D uPos, uNor; uniform float uTime, uForm, uFloor, uVoice, uWarm, uPx;
uniform vec3 uHeart; uniform float uPulse;
ivec2 at(uint i){ return ivec2(int(i) & 255, int(i) >> 8); }
float hash(float n){ return fract(sin(n * 91.3458) * 47453.5453); }
vec3 flow(vec3 p, float t){ return vec3(
  sin(p.y*5.1+t*.7)+cos(p.z*4.3-t*.5), sin(p.z*4.7+t*.6)+cos(p.x*5.3+t*.4), sin(p.x*4.9-t*.5)+cos(p.y*4.1+t*.7)); }
// Studio light: warm key from his right, soft fill, cold edge from behind.
vec3 lit(vec3 c, vec3 n, vec3 v, float kind){
  vec3 key = normalize(vec3(-.62,.55,.72)), back = normalize(vec3(.75,.35,-.75)), back2 = normalize(vec3(-.8,.5,-.6));
  float k = max(dot(n,key),0.), wrap = max((dot(n,key)+.4)/1.4,0.);
  float rim = pow(1.-max(dot(n,v),0.),2.6);
  float skin = kind < .5 ? 1. : 0.;
  vec3 warm = mix(vec3(1.06,.98,.92), vec3(1.25,.9,.62), uWarm*.55);
  vec3 o = c*(warm*(mix(k,wrap,.45+skin*.2)*1.55) + vec3(.13,.15,.19));
  o += c*max(dot(n,normalize(vec3(.8,.1,.5))),0.)*vec3(.16,.2,.28);
  vec3 h = normalize(key+v); float gloss = kind<.5 ? 26. : (kind<1.5 ? 260. : (kind<2.5 ? 34. : 14.));
  float amt = kind<.5 ? .10 : (kind<1.5 ? .7 : (kind<2.5 ? .16 : .035));
  o += warm*pow(max(dot(n,h),0.),gloss)*amt;
  o += (vec3(.62,.74,.95)*max(dot(n,back),0.)*.9 + vec3(.95,.66,.4)*max(dot(n,back2),0.)*.55)*rim;
  return o;
}`;

export class Figure {
  constructor(body) {
    const { meta } = body;
    this.uniforms = {
      uPos: { value: body.posTex }, uNor: { value: body.norTex }, uTime: { value: 0 },
      uForm: { value: 0 }, uFloor: { value: 1.12 }, uVoice: { value: 0 }, uWarm: { value: 0 }, uPx: { value: 1000 },
      uHeart: { value: new THREE.Vector3(0, 1.35, 0.1) }, uPulse: { value: -1 }, uSize: { value: 1 }, uSolid: { value: 0.84 }, uInk: { value: new THREE.Color(0x212121) },
    };
    this.group = new THREE.Group();
    this.group.add(this.#solid(body), this.#points(body, meta.points));
  }

  #solid(body) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(body.rest, 3));
    g.setAttribute('aColor', new THREE.BufferAttribute(body.view('color'), 3, true));
    g.setAttribute('aKind', new THREE.BufferAttribute(new Float32Array(body.view('kind')), 1));
    g.setIndex(new THREE.BufferAttribute(body.view('index'), 1));
    const m = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, uniforms: this.uniforms, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 2,
      vertexShader: `${common}
in vec3 aColor; in float aKind; out vec3 vP, vN, vV, vC; out float vK;
void main(){ uint i = uint(gl_VertexID); vP = texelFetch(uPos, at(i), 0).xyz; vN = texelFetch(uNor, at(i), 0).xyz; vC = aColor; vK = aKind;
  vec4 w = modelMatrix*vec4(vP,1.); vV = cameraPosition-w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`,
      fragmentShader: `${common}
uniform float uSolid; uniform vec3 uInk; in vec3 vP, vN, vV, vC; in float vK; out vec4 o;
void main(){
  float n = hash(dot(floor(vP*420.), vec3(1.,57.,113.)));
  float edge = smoothstep(uFloor-.02, uFloor+.2, vP.y + (n-.5)*.1);
  float form = smoothstep(.55,1.,uForm);
  if (edge*form < n*.98+.01) discard;
  if (vK > 4.5 && vK < 6.5) discard;
  vec3 nn = normalize(vN); if (!gl_FrontFacing) nn = -nn;
  vec3 c = lit(vC*vC, nn, normalize(vV), vK);
  o = vec4(pow(max(c,0.), vec3(.4545))*(vK<.5 ? .95 : uSolid), 1.);
}`,
    });
    const mesh = new THREE.Mesh(g, m);
    mesh.frustumCulled = false;
    mesh.renderOrder = 0;
    return mesh;
  }

  #points(body, count) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    const tri = new THREE.BufferAttribute(body.view('pTri'), 3);
    tri.gpuType = THREE.IntType;
    g.setAttribute('aTri', tri);
    g.setAttribute('aBary', new THREE.BufferAttribute(body.view('pBary'), 2, true));
    g.setAttribute('aColor', new THREE.BufferAttribute(body.view('pColor'), 3, true));
    g.setAttribute('aKind', new THREE.BufferAttribute(new Float32Array(body.view('pKind')), 1));
    this.total = count;
    this.pointGeometry = g;
    const m = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, uniforms: this.uniforms, transparent: true, depthWrite: false,
      vertexShader: `${common}
uniform float uSize; in uvec3 aTri; in vec2 aBary; in vec3 aColor; in float aKind; out vec4 vC; out float vSoft;
void main(){
  vec3 b = vec3(aBary, 1.-aBary.x-aBary.y); float id = float(gl_VertexID), r = hash(id), r2 = hash(id+.37);
  vec3 p = texelFetch(uPos,at(aTri.x),0).xyz*b.x + texelFetch(uPos,at(aTri.y),0).xyz*b.y + texelFetch(uPos,at(aTri.z),0).xyz*b.z;
  vec3 n = normalize(texelFetch(uNor,at(aTri.x),0).xyz*b.x + texelFetch(uNor,at(aTri.y),0).xyz*b.y + texelFetch(uNor,at(aTri.z),0).xyz*b.z);
  vec3 home = p;
  // Assembly: points fall in from a wide field, head last.
  float f = clamp(uForm*1.7 - r*.45 - (p.y-.9)*.25, 0., 1.); f = f*f*(3.-2.*f); float away = 1.-f;
  vec3 star = normalize(vec3(r-.5, r2-.5, hash(id+.71)-.5))*(.7+1.6*r2)+vec3(0.,1.45,-.3);
  p = mix(p, star, away) + flow(p*1.3+r*3., uTime)*away*.12;
  // Below the chest he comes apart into loose light.
  float low = 1.-smoothstep(uFloor-.06, uFloor+.26, home.y);
  p += (n*.13*r*r + flow(home*1.6+r, uTime*.5)*.05*r2 + vec3(0.,-.07*r2,0.))*low*low;
  // A few points always lift off his back and shoulders.
  float loose = step(.985, r)*smoothstep(1.2,1.5,home.y)*(aKind>1.5?1.:.35); float life = fract(uTime*.09+r2);
  p += (n*.10*life + vec3(0.,.10*life*life,-.03*life))*loose;
  vec4 w = modelMatrix*vec4(p,1.); vec3 v = normalize(cameraPosition-w.xyz); vec4 mv = viewMatrix*w; gl_Position = projectionMatrix*mv;
  vec4 near = projectionMatrix*(mv+vec4(0.,0.,.0013,0.)); gl_Position.z = near.z/near.w*gl_Position.w;
  vec3 c = lit(aColor*aColor, n, v, aKind);
  // Light rolls out from his heart when an expert reports back.
  float ring = uPulse<0. ? 0. : exp(-pow((distance(home,uHeart)-uPulse)*9.,2.))*(1.-smoothstep(.5,1.1,uPulse));
  c += vec3(1.,.6,.28)*(ring*.55 + loose*.5*(1.-life));
  c += c*uVoice*.22*step(aKind,.5);
  c = pow(max(c,0.), vec3(.4545)) * (aKind<.5 ? mix(.93,1.09,r2) : 1.06);
  float s = (aKind<.5||aKind>4.5||(aKind>.5&&aKind<1.5)) ? 1. : 1.35; if(aKind>4.5) s*=.72; s *= mix(.8,1.25,r2)*(1.+ring*.8+away*1.2+low*.5);
  float px = uPx/-mv.z; gl_PointSize = max(1., .00165*uSize*s*px);
  float facing = smoothstep(-.05,.25,dot(n,v));
  float a = mix(facing, .5, max(away,low*.8)) * (1.-low*(.55+.45*r)) * (1.-loose*life);
  a *= mix(1., .35+.4*sin(uTime*1.7+r*40.), away*.8);
  a *= smoothstep(uFloor-.24, uFloor+.08, home.y);
  vC = vec4(mix(c, vec3(.93,.9,.86)*.8, away*.7), a); vSoft = gl_PointSize;
  if (a<.01) gl_Position = vec4(2.,2.,2.,1.);
}`,
      fragmentShader: `precision highp float; in vec4 vC; in float vSoft; out vec4 o;
void main(){ float d = length(gl_PointCoord-.5)*2.; float a = vSoft<2.2 ? 1. : 1.-smoothstep(1.-2.4/vSoft, 1., d); if(a*vC.a<.01) discard; o = vec4(vC.rgb, vC.a*a); }`,
    });
    const pts = new THREE.Points(g, m);
    pts.frustumCulled = false;
    pts.renderOrder = 2;
    return pts;
  }

  /** Match dot count and size to the pixels he actually covers. */
  resolve(pixelsPerMetre, projection) {
    const want = THREE.MathUtils.clamp(pixelsPerMetre * pixelsPerMetre * 0.19, 16000, this.total);
    this.pointGeometry.setDrawRange(0, want | 0);
    this.uniforms.uPx.value = projection;
    this.uniforms.uSize.value = Math.sqrt(this.total / want) * 0.92;
  }

  dispose() {
    this.group.children.forEach((c) => { c.geometry.dispose(); c.material.dispose(); });
  }
}
