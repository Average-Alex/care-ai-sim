// Ricardo's live 3D face and body.
//
// Model: assets/ricardo.glb (Microsoft Rocketbox Male_Adult_05, MIT; retextured: hospital gown, brown eyes).
// Motion: assets/anims.glb (Rocketbox seated motion capture, MIT): idles, touching the face, scratching the head,
//   yawning, shrugging, thinking, plus upper-body talking gestures.
// Lip-sync: the words being spoken are turned into mouth shapes (visemes) and timed against the pauses and
//   syllables of the actual audio clip, so the mouth follows the words rather than just the loudness.
// Expressions: emotions drive face shapes (amplified, slightly asymmetric, never perfectly still) plus the face
//   rig's bones, so smiles lift the cheeks, frowns pull the corners down and the lids follow the eyes.
// Living skin: a shader adds flushing (coughing fits, embarrassment, anger), crying (red eyes and nose, wet lids,
//   tear tracks running down the cheeks), pallor and sweat (pain), and warmer, translucent-looking shadows.
// Coughs and sneezes: his hand comes up to cover his mouth (arm IK); coughing fits with breaths in between and
//   body jolts, sneezes with the "ah... ah..." build-up, the jerk forward, a nose wipe and a sniff; synthesized
//   cough, sneeze, sniff, sigh and throat-clearing sounds.
// Also: breathing that follows his emotion, spring-based head physics, saccadic gaze, and a high-quality renderer
//   (shadows, ambient occlusion, anti-aliasing, skin sheen, eye catchlights) with a lighter "standard" mode.
// tools/face-preview.html shows every emotion and gesture on its own.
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
  emotionNames() { return Object.keys(EMOTIONS); },
  gestureNames() { return Object.keys(GESTURES); },
  debugMorphs() { return Object.assign({}, current); },   // read-only snapshot, for testing
  debugPose(m) { debugPin = m || null; },                  // hold these morph values every frame, for testing
  debugSet(k, v) {                                         // rendering switches, for testing
    if (k === "ao" && gtao) gtao.enabled = v;
    if (k === "still") debugStill = v;
    if (k === "faceBones") faceBoneScale = v;
    if (k === "hand") setHand(v || "fist", v ? 1 : 0, v === "fist" ? 1 : 0.4);
    if (k === "curlSign") CURL_SIGN = v;
    if (k === "skin") debugSkin = v;
    if (k === "skinDebug") skinU.uDebug.value = v ? 1 : 0;                       // e.g. { flush: 1 } overrides those skin effects
    if (k === "zoom") {                                   // move the camera toward his eyes by v metres
      const e = bones["Bip01 LEye"].getWorldPosition(new THREE.Vector3()).add(bones["Bip01 REye"].getWorldPosition(new THREE.Vector3())).multiplyScalar(0.5);
      camera.position.lerp(e, v / camera.position.distanceTo(e)); camera.lookAt(e.addScaledVector(up, -0.035));
    }
    if (k === "atc") hairMats.forEach(m => { m.alphaToCoverage = v; m.needsUpdate = true; });
    if (k === "alphaTest") hairMats.forEach(m => { m.alphaTest = v; m.needsUpdate = true; });
  },
  debugState() { return { emotion: emo.name, intensity: emo.intensity, idle: baseIdleName, lip: !!lip, gestures: activeGestures.map(g => g.name), t: +st.t.toFixed(2), sp: [springs.pitch.x, springs.spine.x, springs.yaw.x].map(v => +v.toFixed(3)), hand: +hand.w.toFixed(2), skin: Object.fromEntries(Object.entries(skinNow).map(([k, v]) => [k, +v.toFixed(2)])) }; },
};
window.RicardoFace = Face;

let renderer, scene, camera, clock, container, composer = null, gtao = null;
let model, mixer = null, actions = {}, meshes = [], bones = {}, hairMats = [];
let running = false, debugStill = false, debugSkin = null;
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
  } else {
    restingArms();
  }
  initFaceBones();
  initSkinRegions();
  initHands();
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
  const focus = h.clone().addScaledVector(up, 0.005);
  camera.position.copy(focus).addScaledVector(front, 1.2).addScaledVector(side, -0.1).addScaledVector(up, 0.015);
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
    skin.onBeforeCompile = skinShader;
    skinMesh = mesh;
    mesh.material = skin;
  } else if (/body/.test(name)) {
    mesh.material = new THREE.MeshPhysicalMaterial({ name, map: m.map, roughness: 0.92, metalness: 0, sheen: 0.6, sheenRoughness: 0.8, sheenColor: new THREE.Color(0xdde8f5), envMapIntensity: 0.5 });
  } else if (/opacity/.test(name)) {
    m.alphaTest = 0.4; m.alphaToCoverage = high; m.transparent = false; m.envMapIntensity = 0.4; m.roughness = 0.75;
    hairMats.push(m);
  }
}

// --- living skin: blood flow and moisture on top of the texture.
// Regions (cheeks, nose, eyes, lids, forehead) are soft spheres around the face rig's bones, measured in the
// mesh's bind pose, so they stay put however the face moves. Effects: flush (coughing, embarrassment, anger),
// crying (red rims around eyes and nose, bloodshot whites, wet lower lids, tear tracks running down the cheeks),
// pallor and sweat (pain, anxiety), and warmer, slightly translucent-looking shadows.
let skinMesh = null;
const skinU = {
  uEyeL: { value: new THREE.Vector3() }, uEyeR: { value: new THREE.Vector3() }, uNose: { value: new THREE.Vector3() },
  uCheekL: { value: new THREE.Vector3() }, uCheekR: { value: new THREE.Vector3() }, uLidL: { value: new THREE.Vector3() },
  uLidR: { value: new THREE.Vector3() }, uBrow: { value: new THREE.Vector3() }, uLip: { value: new THREE.Vector3() },
  uUp: { value: new THREE.Vector3(0, 1, 0) }, uLat: { value: new THREE.Vector3(1, 0, 0) }, uIOD: { value: 1 },
  uFlush: { value: 0 }, uCry: { value: 0 }, uPale: { value: 0 }, uSweat: { value: 0 }, uWetEyes: { value: 0 },
  uSclera: { value: 0 }, uDebug: { value: 0 }, uTearLen: { value: new THREE.Vector2(0, 0) }, uTearOn: { value: 0 }, uWarm: { value: 1 },
};
function skinShader(sh) {
  Object.assign(sh.uniforms, skinU);
  sh.vertexShader = sh.vertexShader
    .replace("#include <common>", "#include <common>\nvarying vec3 vBind;")
    .replace("#include <begin_vertex>", "#include <begin_vertex>\nvBind = position;");
  sh.fragmentShader = sh.fragmentShader
    .replace("#include <common>", `#include <common>
varying vec3 vBind;
uniform vec3 uEyeL, uEyeR, uNose, uCheekL, uCheekR, uLidL, uLidR, uBrow, uLip, uUp, uLat;
uniform float uDebug, uIOD, uFlush, uCry, uPale, uSweat, uWetEyes, uSclera, uTearOn, uWarm;
uniform vec2 uTearLen;
float blob(vec3 c, float r) { vec3 d = (vBind - c) / (r * uIOD); return exp(-dot(d, d)); }
float tearTrack(vec3 lid, float lat, float len) {
  vec3 d = (vBind - lid) / uIOD;
  float along = dot(d, -uUp), across = dot(d, uLat) * lat - 0.05 * along;   // runs down, drifting a little outward
  float w = 0.016 + 0.012 * along;
  return exp(-across * across / (w * w)) * smoothstep(-0.02, 0.06, along) * (1.0 - smoothstep(len - 0.06, len, along))
       * (1.0 + 1.5 * exp(-pow((along - len + 0.05) / 0.05, 2.0)));    // a bead at the leading edge
}
float skinSclera = 0.0, skinWet = 0.0;`)
    .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
{
  float cheeks = blob(uCheekL, 0.55) + blob(uCheekR, 0.55), nose = blob(uNose, 0.36), face = blob(uNose, 1.5);
  float eyes = blob(uEyeL, 0.4) + blob(uEyeR, 0.4), fore = blob(uBrow + uUp * 0.5 * uIOD, 0.7), lip = blob(uLip, 0.3);
  vec3 col = diffuseColor.rgb;
  float lum = dot(col, vec3(0.299, 0.587, 0.114)), chroma = max(col.r, max(col.g, col.b)) - min(col.r, min(col.g, col.b));
  skinSclera = (blob(uEyeL, 0.22) + blob(uEyeR, 0.22)) * smoothstep(0.12, 0.3, lum) * (1.0 - smoothstep(0.18, 0.35, chroma / max(1e-3, max(col.r, max(col.g, col.b)))));
  float skin = 1.0 - clamp(skinSclera, 0.0, 1.0);
  col *= mix(vec3(1.0), vec3(1.06, 0.66, 0.64), clamp(uFlush * (0.5 * face + 0.8 * cheeks + 0.6 * nose), 0.0, 1.0) * skin);
  col *= mix(vec3(1.0), vec3(1.05, 0.58, 0.58), clamp(uCry * (0.95 * eyes + 0.9 * nose), 0.0, 1.0) * skin);
  col = mix(col, col * vec3(1.0, 0.70, 0.70), clamp(skinSclera, 0.0, 1.0) * uSclera * 0.75);
  float l2 = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(col, vec3(l2) * vec3(1.06, 1.03, 0.96) * 1.06, uPale * 0.5 * face * skin);
  float wet = uWetEyes * (blob(uLidL, 0.12) + blob(uLidR, 0.12)) * skin
            + uTearOn * (tearTrack(uLidL, 1.0, uTearLen.x) + tearTrack(uLidR, -1.0, uTearLen.y));
  wet = clamp(wet, 0.0, 1.0);
  skinWet = wet;
  col *= 1.0 - 0.22 * wet;
  float sweat = clamp(uSweat * (fore + 0.5 * nose + 0.5 * lip), 0.0, 1.0);
  roughnessFactor = mix(roughnessFactor, 0.2, sweat);
  roughnessFactor = mix(roughnessFactor, 0.05, wet);
  if (uDebug > 0.5) col = vec3(cheeks, wet, clamp(skinSclera, 0.0, 1.0) + nose * 0.5);
  diffuseColor.rgb = col;
}`)
    .replace("#include <opaque_fragment>", `{
  // light that passes under the skin comes back redder: warm the shadows and the terminator a little
  float l = dot(outgoingLight, vec3(0.2126, 0.7152, 0.0722));
  outgoingLight = mix(outgoingLight, outgoingLight * vec3(1.12, 0.92, 0.84), uWarm * 0.5 * (1.0 - smoothstep(0.02, 0.35, l)) * (1.0 - clamp(skinSclera, 0.0, 1.0)));
  // a film of tears glints where the surface turns away from the viewer
  float ndv = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
  outgoingLight += skinWet * (0.05 + 0.5 * pow(1.0 - ndv, 3.0)) * vec3(0.95, 0.97, 1.0);
}
#include <opaque_fragment>`);
}
// Region centres in the head mesh's bind pose: the centroid of the vertices each face-rig bone moves (taken from
// the skin weights, so it doesn't depend on the file's coordinate conventions).
function initSkinRegions() {
  if (!skinMesh || !skinMesh.skeleton) return;
  const g = skinMesh.geometry, pos = g.attributes.position, si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
  if (!si || !sw) return;
  const sk = skinMesh.skeleton, idx = {}, sum = {}, wsum = {};
  const names = ["LEye", "REye", "MNose", "LCheek", "RCheek", "LEyeBlinkBottom", "REyeBlinkBottom", "MMiddleEyebrow", "MUpperLip", "MBottomLip"];
  for (const n of names) { const i = sk.bones.findIndex(b => b.name === "Bip01 " + n || b.name === ("Bip01 " + n).replace(/ /g, "_")); if (i >= 0) { idx[i] = n; sum[n] = new THREE.Vector3(); wsum[n] = 0; } }
  const v = new THREE.Vector3();
  for (let k = 0; k < pos.count; k++) for (let j = 0; j < 4; j++) {
    const n = idx[si.getComponent(k, j)], w = sw.getComponent(k, j);
    if (n && w > 0.3) { sum[n].addScaledVector(v.fromBufferAttribute(pos, k), w); wsum[n] += w; }
  }
  const p = {}; for (const n of names) p[n] = wsum[n] > 0 ? sum[n].divideScalar(wsum[n]) : null;
  if (Object.values(p).some(v => !v)) return;
  const U = skinU;
  U.uEyeL.value.copy(p.LEye); U.uEyeR.value.copy(p.REye); U.uNose.value.copy(p.MNose); U.uCheekL.value.copy(p.LCheek); U.uCheekR.value.copy(p.RCheek);
  U.uLidL.value.copy(p.LEyeBlinkBottom); U.uLidR.value.copy(p.REyeBlinkBottom); U.uBrow.value.copy(p.MMiddleEyebrow); U.uLip.value.copy(p.MUpperLip);
  U.uIOD.value = p.LEye.distanceTo(p.REye);
  const lat = p.LEye.clone().sub(p.REye).normalize();
  const upv = p.MMiddleEyebrow.clone().sub(p.MBottomLip); upv.addScaledVector(lat, -upv.dot(lat)).normalize();
  U.uLat.value.copy(lat); U.uUp.value.copy(upv);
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

// =========================================================================== hand to face (IK)
// Coughing and sneezing into the hand: a two-bone IK brings his right wrist to a point in front of his mouth
// (in his face's frame, so it follows the head), turns the hand to face him and curls the fingers.
const hand = { w: 0, wT: 0, off: new THREE.Vector3(), offT: new THREE.Vector3(), curl: 0, curlT: 0, pose: "fist", speed: 6 };
const HAND_POSES = {
  //            wrist offset from the mouth (m): x = his left, y = up, z = forward;   finger direction;   palm faces
  fist:   { off: [-0.03, -0.06, 0.085], fingers: [0.85, 0.3, -0.1], palm: [0, 0.2, -1] },
  cup:    { off: [-0.035, -0.085, 0.085], fingers: [0.7, 0.6, -0.05], palm: [0.15, 0, -1] },
  nose:   { off: [-0.06, -0.045, 0.085], fingers: [0.95, 0.2, -0.05], palm: [0, 0.35, -1] },
};
let handRest = null;
function initHands() {
  const b = (n) => bones["Bip01 R " + n];
  if (!b("UpperArm") || !b("Forearm") || !b("Hand") || !b("Finger2") || !b("Finger1") || !b("Finger4")) return;
  handRest = {
    fingers: [["Finger1", "Finger11", "Finger12"], ["Finger2", "Finger21", "Finger22"], ["Finger3", "Finger31", "Finger32"], ["Finger4", "Finger41", "Finger42"]]
      .map(ch => ch.map(n => b(n)).filter(Boolean)),
    thumb: ["Finger0", "Finger01", "Finger02"].map(n => b(n)).filter(Boolean),
  };
}
const _wp = (o, v = new THREE.Vector3()) => o.getWorldPosition(v);
function faceVec(a, headQ) { return new THREE.Vector3().addScaledVector(side, a[0]).addScaledVector(up, a[1]).addScaledVector(front, a[2]).applyQuaternion(headQ); }
function applyHand(dt) {
  if (!handRest) return;
  hand.w += (hand.wT - hand.w) * Math.min(1, dt * hand.speed);
  hand.off.lerp(hand.offT, Math.min(1, dt * 8));
  hand.curl += (hand.curlT - hand.curl) * Math.min(1, dt * 7);
  if (hand.w < 0.002) return;
  const w = hand.w * hand.w * (3 - 2 * hand.w);          // smoothstep: eases into and out of the pose
  const ua = bones["Bip01 R UpperArm"], fa = bones["Bip01 R Forearm"], hd = bones["Bip01 R Hand"];
  const headQ = bones["Bip01 Head"].getWorldQuaternion(new THREE.Quaternion()).multiply(headRestInv);
  const mouth = _wp(bones["Bip01 MUpperLip"]).add(_wp(bones["Bip01 MBottomLip"])).multiplyScalar(0.5);
  const goal = HAND_POSES[hand.pose] || HAND_POSES.fist, kp = Math.min(1, dt * 6);
  if (!hand.P) hand.P = { off: goal.off.slice(), fingers: goal.fingers.slice(), palm: goal.palm.slice() };
  const P = hand.P;
  for (const key of ["off", "fingers", "palm"]) for (let i = 0; i < 3; i++) P[key][i] += (goal[key][i] - P[key][i]) * (hand.w < 0.05 ? 1 : kp);
  const target = mouth.add(faceVec(P.off, headQ)).add(faceVec(hand.off.toArray(), headQ));
  // two-bone IK, elbow pointing down, out to his right and a little back
  const A = _wp(ua), B = _wp(fa), C = _wp(hd);
  const a = A.distanceTo(B), b = B.distanceTo(C);
  const toT = target.clone().sub(A); let d = toT.length();
  d = Math.min(Math.max(d, Math.abs(a - b) + 1e-3), (a + b) * 0.999);
  const dir = toT.normalize();
  const pole = up.clone().multiplyScalar(-1).addScaledVector(side, -0.7).addScaledVector(front, -0.2);
  pole.addScaledVector(dir, -pole.dot(dir)).normalize();
  const x = (a * a - b * b + d * d) / (2 * d), h = Math.sqrt(Math.max(0, a * a - x * x));
  const elbow = A.clone().addScaledVector(dir, x).addScaledVector(pole, h);
  const q1 = new THREE.Quaternion().setFromUnitVectors(B.clone().sub(A).normalize(), elbow.clone().sub(A).normalize());
  rotateWorld(ua, new THREE.Quaternion().slerp(q1, w));
  const B2 = _wp(fa), C2 = _wp(hd), wrist = A.clone().addScaledVector(dir, d);
  const q2 = new THREE.Quaternion().setFromUnitVectors(C2.clone().sub(B2).normalize(), wrist.sub(B2).normalize());
  rotateWorld(fa, new THREE.Quaternion().slerp(q2, w));
  // orient the hand: fingers and palm toward the wanted directions
  const fingerNow = _wp(bones["Bip01 R Finger2"]).sub(_wp(hd)).normalize();
  const across = _wp(bones["Bip01 R Finger1"]).sub(_wp(bones["Bip01 R Finger4"])).normalize();   // index -> little finger side
  const palmNow = new THREE.Vector3().crossVectors(fingerNow, across).normalize();
  const fW = faceVec(P.fingers, headQ).normalize(), pW = faceVec(P.palm, headQ);
  pW.addScaledVector(fW, -pW.dot(fW)).normalize();
  const basis = (f, p) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(f, p, new THREE.Vector3().crossVectors(f, p)));
  const qh = basis(fW, pW).multiply(basis(fingerNow, palmNow).invert());
  rotateWorld(hd, new THREE.Quaternion().slerp(qh, w));
  // curl the fingers toward the palm
  const k = hand.curl * w;
  if (k > 0.01) {
    const axis = _wp(bones["Bip01 R Finger1"]).sub(_wp(bones["Bip01 R Finger4"])).normalize();
    for (const ch of handRest.fingers) ch.forEach((bn, i) => rotateWorld(bn, new THREE.Quaternion().setFromAxisAngle(axis, CURL_SIGN * k * [1.15, 1.35, 0.9][i])));
    const ta = new THREE.Vector3().crossVectors(axis, palmNow).normalize();
    handRest.thumb.forEach((bn, i) => rotateWorld(bn, new THREE.Quaternion().setFromAxisAngle(ta, CURL_SIGN * k * [0.3, 0.5, 0.5][i])));
  }
}
let CURL_SIGN = -1;

// =========================================================================== morph targets
const target = {}, current = {};
let debugPin = null;
function want(name, value) { if (value > (target[name] || 0)) target[name] = Math.min(1, value); }
function applyMorphs(dt) {
  if (debugPin) { for (const k in target) delete target[k]; Object.assign(target, debugPin); dt = 1; }
  for (const n of new Set([...Object.keys(target), ...Object.keys(current)])) {
    const t = target[n] || 0, c = current[n] || 0;
    const speed = /^viseme_/.test(n) ? 45 : n === "jawOpen" ? 30 : /Blink/.test(n) ? 40 : 7;
    const next = c + (t - c) * Math.min(1, dt * speed);
    current[n] = next < 0.002 ? 0 : next;
    const out = current[n] * (GAIN[n] || 1);
    for (const m of meshes) { const i = m.morphTargetDictionary[n]; if (i !== undefined) m.morphTargetInfluences[i] = out; }
  }
  for (const k in target) delete target[k];
  applyFaceBones();
}
// This model's expression shapes are subtle; these gains make a value of 1 read as a full expression from across
// the bed. Eyelid, gaze, jaw and mouth shapes are left alone: they break when pushed past 1.
const GAIN = {
  browInnerUp: 1.25, browDownLeft: 1.6, browDownRight: 1.6, browOuterUpLeft: 1.5, browOuterUpRight: 1.5,
  mouthSmileLeft: 1.8, mouthSmileRight: 1.8, mouthFrownLeft: 1.8, mouthFrownRight: 1.8,
  mouthStretchLeft: 1.8, mouthStretchRight: 1.8, mouthPressLeft: 1.5, mouthPressRight: 1.5,
  mouthDimpleLeft: 1.6, mouthDimpleRight: 1.6, mouthShrugLower: 1.4, mouthShrugUpper: 1.4,
  noseSneerLeft: 1.7, noseSneerRight: 1.7, cheekSquintLeft: 1.5, cheekSquintRight: 1.5,
  mouthUpperUpLeft: 1.3, mouthUpperUpRight: 1.3,
};

// --- facial bones: the face rig's mouth-corner, cheek, brow and eyelid bones are skinned, so moving them
// adds what the blend shapes lack (a smile that lifts the cheeks, corners that really turn down, lids that
// follow the eyes). Offsets are in millimetres in his face's frame: x = to his left, y = up, z = forward.
const faceRest = {};          // bone -> rest position (parent space)
let headRestInv = null, faceBoneScale = 3;   // offsets below are tuned by eye at this scale
function initFaceBones() {
  for (const n of ["LMouthCorner", "RMouthCorner", "LCheek", "RCheek", "LInnerEyebrow", "RInnerEyebrow", "LOuterEyebrow", "ROuterEyebrow",
    "MMiddleEyebrow", "LEyeBlinkTop", "REyeBlinkTop", "LEyeBlinkBottom", "REyeBlinkBottom", "MNose", "MBottomLip", "MUpperLip"]) {
    const b = bones["Bip01 " + n]; if (b) faceRest[n] = b.position.clone();
  }
  headRestInv = bones["Bip01 Head"].getWorldQuaternion(new THREE.Quaternion()).invert();
}
const _fb = new THREE.Vector3(), _fq = new THREE.Quaternion(), _fs = new THREE.Vector3();
function faceOffsets() {
  const c = (n) => (current[n] || 0) * (GAIN[n] || 1) / 1.6;   // roughly 0..1 of a full expression
  const o = {}, add = (n, x, y, z) => { const v = o[n] || (o[n] = [0, 0, 0]); v[0] += x; v[1] += y; v[2] += z; };
  for (const [s, L] of [["Left", 1], ["Right", -1]]) {
    const side = L > 0 ? "L" : "R";
    const smile = c("mouthSmile" + s), frown = c("mouthFrown" + s), stretch = c("mouthStretch" + s), sq = c("cheekSquint" + s);
    add(side + "MouthCorner", L * (2.2 * smile + 2.4 * stretch), 3.2 * smile - 2.6 * frown - 0.6 * stretch, -1.4 * smile);
    add(side + "Cheek", L * 0.6 * smile, 2.4 * smile + 2.2 * sq, 0.6 * smile);
    add(side + "EyeBlinkBottom", 0, 0.9 * smile + 1.0 * sq, 0);
    const inner = c("browInnerUp"), down = c("browDown" + s), outer = c("browOuterUp" + s);
    add(side + "InnerEyebrow", -L * 1.2 * down, 2.6 * inner - 2.4 * down, 0.4 * down);
    add(side + "OuterEyebrow", 0, 2.4 * outer + 0.5 * inner - 1.2 * down, 0);
    // upper lid rides with the eye: down-gaze lowers it, up-gaze lifts it (stops the "staring" look)
    const ld = current["eyeLookDown" + s] || 0, lu = current["eyeLookUp" + s] || 0;
    add(side + "EyeBlinkTop", 0, -2.2 * ld + 1.2 * lu, 0);
    add(side + "EyeBlinkBottom", 0, -0.8 * ld + 0.6 * lu, 0);
  }
  add("MMiddleEyebrow", 0, 1.6 * c("browInnerUp") - 1.6 * (c("browDownLeft") + c("browDownRight")) / 2, 0);
  add("MNose", 0, 0.9 * (c("noseSneerLeft") + c("noseSneerRight")) / 2, 0);
  return o;
}
function applyFaceBones() {
  if (!headRestInv) return;
  const head = bones["Bip01 Head"];
  head.getWorldQuaternion(_fq).multiply(headRestInv);    // how far the head has turned since rest
  const o = faceOffsets();
  for (const n in faceRest) {
    const b = bones["Bip01 " + n], v = o[n];
    b.position.copy(faceRest[n]);
    if (v) {
      _fb.set(0, 0, 0).addScaledVector(side, v[0] * 0.001 * faceBoneScale).addScaledVector(up, v[1] * 0.001 * faceBoneScale).addScaledVector(front, v[2] * 0.001 * faceBoneScale).applyQuaternion(_fq);
      b.parent.getWorldQuaternion(_q).invert(); b.parent.getWorldScale(_fs);
      _fb.applyQuaternion(_q).divide(_fs);
      b.position.add(_fb);
    }
  }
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
// Each emotion: face shapes (0..1 = a full, readable expression), skin (flush, crying, pallor, sweat, wet eyes,
// bloodshot whites, running tears), breathing [rate Hz, depth], posture (head pitch, spine slump, roll), gaze,
// blink rate, idle style and talking style.
const EMOTIONS = {
  neutral:    { m: {}, idle: "idle_neutral", talk: "talk_neutral" },
  calm:       { m: { mouthSmileLeft: 0.16, mouthSmileRight: 0.11, cheekSquintLeft: 0.06, cheekSquintRight: 0.05 }, idle: "idle_relaxed", talk: "talk_relaxed" },
  amused:     { m: { mouthSmileLeft: 0.8, mouthSmileRight: 0.62, cheekSquintLeft: 0.55, cheekSquintRight: 0.45, eyeSquintLeft: 0.35, eyeSquintRight: 0.3, mouthDimpleLeft: 0.25 }, skin: { flush: 0.15 }, idle: "idle_relaxed", talk: "talk_relaxed", roll: 0.03 },
  happy:      { m: { mouthSmileLeft: 0.68, mouthSmileRight: 0.6, cheekSquintLeft: 0.45, cheekSquintRight: 0.4, eyeSquintLeft: 0.22, eyeSquintRight: 0.2, browInnerUp: 0.1 }, skin: { flush: 0.12 }, idle: "idle_relaxed", talk: "talk_relaxed" },
  grateful:   { m: { mouthSmileLeft: 0.48, mouthSmileRight: 0.4, cheekSquintLeft: 0.25, cheekSquintRight: 0.22, browInnerUp: 0.5, eyeSquintLeft: 0.18, eyeSquintRight: 0.18 }, skin: { wet: 0.35 }, idle: "idle_relaxed", talk: "talk_relaxed", pitch: 0.03 },
  hopeful:    { m: { browInnerUp: 0.45, browOuterUpLeft: 0.15, browOuterUpRight: 0.12, mouthSmileLeft: 0.32, mouthSmileRight: 0.25 }, idle: "idle_relaxed", talk: "talk_relaxed" },
  anxious:    { m: { browInnerUp: 0.8, eyeWideLeft: 0.28, eyeWideRight: 0.28, mouthPressLeft: 0.45, mouthPressRight: 0.4, mouthStretchLeft: 0.3, mouthStretchRight: 0.3, mouthRollLower: 0.15 }, skin: { pale: 0.25, sweat: 0.3 }, breath: [0.36, 1.15], idle: "idle_nervous", talk: "talk_neutral", blink: 1.8, away: 0.6 },
  worried:    { m: { browInnerUp: 0.7, browDownLeft: 0.12, browDownRight: 0.12, mouthPressLeft: 0.3, mouthPressRight: 0.28, mouthFrownLeft: 0.28, mouthFrownRight: 0.22 }, skin: { pale: 0.12 }, breath: [0.3, 1], idle: "idle_nervous", talk: "talk_neutral", blink: 1.4, away: 0.5 },
  sad:        { m: { browInnerUp: 0.9, mouthFrownLeft: 0.65, mouthFrownRight: 0.58, mouthShrugLower: 0.35, eyeSquintLeft: 0.12, eyeSquintRight: 0.12 }, skin: { wet: 0.4, cry: 0.15 }, breath: [0.19, 1.35], idle: "idle_breathe", talk: "talk_sad", pitch: 0.07, slump: 0.05, down: 0.25, blink: 0.7, away: 0.6 },
  tearful:    { m: { browInnerUp: 1, mouthFrownLeft: 0.78, mouthFrownRight: 0.7, mouthShrugLower: 0.6, mouthShrugUpper: 0.2, eyeSquintLeft: 0.4, eyeSquintRight: 0.38, cheekSquintLeft: 0.3, cheekSquintRight: 0.28, noseSneerLeft: 0.22, noseSneerRight: 0.2, mouthStretchLeft: 0.15, mouthStretchRight: 0.15 }, skin: { cry: 0.85, wet: 1, sclera: 0.6, flush: 0.25, tears: 1 }, breath: [0.3, 1.6], idle: "idle_breathe", talk: "talk_sad", pitch: 0.07, slump: 0.06, down: 0.3, blink: 1.3, away: 0.7, tremble: 1 },
  irritated:  { m: { browDownLeft: 0.6, browDownRight: 0.55, mouthPressLeft: 0.45, mouthPressRight: 0.4, noseSneerLeft: 0.25, noseSneerRight: 0.15, eyeSquintLeft: 0.25, eyeSquintRight: 0.25, mouthLeft: 0.1 }, skin: { flush: 0.25 }, idle: "idle_nervous", talk: "talk_neutral", pitch: -0.03 },
  angry:      { m: { browDownLeft: 0.92, browDownRight: 0.9, mouthPressLeft: 0.55, mouthPressRight: 0.55, noseSneerLeft: 0.45, noseSneerRight: 0.4, eyeSquintLeft: 0.3, eyeSquintRight: 0.3, jawForward: 0.15, mouthUpperUpLeft: 0.15, mouthUpperUpRight: 0.1 }, skin: { flush: 0.5 }, breath: [0.33, 1.4], idle: "idle_nervous", talk: "talk_neutral", pitch: -0.05 },
  pain:       { m: { browDownLeft: 0.6, browDownRight: 0.6, browInnerUp: 0.55, eyeSquintLeft: 0.6, eyeSquintRight: 0.55, mouthStretchLeft: 0.5, mouthStretchRight: 0.45, cheekSquintLeft: 0.4, cheekSquintRight: 0.35, noseSneerLeft: 0.35, noseSneerRight: 0.3, mouthUpperUpLeft: 0.15, mouthUpperUpRight: 0.15 }, skin: { pale: 0.45, sweat: 0.65, sclera: 0.15 }, breath: [0.42, 0.75], idle: "idle_breathe", talk: "talk_sad", slump: 0.05, wince: 1 },
  tired:      { m: { eyeBlinkLeft: 0.32, eyeBlinkRight: 0.36, browInnerUp: 0.15, jawOpen: 0.03, mouthFrownLeft: 0.12, mouthFrownRight: 0.1 }, skin: { pale: 0.2, sclera: 0.35 }, breath: [0.17, 1.3], idle: "idle_breathe", talk: "talk_sad", pitch: 0.05, slump: 0.05, blink: 0.6 },
  embarrassed:{ m: { mouthSmileLeft: 0.42, mouthSmileRight: 0.14, mouthPressLeft: 0.25, mouthPressRight: 0.25, browInnerUp: 0.35, mouthRollLower: 0.2 }, skin: { flush: 0.75 }, idle: "idle_relaxed", talk: "talk_relaxed", down: 0.35, away: 0.7 },
  surprised:  { m: { eyeWideLeft: 0.6, eyeWideRight: 0.6, browInnerUp: 0.7, browOuterUpLeft: 0.75, browOuterUpRight: 0.72, jawOpen: 0.14 }, breath: [0.3, 1.2], idle: "idle_neutral", talk: "talk_neutral", pitch: -0.04 },
  confused:   { m: { browInnerUp: 0.45, browDownLeft: 0.45, browOuterUpRight: 0.35, mouthPressLeft: 0.25, mouthLeft: 0.2, eyeSquintLeft: 0.2 }, idle: "idle_neutral", talk: "talk_neutral", roll: 0.07 },
};
const BASE_SKIN = { pale: 0.12 };   // four days after major surgery: a little washed out
const emo = { name: "calm", intensity: 0.6, transient: null, until: 0 };
const blended = {};            // current blend of emotion face shapes
const posture = { pitch: 0, slump: 0, roll: 0, down: 0, away: 0.35, blink: 1, tremble: 0, wince: 0 };
const skinNow = { flush: 0, cry: 0, pale: 0.12, sweat: 0, wet: 0, sclera: 0, tears: 0 };
const boost = { flush: 0, cry: 0, wet: 0, sclera: 0 };     // from gestures (a coughing fit leaves him red-faced), fades
const tears = { L: 0, R: 0, startR: 0 };
const breath = { phase: 0, rate: 0.23, depth: 1 };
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
  else if (/tear|cry|voice (breaks|catches|cracks)|choke/.test(s)) e = "tearful";
  else if (/blush|flush|embarrass/.test(s)) e = "embarrassed";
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
  if (/sniff/.test(s)) return "sniff";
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
  cough:        { pre: true, proc: "coughfit" },
  clear_throat: { pre: true, proc: "clear_throat", dur: 1.1 },
  sneeze:       { pre: true, proc: "sneeze", dur: 3.9 },
  sniff:        { proc: "sniff", dur: 0.8 },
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
const SNEEZE_AT = 1.5;              // the "choo", seconds into a sneeze
// Plays a gesture. Returns { pre, done }: "pre" gestures (cough, sneeze, sigh...) should finish before he speaks.
function gesture(name) {
  const g = GESTURES[String(name || "").toLowerCase()];
  if (!g || !Face.ready) return { pre: false, done: Promise.resolve() };
  const now = st.t;
  let dur = g.dur || 1, wait = 0;
  if (g.clip && actions[g.clip]) {
    const a = actions[g.clip], clipDur = a.getClip().duration;
    dur = Math.min(clipDur, g.maxDur || clipDur);
    a.reset(); a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = false; a.weight = g.weight || 10; a.play(); a.fadeIn(0.35);
    if (!g.weight) clipBusyUntil = Math.max(clipBusyUntil, now + dur);
    setTimeout(() => a.fadeOut(0.6), Math.max(0, dur - 0.6) * 1000);
    wait = Math.min(dur, 2.2);
  } else if (g.clip && !g.proc) dur = 1.2;
  if (g.proc === "coughfit") {
    // a fit of 2-4 coughs, each a little weaker, with a quick breath in before each
    const n = 2 + Math.floor(Math.random() * 3), coughs = [];
    let t = 0.6;
    for (let i = 0; i < n; i++) { coughs.push({ t, s: Math.max(0.45, 1 - i * 0.17) * (0.85 + Math.random() * 0.3) }); t += 0.34 + Math.random() * 0.2; }
    const last = coughs[n - 1].t;
    dur = last + 1.4; wait = last + 0.6;
    activeGestures.push({ name: "coughfit", start: now, end: now + dur, dur, coughs });
    coughs.forEach(c => sfx("cough", c.t - 0.03, c.s));
    sfx("inhale", 0.32, 0.6);
  } else if (g.proc) {
    activeGestures.push({ name: g.proc, start: now, end: now + dur, dur });
    if (!wait) wait = Math.min(dur, 2.2);
  }
  if (g.proc === "sneeze") { sfx("sneeze", 0); wait = SNEEZE_AT + 0.9; }
  if (g.proc === "sniff") sfx("sniff", 0.05);
  if (g.proc === "sigh") sfx("sigh", 0.1);
  if (g.proc === "clear_throat") sfx("clear_throat", 0.1);
  return { pre: !!g.pre, done: new Promise(r => setTimeout(r, (g.pre ? wait : 0) * 1000)) };
}
function squeezeEyes(k) {
  for (const s of ["Left", "Right"]) { want("eyeSquint" + s, 0.85 * k); want("eyeBlink" + s, 0.8 * k); want("browDown" + s, 0.7 * k); want("cheekSquint" + s, 0.55 * k); want("noseSneer" + s, 0.45 * k); }
}
function setHand(pose, w, curl, speed = 6) { hand.pose = pose; hand.wT = w; hand.curlT = curl; hand.speed = speed; }
// Face shapes, body jolts and hand moves for the hand-made gestures.
function applyGestureFaces(dt) {
  for (let i = activeGestures.length - 1; i >= 0; i--) {
    const g = activeGestures[i], t = st.t - g.start;
    if (st.t > g.end) { activeGestures.splice(i, 1); if (g.hand) setHand(hand.pose, 0, 0, 4); continue; }
    if (t < 0) continue;
    const p = g.dur ? t / g.dur : 0;
    switch (g.name) {
      case "coughfit": {
        g.hand = true;
        const last = g.coughs[g.coughs.length - 1].t;
        if (t < last + 0.5) setHand("fist", t > 0.1 ? 1 : 0, 1, 7); else setHand("fist", 0, 0, 3.5);
        springs.yaw.target -= 0.08 * hand.w; springs.pitch.target += 0.04 * hand.w;   // turns aside, chin down, into the fist
        let done = 0;
        for (const c of g.coughs) {
          const d = t - c.t;
          if (d >= 0) done++;
          if (d > -0.26 && d < 0) {                                   // quick breath in
            const k = 1 + d / 0.26;
            want("jawOpen", 0.14 * k); want("browInnerUp", 0.25 * k); springs.spine.target -= 0.035 * k; springs.pitch.target -= 0.04 * k;
          } else if (d >= 0 && d < 0.42) {                            // the cough itself
            const k = Math.sin(Math.min(1, d / 0.42) * Math.PI) * c.s;
            squeezeEyes(k); want("jawOpen", 0.32 * k); want("mouthFunnel", 0.25 * k); want("mouthStretchLeft", 0.3 * k); want("mouthStretchRight", 0.3 * k);
            if (!c.done) { c.done = true; springs.pitch.v += 1.0 * c.s; springs.spine.v += 0.55 * c.s; springs.roll.v += (Math.random() - 0.5) * 0.4; }
          }
        }
        boost.flush = Math.max(boost.flush, Math.min(0.8, 0.2 + 0.2 * done));
        if (done) { boost.sclera = Math.max(boost.sclera, 0.12 * done); boost.wet = Math.max(boost.wet, 0.15 * done); }
        break;
      }
      case "sneeze": {
        g.hand = true;
        const B = SNEEZE_AT;
        if (t < B) {                                                  // "ah... ah... ah..."
          const k = t / B, k2 = k * k, flutter = 0.5 + 0.5 * Math.sin(t * 26);
          for (const s of [0.2, 0.75, 1.2]) if (t >= s && !g["in" + s]) { g["in" + s] = true; springs.pitch.v -= 0.45; springs.spine.v -= 0.2; }
          springs.pitch.target -= 0.16 * k; springs.spine.target -= 0.03 * k;
          for (const s of ["Left", "Right"]) {
            want("eyeBlink" + s, 0.3 * k + 0.35 * k2 * flutter); want("eyeSquint" + s, 0.4 * k); want("noseSneer" + s, 0.7 * k);
            want("mouthUpperUp" + s, 0.35 * k); want("cheekSquint" + s, 0.3 * k); want("browOuterUp" + s, 0.35 * k);
          }
          want("browInnerUp", 0.75 * k); want("jawOpen", 0.35 * k); want("viseme_aa", 0.3 * k);
          if (t > 0.6) setHand("cup", 1, 0.3, 4.5);
        } else if (t < B + 0.4) {                                     // "CHOO"
          const k = 1 - (t - B) / 0.4 * 0.4;
          squeezeEyes(k); want("eyeBlinkLeft", 1); want("eyeBlinkRight", 1);
          want("mouthFunnel", 0.4 * k); want("viseme_U", 0.5 * k); want("mouthPucker", 0.3 * k);
          if (!g.jolt) { g.jolt = true; springs.pitch.v += 2.2; springs.spine.v += 1.1; springs.roll.v += 0.35; }
          setHand("cup", 1, 0.3, 9);
        } else {                                                      // recovery: wipe the nose, sniff
          const r = Math.min(1, (t - B - 0.4) / (g.dur - B - 0.4));
          for (const s of ["Left", "Right"]) { want("eyeSquint" + s, 0.35 * (1 - r)); want("noseSneer" + s, 0.35 * (1 - r)); }
          if (t < B + 1.5) { setHand("nose", 1, 0.55, 5); hand.offT.set(Math.sin(t * 12) * 0.018, Math.sin(t * 24) * 0.004, 0); }
          else { setHand("nose", 0, 0, 3.5); hand.offT.set(0, 0, 0); }
          boost.cry = Math.max(boost.cry, 0.3); boost.wet = Math.max(boost.wet, 0.5); boost.flush = Math.max(boost.flush, 0.3); boost.sclera = Math.max(boost.sclera, 0.25);
        }
        break;
      }
      case "sniff": {
        const k = Math.sin(Math.min(1, p) * Math.PI);
        want("noseSneerLeft", 0.45 * k); want("noseSneerRight", 0.45 * k); want("mouthPressLeft", 0.2 * k); want("mouthPressRight", 0.2 * k);
        if (!g.jolt && p > 0.1) { g.jolt = true; springs.pitch.v -= 0.5; }
        break;
      }
      case "yawn": {
        const k = Math.sin(Math.min(1, t / 3.2) * Math.PI);
        want("jawOpen", 0.75 * k); want("viseme_O", 0.3 * k); want("eyeBlinkLeft", 0.85 * k); want("eyeBlinkRight", 0.85 * k);
        want("browInnerUp", 0.3 * k); want("eyeSquintLeft", 0.4 * k); want("eyeSquintRight", 0.4 * k);
        boost.wet = Math.max(boost.wet, 0.4 * k);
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
        squeezeEyes(0.8 * k); want("mouthStretchLeft", 0.6 * k); want("mouthStretchRight", 0.6 * k); want("mouthUpperUpLeft", 0.3 * k); want("mouthUpperUpRight", 0.3 * k);
        if (!g.jolt) { g.jolt = true; springs.spine.v += 0.8; springs.roll.v += 0.6; boost.flush = Math.max(boost.flush, 0.1); }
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
function noise(ctx, secs, soft = 0.7) {
  const b = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * secs), ctx.sampleRate), d = b.getChannelData(0);
  let last = 0; for (let i = 0; i < d.length; i++) { last = soft * last + (1 - soft) * (Math.random() * 2 - 1); d[i] = last * (1 + soft * 2); }
  const s = ctx.createBufferSource(); s.buffer = b; return s;
}
function env(ctx, t, peak, attack, decay) { const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay); return g; }
function filt(ctx, type, f, q = 1) { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; }
function burst(ctx, t, { f1 = 900, f2 = 400, q = 0.9, peak = 0.8, attack = 0.012, decay = 0.28, voice = 140, vpeak = 0.1, out = sfxOut } = {}) {
  const n = noise(ctx, attack + decay + 0.05), bp = ctx.createBiquadFilter();
  bp.type = "bandpass"; bp.Q.value = q; bp.frequency.setValueAtTime(f1, t); bp.frequency.exponentialRampToValueAtTime(f2, t + attack + decay);
  n.connect(bp).connect(env(ctx, t, peak, attack, decay)).connect(out); n.start(t);
  if (voice) {
    const o = ctx.createOscillator(), lp = ctx.createBiquadFilter();
    o.type = "sawtooth"; o.frequency.setValueAtTime(voice, t); o.frequency.exponentialRampToValueAtTime(voice * 0.65, t + decay);
    lp.type = "lowpass"; lp.frequency.value = 1100;
    o.connect(lp).connect(env(ctx, t, vpeak, attack + 0.01, decay * 0.8)).connect(out); o.start(t); o.stop(t + attack + decay + 0.05);
  }
}
// One cough into the fist: an explosive burst of air through the throat, a thump from the chest and a short
// voiced "uh", all a little muffled by the hand. Each one is slightly different.
function coughSound(ctx, t, s) {
  const out = filt(ctx, "lowpass", 2400 + Math.random() * 600, 0.7); out.connect(sfxOut);
  const dur = 0.2 + 0.1 * s + Math.random() * 0.05, f = 0.9 + Math.random() * 0.25;
  burst(ctx, t, { f1: 1500 * f, f2: 650 * f, q: 1.3, peak: 0.95 * s, attack: 0.005, decay: dur, voice: 0, out });
  burst(ctx, t, { f1: 520 * f, f2: 380 * f, q: 2.2, peak: 0.5 * s, attack: 0.006, decay: dur * 0.8, voice: 0, out });
  const th = noise(ctx, 0.2, 0.9), lp = filt(ctx, "lowpass", 260);
  th.connect(lp).connect(env(ctx, t, 0.9 * s, 0.004, 0.11)).connect(out); th.start(t);
  const o = ctx.createOscillator(), f0 = (110 + Math.random() * 30);
  o.type = "sawtooth"; o.frequency.setValueAtTime(f0, t + 0.02); o.frequency.exponentialRampToValueAtTime(f0 * 0.72, t + dur);
  const formant = filt(ctx, "bandpass", 620 * f, 2.5);
  o.connect(formant).connect(env(ctx, t + 0.02, 0.35 * s, 0.025, dur * 0.75)).connect(out); o.start(t + 0.02); o.stop(t + dur + 0.1);
}
function breathIn(ctx, t, s, len = 0.25) {
  const n = noise(ctx, len + 0.1, 0.5), bp = filt(ctx, "bandpass", 1800, 0.7);
  n.connect(bp).connect(env(ctx, t, 0.16 * s, len * 0.8, len * 0.25)).connect(sfxOut); n.start(t);
}
function sneezeSound(ctx, t) {
  const out = filt(ctx, "lowpass", 4200, 0.7); out.connect(sfxOut);
  [[0.2, 0.32, 175], [0.75, 0.36, 195], [1.2, 0.3, 225]].forEach(([at, len, f0], i) => {      // "ah... ah... ah..."
    breathIn(ctx, t + at, 0.7 + i * 0.25, len);
    const o = ctx.createOscillator(); o.type = "sawtooth";
    o.frequency.setValueAtTime(f0, t + at); o.frequency.exponentialRampToValueAtTime(f0 * 1.25, t + at + len);
    o.connect(filt(ctx, "bandpass", 850, 3)).connect(env(ctx, t + at + 0.05, 0.05 + i * 0.03, len * 0.6, len * 0.4)).connect(out);
    o.start(t + at); o.stop(t + at + len + 0.1);
  });
  const c = t + SNEEZE_AT;                                                                 // "CHOO"
  burst(ctx, c, { f1: 4500, f2: 1800, q: 0.6, peak: 1.0, attack: 0.004, decay: 0.38, voice: 0, out });
  burst(ctx, c, { f1: 2200, f2: 900, q: 1.0, peak: 0.6, attack: 0.006, decay: 0.3, voice: 0, out });
  const o = ctx.createOscillator(); o.type = "sawtooth"; o.frequency.setValueAtTime(240, c + 0.03); o.frequency.exponentialRampToValueAtTime(150, c + 0.3);
  o.connect(filt(ctx, "bandpass", 420, 3)).connect(env(ctx, c + 0.03, 0.16, 0.02, 0.25)).connect(out); o.start(c); o.stop(c + 0.4);
  sniffSound(ctx, c + 0.95);
}
function sniffSound(ctx, t) {
  for (const [at, len] of [[0, 0.16], [0.24, 0.2]]) {
    const n = noise(ctx, len + 0.05, 0.3), bp = filt(ctx, "bandpass", 3200, 1.2);
    n.connect(bp).connect(env(ctx, t + at, 0.2, len * 0.7, len * 0.3)).connect(sfxOut); n.start(t + at);
  }
}
function sfx(kind, delay, s = 1) {
  const ctx = sfxCtx(); if (!ctx) return;
  const t = ctx.currentTime + Math.max(0, delay || 0);
  if (kind === "cough") coughSound(ctx, t, s);
  else if (kind === "inhale") breathIn(ctx, t, s);
  else if (kind === "sneeze") sneezeSound(ctx, t);
  else if (kind === "sniff") sniffSound(ctx, t);
  else if (kind === "clear_throat") { burst(ctx, t, { f1: 500, f2: 300, peak: 0.25, attack: 0.04, decay: 0.18, voice: 105, vpeak: 0.14 }); burst(ctx, t + 0.26, { f1: 550, f2: 320, peak: 0.3, attack: 0.03, decay: 0.2, voice: 115, vpeak: 0.16 }); }
  else if (kind === "sigh") { burst(ctx, t, { f1: 700, f2: 350, q: 0.6, peak: 0.22, attack: 0.35, decay: 1.0, voice: 0 }); }
}

// =========================================================================== physics and behaviour
// Damped springs (slightly under-damped) give head and body movement weight, overshoot and settle.
class Spring {
  constructor(k, zeta) { this.k = k; this.c = 2 * zeta * Math.sqrt(k); this.x = 0; this.v = 0; this.target = 0; }
  step(dt) { const n = Math.ceil(dt / 0.008); for (let i = 0; i < n; i++) { const h = dt / n, a = this.k * (this.target - this.x) - this.c * this.v; this.v += a * h; this.x += this.v * h; } return this.x; }
}
const springs = { yaw: new Spring(55, 0.62), pitch: new Spring(65, 0.5), roll: new Spring(45, 0.6), spine: new Spring(30, 0.55) };
const st = { t: 0, nextBlink: 1.5, blinkT: -1, doubleBlink: false, gazeX: 0, gazeY: 0, gazeTX: 0, gazeTY: 0, nextGaze: 1, nextMicro: 0.4, microX: 0, microY: 0, nextNod: 2, nextFidget: 25, lastLevel: 0, beatCool: 0 };
const wave = new Uint8Array(1024);
function noiseF(t, a, b, c) { return Math.sin(t * a) * 0.5 + Math.sin(t * b + 1.3) * 0.3 + Math.sin(t * c + 2.1) * 0.2; }
const shapeSeed = {}; let seedN = 0;
const seed = (n) => shapeSeed[n] ?? (shapeSeed[n] = (seedN++ * 2.399) % 6.283);

function update(dt) {
  if (debugStill) { applyMorphs(dt); return; }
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

  // --- emotion: blend face shapes and posture toward the current emotion. Every shape drifts a little on its own
  // and the left side leads slightly, so the face is never perfectly still or perfectly symmetrical.
  const eName = emo.transient && t < emo.until ? emo.transient : emo.name;
  const E = EMOTIONS[eName] || EMOTIONS.calm, I = emo.transient && t < emo.until ? 0.8 : emo.intensity;
  const k = Math.min(1, dt * 2.5);
  for (const n of new Set([...Object.keys(blended), ...Object.keys(E.m)])) blended[n] = (blended[n] || 0) + (((E.m[n] || 0) * I) - (blended[n] || 0)) * k;
  for (const n in blended) {
    if (blended[n] <= 0.003) continue;
    const life = 1 + 0.12 * noiseF(t * 0.8 + seed(n), 0.9, 1.7, 2.9) + (/Left$/.test(n) ? 0.04 : /Right$/.test(n) ? -0.04 : 0);
    want(n, blended[n] * life * (talking && /mouthSmile|mouthPress|mouthFrown|mouthRoll/.test(n) ? 0.7 : 1));
  }
  posture.pitch += (((E.pitch || 0) * I) - posture.pitch) * k;
  posture.slump += (((E.slump || 0) * I) - posture.slump) * k;
  posture.roll += (((E.roll || 0) * I) - posture.roll) * k;
  posture.down += (((E.down || 0) * I) - posture.down) * k;
  posture.away = E.away ?? 0.35; posture.blink = E.blink ?? 1;
  if (E.tremble) { const tr = (Math.sin(t * 31) * 0.5 + Math.sin(t * 47) * 0.5) * 0.12 * I; want("mouthShrugLower", Math.max(0, (blended.mouthShrugLower || 0) + tr)); }
  if (E.wince && !talking && Math.random() < dt * 0.06) gesture("wince");   // pain comes in waves
  if (Face._listening) { want("browOuterUpLeft", 0.12); want("browOuterUpRight", 0.1); want("browInnerUp", 0.08); }

  // --- skin: blood and moisture change slowly (tears and wet eyes linger)
  for (const key in boost) boost[key] *= Math.exp(-dt / 6);
  const sk = E.skin || {};
  const goal = {
    flush: (sk.flush || 0) * I + boost.flush, cry: (sk.cry || 0) * I + boost.cry, pale: Math.max(BASE_SKIN.pale, (sk.pale || 0) * I) * (1 - Math.min(1, boost.flush)),
    sweat: (sk.sweat || 0) * I, wet: Math.max((sk.wet || 0) * I, boost.wet), sclera: Math.max((sk.sclera || 0) * I, boost.sclera), tears: sk.tears && I > 0.35 ? 1 : 0,
  };
  if (debugSkin) Object.assign(goal, debugSkin);
  for (const key in skinNow) {
    const rate = key === "tears" || key === "wet" ? (goal[key] > skinNow[key] ? 0.5 : 0.08) : key === "flush" ? (goal[key] > skinNow[key] ? 1.2 : 0.25) : 0.4;
    skinNow[key] += (Math.min(1, goal[key]) - skinNow[key]) * Math.min(1, dt * rate);
  }
  if (goal.tears) {                                     // tears well up, then run down one cheek and later the other
    if (!tears.startR) tears.startR = t + 1.5 + Math.random() * 2;
    tears.L = Math.min(1.9, tears.L + dt * (0.05 + 0.08 * Math.max(0, Math.sin(t * 0.7)) ));
    if (t > tears.startR) tears.R = Math.min(1.9, tears.R + dt * (0.04 + 0.07 * Math.max(0, Math.sin(t * 0.6 + 2))));
  } else if (skinNow.tears < 0.02) { tears.L = tears.R = 0; tears.startR = 0; }
  if (debugSkin) { for (const key in skinNow) if (key in debugSkin) skinNow[key] = debugSkin[key]; if (debugSkin.tearLen) { tears.L = tears.R = debugSkin.tearLen; } }
  skinU.uFlush.value = skinNow.flush; skinU.uCry.value = skinNow.cry; skinU.uPale.value = skinNow.pale; skinU.uSweat.value = skinNow.sweat;
  skinU.uWetEyes.value = skinNow.wet; skinU.uSclera.value = skinNow.sclera; skinU.uTearOn.value = skinNow.tears; skinU.uTearLen.value.set(tears.L, tears.R);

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

  // --- gaze: eye contact while listening, glances away while thinking, down when sad or embarrassed; quick
  // saccades between points plus tiny micro-saccades while holding one
  if (t > st.nextGaze) {
    const away = Face._listening ? 0.12 : talking ? Math.max(0.45, posture.away) : posture.away;
    if (Math.random() < away) { st.gazeTX = (Math.random() - 0.5) * 0.9; st.gazeTY = (Math.random() - 0.65) * 0.5; if (st.blinkT < 0 && Math.random() < 0.4) st.nextBlink = t; }
    else { st.gazeTX = (Math.random() - 0.5) * 0.08; st.gazeTY = (Math.random() - 0.5) * 0.06; }
    st.gazeTY -= posture.down * (Math.random() < 0.7 ? 1 : 0.3);
    st.nextGaze = t + 0.7 + Math.random() * 2.4;
  }
  if (t > st.nextMicro) { st.microX = (Math.random() - 0.5) * 0.035; st.microY = (Math.random() - 0.5) * 0.025; st.nextMicro = t + 0.25 + Math.random() * 0.5; }
  st.gazeX += (st.gazeTX + st.microX - st.gazeX) * Math.min(1, dt * 22);
  st.gazeY += (st.gazeTY + st.microY - st.gazeY) * Math.min(1, dt * 22);
  const gx = st.gazeX, gy = st.gazeY;
  if (gx > 0) { want("eyeLookOutLeft", gx); want("eyeLookInRight", gx); } else { want("eyeLookInLeft", -gx); want("eyeLookOutRight", -gx); }
  if (gy > 0) { want("eyeLookUpLeft", gy); want("eyeLookUpRight", gy); } else { want("eyeLookDownLeft", -gy); want("eyeLookDownRight", -gy); }

  // --- breathing: rate and depth follow the emotion (fast and shallow in pain, slow and deep when sad)
  const [bRate, bDepth] = E.breath || [0.23, 1];
  breath.rate += (bRate - breath.rate) * Math.min(1, dt * 0.5); breath.depth += (bDepth - breath.depth) * Math.min(1, dt * 0.5);
  breath.phase += dt * 2 * Math.PI * breath.rate;
  const inhale = Math.sin(breath.phase) * 0.5 + 0.5;           // 0 = out, 1 = in
  if (breath.rate > 0.33 && !talking) want("jawOpen", 0.03 + 0.03 * inhale);   // breathing through the mouth

  // --- head physics: drift + gaze follow + emotion posture + speech beats + listening nods, through springs
  if (talking && vowel > 0.45 && st.lastLevel < 0.3 && t > st.beatCool) { springs.pitch.v += 0.35 + Math.random() * 0.25; st.beatCool = t + 0.35; }   // emphasis
  st.lastLevel = vowel;
  if (Face._listening && t > st.nextNod) { springs.pitch.v += 0.9 + Math.random() * 0.5; st.nextNod = t + 2.2 + Math.random() * 3; }
  if (!talking && !Face._listening && t > st.nextFidget) { st.nextFidget = t + 25 + Math.random() * 35; idleFidget(); }
  // Look at the nurse (the camera), turning away with the eyes' glances; loosely during gestures so they read.
  const lookW = (t < clipBusyUntil ? 0.2 : Face._listening ? 0.9 : talking ? 0.75 : 0.7) * (1 - 0.25 * hand.w);
  const lookAt = camera.position.clone().addScaledVector(side, -gx * 0.6).addScaledVector(up, gy * 0.4 - posture.down * 0.3);
  aimHead(lookAt, lookW);
  springs.yaw.target = noiseF(t, 0.31, 0.53, 0.97) * 0.04 + gx * 0.04;
  springs.pitch.target = noiseF(t + 7, 0.27, 0.61, 1.13) * 0.025 - gy * 0.03 + posture.pitch - (inhale - 0.5) * 0.008 * breath.depth;
  springs.roll.target = noiseF(t + 3, 0.19, 0.43, 0.71) * 0.02 + (Face._listening ? 0.04 : 0) + posture.roll;
  springs.spine.target = posture.slump - (inhale - 0.5) * 0.022 * breath.depth;
  applyGestureFaces(dt);
  const yaw = springs.yaw.step(dt), pitch = springs.pitch.step(dt), roll = springs.roll.step(dt), spine = springs.spine.step(dt);
  nudge("Bip01 Head", yaw * 0.65, pitch * 0.65, roll * 0.7);
  nudge("Bip01 Neck", yaw * 0.35, pitch * 0.35, roll * 0.3);
  nudge("Bip01 Spine2", 0, spine * 0.6, 0);
  nudge("Bip01 Spine1", 0, spine * 0.4, 0);
  const sh = (inhale - 0.5) * 0.03 * breath.depth;              // shoulders rise as he breathes in
  nudge("Bip01 L Clavicle", 0, 0, -sh); nudge("Bip01 R Clavicle", 0, 0, sh);
  applyHand(dt);

  applyMorphs(dt);
}
// Every so often, while nobody is talking, he does something small.
function idleFidget() {
  const pick = ["rub_nose", "scratch_head", "touch_hair", "look_away", "sigh", "clear_throat", "sniff"];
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
