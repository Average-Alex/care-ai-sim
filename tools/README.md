# Rebuilding assets/ricardo.glb

1. Download Microsoft Rocketbox `Assets/Avatars/Adults/Male_Adult_05/Export/Male_Adult_05_facial.fbx` and the `m009_*.tga` textures.
2. Convert: `FBX2glTF --binary --blend-shape-normals -i Male_Adult_05_facial.fbx -o m05raw` (the `fbx2gltf` npm package ships the binary).
3. Textures: `python prep_textures.py <folder with m009_*.tga> <web texture folder>` (needs numpy and Pillow).
4. Model: `node build_glb.mjs m05raw.glb <web texture folder> ../assets/ricardo.glb` (needs `@gltf-transform/core` and `@gltf-transform/functions`).

5. Animations: convert the Rocketbox `Assets/Animations/all_animations_max_motextr_static/m_*.max.fbx` files listed in `build_anims.mjs` with `FBX2glTF --binary --anim-framerate bake30 -i <file> -o raw_<name>`, then `node build_anims.mjs ../assets/ricardo.glb <folder with raw_*.glb> ../assets/anims.glb`.

# Previewing the face

Serve the repository (`python -m http.server 8000`) and open http://localhost:8000/tools/face-preview.html to try every emotion and gesture (cough, sneeze, sniff, ...) on their own. Click once first so the sounds can play.
