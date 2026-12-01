#!/usr/bin/env python
"""
build-stage2-compare.py
-------------------------------------------------------------------------------
Builds the stage-two before/after comparison sheets.

Stage two of the brief requires "对比修改前后的湖面、山体、苏堤近景和全景", so the
same fixed cameras are shot before and after the material/geometry work
(tools/cdp-stage2-shots.mjs) and paired here with labels.

Usage:
  python tools/build-stage2-compare.py <beforeDir> <afterDir> <outDir>

Produces, in outDir:
  01-water.png        water colour / ripple / glint / shoreline junction
  02-terrain.png      hillside material, slope blending, distance detail
  03-vegetation.png   tree geometry, foliage, LOD
  04-causeway.png     deck, revetment, tree rhythm
  05-overall.png      panorama + evening
  00-all.png          everything, one sheet per row
"""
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
import os
import sys

FONT = "C:/Windows/Fonts/msyh.ttc"


def font(size):
    try:
        return ImageFont.truetype(FONT, size)
    except Exception:
        return ImageFont.load_default()


GROUPS = [
    (
        "01-water.png",
        "一、湖水：颜色 / 波纹 / 高光 / 水陆交界",
        ["10-water-open", "11-water-shore", "12-water-reflection"],
    ),
    (
        "02-terrain.png",
        "二、山体与地表材质：坡度/高程配色、远处细节",
        ["20-hills-mid", "21-hills-close", "22-hills-far"],
    ),
    (
        "03-vegetation.png",
        "三、树木与植被：枝叶、悬空、LOD",
        ["30-foliage-close", "31-trees-causeway", "32-trees-hill"],
    ),
    (
        "04-causeway.png",
        "四、苏堤与白堤：路面、护坡、树木节奏",
        ["40-sudi-deck", "41-sudi-aerial", "42-baidi"],
    ),
    (
        "05-overall.png",
        "五、整体：全景与傍晚",
        ["50-panorama", "51-evening"],
    ),
]


def load(d, name):
    p = os.path.join(d, f"{name}.png")
    if not os.path.exists(p):
        return None
    return Image.open(p).convert("RGB")


def main():
    if len(sys.argv) < 4:
        print(__doc__)
        return 2
    before, after, out = sys.argv[1], sys.argv[2], sys.argv[3]
    os.makedirs(out, exist_ok=True)
    W, H = 760, 475  # per panel
    pad = 16
    head = 52

    rows_all = []
    for fname, title, shots in GROUPS:
        panels = []
        for name in shots:
            a = load(before, name)
            b = load(after, name)
            if a is None or b is None:
                print(f"[compare] skip {name} (missing before/after)")
                continue
            panels.append((name, a.resize((W, H)), b.resize((W, H))))
        if not panels:
            continue
        sheet_w = W * 2 + pad * 3
        sheet_h = head + len(panels) * (H + 34 + pad) + pad
        sheet = Image.new("RGB", (sheet_w, sheet_h), (246, 245, 242))
        d = ImageDraw.Draw(sheet)
        d.text((pad, 12), title, font=font(28), fill=(24, 24, 24))
        d.text((sheet_w - 250, 18), "左：改前    右：改后", font=font(18), fill=(90, 90, 90))
        y = head
        for name, a, b in panels:
            d.text((pad, y - 22), name, font=font(16), fill=(90, 90, 90))
            sheet.paste(a, (pad, y))
            sheet.paste(b, (pad * 2 + W, y))
            y += H + 34 + pad
        sheet.save(os.path.join(out, fname))
        rows_all.append(sheet)
        print(f"[compare] wrote {fname}  ({len(panels)} pairs)")

    if rows_all:
        width = max(s.width for s in rows_all)
        height = sum(s.height for s in rows_all) + pad * (len(rows_all) + 1)
        big = Image.new("RGB", (width, height), (246, 245, 242))
        y = pad
        for s in rows_all:
            big.paste(s, (0, y))
            y += s.height + pad
        big.save(os.path.join(out, "00-all.png"))
        print(f"[compare] wrote 00-all.png  ({width}x{height})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
