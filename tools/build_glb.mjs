// Builds assets/ricardo.glb from the FBX2glTF output of Rocketbox Male_Adult_05_facial.fbx.
// Keeps the 15 Oculus visemes and 52 ARKit blend shapes (renamed to their standard names), drops the
// other 108 shapes, embeds the prepared web textures, and stores mostly-zero morph data as sparse accessors.
// Usage: node build_glb.mjs <raw.glb> <texture dir> <out.glb>
import fs from 'fs';
import path from 'path';
import { NodeIO } from '@gltf-transform/core';
import { prune, dedup, sparse } from '@gltf-transform/functions';

const [rawPath, texDir, outPath] = process.argv.slice(2);
const io = new NodeIO();
const doc = await io.read(rawPath);
const root = doc.getRoot();

// FBX2glTF names each morph accessor "blendShape1.<shape>".
const VISEME = { Sil: 'sil', PP: 'PP', FF: 'FF', TH: 'TH', DD: 'DD', KK: 'kk', CH: 'CH', SS: 'SS', nn: 'nn', RR: 'RR', aa: 'aa', E: 'E', I: 'I', O: 'O', U: 'U' };
function standardName(raw) {
  const n = raw.replace(/^blendShape\d*\./, '');
  let m = n.match(/^AA_VI_\d\d_(\w+)$/);
  if (m) return 'viseme_' + VISEME[m[1]];
  m = n.match(/^AK_\d\d_(\w+)$/);
  if (m) return m[1][0].toLowerCase() + m[1].slice(1);
  return null;
}

const mesh = root.listMeshes()[0];
const prims = mesh.listPrimitives();
const rawNames = prims[0].listTargets().map(t => t.getAttribute('POSITION').getName());
const keep = rawNames.map(standardName);
const kept = keep.filter(Boolean);
console.log('keeping', kept.length, 'of', rawNames.length, 'shapes');

for (const prim of prims) {
  prim.listTargets().forEach((t, i) => { if (!keep[i]) { prim.removeTarget(t); t.dispose(); } else t.setName(keep[i]); });
}
mesh.setWeights(new Array(kept.length).fill(0));
mesh.setExtras({ targetNames: kept });
mesh.setName('Ricardo');

// Textures and materials
const tex = (file, mime) => doc.createTexture(file).setImage(fs.readFileSync(path.join(texDir, file))).setMimeType(mime);
const headColor = tex('head_color.jpg', 'image/jpeg'), headNormal = tex('head_normal.jpg', 'image/jpeg');
const headRough = fs.existsSync(path.join(texDir, 'head_rough.jpg')) ? tex('head_rough.jpg', 'image/jpeg') : null;
const gown = tex('body_gown.jpg', 'image/jpeg'), hair = tex('hair.png', 'image/png');
for (const prim of prims) {
  const mat = prim.getMaterial(); const name = mat.getName();
  mat.setMetallicFactor(0).setEmissiveFactor([0, 0, 0]).setBaseColorFactor([1, 1, 1, 1]);
  if (name === 'm009_head') mat.setBaseColorTexture(headColor).setNormalTexture(headNormal).setRoughnessFactor(1);
  else if (name === 'm009_body') mat.setBaseColorTexture(gown).setNormalTexture(null).setRoughnessFactor(0.9);
  else if (name === 'm009_opacity') mat.setBaseColorTexture(hair).setAlphaMode('MASK').setAlphaCutoff(0.35).setDoubleSided(true).setRoughnessFactor(0.8);
  // drop leftover texture slots from the FBX conversion
  mat.setMetallicRoughnessTexture(name === 'm009_head' ? headRough : null).setOcclusionTexture(null).setEmissiveTexture(null);
}
root.listAnimations().forEach(a => a.dispose());

await doc.transform(dedup(), sparse({ ratio: 0.2 }), prune());
await io.write(outPath, doc);
console.log('wrote', outPath, (fs.statSync(outPath).size / 1e6).toFixed(2), 'MB');
