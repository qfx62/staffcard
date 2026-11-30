// The StaffCard planet behind public profile cards: the homepage planet, tinted with the card's theme,
// sitting low like a horizon. Rises in on load, drifts a little with the pointer and scroll, pauses when hidden.
// Needs the "three" import map on the page. If WebGL isn't available the page keeps its CSS background.
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { GammaCorrectionShader } from 'three/examples/jsm/shaders/GammaCorrectionShader.js';
import { CopyShader } from 'three/examples/jsm/shaders/CopyShader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';

const ASSETS = 'https://api.getlayers.ai/storage/v1/object/public/public/assets/ascend-d9857ad1f2';
const LAYERS = { TORUS: 1, BLOOM: 2, ALL: 3 };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const vec = (hex) => { const c = new THREE.Color(hex); return new THREE.Vector3(c.r, c.g, c.b); };
const mix = (a, b, t) => `#${new THREE.Color(a).lerp(new THREE.Color(b), t).getHexString()}`;

const SNOISE = `
vec4 permute(vec4 x){return mod(((x*34.0)+1.0)*x, 289.0);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159 - 0.85373472095314 * r;}
float snoise(vec3 v){
  const vec2 C = vec2(1.0/6.0, 1.0/3.0); const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy)); vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz); vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy); vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + 1.0 * C.xxx; vec3 x2 = x0 - i2 + 2.0 * C.xxx; vec3 x3 = x0 - 1.0 + 3.0 * C.xxx;
  i = mod(i, 289.0);
  vec4 p = permute(permute(permute(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 1.0/7.0; vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z *ns.z);
  vec4 x_ = floor(j * ns.z); vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ *ns.x + ns.yyyy; vec4 y = y_ *ns.x + ns.yyyy; vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy); vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0)*2.0 + 1.0; vec4 s1 = floor(b1)*2.0 + 1.0; vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw*sh.xxyy; vec4 a1 = b1.xzyw + s1.xzyw*sh.zzww;
  vec3 p0 = vec3(a0.xy,h.x); vec3 p1 = vec3(a0.zw,h.y); vec3 p2 = vec3(a1.xy,h.z); vec3 p3 = vec3(a1.zw,h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2, p2), dot(p3,p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.5 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0); m = m * m;
  return 42.0 * dot(m*m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
}`;

/**
 * canvas: the full-screen <canvas>. theme: { from, via, to } colours of the card's theme.
 * Returns false when WebGL isn't available.
 */
export function mountPlanet(canvas, theme = {}) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const T = { from: theme.from || '#c4b5fd', via: theme.via || '#7c4dff', to: theme.to || '#3b1d9e' };
  const C = {
    rim: mix(T.from, '#ffffff', 0.35), glow: T.via, glowIntensity: 2.0, radius: 1.95, tilt: 0.37, initRotation: 2.07, spin: 0.025,
    bg: mix('#0b0720', T.to, 0.12), flameA: T.via, flameB: mix(T.from, '#ffffff', 0.3), flameAmt: 0.13,
    atmo: mix(T.from, '#ffffff', 0.2), star: mix(T.from, '#ffffff', 0.6), marker: mix(T.from, '#ffffff', 0.25),
  };

  let renderer;
  try { renderer = new THREE.WebGL1Renderer({ canvas, antialias: true, powerPreference: 'low-power' }); }
  catch { return false; }
  const DPR = Math.min(devicePixelRatio || 1, 1.5);
  renderer.setPixelRatio(DPR);
  renderer.outputEncoding = THREE.sRGBEncoding;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);
  const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.1, 200);
  camera.position.set(0, 0, 8);
  scene.add(camera);
  const amb = new THREE.AmbientLight(0xffffff, 1.8), dir = new THREE.DirectionalLight(0xffffff, 0.8);
  dir.position.set(0, 10, 2); amb.layers.enableAll(); dir.layers.enableAll(); scene.add(amb, dir);
  const setLayer = (o, l) => o.traverse((x) => x.layers.set(l));
  const res = new THREE.Vector2(innerWidth * DPR, innerHeight * DPR);

  /* passes: planet (+ light bloom), glowing particles (strong bloom), then a final mix with the flame background */
  const torus = new EffectComposer(renderer); torus.renderToScreen = false;
  torus.addPass(new RenderPass(scene, camera)); torus.addPass(new ShaderPass(GammaCorrectionShader));
  torus.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.22, 0.2, 0)); torus.addPass(new ShaderPass(CopyShader));
  const bloom = new EffectComposer(renderer); bloom.renderToScreen = false;
  bloom.addPass(new RenderPass(scene, camera));
  bloom.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.5, 0.6, 0)); bloom.addPass(new ShaderPass(GammaCorrectionShader));
  const finalPass = new ShaderPass({
    uniforms: { iTime: { value: 0 }, tDiffuse: { value: null }, torusTexture: { value: null }, bloomTexture: { value: null },
      uBg: { value: vec(C.bg) }, uFlameA: { value: vec(C.flameA) }, uFlameB: { value: vec(C.flameB) }, uFlameAmt: { value: C.flameAmt } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position, 1.0); }',
    fragmentShader: `uniform float iTime; uniform sampler2D tDiffuse; uniform sampler2D bloomTexture; uniform sampler2D torusTexture;
      uniform vec3 uBg; uniform vec3 uFlameA; uniform vec3 uFlameB; uniform float uFlameAmt; varying vec2 vUv;
      vec3 warp3d(vec3 pos, float t){ float curv=.8,a=1.9,b=0.7; pos*=2.;
        pos.x+=curv*sin(t+a*pos.y)+t*b; pos.y+=curv*cos(t+a*pos.x); pos.y+=curv*sin(t+a*pos.z)+t*b;
        pos.z+=curv*cos(t+a*pos.y); pos.z+=curv*sin(t+a*pos.x)+t*b; pos.x+=curv*cos(t+a*pos.z);
        return 0.5+0.5*cos(pos.xyz+vec3(1,2,4)); }
      void main(){
        vec2 uv = 2.*vUv - 1.;
        vec3 w = pow(warp3d(vec3(uv.x, sin(uv.y), uv.y), iTime*1.5), vec3(1.5));
        vec3 flame = 1.5*uFlameA*w.x; flame*=w.y; flame += uFlameB*w.z;
        flame *= smoothstep(0.25, 1., abs(uv.y)); float md = smoothstep(-0.7, 1., -uv.y*uv.x); flame *= md*md;
        vec3 bg = uBg * (1.0 - 0.45 * length(uv));
        gl_FragColor = vec4(bg + flame*uFlameAmt + texture2D(bloomTexture, vUv).xyz + texture2D(torusTexture, vUv).xyz + texture2D(tDiffuse, vUv).xyz, 1.);
        gl_FragColor.rgb += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 128.0;
      }`,
  });
  finalPass.uniforms.bloomTexture.value = bloom.renderTarget1.texture;
  finalPass.uniforms.torusTexture.value = torus.renderTarget1.texture;
  const final = new EffectComposer(renderer);
  final.addPass(new RenderPass(scene, camera)); final.addPass(finalPass);

  const world = new THREE.Group(), planetGroup = new THREE.Group(), cloudGroup = new THREE.Group();
  planetGroup.rotation.z = cloudGroup.rotation.z = C.tilt; cloudGroup.visible = false;
  world.add(planetGroup, cloudGroup); scene.add(world);

  /* rim halo */
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    transparent: true, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uGlow: { value: vec(C.glow) }, uIntensity: { value: C.glowIntensity } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
    fragmentShader: `uniform vec3 uGlow; uniform float uIntensity; varying vec2 vUv;
      void main(){ float d = length(vUv - 0.5) * 2.0; float a = pow(clamp(1.0 - d, 0.0, 1.0), 2.2);
        float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
        a = max(a + n * 0.012 * step(0.0005, a), 0.0); gl_FragColor = vec4(uGlow * a * uIntensity, a); }`,
  }));
  glow.scale.setScalar(C.radius * 2.3); glow.renderOrder = -1; setLayer(glow, LAYERS.TORUS); world.add(glow);

  /* stars + drifting motes */
  const points = (n, fill, mat) => {
    const g = new THREE.BufferGeometry(); fill(g, n);
    const p = new THREE.Points(g, mat); p.frustumCulled = false; setLayer(p, LAYERS.BLOOM); scene.add(p); return p;
  };
  const starMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uColor: { value: vec(C.star) }, uRes: { value: res } },
    vertexShader: `attribute float seed; attribute float bright; uniform float uTime; uniform vec2 uRes; varying float vTw;
      void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vTw = bright * (0.6 + 0.4 * sin(uTime + seed));
        gl_PointSize = max(1.6 * uRes.y / 900.0 * (90.0 / max(-mv.z, 1.0)), 1.0); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 uColor; varying float vTw;
      void main(){ float l = length(gl_PointCoord - 0.5); if (l > 0.5) discard; gl_FragColor = vec4(uColor, smoothstep(0.5, 0.0, l) * vTw); }`,
  });
  points(1200, (g, n) => {
    const pos = new Float32Array(n * 3), seed = new Float32Array(n), bright = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const u = Math.random() * 2 - 1, th = Math.random() * Math.PI * 2, r = Math.sqrt(1 - u * u);
      pos.set([90 * r * Math.cos(th), 90 * u, 90 * r * Math.sin(th)], i * 3); seed[i] = Math.random() * 100; bright[i] = 0.35 + Math.random() * 0.65;
    }
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('seed', new THREE.BufferAttribute(seed, 1)); g.setAttribute('bright', new THREE.BufferAttribute(bright, 1));
  }, starMat);
  const atmoMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uRes: { value: res }, uColor: { value: vec(C.atmo) } },
    vertexShader: `attribute float size; uniform float uTime; uniform vec2 uRes; varying float vA;
      vec3 warp(vec3 p, float t){ float c=0.9,a=1.9,b=0.02,s=0.05; p*=2.;
        p.x+=c*sin(s*t+a*p.y)+t*b; p.y+=c*cos(s*t+a*p.x); p.y+=c*sin(s*t+a*p.z)+t*b;
        p.z+=c*cos(s*t+a*p.y); p.z+=c*sin(s*t+a*p.x)+t*b; p.x+=c*cos(s*t+a*p.z); return cos(p+vec3(1,2,4)); }
      void main(){ vec3 v = position*4.0 + warp(position, uTime)*1.2; vec4 mv = modelViewMatrix * vec4(v, 1.0);
        vA = (1.0 - smoothstep(5.0, 6.5, length(v))) * smoothstep(0.0, 0.5, -mv.z);
        gl_PointSize = max(size * uRes.y / 900.0 / -mv.z, 1.0); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 uColor; varying float vA;
      void main(){ float l = length(gl_PointCoord - 0.5); if (l > 0.5) discard; float t = smoothstep(0.5, 0.0, l); gl_FragColor = vec4(uColor * t, t * vA * 0.5); }`,
  });
  const motes = points(240, (g, n) => {
    const pos = new Float32Array(n * 3), size = new Float32Array(n);
    for (let i = 0; i < n; i++) { pos.set([Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1], i * 3); size[i] = 22 * (0.4 + Math.random()); }
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('size', new THREE.BufferAttribute(size, 1));
  }, atmoMat);
  motes.onBeforeRender = () => motes.position.copy(camera.position);

  /* clouds */
  const cloudTimeU = { value: 0 }, cloudMeshes = [];
  new THREE.TextureLoader().load(`${ASSETS}/planet-clouds.png`, (tex) => {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(5, 5);
    [[1.005, 0.6, 0.06, 0, 0], [1.03, 0.5, 0.14, 2.2, 13], [1.075, 0.45, 0.1, 4.3, 27]].forEach(([h, o, spin, ry, phase]) => {
      const mat = new THREE.MeshStandardMaterial({ map: tex, transparent: true, depthWrite: false });
      mat.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, { uTime: cloudTimeU, uOpacity: { value: o }, uPhase: { value: phase } });
        sh.vertexShader = 'varying vec2 vCloudUv;\n' + sh.vertexShader.replace('void main() {', 'void main() {\nvCloudUv = uv;');
        sh.fragmentShader = `uniform float uTime; uniform float uOpacity; uniform float uPhase; varying vec2 vCloudUv;\n${SNOISE}\n` +
          sh.fragmentShader.replace('#include <dithering_fragment>', `#include <dithering_fragment>
gl_FragColor.rgb = vec3(1.0);
float cn = snoise(vec3(vCloudUv.x * 20.0 + uTime + uPhase, vCloudUv.y * 20.0 - uTime * 2.0 + uPhase, uTime * 2.0 + uPhase));
float ce = pow(1.0 - max(dot(normalize(vNormal), normalize(vViewPosition)), 0.0), 3.0);
float cd = 1.0 - smoothstep(0.30, -0.30, dot(normalize(vNormal), normalize(vec3(-0.9, 0.18, 0.4)))) * 0.9;
gl_FragColor.a *= mix(cn, 1.0, ce) * uOpacity * cd;`);
      };
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(C.radius * h, 64, 64), mat);
      mesh.rotation.y = ry; mesh.renderOrder = 2; mesh.userData.spin = spin; setLayer(mesh, LAYERS.TORUS);
      cloudGroup.add(mesh); cloudMeshes.push(mesh);
    });
  });

  /* planet */
  const planetTimeU = { value: 0 };
  let entryStart = -1;
  const draco = new DRACOLoader(); draco.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.5/');
  const gltf = new GLTFLoader(); gltf.setDRACOLoader(draco);
  const firstMesh = (root) => { let m = null; root.traverse((o) => { if (!m && o.isMesh) m = o; }); return m; };
  gltf.load(`${ASSETS}/planet-lights.glb`, (lights) => {
    const nightTex = firstMesh(lights.scene).material.map;
    gltf.load(`${ASSETS}/planet.glb`, (g) => {
      const mesh = firstMesh(g.scene);
      mesh.removeFromParent(); mesh.position.set(0, 0, 0); mesh.rotation.set(0, 0, 0);
      mesh.geometry.computeBoundingSphere();
      const bs = mesh.geometry.boundingSphere;
      mesh.geometry.translate(-bs.center.x, -bs.center.y, -bs.center.z);
      mesh.scale.setScalar(C.radius / bs.radius);
      const mat = mesh.material.clone(); mat.metalness = 0; mat.roughness = 1; mat.envMapIntensity = 0;
      mat.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, { time: planetTimeU, rimColor: { value: vec(C.rim) }, nightBlendTexture: { value: nightTex } });
        sh.vertexShader = 'varying vec2 vCustomUv;\n' + sh.vertexShader.replace('void main() {', 'void main() {\nvCustomUv = uv;');
        sh.fragmentShader = `uniform float time; uniform vec3 rimColor; uniform sampler2D nightBlendTexture; varying vec2 vCustomUv;\n${SNOISE}\n` +
          sh.fragmentShader.replace('#include <dithering_fragment>', `#include <dithering_fragment>
vec3 nN = normalize(vNormal); vec3 vD = normalize(vViewPosition);
float rim = pow(pow(1.0 - max(dot(vD, nN), 0.0), 2.4), 1.5) * 0.7;
vec3 col = gl_FragColor.rgb;
float water = clamp(smoothstep(-0.005, 0.03, col.b - max(col.r, col.g)), 0.0, 1.0);
float fT = time * 3.2; float fS = 8.4;
float wp = snoise(vec3(vCustomUv.x * fS - fT * 0.5, vCustomUv.y * fS + fT * 0.4, fT * 0.5));
float fl = snoise(vec3(vCustomUv.x * fS * 2.0 + fT * 0.6 + wp, vCustomUv.y * fS * 2.0 - fT * 0.5, fT * 0.7));
gl_FragColor.rgb += water * (wp * 0.6 + fl * 0.4) * 0.36;
gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.01, 0.06, 0.16), water * 0.12);
gl_FragColor = vec4(mix(gl_FragColor.rgb, rimColor, rim), 1.0);
vec3 sun = normalize(vec3(-0.9, 0.18, 0.4)); float ndl = dot(nN, sun);
vec3 city = texture2D(nightBlendTexture, vCustomUv).rgb * gl_FragColor.rgb * 10.0;
gl_FragColor.rgb = mix(gl_FragColor.rgb, gl_FragColor.rgb * 0.08, smoothstep(0.18, -0.30, ndl));
gl_FragColor.rgb += city * smoothstep(0.30, -0.35, ndl);
float glint = pow(max(dot(nN, normalize(sun + vD)) + snoise(vec3(vCustomUv * 240.0, time * 4.0)) * 0.02, 0.0), 140.0);
gl_FragColor.rgb += glint * water * smoothstep(-0.05, 0.35, ndl) * 0.45 * vec3(1.0, 0.97, 0.88);`);
      };
      mesh.material = mat; setLayer(mesh, LAYERS.TORUS); planetGroup.add(mesh);
      cloudGroup.visible = true;
      entryStart = reduced ? -2 : performance.now() / 1000;
      canvas.classList.add('ready');
    });
  });

  /* layout: big planet sitting low behind the card; smaller on phones */
  const place = () => {
    const narrow = innerWidth < 700;
    return { y: narrow ? -3.05 : -3.35, s: narrow ? 1.05 : 1.55 };
  };
  const onResize = () => {
    camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight, false);
    for (const c of [torus, bloom, final]) { c.setPixelRatio(DPR); c.setSize(innerWidth, innerHeight); }
    res.set(innerWidth * DPR, innerHeight * DPR);
  };
  addEventListener('resize', onResize); onResize();

  let px = 0, py = 0, tx = 0, ty = 0;
  if (!reduced) addEventListener('pointermove', (e) => { tx = (e.clientX / innerWidth - 0.5) * 2; ty = (e.clientY / innerHeight - 0.5) * 2; }, { passive: true });

  let last = performance.now() / 1000, t = 0, raf = 0;
  const frame = () => {
    const now = performance.now() / 1000, dt = Math.min(now - last, 0.05); last = now; t += dt;
    const { y, s } = place();
    const scroll = clamp(scrollY / Math.max(1, innerHeight), 0, 1.5);
    px += (tx - px) * Math.min(1, dt * 2.5); py += (ty - py) * Math.min(1, dt * 2.5);
    let entry = 0;
    if (entryStart >= 0) { const k = clamp((now - entryStart) / 2.2, 0, 1); entry = -5 * Math.pow(1 - k, 3); }
    else if (entryStart === -1) entry = -5;
    world.position.set(px * 0.18, y + entry + scroll * 0.9 - py * 0.08, 0);
    world.scale.setScalar(s);
    planetGroup.rotation.y = C.initRotation + t * C.spin + px * 0.08;
    for (const m of cloudMeshes) m.rotation.y += dt * m.userData.spin;
    glow.quaternion.copy(camera.quaternion);
    planetTimeU.value = t / 12; cloudTimeU.value = t / 20;
    starMat.uniforms.uTime.value = t; atmoMat.uniforms.uTime.value = now * 6.4;
    finalPass.uniforms.iTime.value = now * 0.128;
    camera.layers.set(LAYERS.TORUS); torus.render();
    camera.layers.set(LAYERS.BLOOM); bloom.render();
    camera.layers.set(LAYERS.ALL); final.render();
    raf = reduced && entryStart === -2 ? 0 : requestAnimationFrame(frame); // reduced motion: one still frame once loaded
  };
  const start = () => { if (!raf) { last = performance.now() / 1000; raf = requestAnimationFrame(frame); } };
  document.addEventListener('visibilitychange', () => { if (document.hidden) { cancelAnimationFrame(raf); raf = 0; } else start(); });
  start();
  if (reduced) { const id = setInterval(() => { if (entryStart === -2) { clearInterval(id); start(); } }, 300); }
  return true;
}
