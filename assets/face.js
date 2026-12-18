// Ricardo's live 3D face and body.
//
// Model: assets/ricardo.glb (Microsoft Rocketbox Male_Adult_05, MIT; retextured: hospital gown, brown eyes).
// Motion: assets/anims.glb (Rocketbox seated motion capture, MIT): idles, cough, touching the face,
//   scratching the head, yawning, shrugging, thinking, plus upper-body talking gestures.
// Lip-sync: the words being spoken are turned into mouth shapes (visemes) and timed against the pauses and
//   syllables of the actual audio clip, so the mouth follows the words rather than just the loudness.
// Also: emotions (face, posture, gaze, blinking, idle style), spring-based head physics, synthesized cough,
//   sneeze, sigh and throat-clearing sounds, and a high-quality renderer (shadows, ambient occlusion,
//   anti-aliasing, skin sheen, eye catchlights) with a lighter "standard" mode.
// The page's classic script talks to it through window.RicardoFace.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { LipsyncEn } from "./lipsync-en.mjs";

const MODEL_URL = new URL("./ricardo.glb", import.meta.url).href;
const ANIMS_URL = new URL("./anims.glb", import.meta.url).href;

const Face = {
  ready: false,
  failed: false,
  quality: "high",
  _analyser: null,
  _listening: false,
  init,
  setAnalyser(a) { this._analyser = a; },
  setListening(on) { this._listening = on; },
  speak, speakEstimated, stopSpeech,
  setFakeTalk(on) { if (!on) stopSpeech(); },
  setEmotion, setMood, gesture, cueGesture,
  isPreGesture(name) { const g = GESTURES[String(name || "").toLowerCase()]; return !!(g && g.pre); },
  debugMorphs() { return Object.assign({}, current); },   // read-only snapshot, for testing
  debugSet(k, v) {                                         // rendering switches, for testing
    if (k === "ao" && gtao) gtao.enabled = v;
    if (k === "atc") hairMats.forEach(m => { m.alphaToCoverage = v; m.needsUpdate = true; });
    if (k === "alphaTest") hairMats.forEach(m => { m.alphaTest = v; m.needsUpdate = true; });
  },
  debugState() { return { emotion: emo.name, intensity: emo.intensity, idle: baseIdleName, lip: !!lip, gestures: activeGestures.map(g => g.name) }; },
};
window.RicardoFace = Face;

let renderer, scene, camera, clock, container, composer = null, gtao = null;
let model, mixer = null, actions = {}, meshes = [], bones = {}, hairMats = [];
let running = false;
const up = new THREE.Vector3(0, 1, 0);
let front = new THREE.Vector3(0, 0, 1), side = new THREE.Vector3(1, 0, 0);

// =========================================================================== setup
async function init(el, opts = {}) {
  if (container) return;
  container = el;
  Face.quality = opts.quality === "standard" ? "standard" : "high";
  const high = Face.quality === "high";
  try {
    renderer = new THREE.WebGLRenderer({ antialias: !high, alpha: !high, powerPreference: high ? "high-performance" : "low-power" });
  } catch (e) { return fail("WebGL is not available"); }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, high ? 2 : 1.25));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  if (high) { renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; }
  container.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.5;
  if (high) scene.background = roomBackdrop();
  scene.add(new THREE.HemisphereLight(0xfff4e8, 0x4a4038, 0.45));
  const key = new THREE.DirectionalLight(0xfff0dc, 2.6);    // morning window light
  const fill = new THREE.DirectionalLight(0xdfe8ff, 0.5);
  const rim = new THREE.DirectionalLight(0xcfe3ff, 1.4);
  scene.add(key, fill, rim);
  camera = new THREE.PerspectiveCamera(22, 1, 0.05, 20);
  clock = new THREE.Clock();

  const loader = new GLTFLoader();
  let gltf, animGltf = null;
  try {
    [gltf, animGltf] = await Promise.all([loader.loadAsync(MODEL_URL), loader.loadAsync(ANIMS_URL).catch(e => { console.warn("[RicardoFace] animations unavailable:", e.message); return null; })]);
  } catch (e) { return fail("Could not load the 3D model: " + e.message); }
  model = gltf.scene;
  scene.add(model);
  model.traverse(o => {
    if (o.isBone) { bones[o.name] = o; bones[o.name.replace(/_/g, " ")] = o; }   // three.js turns spaces into "_"
    if (o.isMesh) {
      o.frustumCulled = false;
      if (o.morphTargetDictionary) meshes.push(o);
      if (high) { o.castShadow = true; o.receiveShadow = true; }
      upgradeMaterial(o, high);
    }
  });
  scene.updateMatrixWorld(true);

  // Directions measured on the model itself, so the bone axes don't matter.
  const wp = (b) => bones[b].getWorldPosition(new THREE.Vector3());
  const eyesMid = wp("Bip01 LEye").add(wp("Bip01 REye")).multiplyScalar(0.5);
  front = eyesMid.clone().sub(wp("Bip01 Head")).setY(0).normalize();
  side = new THREE.Vector3().crossVectors(up, front).normalize();     // points to his left
  // The direction his face points, in head-bone space, measured in the neutral pose (for the look-at constraint).
  headForward = front.clone().applyQuaternion(bones["Bip01 Head"].getWorldQuaternion(new THREE.Quaternion()).invert());

  // Motion capture: seated idle (falls back to a hand-made resting pose without it)
  if (animGltf && animGltf.animations.length) {
    mixer = new THREE.AnimationMixer(model);
    for (const clip of animGltf.animations) {
      clip.tracks = clip.tracks.filter(t => /\.quaternion$/.test(t.name));
      actions[clip.name] = mixer.clipAction(clip);
    }
    baseIdleName = actions.idle_relaxed ? "idle_relaxed" : Object.keys(actions)[0];
    actions[baseIdleName].play();
    mixer.update(0.01);
    scene.updateMatrixWorld(true);
    analyseGestureBeats(animGltf.animations);
  } else {
    restingArms();
  }
  if (high) addCorneas();

  const h = wp("Bip01 Head");
  // A pillow behind his back (placed from his actual posture, which leans back a little), so he reads as sitting up in bed.
  const chest = wp("Bip01 Spine2"), low = wp("Bip01 Spine");
  const spineUp = chest.clone().sub(low).normalize();
  const pillow = new THREE.Mesh(new RoundedBoxGeometry(0.82, 0.56, 0.16, 5, 0.075),
    new THREE.MeshStandardMaterial({ color: 0xf1f3f4, roughness: 0.95 }));
  pillow.position.copy(chest).addScaledVector(front, -0.27).addScaledVector(spineUp, 0.02);
  pillow.lookAt(pillow.position.clone().add(new THREE.Vector3().crossVectors(side, spineUp)));
  pillow.receiveShadow = high;
  scene.add(pillow);

  // Lights relative to his face: key from the window on his right-front, fill from the left, rim from behind.
  key.position.copy(h).addScaledVector(front, 1.6).addScaledVector(side, -1.4).addScaledVector(up, 1.1);
  fill.position.copy(h).addScaledVector(front, 1.8).addScaledVector(side, 1.6).addScaledVector(up, 0.2);
  rim.position.copy(h).addScaledVector(front, -1.5).addScaledVector(side, 0.8).addScaledVector(up, 1.0);
  for (const l of [key, fill, rim]) { l.target.position.copy(h); scene.add(l.target); }
  if (high) {
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    const sc = key.shadow.camera; sc.left = -0.45; sc.right = 0.45; sc.top = 0.45; sc.bottom = -0.45; sc.near = 0.5; sc.far = 4;
    key.shadow.bias = -0.0004; key.shadow.normalBias = 0.012; key.shadow.radius = 4;
  }

  // Camera: the nurse's eye level, slightly to the side, framing head and shoulders.
  const focus = h.clone().addScaledVector(up, -0.03);
  camera.position.copy(focus).addScaledVector(front, 1.32).addScaledVector(side, -0.1).addScaledVector(up, 0.015);
  camera.lookAt(focus);

  if (high) {
    const rt = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, samples: 4 });
    composer = new EffectComposer(renderer, rt);
    composer.addPass(new RenderPass(scene, camera));
    gtao = new GTAOPass(scene, camera, 16, 16);
    gtao.updateGtaoMaterial({ radius: 0.09, distanceExponent: 1.4, thickness: 1.2, scale: 1, samples: 16 });
    gtao.blendIntensity = 0.9;
    composer.addPass(gtao);
    composer.addPass(new OutputPass());
  }

  new ResizeObserver(resize).observe(container);
  resize();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) loop(); });
  Face.ready = true;
  window.dispatchEvent(new Event("ricardo-face-ready"));
  loop();
}

function fail(msg) {
  Face.failed = true;
  console.warn("[RicardoFace]", msg);
  window.dispatchEvent(new CustomEvent("ricardo-face-failed", { detail: msg }));
}

function resize() {
  const w = container.clientWidth, h = container.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  if (composer) { const pr = renderer.getPixelRatio(); composer.setPixelRatio(pr); composer.setSize(w, h); }
  camera.aspect = w / h;
  camera.fov = camera.aspect < 1 ? 22 / Math.max(camera.aspect, 0.55) : 22;   // narrow panels: keep the shoulders in
  camera.updateProjectionMatrix();
}

// Soft hospital wall with window light, used as the backdrop in high quality.
function roomBackdrop() {
  const c = document.createElement("canvas"); c.width = 512; c.height = 512;
  const g = c.getContext("2d");
  const lin = g.createLinearGradient(0, 0, 0, 512);
  lin.addColorStop(0, "#e2e8e9"); lin.addColorStop(0.55, "#d0d9dc"); lin.addColorStop(1, "#b3c0c5");
  g.fillStyle = lin; g.fillRect(0, 0, 512, 512);
  const rad = g.createRadialGradient(70, 90, 10, 70, 90, 330);
  rad.addColorStop(0, "rgba(255,248,226,0.9)"); rad.addColorStop(1, "rgba(255,248,226,0)");
  g.fillStyle = rad; g.fillRect(0, 0, 512, 512);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Skin with sheen and a hint of oiliness; fabric with sheen; hair cards with smooth (alpha-to-coverage) edges.
function upgradeMaterial(mesh, high) {
  const m = mesh.material, name = m.name || "";
  if (/head/.test(name)) {
    const skin = new THREE.MeshPhysicalMaterial({
      name, map: m.map, normalMap: m.normalMap, roughnessMap: m.roughnessMap, roughness: m.roughnessMap ? 1 : 0.6, metalness: 0,
      sheen: 0.3, sheenRoughness: 0.55, sheenColor: new THREE.Color(0xffb8a0),
      specularIntensity: 0.5, clearcoat: high ? 0.06 : 0, clearcoatRoughness: 0.35, envMapIntensity: 0.55,
    });
    if (m.normalScale) skin.normalScale.copy(m.normalScale);
    mesh.material = skin;
  } else if (/body/.test(name)) {
    mesh.material = new THREE.MeshPhysicalMaterial({ name, map: m.map, roughness: 0.92, metalness: 0, sheen: 0.6, sheenRoughness: 0.8, sheenColor: new THREE.Color(0xdde8f5), envMapIntensity: 0.5 });
  } else if (/opacity/.test(name)) {
    m.alphaTest = 0.4; m.alphaToCoverage = high; m.transparent = false; m.envMapIntensity = 0.4; m.roughness = 0.75;
    hairMats.push(m);
  }
}

// Clear, glossy caps over the eyes so they catch the light like real corneas.
function addCorneas() {
  const mat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.03, metalness: 0, transparent: true, opacity: 0.12,
    clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 1.6, depthWrite: false });
  for (const e of ["Bip01 LEye", "Bip01 REye"]) {
    const b = bones[e]; if (!b) continue;
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.0118, 32, 16, 0, Math.PI * 2, 0, 0.75), mat);
    const wpos = b.getWorldPosition(new THREE.Vector3());
    scene.add(cap);
    cap.position.copy(wpos).addScaledVector(front, 0.0006);
    cap.quaternion.setFromUnitVectors(up, front);          // cap faces forward
    b.attach(cap);                                         // follows the head from now on
  }
}

// Without motion capture: upper arms down at his sides, forearms forward onto his lap.
function restingArms() {
  const dir = (s) => up.clone().multiplyScalar(-1).addScaledVector(side, 0.32 * s).addScaledVector(front, 0.12);
  pointBone("Bip01 L UpperArm", "Bip01 L Forearm", dir(1));
  pointBone("Bip01 R UpperArm", "Bip01 R Forearm", dir(-1));
  pointBone("Bip01 L Forearm", "Bip01 L Hand", front.clone().addScaledVector(up, -0.55).addScaledVector(side, -0.15));
  pointBone("Bip01 R Forearm", "Bip01 R Hand", front.clone().addScaledVector(up, -0.55).addScaledVector(side, 0.15));
  scene.updateMatrixWorld(true);
}
function pointBone(name, childName, dir) {
  const bone = bones[name], child = bones[childName];
  if (!bone || !child) return;
  bone.parent.updateWorldMatrix(true, true);
  const a = bone.getWorldPosition(new THREE.Vector3()), b = child.getWorldPosition(new THREE.Vector3());
  const delta = new THREE.Quaternion().setFromUnitVectors(b.sub(a).normalize(), dir.clone().normalize());
  const world = delta.multiply(bone.getWorldQuaternion(new THREE.Quaternion()));
  bone.quaternion.copy(bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(world));
  bone.updateWorldMatrix(false, true);
}

const _q = new THREE.Quaternion(), _qw = new THREE.Quaternion(), _qp = new THREE.Quaternion(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3();
// Rotates a bone by a WORLD-space rotation, on top of whatever the motion capture set this frame.
function rotateWorld(bone, qWorld) {
  bone.parent.getWorldQuaternion(_qp);
  bone.getWorldQuaternion(_qw);
  bone.quaternion.copy(_qp.clone().invert().multiply(qWorld).multiply(_qw));
  bone.updateWorldMatrix(false, true);
}
// Small yaw/pitch/roll (about the world axes, as seen by the nurse) on top of the current pose.
function nudge(name, yaw, pitch, roll) {
  const b = bones[name]; if (!b) return;
  const q = new THREE.Quaternion().setFromAxisAngle(up, yaw)
    .multiply(_q.setFromAxisAngle(side, pitch)).multiply(new THREE.Quaternion().setFromAxisAngle(front, roll));
  rotateWorld(b, q);
}
// Look-at constraint: turns neck then head so his face points toward `targetPos`, by `weight` (0..1), capped.
let headForward = new THREE.Vector3(0, 0, 1);
function aimHead(targetPos, weight) {
  const head = bones["Bip01 Head"], neck = bones["Bip01 Neck"];
  if (!head || !neck || weight <= 0) return;
  for (const [bone, share] of [[neck, 0.45], [head, 1]]) {
    head.updateWorldMatrix(true, false);
    const cur = _v.copy(headForward).applyQuaternion(head.getWorldQuaternion(_qw)).normalize();
    const want = _v2.copy(targetPos).sub(head.getWorldPosition(new THREE.Vector3())).normalize();
    const full = new THREE.Quaternion().setFromUnitVectors(cur, want);
    const angle = 2 * Math.acos(Math.min(1, Math.abs(full.w)));
    const cap = Math.min(1, 0.6 / Math.max(angle, 1e-4));           // never more than ~35 degrees
    rotateWorld(bone, new THREE.Quaternion().slerp(full, weight * share * cap));
  }
}

// =========================================================================== morph targets
const target = {}, current = {};
function want(name, value) { if (value > (target[name] || 0)) target[name] = Math.min(1, value); }
function applyMorphs(dt) {
  for (const n of new Set([...Object.keys(target), ...Object.keys(current)])) {
    const t = target[n] || 0, c = current[n] || 0;
    const speed = /^viseme_/.test(n) ? 45 : n === "jawOpen" ? 30 : /Blink/.test(n) ? 40 : 7;
    const next = c + (t - c) * Math.min(1, dt * speed);
    current[n] = next < 0.002 ? 0 : next;
    for (const m of meshes) { const i = m.morphTargetDictionary[n]; if (i !== undefined) m.morphTargetInfluences[i] = current[n]; }
  }
  for (const k in target) delete target[k];
}

// =========================================================================== lip-sync
const lipEn = new LipsyncEn();
let lip = null;   // { track: [{v,t0,t1}], start, clock: "audio" | "perf", end, idx }
const VSTRENGTH = { PP: 1, FF: 0.85, TH: 0.65, DD: 0.5, kk: 0.5, CH: 0.8, SS: 0.6, nn: 0.5, RR: 0.6, aa: 0.85, E: 0.72, I: 0.62, O: 0.85, U: 0.85, sil: 0 };
const VOWEL = { aa: 1, E: 1, I: 1, O: 1, U: 1 };

function tokenize(text) {
  const out = [], re = /([A-Za-zÀ-ÿñÑ'’]+)|([,;:]|[.!?…]+|—|–)/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[1]) out.push({ w: m[1].replace(/’/g, "'") });
    else if (out.length) out[out.length - 1].pause = /[.!?…]/.test(m[2]) ? 1 : 0.5;
  }
  return out;
}
// Spanish spelling is close to phonetic (rioplatense: "ll" and "y" sound like "sh").
function esVisemes(word) {
  const w = word.toLowerCase().replace(/ñ/g, "N").normalize("NFD").replace(/[̀-ͯ]/g, "");
  const out = [], push = (v, d) => { const l = out[out.length - 1]; if (l && l.v === v) l.d += d * 0.6; else out.push({ v, d }); };
  const MAP = { b: "PP", v: "PP", p: "PP", m: "PP", f: "FF", t: "DD", d: "DD", n: "nn", N: "nn", l: "nn", r: "RR", s: "SS", z: "SS", j: "kk", k: "kk", w: "U" };
  for (let i = 0; i < w.length; i++) {
    const c = w[i], n = w[i + 1] || "", n2 = w[i + 2] || "";
    if ("aeiou".includes(c)) { push({ a: "aa", e: "E", i: "I", o: "O", u: "U" }[c], 1.1); continue; }
    if ((c === "c" && n === "h") || (c === "l" && n === "l")) { push("CH", 1); i++; continue; }
    if (c === "r" && n === "r") { push("RR", 1); i++; continue; }
    if (c === "q" && n === "u") { push("kk", 0.8); i++; continue; }
    if (c === "g" && n === "u" && "ei".includes(n2)) { push("kk", 0.8); i++; continue; }
    if (c === "y") { push("aeiou".includes(n) ? "CH" : "I", 0.9); continue; }
    if (c === "c") { push("ei".includes(n) ? "SS" : "kk", 0.8); continue; }
    if (c === "g") { push("kk", 0.8); continue; }
    if (c === "x") { push("kk", 0.6); push("SS", 0.7); continue; }
    if (c === "h") continue;
    if (MAP[c]) push(MAP[c], "pbm".includes(c) ? 0.95 : 0.75);
  }
  return out;
}
function textUnits(text, lang) {
  const units = [];
  for (const wd of tokenize(lang === "es" ? text : lipEn.preProcessText(text))) {
    if (lang === "es") units.push(...esVisemes(wd.w));
    else { const o = lipEn.wordsToVisemes(wd.w); o.visemes.forEach((v, i) => units.push({ v, d: o.durations[i] })); }
    units.push(wd.pause ? { pause: wd.pause } : { gap: 0.25 });   // tiny gap between words, real pause at punctuation
  }
  return units;
}
// Where in the clip he is actually making sound (10 ms frames), with short gaps bridged.
function voicedSegments(buffer) {
  const ch = buffer.getChannelData(0), hop = Math.max(1, Math.round(buffer.sampleRate * 0.01)), n = Math.floor(ch.length / hop);
  const env = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let j = i * hop; j < (i + 1) * hop; j++) s += ch[j] * ch[j]; env[i] = Math.sqrt(s / hop); }
  const sorted = Array.from(env).sort((a, b) => a - b), ref = sorted[Math.floor(n * 0.95)] || 1e-3, thr = ref * 0.07;
  const segs = []; let s = -1;
  for (let i = 0; i < n; i++) { const v = env[i] > thr; if (v && s < 0) s = i; if (!v && s >= 0) { segs.push([s, i]); s = -1; } }
  if (s >= 0) segs.push([s, n]);
  const merged = [];
  for (const g of segs) { const l = merged[merged.length - 1]; if (l && g[0] - l[1] < 10) l[1] = g[1]; else merged.push([...g]); }
  const out = merged.filter(g => g[1] - g[0] >= 4).map(g => [g[0] * 0.01, g[1] * 0.01]);
  return out.length ? out : [[0, buffer.duration]];
}
// Lays the mouth shapes over the voiced parts of the clip, sentence by sentence: each sentence/phrase break
// in the text is matched to one of the longest silences in the audio.
function alignTrack(units, segs) {
  const phrases = [[]], pauseW = [];
  for (const u of units) {
    if (u.pause) { if (phrases[phrases.length - 1].length) { phrases.push([]); pauseW.push(u.pause); } }
    else if (!u.gap) phrases[phrases.length - 1].push(u);
  }
  if (!phrases[phrases.length - 1].length) { phrases.pop(); pauseW.pop(); }
  if (!phrases.length) return [];
  const gaps = [];
  for (let i = 1; i < segs.length; i++) gaps.push({ i, len: segs[i][0] - segs[i - 1][1] });
  const big = gaps.filter(g => g.len > 0.14).sort((a, b) => b.len - a.len).slice(0, phrases.length - 1).sort((a, b) => a.i - b.i);
  const groups = phrases.slice(), gw = pauseW.slice();
  while (groups.length - 1 > big.length) {               // fewer silences than phrase breaks: merge at the weakest breaks
    let k = 0; for (let j = 1; j < gw.length; j++) if (gw[j] < gw[k]) k = j;
    groups.splice(k, 2, groups[k].concat(groups[k + 1])); gw.splice(k, 1);
  }
  const bounds = [0, ...big.map(g => g.i), segs.length], track = [];
  groups.forEach((g, gi) => {
    const range = segs.slice(bounds[gi], bounds[gi + 1]);
    if (!range.length) return;
    const voiced = range.reduce((a, s) => a + s[1] - s[0], 0), total = g.reduce((a, u) => a + u.d, 0) || 1;
    const at = (x) => { let acc = 0; for (const s of range) { const L = s[1] - s[0]; if (x <= acc + L) return s[0] + x - acc; acc += L; } return range[range.length - 1][1]; };
    let pos = 0;
    for (const u of g) { track.push({ v: u.v, t0: at(pos / total * voiced), t1: at((pos + u.d) / total * voiced) }); pos += u.d; }
  });
  return track;
}
function audioNow() { return Face._analyser ? Face._analyser.context.currentTime : 0; }

// He is about to say `text`; `buffer` is the exact audio and `startAt` the AudioContext time it starts.
function speak({ buffer, text, lang = "en", startAt }) {
  const track = alignTrack(textUnits(text, lang), voicedSegments(buffer));
  lip = { track, start: startAt, clock: "audio", end: buffer.duration, idx: 0 };
  startTalkLayer();
}
// No audio to analyse (browser voice, or voice off): pace the words at a normal speaking rate from now.
function speakEstimated({ text, lang = "en", rate = 1 }) {
  const units = textUnits(text, lang), track = [];
  let t = 0.05;
  for (const u of units) {
    if (u.pause) { t += u.pause > 0.75 ? 0.45 : 0.22; continue; }
    if (u.gap) { t += 0.03; continue; }
    const d = u.d * 0.072 / rate; track.push({ v: u.v, t0: t, t1: t + d }); t += d;
  }
  lip = { track, start: performance.now() / 1000, clock: "perf", end: t, idx: 0 };
  startTalkLayer();
}
function stopSpeech() { lip = null; stopTalkLayer(); }

function applyLips(level) {
  if (!lip) return 0;
  const t = (lip.clock === "audio" ? audioNow() : performance.now() / 1000) - lip.start;
  if (t > lip.end + 0.25) { lip = null; stopTalkLayer(); return 0; }
  if (t < -0.05) return 0;
  const tr = lip.track, ramp = 0.045;
  while (lip.idx < tr.length && tr[lip.idx].t1 + ramp < t) lip.idx++;
  let vowel = 0;
  for (let i = lip.idx; i < tr.length && tr[i].t0 - ramp < t; i++) {
    const u = tr[i], half = Math.min(ramp, (u.t1 - u.t0) / 2);
    const rise = Math.min(1, (t - (u.t0 - ramp)) / (ramp + half)), fall = Math.min(1, ((u.t1 + ramp) - t) / (ramp + half));
    let w = Math.max(0, Math.min(rise, fall)) * (VSTRENGTH[u.v] ?? 0.5);
    if (VOWEL[u.v]) { w *= lip.clock === "audio" ? 0.55 + 0.7 * Math.min(1, level * 1.6) : 0.9; vowel = Math.max(vowel, w); }
    if (w > 0) want("viseme_" + u.v, w);
  }
  want("jawOpen", vowel * 0.2);
  return vowel;
}

// =========================================================================== emotions
// Each emotion: face shapes, posture (head pitch, spine slump), gaze, blink rate, idle style, talking style.
const EMOTIONS = {
  neutral:    { m: {}, idle: "idle_neutral", talk: "talk_neutral" },
  calm:       { m: { mouthSmileLeft: 0.1, mouthSmileRight: 0.09 }, idle: "idle_relaxed", talk: "talk_relaxed" },
  amused:     { m: { mouthSmileLeft: 0.5, mouthSmileRight: 0.45, cheekSquintLeft: 0.35, cheekSquintRight: 0.3, eyeSquintLeft: 0.3, eyeSquintRight: 0.3 }, idle: "idle_relaxed", talk: "talk_relaxed" },
  happy:      { m: { mouthSmileLeft: 0.42, mouthSmileRight: 0.4, cheekSquintLeft: 0.25, cheekSquintRight: 0.22, browInnerUp: 0.1 }, idle: "idle_relaxed", talk: "talk_relaxed" },
  grateful:   { m: { mouthSmileLeft: 0.3, mouthSmileRight: 0.28, browInnerUp: 0.3, eyeSquintLeft: 0.15, eyeSquintRight: 0.15 }, idle: "idle_relaxed", talk: "talk_relaxed", pitch: 0.03 },
  hopeful:    { m: { browInnerUp: 0.3, mouthSmileLeft: 0.22, mouthSmileRight: 0.2 }, idle: "idle_relaxed", talk: "talk_relaxed" },
  anxious:    { m: { browInnerUp: 0.5, eyeWideLeft: 0.18, eyeWideRight: 0.18, mouthPressLeft: 0.3, mouthPressRight: 0.3, mouthStretchLeft: 0.1, mouthStretchRight: 0.1 }, idle: "idle_nervous", talk: "talk_neutral", blink: 1.8, away: 0.6 },
  worried:    { m: { browInnerUp: 0.4, mouthPressLeft: 0.18, mouthPressRight: 0.18, mouthFrownLeft: 0.1, mouthFrownRight: 0.1 }, idle: "idle_nervous", talk: "talk_neutral", blink: 1.4, away: 0.5 },
  sad:        { m: { browInnerUp: 0.6, mouthFrownLeft: 0.35, mouthFrownRight: 0.35, mouthShrugLower: 0.2, eyeSquintLeft: 0.1, eyeSquintRight: 0.1 }, idle: "idle_breathe", talk: "talk_sad", pitch: 0.12, slump: 0.07, down: 0.35, blink: 0.7, away: 0.6 },
  tearful:    { m: { browInnerUp: 0.8, mouthFrownLeft: 0.45, mouthFrownRight: 0.45, mouthShrugLower: 0.45, eyeSquintLeft: 0.35, eyeSquintRight: 0.35, cheekSquintLeft: 0.2, cheekSquintRight: 0.2, noseSneerLeft: 0.1, noseSneerRight: 0.1 }, idle: "idle_breathe", talk: "talk_sad", pitch: 0.15, slump: 0.09, down: 0.45, blink: 1.3, away: 0.7, tremble: 1 },
  irritated:  { m: { browDownLeft: 0.45, browDownRight: 0.45, mouthPressLeft: 0.3, mouthPressRight: 0.3, noseSneerLeft: 0.15, noseSneerRight: 0.15, eyeSquintLeft: 0.2, eyeSquintRight: 0.2 }, idle: "idle_nervous", talk: "talk_neutral", pitch: -0.03 },
  angry:      { m: { browDownLeft: 0.7, browDownRight: 0.7, mouthPressLeft: 0.4, mouthPressRight: 0.4, noseSneerLeft: 0.3, noseSneerRight: 0.3, eyeSquintLeft: 0.3, eyeSquintRight: 0.3, jawForward: 0.1 }, idle: "idle_nervous", talk: "talk_neutral", pitch: -0.05 },
  pain:       { m: { browDownLeft: 0.45, browDownRight: 0.45, browInnerUp: 0.35, eyeSquintLeft: 0.55, eyeSquintRight: 0.55, mouthStretchLeft: 0.3, mouthStretchRight: 0.3, cheekSquintLeft: 0.3, cheekSquintRight: 0.3, noseSneerLeft: 0.2, noseSneerRight: 0.2 }, idle: "idle_breathe", talk: "talk_sad", slump: 0.05, wince: 1 },
  tired:      { m: { eyeBlinkLeft: 0.3, eyeBlinkRight: 0.3, browInnerUp: 0.12, jawOpen: 0.03 }, idle: "idle_breathe", talk: "talk_sad", pitch: 0.05, slump: 0.05, blink: 0.6 },
  embarrassed:{ m: { mouthSmileLeft: 0.22, mouthSmileRight: 0.12, mouthPressLeft: 0.15, mouthPressRight: 0.15, browInnerUp: 0.22 }, idle: "idle_relaxed", talk: "talk_relaxed", down: 0.35, away: 0.7 },
  surprised:  { m: { eyeWideLeft: 0.45, eyeWideRight: 0.45, browInnerUp: 0.45, browOuterUpLeft: 0.45, browOuterUpRight: 0.45, jawOpen: 0.1 }, idle: "idle_neutral", talk: "talk_neutral", pitch: -0.04 },
  confused:   { m: { browInnerUp: 0.3, browDownLeft: 0.3, mouthPressLeft: 0.2, mouthLeft: 0.12 }, idle: "idle_neutral", talk: "talk_neutral", roll: 0.06 },
};
const emo = { name: "calm", intensity: 0.6, transient: null, until: 0 };
const blended = {};            // current blend of emotion face shapes
const posture = { pitch: 0, slump: 0, roll: 0, down: 0, away: 0.35, blink: 1, tremble: 0, wince: 0 };
let baseIdleName = "idle_relaxed";

function setEmotion(name, intensity = 0.6) {
  name = String(name || "").toLowerCase();
  if (!EMOTIONS[name]) return;
  emo.name = name; emo.intensity = Math.max(0.15, Math.min(1, +intensity || 0.6));
  setBaseIdle(EMOTIONS[name].idle);
}
// A nonverbal cue in his reply (e.g. "*laughs*", "*voice drops*") briefly colours the face.
function setMood(cue) {
  const s = String(cue || "").toLowerCase();
  let e = null;
  if (/laugh|chuckl|grin|amus|wink/.test(s)) e = "amused";
  else if (/smil|brighten|light up|warm/.test(s)) e = "happy";
  else if (/tear|voice (breaks|catches|cracks)|choke/.test(s)) e = "tearful";
  else if (/sigh|quiet|voice drops|looks? (away|down)|swallow|suspir|sad/.test(s)) e = "sad";
  else if (/winc|grimac|pain|shift.*uncomfort/.test(s)) e = "pain";
  else if (/frown|irrit|bristl/.test(s)) e = "irritated";
  else if (/nervous|fidget|anxious/.test(s)) e = "anxious";
  if (e) { emo.transient = e; emo.until = st.t + 6; }
}
// The gesture a nonverbal cue describes, if any (used when the reply's state names none).
function cueGesture(cue) {
  const s = String(cue || "").toLowerCase();
  if (/cough/.test(s)) return "cough";
  if (/sneez/.test(s)) return "sneeze";
  if (/rubs? (his |the )?(nose|eyes|face)|touch(es)? (his )?face/.test(s)) return "rub_nose";
  if (/scratch/.test(s)) return "scratch_head";
  if (/shrug/.test(s)) return "shrug";
  if (/yawn/.test(s)) return "yawn";
  if (/clears? (his )?throat/.test(s)) return "clear_throat";
  if (/sigh|suspir/.test(s)) return "sigh";
  if (/laugh|chuckl/.test(s)) return "laugh";
  if (/winc|grimac/.test(s)) return "wince";
  if (/nods?\b/.test(s)) return "nod";
  if (/shakes? (his )?head/.test(s)) return "shake_head";
  if (/looks? (away|out the window)/.test(s)) return "look_away";
  return null;
}

function setBaseIdle(name) {
  if (!mixer || !actions[name] || name === baseIdleName) return;
  const from = actions[baseIdleName], to = actions[name];
  to.reset().play();
  from.crossFadeTo(to, 1.6, false);
  baseIdleName = name;
}
let talkAction = null;
function startTalkLayer() {
  if (!mixer) return;
  const e = EMOTIONS[emo.transient && st.t < emo.until ? emo.transient : emo.name] || EMOTIONS.calm;
  const a = actions[e.talk] || actions.talk_neutral;
  if (!a) return;
  if (talkAction && talkAction !== a) talkAction.fadeOut(0.6);
  if (talkAction !== a) { a.reset(); a.time = Math.random() * a.getClip().duration * 0.8; a.weight = 0.75; a.play(); a.fadeIn(0.7); }
  talkAction = a;
}
function stopTalkLayer() { if (talkAction) { talkAction.fadeOut(0.9); talkAction = null; } }

// =========================================================================== gestures
const activeGestures = [];
let clipBusyUntil = 0;   // while a motion-capture gesture plays, the head follows it rather than the nurse
const GESTURES = {
  cough:        { clip: "cough", pre: true, beats: "cough" },
  clear_throat: { pre: true, proc: "clear_throat", dur: 1.1 },
  sneeze:       { pre: true, proc: "sneeze", dur: 2.3, thenClip: "touch_face", thenAt: 1.25 },
  rub_nose:     { clip: "touch_face" },
  touch_face:   { clip: "touch_face" },
  scratch_head: { clip: "scratch_head" },
  touch_hair:   { clip: "touch_hair" },
  yawn:         { clip: "yawn", pre: true, proc: "yawn" },
  shrug:        { clip: "shrug" },
  thoughtful:   { clip: "thoughtful", maxDur: 6 },
  look_away:    { clip: "look_around", maxDur: 4.5 },
  laugh:        { clip: "laugh", maxDur: 3, weight: 1.5 },
  nod:          { proc: "nod", dur: 0.8 },
  shake_head:   { proc: "shake", dur: 1.1 },
  wince:        { proc: "wince", dur: 0.9 },
  sigh:         { pre: true, proc: "sigh", dur: 1.6 },
};
const beats = {};   // clip name -> times (s) of the sharpest upper-body jolts, e.g. each cough
function analyseGestureBeats(clips) {
  for (const clip of clips) {
    const tr = clip.tracks.find(t => /Spine2\.quaternion$/.test(t.name)) || clip.tracks.find(t => /Neck\.quaternion$/.test(t.name));
    if (!tr) continue;
    const q0 = new THREE.Quaternion(), q1 = new THREE.Quaternion(), sp = [];
    for (let i = 1; i < tr.times.length; i++) {
      q0.fromArray(tr.values, (i - 1) * 4); q1.fromArray(tr.values, i * 4);
      sp.push({ t: tr.times[i], v: q0.angleTo(q1) / Math.max(1e-3, tr.times[i] - tr.times[i - 1]) });
    }
    const max = Math.max(...sp.map(s => s.v)), picks = [];
    for (const s of [...sp].sort((a, b) => b.v - a.v)) {
      if (s.v < max * 0.45 || picks.length >= 3) break;
      if (picks.every(p => Math.abs(p - s.t) > 0.35)) picks.push(s.t);
    }
    beats[clip.name] = picks.sort((a, b) => a - b);
  }
}
// Plays a gesture. Returns { pre, done }: "pre" gestures (cough, sneeze, sigh...) should finish before he speaks.
function gesture(name) {
  const g = GESTURES[String(name || "").toLowerCase()];
  if (!g || !Face.ready) return { pre: false, done: Promise.resolve() };
  const now = st.t;
  let dur = g.dur || 1;
  if (g.clip && actions[g.clip]) {
    const a = actions[g.clip], clipDur = a.getClip().duration;
    dur = Math.min(clipDur, g.maxDur || clipDur);
    a.reset(); a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = false; a.weight = g.weight || 10; a.play(); a.fadeIn(0.35);
    if (!g.weight) clipBusyUntil = Math.max(clipBusyUntil, now + dur);
    setTimeout(() => a.fadeOut(0.6), Math.max(0, dur - 0.6) * 1000);
    if (g.beats) for (const bt of beats[g.clip] || [0.8, 1.3]) activeGestures.push({ name: "cough_beat", start: now + bt - 0.06, end: now + bt + 0.4 }), sfx("cough", bt - 0.06);
  } else if (g.clip && !g.proc) dur = 1.2;
  if (g.proc) activeGestures.push({ name: g.proc, start: now, end: now + (g.dur || dur), dur: g.dur || dur });
  if (g.proc === "sneeze") sfx("sneeze", 0);
  if (g.proc === "sigh") sfx("sigh", 0.1);
  if (g.proc === "clear_throat") sfx("clear_throat", 0.1);
  if (g.thenClip && actions[g.thenClip]) setTimeout(() => {
    const a = actions[g.thenClip]; a.reset(); a.setLoop(THREE.LoopOnce, 1); a.weight = 8; a.play(); a.fadeIn(0.3);
    setTimeout(() => a.fadeOut(0.6), 2600);
  }, g.thenAt * 1000);
  const wait = g.pre ? (g.proc === "sneeze" ? 1.6 : g.beats ? Math.max(...(beats[g.clip] || [1.3])) + 0.5 : Math.min(dur, 2.2)) : 0;
  return { pre: !!g.pre, done: new Promise(r => setTimeout(r, wait * 1000)) };
}
// Face shapes and body jolts for the hand-made gestures.
function applyGestureFaces() {
  for (let i = activeGestures.length - 1; i >= 0; i--) {
    const g = activeGestures[i], t = st.t - g.start;
    if (st.t > g.end) { activeGestures.splice(i, 1); continue; }
    if (t < 0) continue;
    const p = g.dur ? t / g.dur : 0;
    switch (g.name) {
      case "cough_beat": {
        const k = Math.sin(Math.min(1, t / 0.4) * Math.PI);
        want("eyeSquintLeft", 0.7 * k); want("eyeSquintRight", 0.7 * k); want("eyeBlinkLeft", 0.5 * k); want("eyeBlinkRight", 0.5 * k);
        want("jawOpen", 0.35 * k); want("mouthFunnel", 0.3 * k); want("browDownLeft", 0.4 * k); want("browDownRight", 0.4 * k);
        if (t < 0.03) springs.pitch.v += 1.1, springs.spine.v += 0.6;
        break;
      }
      case "sneeze": {
        if (p < 0.6) {                                    // "ah... ah..." build-up
          const k = p / 0.6;
          want("eyeSquintLeft", 0.4 * k); want("eyeSquintRight", 0.4 * k); want("eyeBlinkLeft", 0.45 * k); want("eyeBlinkRight", 0.45 * k);
          want("jawOpen", 0.3 * k); want("viseme_aa", 0.35 * k); want("browInnerUp", 0.5 * k); want("noseSneerLeft", 0.35 * k); want("noseSneerRight", 0.35 * k);
          springs.pitch.target -= 0.16 * k;
        } else if (p < 0.75) {                            // "CHOO"
          want("eyeBlinkLeft", 1); want("eyeBlinkRight", 1); want("noseSneerLeft", 0.6); want("noseSneerRight", 0.6);
          want("viseme_U", 0.5); want("cheekSquintLeft", 0.5); want("cheekSquintRight", 0.5);
          if (!g.jolt) { g.jolt = true; springs.pitch.v += 3.2; springs.spine.v += 1.6; }
        } else {                                          // recovery, sniff
          const k = 1 - (p - 0.75) / 0.25;
          want("noseSneerLeft", 0.25 * k); want("noseSneerRight", 0.25 * k); want("eyeSquintLeft", 0.3 * k); want("eyeSquintRight", 0.3 * k);
        }
        break;
      }
      case "yawn": {
        const k = Math.sin(Math.min(1, t / 3.2) * Math.PI);
        want("jawOpen", 0.75 * k); want("viseme_O", 0.3 * k); want("eyeBlinkLeft", 0.85 * k); want("eyeBlinkRight", 0.85 * k);
        want("browInnerUp", 0.3 * k); want("eyeSquintLeft", 0.4 * k); want("eyeSquintRight", 0.4 * k);
        break;
      }
      case "sigh": {
        const k = Math.sin(Math.min(1, p) * Math.PI);
        want("browInnerUp", 0.35 * k); want("eyeBlinkLeft", 0.35 * k); want("eyeBlinkRight", 0.35 * k); want("jawOpen", 0.06 * k);
        springs.spine.target += (p < 0.4 ? -0.05 : 0.04) * k; springs.pitch.target += 0.05 * k;
        break;
      }
      case "clear_throat": {
        const k = Math.sin(Math.min(1, p) * Math.PI);
        want("mouthPressLeft", 0.4 * k); want("mouthPressRight", 0.4 * k); want("eyeSquintLeft", 0.25 * k); want("eyeSquintRight", 0.25 * k);
        if (!g.jolt && p > 0.15) { g.jolt = true; springs.pitch.v += 0.7; }
        break;
      }
      case "wince": {
        const k = Math.sin(Math.min(1, p) * Math.PI);
        want("eyeSquintLeft", 0.8 * k); want("eyeSquintRight", 0.8 * k); want("browDownLeft", 0.6 * k); want("browDownRight", 0.6 * k);
        want("mouthStretchLeft", 0.5 * k); want("mouthStretchRight", 0.5 * k); want("noseSneerLeft", 0.3 * k); want("noseSneerRight", 0.3 * k);
        if (!g.jolt) { g.jolt = true; springs.spine.v += 0.8; springs.roll.v += 0.6; }
        break;
      }
      case "nod": if (!g.jolt) { g.jolt = true; springs.pitch.v += 1.6; } break;
      case "shake": springs.yaw.target += Math.sin(t * 11) * 0.09 * (1 - p); break;
    }
  }
}

// --- synthesized gesture sounds (no recordings needed)
let sfxOut = null;
function sfxCtx() {
  const ctx = Face._analyser ? Face._analyser.context : null;
  if (!ctx) return null;
  if (!sfxOut || sfxOut.context !== ctx) { sfxOut = ctx.createGain(); sfxOut.gain.value = 0.55; sfxOut.connect(ctx.destination); }
  return ctx;
}
function noise(ctx, secs) {
  const b = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * secs), ctx.sampleRate), d = b.getChannelData(0);
  let last = 0; for (let i = 0; i < d.length; i++) { last = 0.7 * last + 0.3 * (Math.random() * 2 - 1); d[i] = last * 1.6; }   // softened white noise
  const s = ctx.createBufferSource(); s.buffer = b; return s;
}
function env(ctx, t, peak, attack, decay) { const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay); return g; }
function burst(ctx, t, { f1 = 900, f2 = 400, q = 0.9, peak = 0.8, attack = 0.012, decay = 0.28, voice = 140, vpeak = 0.1 } = {}) {
  const n = noise(ctx, attack + decay + 0.05), bp = ctx.createBiquadFilter();
  bp.type = "bandpass"; bp.Q.value = q; bp.frequency.setValueAtTime(f1, t); bp.frequency.exponentialRampToValueAtTime(f2, t + attack + decay);
  n.connect(bp).connect(env(ctx, t, peak, attack, decay)).connect(sfxOut); n.start(t);
  if (voice) {
    const o = ctx.createOscillator(), lp = ctx.createBiquadFilter();
    o.type = "sawtooth"; o.frequency.setValueAtTime(voice, t); o.frequency.exponentialRampToValueAtTime(voice * 0.65, t + decay);
    lp.type = "lowpass"; lp.frequency.value = 1100;
    o.connect(lp).connect(env(ctx, t, vpeak, attack + 0.01, decay * 0.8)).connect(sfxOut); o.start(t); o.stop(t + attack + decay + 0.05);
  }
}
function sfx(kind, delay) {
  const ctx = sfxCtx(); if (!ctx) return;
  const t = ctx.currentTime + Math.max(0, delay || 0);
  if (kind === "cough") { burst(ctx, t); burst(ctx, t + 0.17, { peak: 0.45, decay: 0.22, vpeak: 0.06 }); }
  else if (kind === "clear_throat") { burst(ctx, t, { f1: 500, f2: 300, peak: 0.25, attack: 0.04, decay: 0.18, voice: 105, vpeak: 0.14 }); burst(ctx, t + 0.26, { f1: 550, f2: 320, peak: 0.3, attack: 0.03, decay: 0.2, voice: 115, vpeak: 0.16 }); }
  else if (kind === "sigh") { burst(ctx, t, { f1: 700, f2: 350, q: 0.6, peak: 0.22, attack: 0.35, decay: 1.0, voice: 0 }); }
  else if (kind === "sneeze") {
    burst(ctx, t + 0.15, { f1: 1200, f2: 1600, q: 1.2, peak: 0.12, attack: 0.25, decay: 0.1, voice: 210, vpeak: 0.05 });   // "ah"
    burst(ctx, t + 0.6, { f1: 1300, f2: 1800, q: 1.2, peak: 0.18, attack: 0.3, decay: 0.1, voice: 230, vpeak: 0.07 });   // "ah"
    burst(ctx, t + 1.38, { f1: 4200, f2: 1500, q: 0.7, peak: 1.0, attack: 0.006, decay: 0.35, voice: 260, vpeak: 0.12 }); // "CHOO"
  }
}

// =========================================================================== physics and behaviour
// Damped springs (slightly under-damped) give head and body movement weight, overshoot and settle.
class Spring {
  constructor(k, zeta) { this.k = k; this.c = 2 * zeta * Math.sqrt(k); this.x = 0; this.v = 0; this.target = 0; }
  step(dt) { const n = Math.ceil(dt / 0.008); for (let i = 0; i < n; i++) { const h = dt / n, a = this.k * (this.target - this.x) - this.c * this.v; this.v += a * h; this.x += this.v * h; } return this.x; }
}
const springs = { yaw: new Spring(55, 0.62), pitch: new Spring(65, 0.5), roll: new Spring(45, 0.6), spine: new Spring(30, 0.55) };
const st = { t: 0, nextBlink: 1.5, blinkT: -1, doubleBlink: false, gazeX: 0, gazeY: 0, gazeTX: 0, gazeTY: 0, nextGaze: 1, nextNod: 2, nextFidget: 25, lastLevel: 0, beatCool: 0 };
const freq = new Uint8Array(512), wave = new Uint8Array(1024);
function noiseF(t, a, b, c) { return Math.sin(t * a) * 0.5 + Math.sin(t * b + 1.3) * 0.3 + Math.sin(t * c + 2.1) * 0.2; }

function update(dt) {
  st.t += dt;
  const t = st.t;
  if (mixer) mixer.update(dt);

  // --- how loud his voice is right now (for vowel openness and speech-beat head motion)
  let level = 0;
  const an = Face._analyser;
  if (an && lip && lip.clock === "audio") {
    an.getByteTimeDomainData(wave);
    let sum = 0; for (let i = 0; i < wave.length; i++) { const x = (wave[i] - 128) / 128; sum += x * x; }
    level = Math.min(1, Math.sqrt(sum / wave.length) * 5.5);
  }
  const vowel = applyLips(level);
  const talking = !!lip;

  // --- emotion: blend face shapes and posture toward the current emotion
  const eName = emo.transient && t < emo.until ? emo.transient : emo.name;
  const E = EMOTIONS[eName] || EMOTIONS.calm, I = emo.transient && t < emo.until ? 0.8 : emo.intensity;
  const k = Math.min(1, dt * 2.5);
  for (const n of new Set([...Object.keys(blended), ...Object.keys(E.m)])) blended[n] = (blended[n] || 0) + (((E.m[n] || 0) * I) - (blended[n] || 0)) * k;
  for (const n in blended) if (blended[n] > 0.003) want(n, blended[n] * (talking && /mouthSmile|mouthPress|mouthFrown/.test(n) ? 0.6 : 1));
  posture.pitch += (((E.pitch || 0) * I) - posture.pitch) * k;
  posture.slump += (((E.slump || 0) * I) - posture.slump) * k;
  posture.roll += (((E.roll || 0) * I) - posture.roll) * k;
  posture.down += (((E.down || 0) * I) - posture.down) * k;
  posture.away = E.away ?? 0.35; posture.blink = E.blink ?? 1;
  if (E.tremble) { const tr = (Math.sin(t * 31) * 0.5 + Math.sin(t * 47) * 0.5) * 0.12 * I; want("mouthShrugLower", Math.max(0, (blended.mouthShrugLower || 0) + tr)); }
  if (E.wince && !talking && Math.random() < dt * 0.06) gesture("wince");   // pain comes in waves
  if (Face._listening) { want("browOuterUpLeft", 0.1); want("browOuterUpRight", 0.1); }

  // --- blinking (rate follows the emotion; sometimes a double blink; blinks often come with gaze shifts)
  if (st.blinkT < 0 && t > st.nextBlink) st.blinkT = 0;
  if (st.blinkT >= 0) {
    st.blinkT += dt;
    const p = st.blinkT / 0.17, b = p < 0.45 ? p / 0.45 : Math.max(0, 1 - (p - 0.45) / 0.55);
    want("eyeBlinkLeft", b); want("eyeBlinkRight", b);
    if (p >= 1) {
      st.blinkT = -1;
      if (!st.doubleBlink && Math.random() < 0.12) { st.doubleBlink = true; st.nextBlink = t + 0.1; }
      else { st.doubleBlink = false; st.nextBlink = t + (1.6 + Math.random() * 4.2) / posture.blink; }
    }
  }

  // --- gaze: eye contact while listening, glances away while thinking, down when sad or embarrassed
  if (t > st.nextGaze) {
    const away = Face._listening ? 0.12 : talking ? Math.max(0.45, posture.away) : posture.away;
    if (Math.random() < away) { st.gazeTX = (Math.random() - 0.5) * 0.9; st.gazeTY = (Math.random() - 0.65) * 0.5; if (st.blinkT < 0 && Math.random() < 0.4) st.nextBlink = t; }
    else { st.gazeTX = (Math.random() - 0.5) * 0.08; st.gazeTY = (Math.random() - 0.5) * 0.06; }
    st.gazeTY -= posture.down * (Math.random() < 0.7 ? 1 : 0.3);
    st.nextGaze = t + 0.7 + Math.random() * 2.4;
  }
  st.gazeX += (st.gazeTX - st.gazeX) * Math.min(1, dt * 16);
  st.gazeY += (st.gazeTY - st.gazeY) * Math.min(1, dt * 16);
  const gx = st.gazeX, gy = st.gazeY;
  if (gx > 0) { want("eyeLookOutLeft", gx); want("eyeLookInRight", gx); } else { want("eyeLookInLeft", -gx); want("eyeLookOutRight", -gx); }
  if (gy > 0) { want("eyeLookUpLeft", gy); want("eyeLookUpRight", gy); } else { want("eyeLookDownLeft", -gy); want("eyeLookDownRight", -gy); }

  // --- head physics: drift + gaze follow + emotion posture + speech beats + listening nods, through springs
  if (talking && vowel > 0.45 && st.lastLevel < 0.3 && t > st.beatCool) { springs.pitch.v += 0.35 + Math.random() * 0.25; st.beatCool = t + 0.35; }   // emphasis
  st.lastLevel = vowel;
  if (Face._listening && t > st.nextNod) { springs.pitch.v += 0.9 + Math.random() * 0.5; st.nextNod = t + 2.2 + Math.random() * 3; }
  if (!talking && !Face._listening && t > st.nextFidget) { st.nextFidget = t + 25 + Math.random() * 35; idleFidget(); }
  // Look at the nurse (the camera), turning away with the eyes' glances; loosely during gestures so they read.
  const lookW = t < clipBusyUntil ? 0.2 : Face._listening ? 0.9 : talking ? 0.75 : 0.7;
  const lookAt = camera.position.clone().addScaledVector(side, -gx * 0.6).addScaledVector(up, gy * 0.4 - posture.down * 0.5);
  aimHead(lookAt, lookW);
  springs.yaw.target = noiseF(t, 0.31, 0.53, 0.97) * 0.04 + gx * 0.04;
  springs.pitch.target = noiseF(t + 7, 0.27, 0.61, 1.13) * 0.025 - gy * 0.03 + posture.pitch;
  springs.roll.target = noiseF(t + 3, 0.19, 0.43, 0.71) * 0.02 + (Face._listening ? 0.04 : 0) + posture.roll;
  springs.spine.target = posture.slump + Math.sin(t * 2 * Math.PI * 0.23) * 0.008;   // breathing
  applyGestureFaces();
  const yaw = springs.yaw.step(dt), pitch = springs.pitch.step(dt), roll = springs.roll.step(dt), spine = springs.spine.step(dt);
  nudge("Bip01 Head", yaw * 0.65, pitch * 0.65, roll * 0.7);
  nudge("Bip01 Neck", yaw * 0.35, pitch * 0.35, roll * 0.3);
  nudge("Bip01 Spine2", 0, spine * 0.6, 0);
  nudge("Bip01 Spine1", 0, spine * 0.4, 0);

  applyMorphs(dt);
}
// Every so often, while nobody is talking, he does something small.
function idleFidget() {
  const pick = ["rub_nose", "scratch_head", "touch_hair", "look_away", "sigh", "clear_throat"];
  if (EMOTIONS[emo.name]?.idle === "idle_breathe") pick.push("sigh", "wince");
  gesture(pick[Math.floor(Math.random() * pick.length)]);
}

function loop() {
  if (running || !Face.ready) return;
  running = true;
  const frame = () => {
    if (document.hidden) { running = false; return; }
    const dt = Math.min(clock.getDelta(), 0.1);
    if (container.clientWidth > 0) {
      update(dt);
      if (composer) composer.render(); else renderer.render(scene, camera);
    }
    requestAnimationFrame(frame);
  };
  clock.getDelta();
  requestAnimationFrame(frame);
}

// Announced last, so everything above is initialised before the page calls init().
window.dispatchEvent(new Event("ricardo-face-module"));
