#!/usr/bin/env python
"""Stage-five comparison sheet: a contact sheet of the six fixed views.

Also renders a small "before / after" pair for the two shots that changed most
(the 雷峰塔 grove), so the visual delta is visible without hunting for files.
"""
import os
import sys

try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:
    sys.stderr.write(
        "\n[needs Pillow] This script composes/annotates PNGs and requires Pillow.\n"
        "  install:  python -m pip install pillow\n"
        "  (the node-based verification tools in tools/*.mjs need no Python packages)\n\n"
    )
    raise SystemExit(2)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "artifacts", "stage5")
BEFORE = os.path.join(ROOT, "artifacts", "stage5", "before")
FONT = "C:/Windows/Fonts/msyh.ttc"


def font(size):
    try:
        return ImageFont.truetype(FONT, size)
    except Exception:
        return ImageFont.load_default()


SHOTS = [
    ("v5-01-overview", "① 西湖整体俯瞰"),
    ("v5-02-sudi-low", "② 苏堤低空视角"),
    ("v5-03-leifeng-mid", "③ 雷峰塔中景"),
    ("v5-04-leifeng-close", "④ 雷峰塔近景"),
    ("v5-05-santan-huxinting", "⑤ 三潭印月与湖心亭"),
    ("v5-06-hill-shore", "⑥ 山体与湖岸交界"),
]

W, H, PAD, HEAD, LABEL = 780, 488, 12, 56, 26
cols = 2
rows = (len(SHOTS) + cols - 1) // cols
sheet = Image.new(
    "RGB",
    (W * cols + PAD * (cols + 1), HEAD + rows * (H + LABEL + PAD) + PAD),
    (244, 243, 240),
)
d = ImageDraw.Draw(sheet)
d.text((PAD, 12), "阶段五：性能与视觉回归 —— 六个固定机位", font=font(22), fill=(26, 26, 26))
d.text((PAD, 36), "1600×1000 固定窗口 · 日间 · 高画质 · UI 已隐藏", font=font(14), fill=(90, 90, 90))

for i, (name, label) in enumerate(SHOTS):
    p = os.path.join(SRC, name + ".png")
    x = PAD + (i % cols) * (W + PAD)
    y = HEAD + (i // cols) * (H + LABEL + PAD)
    if not os.path.exists(p):
        d.text((x + 10, y + 10), "missing: " + os.path.basename(p), font=font(14), fill=(180, 40, 40))
        continue
    im = Image.open(p).convert("RGB").resize((W, H))
    sheet.paste(im, (x, y))
    d.text((x, y + H + 3), label + "   [" + name + "]", font=font(15), fill=(70, 70, 70))

out = os.path.join(SRC, "00-sheet.png")
sheet.save(out)
print("wrote", out, sheet.size)

# ---------------------------------------------------------------------------
# Optional before/after pair for the grove change.
# ---------------------------------------------------------------------------
pairs = []
for name, label in [("v5-03-leifeng-mid", "雷峰塔中景"), ("v5-04-leifeng-close", "雷峰塔近景")]:
    b = os.path.join(BEFORE, name + ".png")
    a = os.path.join(SRC, name + ".png")
    if os.path.exists(b) and os.path.exists(a):
        pairs.append((name, label, b, a))

if pairs:
    PW, PH = 760, 475
    rows2 = len(pairs)
    cmp_img = Image.new("RGB", (PW * 2 + PAD * 3, 60 + rows2 * (PH + 30 + PAD)), (244, 243, 240))
    dc = ImageDraw.Draw(cmp_img)
    dc.text((PAD, 10), "雷峰塔周边林地：修复前 / 修复后", font=font(22), fill=(26, 26, 26))
    dc.text((PAD, 36), "左：林地稀疏且远景卡片为黑色方块　右：正常林地", font=font(14), fill=(90, 90, 90))
    for i, (name, label, b, a) in enumerate(pairs):
        y = 60 + i * (PH + 30 + PAD)
        cmp_img.paste(Image.open(b).convert("RGB").resize((PW, PH)), (PAD, y))
        cmp_img.paste(Image.open(a).convert("RGB").resize((PW, PH)), (PAD * 2 + PW, y))
        dc.text((PAD, y + PH + 3), "修复前 · " + label, font=font(15), fill=(150, 60, 55))
        dc.text((PAD * 2 + PW, y + PH + 3), "修复后 · " + label, font=font(15), fill=(50, 110, 60))
    out2 = os.path.join(SRC, "01-before-after-grove.png")
    cmp_img.save(out2)
    print("wrote", out2, cmp_img.size)
else:
    print("no before/after pair available (artifacts/stage5/before missing)")
