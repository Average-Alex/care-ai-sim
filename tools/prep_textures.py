"""Prepares Rocketbox Male_Adult_05 textures for the web avatar of Ricardo.

- head: brown iris (the source eye is blue-grey), resized to 1024.
- body: the vest/jacket/shirt become a light-blue hospital gown with a small print,
  keeping the original fold shading (blurred, so pockets and zips disappear).
- opacity (hair, brows, beard cards): resized, alpha kept.
Usage: python prep_textures.py <source dir with m009_*.tga> <output dir>
"""
import os
import sys

import numpy as np
from PIL import Image, ImageFilter

src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
SIZE = 1024


def load(name, mode="RGB"):
    return Image.open(os.path.join(src, f"m009_{name}.tga")).convert(mode)


# ---- head: brown iris -------------------------------------------------------
head = np.asarray(load("head_color"), dtype=np.float32)
cy, cx, r = 1908, 538, 42                      # iris centre/radius in the 2048 texture
yy, xx = np.mgrid[cy - r:cy + r, cx - r:cx + r]
inside = (yy - cy) ** 2 + (xx - cx) ** 2 <= r * r
patch = head[cy - r:cy + r, cx - r:cx + r]
lum = patch @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
sat = patch.max(axis=2) - patch.min(axis=2)
iris = inside & (lum > 35) & (lum < 190) & (sat < 60)   # not the pupil, highlight or sclera
brown = np.array([0.62, 0.40, 0.24], dtype=np.float32)
patch[iris] = np.clip(lum[iris, None] * brown * 1.25, 0, 255)
HEAD = 2048   # full resolution for the face: pores, stubble and wrinkles
Image.fromarray(head.astype(np.uint8)).save(os.path.join(out, "head_color.jpg"), quality=90)
load("head_normal").save(os.path.join(out, "head_normal.jpg"), quality=93)

# glTF metal/rough texture: G = roughness, B = metalness (0). Shinier where the specular map is bright
# (forehead, nose, lips), matte elsewhere.
spec = np.asarray(load("head_specular").convert("L"), dtype=np.float32) / 255.0
rough = np.clip(0.82 - spec * 0.55, 0.34, 0.86)
mr = np.zeros((spec.shape[0], spec.shape[1], 3), dtype=np.uint8)
mr[..., 1] = (rough * 255).astype(np.uint8)
Image.fromarray(mr).resize((1024, 1024), Image.LANCZOS).save(os.path.join(out, "head_rough.jpg"), quality=92)

# ---- body: hospital gown -----------------------------------------------------
body_img = load("body_color")
W, H = body_img.size
body = np.asarray(body_img, dtype=np.float32)
gray = body_img.convert("L")
fine = np.asarray(gray.filter(ImageFilter.GaussianBlur(8)), dtype=np.float32)
broad = np.asarray(gray.filter(ImageFilter.GaussianBlur(70)), dtype=np.float32)
cloth = np.ones((H, W), dtype=bool)
cloth[int(H * 0.82):, : int(W * 0.30)] = False   # hands stay skin
cloth[int(H * 0.82):, int(W * 0.70):] = False
# folds only: local brightness relative to its surroundings, so the dark jacket and the light vest
# end up the same gown colour
k = np.clip(fine / np.maximum(broad, 1), 0.72, 1.18)

# gown print: pale blue with a small navy diamond every 36 px, offset on alternate rows
gy, gx = np.mgrid[0:H, 0:W]
cell = 36
row = gy // cell
dx = (gx + (row % 2) * cell // 2) % cell - cell // 2
dy = gy % cell - cell // 2
diamond = (np.abs(dx) + np.abs(dy)) <= 4
base = np.empty((H, W, 3), dtype=np.float32)
base[:] = (176, 199, 219)
base[diamond] = (78, 101, 140)
gown = np.clip(base * k[..., None], 0, 255)
body[cloth] = gown[cloth]
Image.fromarray(body.astype(np.uint8)).resize((SIZE, SIZE), Image.LANCZOS).save(os.path.join(out, "body_gown.jpg"), quality=88)

# ---- hair / brows / beard cards -----------------------------------------------
# Salt-and-pepper, to match the grey in his beard and temples: half desaturated, a little lighter.
hair = np.asarray(load("opacity_color", "RGBA"), dtype=np.float32)
grey = hair[..., :3] @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
hair[..., :3] = np.clip((hair[..., :3] * 0.45 + grey[..., None] * 0.55) * 1.22 + 8, 0, 255)
Image.fromarray(hair.astype(np.uint8), "RGBA").resize((SIZE, SIZE), Image.LANCZOS).save(os.path.join(out, "hair.png"), optimize=True)

for f in sorted(os.listdir(out)):
    print(f, os.path.getsize(os.path.join(out, f)))
