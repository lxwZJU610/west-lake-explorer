#!/usr/bin/env python
"""Side-by-side before/after sheet for the stage-four visual pass.

Each row is one fixed camera, so the diff is directly comparable.
"""
import os
import sys

try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:
    import sys
    sys.stderr.write(
        "\n[needs Pillow] This script composes/annotates PNGs and requires Pillow.\n"
        "  install:  python -m pip install pillow\n"
        "  (the node-based verification tools in tools/*.mjs need no Python packages)\n\n"
    )
    raise SystemExit(2)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "artifacts", "stage4")
FONT = "C:/Windows/Fonts/msyh.ttc"

def font(size):
    try:
        return ImageFont.truetype(FONT, size)
    except Exception:
        return ImageFont.load_default()

SHOTS = [
    ("10-panorama-default", "默认全景（首次打开）"),
    ("11-overview", "俯瞰总览"),
    ("20-sudi-walk", "苏堤漫游"),
    ("30-leifeng-from-lake", "雷峰塔观景（隔湖）"),
    ("31-leifeng-close", "雷峰塔近景"),
    ("40-panorama-evening", "傍晚全景"),
]

W, H = 780, 488
PAD, HEAD, LABEL = 12, 54, 26
cols = 2
rows = len(SHOTS)
sheet = Image.new("RGB", (W * cols + PAD * 3, HEAD + rows * (H + LABEL + PAD) + PAD), (244, 243, 240))
d = ImageDraw.Draw(sheet)
d.text((PAD, 12), "阶段四：统一光照 / 相机 / 视觉风格 —— 同机位前后对比", font=font(22), fill=(26, 26, 26))
d.text((PAD + W + PAD, 34), "左：修改前", font=font(15), fill=(120, 60, 50))
d.text((PAD, 34), "左：修改前    右：修改后", font=font(15), fill=(60, 90, 60))

for i, (name, label) in enumerate(SHOTS):
    y = HEAD + i * (H + LABEL + PAD)
    for j, tag in enumerate(("before", "after")):
        p = os.path.join(SRC, f"{tag}-{name}.png")
        x = PAD + j * (W + PAD)
        if not os.path.exists(p):
            d.text((x + 10, y + 10), f"missing: {os.path.basename(p)}", font=font(14), fill=(180, 40, 40))
            continue
        im = Image.open(p).convert("RGB").resize((W, H))
        sheet.paste(im, (x, y))
    d.text((PAD, y + H + 3), f"{label}   [{name}]", font=font(15), fill=(70, 70, 70))

out = os.path.join(SRC, "00-compare.png")
sheet.save(out)
print("wrote", out, sheet.size)
