# Calibrate the terrain material thresholds against real satellite imagery.
#
# WHAT THIS ANSWERS
# -----------------
# `src/terrain/Terrain.ts` switches from grass to soil at a slope of ~27 deg and from
# soil to rock at ~46 deg (`soilT = smoothstep(0.5, 0.95)`, `rockT = smoothstep(1.05,
# 1.75)` — those numbers are the tangent of the angle). They were chosen from general
# knowledge of the area.
#
# This script answers the question the thresholds actually depend on: **how much of
# the West Lake hills is bare ground at all?** It samples the satellite mosaic inside
# the DEM box but OUTSIDE the lake, and classifies those pixels as vegetation vs
# bare/built. If the hills are essentially fully vegetated, a low-angle soil band is
# wrong no matter how it is parameterised.
#
# Usage: python tools/calibrate-material-thresholds.py
import os
import sys

try:
    from PIL import Image
except ImportError:
    sys.stderr.write("\n[needs Pillow]  install:  python -m pip install pillow\n\n")
    raise SystemExit(2)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SAT = os.path.join(ROOT, "artifacts", "satellite-reference", "xihu-satellite-z14.png")

# Bounding boxes from src/data/geodata.generated.ts (GEO_ORIGIN + the lake extents),
# recomputed here so this script does not need a JS runtime.
GEO_ORIGIN = {"lat": 30.246, "lon": 120.1384}
M_PER_DEG_LAT = 111132.92
M_PER_DEG_LON = 96246.285

# The satellite mosaic covers the DEM box.
DEM = {"south": 30.205, "north": 30.290, "west": 120.100, "east": 120.180}

# West Lake water polygon extents in local metres (from the audit tool output:
# bbox 3745.4 x 3711.9 m centred near the GEO_ORIGIN).
LAKE_BOX_M = {"minX": -1868, "maxX": 1878, "minZ": -1854, "maxZ": 1858}


def main():
    if not os.path.exists(SAT):
        print(f"[cal] missing {SAT}\n[cal] run: python tools/fetch-satellite-reference.py 14")
        return 2

    im = Image.open(SAT).convert("RGB")
    w, h = im.size
    px = im.load()

    # Map a WGS84 coordinate into mosaic pixel coordinates.
    def to_px(lat, lon):
        fx = (lon - DEM["west"]) / (DEM["east"] - DEM["west"])
        fy = (DEM["north"] - lat) / (DEM["north"] - DEM["south"])
        return fx * w, fy * h

    # Local metres -> WGS84 (inverse of the scene projection).
    def to_latlon(x, z):
        lat = GEO_ORIGIN["lat"] - z / M_PER_DEG_LAT
        lon = GEO_ORIGIN["lon"] + x / M_PER_DEG_LON
        return lat, lon

    # Build the sample set: a grid over the DEM box, keeping only points that are
    # outside the lake polygon's bounding box (a cheap proxy for "on land" — good
    # enough for a cover statistic; the lake is roughly centred in the DEM box).
    veg = 0
    bare = 0
    built = 0
    water = 0
    other = 0
    step = 3
    for py in range(0, h, step):
        for pxi in range(0, w, step):
            # Pixel -> lat/lon -> local metres, to test against the lake box.
            lon = DEM["west"] + (pxi / w) * (DEM["east"] - DEM["west"])
            lat = DEM["north"] - (py / h) * (DEM["north"] - DEM["south"])
            x = (lon - GEO_ORIGIN["lon"]) * M_PER_DEG_LON
            z = -(lat - GEO_ORIGIN["lat"]) * M_PER_DEG_LAT
            inLakeBox = (
                LAKE_BOX_M["minX"] <= x <= LAKE_BOX_M["maxX"]
                and LAKE_BOX_M["minZ"] <= z <= LAKE_BOX_M["maxZ"]
            )
            r, g, b = px[pxi, py]
            mx, mn = max(r, g, b), min(r, g, b)
            sat = 0 if mx == 0 else (mx - mn) / mx
            if b > r + 10 and b > 30:
                cls = "water"
            elif inLakeBox:
                continue  # inside the lake area: skip, we only care about hills
            elif g >= r and g >= b and sat >= 0.14:
                cls = "vegetation"
            elif mx > 145 and sat < 0.20:
                cls = "built"
            elif mx < 95:
                cls = "other"
            else:
                cls = "bare"
            if cls == "vegetation":
                veg += 1
            elif cls == "bare":
                bare += 1
            elif cls == "built":
                built += 1
            elif cls == "water":
                water += 1
            else:
                other += 1

    land = veg + bare + built + other
    if land == 0:
        print("[cal] no land samples")
        return 1
    print(f"[cal] 陆地采样点 {land}（湖区已排除）")
    print(f"    植被   {veg / land * 100:6.2f}%")
    print(f"    裸地   {bare / land * 100:6.2f}%")
    print(f"    建成区 {built / land * 100:6.2f}%")
    print(f"    其他   {other / land * 100:6.2f}%")
    print(f"    (水体   {water} 点，未计入)")

    # --- the west hills only: the area that the terrain's slope bands target ------
    #
    # Take the western third of the DEM box and the middle band vertically, which on
    # the mosaic is the 北高峰/南高峰 ridge system — the steepest real terrain.
    x_from = int(w * 0.05)
    x_to = int(w * 0.32)
    y_from = int(h * 0.30)
    y_to = int(h * 0.95)
    hv = hb = hbuilt = hother = 0
    for py in range(y_from, y_to, 2):
        for pxi in range(x_from, x_to, 2):
            r, g, b = px[pxi, py]
            mx, mn = max(r, g, b), min(r, g, b)
            sat = 0 if mx == 0 else (mx - mn) / mx
            if b > r + 10 and b > 30:
                continue
            if g >= r and g >= b and sat >= 0.14:
                hv += 1
            elif mx > 145 and sat < 0.20:
                hbuilt += 1
            elif mx < 95:
                hother += 1
            else:
                hb += 1
    hland = hv + hb + hbuilt + hother
    if hland:
        print(f"\n[cal] 西部山体（北高峰-南高峰一带）采样点 {hland}")
        print(f"    植被   {hv / hland * 100:6.2f}%")
        print(f"    裸地   {hb / hland * 100:6.2f}%")
        print(f"    建成区 {hbuilt / hland * 100:6.2f}%")
        print(f"    其他   {hother / hland * 100:6.2f}%")
        bare_pct = hb / hland * 100
        print("\n[cal] 结论：")
        if bare_pct < 6:
            print(
                f"    山体裸地仅 {bare_pct:.1f}%。真实西湖山体几乎全被植被覆盖，"
                f"不存在大面积裸岩带。"
            )
            print(
                "    => 当前 `rockT`(46 deg 起) 在真实数据里几乎没有对应地貌，"
            )
            print("       应大幅提高起始角度或让裸岩只出现在极陡处。")
        elif bare_pct < 20:
            print(f"    山体裸地 {bare_pct:.1f}%，属零星露头尺度。")
            print("    => 裸岩应只出现在接近垂直的坡段。")
        else:
            print(f"    山体裸地 {bare_pct:.1f}%，较高，当前阈值可能合理。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
