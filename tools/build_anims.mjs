// Builds assets/anims.glb from FBX2glTF conversions of Microsoft Rocketbox animations (MIT).
// Keeps only rotation channels for bones that exist in the avatar (bone lengths come from the avatar itself),
// trims standing talk/laugh gestures to the upper body so they can layer over the seated idle,
// removes redundant keyframes, and merges every clip into one file.
// Usage: node build_anims.mjs <avatar.glb> <dir with raw_*.glb> <out.glb>
import fs from 'fs';
import path from 'path';
import { NodeIO } from '@gltf-transform/core';
import { resample, prune, dedup, mergeDocuments, unpartition } from '@gltf-transform/functions';

const [avatarPath, rawDir, outPath] = process.argv.slice(2);
const io = new NodeIO();
const avatar = await io.read(avatarPath);
const boneNames = new Set(avatar.getRoot().listNodes().map(n => n.getName()));

const CLIPS = {
  m_sit_chair_idle_neutral_01: ['idle_neutral'], m_sit_chair_idle_relaxed_01: ['idle_relaxed'],
  m_sit_chair_idle_nervous_01: ['idle_nervous'], m_sit_chair_breathe_01: ['idle_breathe'],
  m_sit_chair_idle_cough: ['cough'], m_sit_chair_idle_touch_face: ['touch_face'], m_sit_chair_idle_scratch_head: ['scratch_head'],
  m_sit_chair_idle_yawn: ['yawn'], m_sit_chair_gestic_shrug_01: ['shrug'], m_sit_chair_gestic_thoughtful: ['thoughtful'],
  m_sit_chair_idle_look_around: ['look_around'], m_sit_chair_idle_touch_hair: ['touch_hair'],
  m_gestic_talk_relaxed_01: ['talk_relaxed', true], m_gestic_talk_neutral_01: ['talk_neutral', true],
  m_gestic_talk_sad_01: ['talk_sad', true], m_gestic_laugh_low: ['laugh', true], m_gestic_listen_accept_01: ['listen_nod', true],
};
const UPPER = /Spine1|Spine2|Neck|Head|Clavicle|UpperArm|Forearm|Hand|Finger/;

const out = io.createDocument ? null : null;
let target = null;
for (const [file, [name, upperOnly]] of Object.entries(CLIPS)) {
  const doc = await io.read(path.join(rawDir, `raw_${file}.glb`));
  const anim = doc.getRoot().listAnimations()[0];
  anim.setName(name);
  for (const ch of anim.listChannels()) {
    const node = ch.getTargetNode(), nm = node && node.getName();
    const keep = ch.getTargetPath() === 'rotation' && boneNames.has(nm) && (!upperOnly || UPPER.test(nm));
    if (!keep) { const s = ch.getSampler(); anim.removeChannel(ch); ch.dispose(); if (s && !s.listParents().some(p => p !== anim)) { anim.removeSampler(s); s.dispose(); } }
  }
  for (const s of anim.listSamplers()) if (!anim.listChannels().some(c => c.getSampler() === s)) { anim.removeSampler(s); s.dispose(); }
  await doc.transform(resample({ tolerance: 2e-4 }), prune());
  const n = anim.listChannels().length;
  console.log(name.padEnd(14), 'channels', String(n).padStart(3), 'duration', anim.listSamplers()[0].getInput().getMax([])[0].toFixed(1) + 's');
  if (!target) { target = doc; continue; }
  // Copy the clip onto the FIRST file's skeleton (matched by bone name). Merging whole files would duplicate the
  // skeleton, and three.js would then rename the copies ("Bip01_Spine_1"...), so the clip would bind to nothing.
  const tNodes = Object.fromEntries(target.getRoot().listNodes().map(n => [n.getName(), n]));
  const buf = target.getRoot().listBuffers()[0];
  const copy = (acc) => target.createAccessor().setType(acc.getType()).setArray(acc.getArray().slice()).setBuffer(buf);
  const dst = target.createAnimation(name);
  for (const ch of anim.listChannels()) {
    const tn = tNodes[ch.getTargetNode().getName()];
    if (!tn) continue;
    const s = ch.getSampler();
    const ns = target.createAnimationSampler().setInput(copy(s.getInput())).setOutput(copy(s.getOutput())).setInterpolation(s.getInterpolation());
    dst.addSampler(ns).addChannel(target.createAnimationChannel().setTargetNode(tn).setTargetPath('rotation').setSampler(ns));
  }
}
await target.transform(unpartition(), dedup(), prune());
const names = target.getRoot().listNodes().map(n => n.getName());
console.log('nodes', names.length, 'unique', new Set(names).size, 'animations', target.getRoot().listAnimations().length);
await io.write(outPath, target);
console.log('wrote', outPath, (fs.statSync(outPath).size / 1e6).toFixed(2), 'MB');
