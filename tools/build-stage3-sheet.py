#!/usr/bin/env python
"""Compose the stage-three acceptance contact sheet from artifacts/stage3."""
import os, sys
try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:
    sys.stderr.write("Needs Pillow: python -m pip install pillow\n"); raise SystemExit(2)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "artifacts", "stage3")
FONT = "C:/Windows/Fonts/msyh.ttc"

def font(size):
    try: return ImageFont.truetype(FONT, size)
    except Exception: return ImageFont.load_default()

SHOTS = [
    ("10-leifeng-near", "雷峰塔 · 近景"),
    ("11-leifeng-mid", "雷峰塔 · 中景（山体/湖面/岛屿）"),
    ("20-sudi-near", "苏堤 · 近景（沿堤视点）"),
    ("21-sudi-mid", "苏堤 · 中景"),
    ("30-duanqiao-near", "断桥 · 近景"),
    ("31-duanqiao-mid", "断桥 · 中景"),
    ("40-santan-near", "三潭印月 · 近景（三塔+水域+小瀛洲）"),
    ("40b-santan-tower-closeup", "三潭印月 · 单塔特写（五孔/塔檐/宝顶）"),
    ("41-santan-mid", "三潭印月 · 中景"),
    ("50-from-sudi-to-leifeng", "从苏堤望雷峰塔（前景堤/中景湖与岛/远景山与塔）"),
    ("51-sudi-to-leifeng-wide", "苏堤—雷峰塔 全景宽景"),
]

W, H, PAD, HEAD = 700, 438, 14, 46
cols = 3
rows = (len(SHOTS) + cols - 1) // cols
sheet = Image.new("RGB", (W*cols + PAD*(cols+1), HEAD + rows*(H+30+PAD) + PAD), (246,245,242))
d = ImageDraw.Draw(sheet)
d.text((PAD, 10), "阶段三验收：雷峰塔 / 苏堤 / 断桥 / 三潭印月 近景与中景", font=font(24), fill=(24,24,24))
for i, (name, label) in enumerate(SHOTS):
    p = os.path.join(SRC, name + ".png")
    if not os.path.exists(p):
        print("missing", p); continue
    im = Image.open(p).convert("RGB").resize((W, H))
    cx = PAD + (i % cols) * (W + PAD)
    cy = HEAD + (i // cols) * (H + 30 + PAD)
    sheet.paste(im, (cx, cy))
    d.text((cx, cy + H + 4), label, font=font(16), fill=(70,70,70))
out = os.path.join(SRC, "00-sheet.png")
sheet.save(out)
print("wrote", out, sheet.size)
