// Ricardo's live 3D face: loads assets/ricardo.glb (Microsoft Rocketbox Male_Adult_05, MIT licence, retextured
// with a hospital gown and brown eyes) and animates it: lip-sync from his voice audio, blinking, gaze, breathing,
// small head movements, moods, and an attentive "listening" state.
// The page's classic script talks to it through window.RicardoFace.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

const MODEL_URL = new URL("./ricardo.glb", import.meta.url).href;

const Face = {
  ready: false,
  failed: false,
  _analyser: null,
  _fake: false,
  _listening: false,
  _mood: { smile: 0.08, sad: 0, until: 0 },
  init,
  setAnalyser(a) { this._analyser = a; },
  setFakeTalk(on) { this._fake = on; },
  setListening(on) { this._listening = on; },
  setMood,
  debugMorphs() { return Object.assign({}, current); },   // read-only snapshot, for testing
};
window.RicardoFace = Face;

let renderer, scene, camera, clock, container, meshes = [], bones = {}, rest = {}, axes = {};
let running = false;

// --------------------------------------------------------------------------- setup
async function init(el) {
  if (container) return;
  container = el;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
  } catch (e) { return fail("WebGL is not available"); }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  container.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;
  scene.add(new THREE.HemisphereLight(0xfff4e8, 0x5a5048, 0.6));
  const key = new THREE.DirectionalLight(0xfff0dc, 2.2);    // morning window light
  const fill = new THREE.DirectionalLight(0xdfe8ff, 0.55);
  const rim = new THREE.DirectionalLight(0xcfe3ff, 1.2);
  scene.add(key, fill, rim);
  camera = new THREE.PerspectiveCamera(22, 1, 0.05, 20);
  clock = new THREE.Clock();

  let gltf;
  try { gltf = await new GLTFLoader().loadAsync(MODEL_URL); }
  catch (e) { return fail("Could not load the 3D model: " + e.message); }
  const model = gltf.scene;
  scene.add(model);
  model.traverse(o => {
    if (o.isBone) { bones[o.name] = o; bones[o.name.replace(/_/g, " ")] = o; }   // three.js turns spaces into "_"
    if (o.isMesh && o.morphTargetDictionary) { meshes.push(o); o.frustumCulled = false; }
    if (o.isMesh && o.material) { o.material.envMapIntensity = 0.6; }
  });
  scene.updateMatrixWorld(true);

  // Directions in world space, measured on the model itself so the bone axes don't matter.
  const v = (b) => bones[b].getWorldPosition(new THREE.Vector3());
  const up = new THREE.Vector3(0, 1, 0);
  const eyes = v("Bip01 LEye").add(v("Bip01 REye")).multiplyScalar(0.5);
  const headPos = v("Bip01 Head");
  const front = eyes.clone().sub(headPos).setY(0).normalize();
  const side = new THREE.Vector3().crossVectors(up, front).normalize();     // points to his left

  // From the T-pose to resting in bed: upper arms down at his sides, forearms forward onto his lap.
  pointBone("Bip01 L UpperArm", "Bip01 L Forearm", up.clone().multiplyScalar(-1).addScaledVector(side, 0.32).addScaledVector(front, 0.12));
  pointBone("Bip01 R UpperArm", "Bip01 R Forearm", up.clone().multiplyScalar(-1).addScaledVector(side, -0.32).addScaledVector(front, 0.12));
  pointBone("Bip01 L Forearm", "Bip01 L Hand", front.clone().addScaledVector(up, -0.55).addScaledVector(side, -0.15));
  pointBone("Bip01 R Forearm", "Bip01 R Hand", front.clone().addScaledVector(up, -0.55).addScaledVector(side, 0.15));
  scene.updateMatrixWorld(true);

  for (const b of ["Bip01 Head", "Bip01 Neck", "Bip01 Spine2", "Bip01 Spine1"]) {
    rest[b] = bones[b].quaternion.clone();
    axes[b] = localAxes(bones[b], up, side, front);
  }

  // Lights relative to his face: key from the window on his right-front, fill from the left, rim from behind.
  const h = v("Bip01 Head");
  key.position.copy(h).addScaledVector(front, 1.6).addScaledVector(side, -1.4).addScaledVector(up, 1.1);
  fill.position.copy(h).addScaledVector(front, 1.8).addScaledVector(side, 1.6).addScaledVector(up, 0.2);
  rim.position.copy(h).addScaledVector(front, -1.5).addScaledVector(side, 0.8).addScaledVector(up, 1.0);
  key.target.position.copy(h); fill.target.position.copy(h); rim.target.position.copy(h);
  scene.add(key.target, fill.target, rim.target);

  // A pillow behind his back, so he reads as sitting up in bed.
  const pillow = new THREE.Mesh(new RoundedBoxGeometry(0.78, 0.5, 0.16, 4, 0.07),
    new THREE.MeshStandardMaterial({ color: 0xf1f3f4, roughness: 0.95 }));
  pillow.position.copy(h).addScaledVector(front, -0.2).addScaledVector(up, -0.2);
  pillow.lookAt(pillow.position.clone().add(front));
  pillow.rotateX(-0.22);
  scene.add(pillow);

  // Camera: the nurse's eye level, slightly to the side, framing head and shoulders.
  // ("Bip01 Head" sits where the skull meets the neck, so the face centre is a little above it.)
  const focus = h.clone().addScaledVector(up, 0.0);
  camera.position.copy(focus).addScaledVector(front, 1.4).addScaledVector(side, -0.12).addScaledVector(up, 0.04);
  camera.lookAt(focus);
  Face._camFocus = focus; Face._front = front; Face._side = side;

  new ResizeObserver(resize).observe(container);
  resize();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) loop(); });
  Face.ready = true;
  container.classList.add("face-ready");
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
  camera.aspect = w / h;
  // narrow panels need a wider view so the shoulders still fit
  camera.fov = camera.aspect < 1 ? 22 / Math.max(camera.aspect, 0.55) : 22;
  camera.updateProjectionMatrix();
}

// Rotates a bone so the direction from it to its child points along `dir` (world space).
function pointBone(name, childName, dir) {
  const bone = bones[name], child = bones[childName];
  if (!bone || !child) return;
  bone.parent.updateWorldMatrix(true, true);
  const a = bone.getWorldPosition(new THREE.Vector3()), b = child.getWorldPosition(new THREE.Vector3());
  const delta = new THREE.Quaternion().setFromUnitVectors(b.sub(a).normalize(), dir.clone().normalize());
  const world = delta.multiply(bone.getWorldQuaternion(new THREE.Quaternion()));
  const parentWorld = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  bone.quaternion.copy(parentWorld.invert().multiply(world));
  bone.updateWorldMatrix(false, true);
}

// World yaw/pitch/roll axes expressed in a bone's local space (at rest).
function localAxes(bone, up, side, front) {
  const inv = bone.getWorldQuaternion(new THREE.Quaternion()).invert();
  return { yaw: up.clone().applyQuaternion(inv), pitch: side.clone().applyQuaternion(inv), roll: front.clone().applyQuaternion(inv) };
}
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
function turn(name, yaw, pitch, roll) {
  const b = bones[name], ax = axes[name];
  if (!b) return;
  b.quaternion.copy(rest[name])
    .multiply(_q.setFromAxisAngle(ax.yaw, yaw))
    .multiply(_q2.setFromAxisAngle(ax.pitch, pitch))
    .multiply(_q.setFromAxisAngle(ax.roll, roll));
}

// --------------------------------------------------------------------------- morphs
const target = {}, current = {};
function want(name, value) { target[name] = Math.max(target[name] || 0, value); }
function applyMorphs(dt) {
  const names = new Set([...Object.keys(target), ...Object.keys(current)]);
  for (const n of names) {
    const t = target[n] || 0, c = current[n] || 0;
    const speed = /^viseme_|jawOpen/.test(n) ? (t > c ? 28 : 16) : /Blink/.test(n) ? 40 : 6;
    const next = c + (t - c) * Math.min(1, dt * speed);
    current[n] = next < 0.001 ? 0 : next;
    for (const m of meshes) {
      const i = m.morphTargetDictionary[n];
      if (i !== undefined) m.morphTargetInfluences[i] = current[n];
    }
  }
  for (const k in target) delete target[k];
}

// --------------------------------------------------------------------------- behaviour
const st = {
  t: 0, nextBlink: 1.5, blinkT: -1, doubleBlink: false,
  gazeX: 0, gazeY: 0, gazeTX: 0, gazeTY: 0, nextGaze: 1,
  talk: 0, nod: 0, nextNod: 2, syl: 0, sylLen: 0.15, sylAmp: 0.5,
};
const freq = new Uint8Array(512), wave = new Uint8Array(1024);

function setMood(text) {
  const s = String(text || "").toLowerCase();
  const m = Face._mood;
  if (/smil|laugh|chuckl|grin|amus|brighten|light up|wink/.test(s)) { m.smile = 0.42; m.sad = 0; m.until = st.t + 6; }
  else if (/sigh|quiet|tear|voice (drops|breaks|catches)|looks? (away|down)|pause|swallow|sad|suspir|frown|winc/.test(s)) { m.smile = 0; m.sad = 0.5; m.until = st.t + 8; }
}

function noise(t, a, b, c) { return Math.sin(t * a) * 0.5 + Math.sin(t * b + 1.3) * 0.3 + Math.sin(t * c + 2.1) * 0.2; }

function update(dt) {
  st.t += dt;
  const t = st.t;

  // --- voice level from his audio (or a pretend rhythm when the browser voice is used)
  let level = 0, high = 0, low = 0;
  const an = Face._analyser;
  if (an) {
    an.getByteTimeDomainData(wave);
    let sum = 0; for (let i = 0; i < wave.length; i++) { const x = (wave[i] - 128) / 128; sum += x * x; }
    level = Math.min(1, Math.sqrt(sum / wave.length) * 5.5);
    if (level > 0.03) {
      an.getByteFrequencyData(freq);
      const bin = an.context.sampleRate / an.fftSize;
      let lo = 0, hi = 0;
      for (let i = 1; i < freq.length; i++) { const f = i * bin; if (f < 900) lo += freq[i]; else if (f > 2500 && f < 7000) hi += freq[i]; }
      const tot = lo + hi + 1; low = lo / tot; high = hi / tot;
    }
  }
  if (Face._fake) {
    st.syl += dt;
    if (st.syl > st.sylLen) { st.syl = 0; st.sylLen = 0.11 + Math.random() * 0.14; st.sylAmp = Math.random() < 0.12 ? 0.05 : 0.35 + Math.random() * 0.5; }
    level = Math.max(level, st.sylAmp * Math.sin(Math.PI * st.syl / st.sylLen));
    high = 0.3 + 0.3 * Math.sin(t * 7.3); low = 1 - high;
  }
  const talking = level > 0.04;
  st.talk += ((talking ? 1 : 0) - st.talk) * Math.min(1, dt * 3);

  // --- mouth: open with loudness; shape from where the energy is
  if (level > 0.04) {
    const open = Math.min(1, (level - 0.04) * 1.6);
    want("viseme_aa", open * 0.75 * (1 - high * 0.6));
    want("jawOpen", open * 0.22);
    if (low > 0.7) want("viseme_O", open * 0.55 * (low - 0.6) * 2.5);
    if (low > 0.82) want("viseme_U", open * 0.4);
    if (high > 0.35) { want("viseme_E", open * 0.45); want("viseme_SS", (high - 0.3) * 0.8); }
    if (level < 0.12 && Math.sin(t * 23) > 0.6) want("viseme_PP", 0.35);  // lips meeting between syllables
    want("browInnerUp", Math.max(0, level - 0.55) * 0.5);                  // emphasis
  } else {
    want("viseme_sil", 0.15);
  }

  // --- mood and resting expression (he is bright, a little tired)
  const m = Face._mood;
  if (t > m.until) { m.smile += (0.08 - m.smile) * dt * 0.5; m.sad += (0 - m.sad) * dt * 0.5; }
  want("mouthSmileLeft", m.smile); want("mouthSmileRight", m.smile * 0.9);
  want("cheekSquintLeft", m.smile * 0.5); want("cheekSquintRight", m.smile * 0.45);
  want("browInnerUp", m.sad * 0.55); want("mouthFrownLeft", m.sad * 0.25); want("mouthFrownRight", m.sad * 0.25);
  want("eyeSquintLeft", 0.12 + m.smile * 0.3); want("eyeSquintRight", 0.12 + m.smile * 0.3);
  if (Face._listening) { want("browOuterUpLeft", 0.12); want("browOuterUpRight", 0.12); }

  // --- blinking (sometimes a double blink)
  if (st.blinkT < 0 && t > st.nextBlink) { st.blinkT = 0; }
  if (st.blinkT >= 0) {
    st.blinkT += dt;
    const p = st.blinkT / 0.16, b = p < 0.5 ? p * 2 : Math.max(0, 2 - p * 2);
    want("eyeBlinkLeft", b); want("eyeBlinkRight", b);
    if (p >= 1) {
      st.blinkT = -1;
      if (!st.doubleBlink && Math.random() < 0.15) { st.doubleBlink = true; st.nextBlink = t + 0.12; }
      else { st.doubleBlink = false; st.nextBlink = t + 1.8 + Math.random() * 4.2; }
    }
  }

  // --- gaze: eye contact while listening, glances away while thinking/talking
  if (t > st.nextGaze) {
    const away = Face._listening ? 0.15 : talking ? 0.55 : 0.35;
    if (Math.random() < away) { st.gazeTX = (Math.random() - 0.5) * 0.9; st.gazeTY = (Math.random() - 0.6) * 0.5; }
    else { st.gazeTX = (Math.random() - 0.5) * 0.1; st.gazeTY = (Math.random() - 0.5) * 0.08; }
    if (m.sad > 0.2 && Math.random() < 0.6) st.gazeTY = -0.45;
    st.nextGaze = t + 0.8 + Math.random() * 2.4;
  }
  st.gazeX += (st.gazeTX - st.gazeX) * Math.min(1, dt * 14);
  st.gazeY += (st.gazeTY - st.gazeY) * Math.min(1, dt * 14);
  const gx = st.gazeX, gy = st.gazeY;
  if (gx > 0) { want("eyeLookOutLeft", gx); want("eyeLookInRight", gx); } else { want("eyeLookInLeft", -gx); want("eyeLookOutRight", -gx); }
  if (gy > 0) { want("eyeLookUpLeft", gy); want("eyeLookUpRight", gy); } else { want("eyeLookDownLeft", -gy); want("eyeLookDownRight", -gy); }

  // --- head and body: drift, breathing, talking emphasis, listening nods
  if (Face._listening && t > st.nextNod) { st.nod = 1; st.nextNod = t + 2.5 + Math.random() * 3; }
  st.nod = Math.max(0, st.nod - dt * 1.6);
  const nod = Math.sin(st.nod * Math.PI) * 0.06;
  const breathe = Math.sin(t * 2 * Math.PI * 0.23);
  const yaw = noise(t, 0.31, 0.53, 0.97) * 0.045 + gx * 0.05;
  const pitch = noise(t + 7, 0.27, 0.61, 1.13) * 0.03 + st.talk * level * 0.05 + nod - gy * 0.02 + m.sad * 0.06;
  const roll = noise(t + 3, 0.19, 0.43, 0.71) * 0.025 + (Face._listening ? 0.035 : 0);
  turn("Bip01 Head", yaw, pitch, roll);
  turn("Bip01 Neck", yaw * 0.4, pitch * 0.3, roll * 0.3);
  turn("Bip01 Spine2", 0, -breathe * 0.012, 0);
  turn("Bip01 Spine1", noise(t + 11, 0.13, 0.29, 0.41) * 0.01, -breathe * 0.006, 0);

  applyMorphs(dt);
}

function loop() {
  if (running || !Face.ready) return;
  running = true;
  const frame = () => {
    if (document.hidden) { running = false; return; }
    const dt = Math.min(clock.getDelta(), 0.1);
    if (container.clientWidth > 0) { update(dt); renderer.render(scene, camera); }
    requestAnimationFrame(frame);
  };
  clock.getDelta();
  requestAnimationFrame(frame);
}

// Announced last, so everything above is initialised before the page calls init().
window.dispatchEvent(new Event("ricardo-face-module"));
