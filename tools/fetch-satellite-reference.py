# Fetch real satellite imagery of West Lake for material-threshold calibration.
#
# WHY THIS EXISTS
# ---------------
# P2-1 in the audit report is blocked on data, not code: the terrain material bands
# (`soilT` from ~27 deg, `rockT` from ~46 deg, in src/terrain/Terrain.ts) were chosen
# from general knowledge of the area. Deciding whether those thresholds are right
# needs something to compare against, and "I think that slope looks rocky" is not a
# comparison.
#
# This script fetches ESRI World Imagery (a global satellite mosaic) over the lake's
# bounding box, mosaics it, and reports basic statistics so the thresholds can be
# argued from measured colour rather than memory.
#
# Attribution: Esri, Maxar, Earthstar Geographics and the GIS User Community.
#             Terms: https://www.esri.com/en-us/legal/terms/full-master-agreement
# This is a one-off verification artefact, not a runtime dependency, and it is not
# redistributed with the project.
#
# Usage: python tools/fetch-satellite-reference.py [zoom]
import os
import sys
import math
import time
import urllib.request
import urllib.error

try:
    from PIL import Image
except ImportError:
    sys.stderr.write(
        "\n[needs Pillow] This script mosaics and analyses PNG/JPEG tiles.\n"
        "  install:  python -m pip install pillow\n"
        "  (the node-based verification tools in tools/*.mjs need no Python packages)\n\n"
    )
    raise SystemExit(2)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "artifacts", "satellite-reference")
CACHE = os.path.join(OUT, "tiles")
os.makedirs(CACHE, exist_ok=True)

# West Lake bounding box, same rectangle the DEM uses (src/core/dem.ts).
BBOX = {"south": 30.205, "north": 30.290, "west": 120.100, "east": 120.180}

ZOOM = int(sys.argv[1]) if len(sys.argv) > 1 else 15
TILE = 256

# ESRI World Imagery. Served as {z}/{row}/{col}; note the row/col order differs from
# the OSM XYZ convention, so the helper below maps explicitly.
URL = (
    "https://server.arcgisonline.com/ArcGIS/rest/services/"
    "World_Imagery/MapServer/tile/{z}/{y}/{x}"
)


def lonlat_to_tile(lon, lat, z):
    """Standard slippy-map tile indices (web mercator)."""
    n = 2.0 ** z
    x = (lon + 180.0) / 360.0 * n
    lat_rad = math.radians(lat)
    y = (1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n
    return x, y


def fetch_tile(z, x, y):
    path = os.path.join(CACHE, f"{z}_{x}_{y}.jpg")
    if os.path.exists(path) and os.path.getsize(path) > 0:
        return path
    url = URL.format(z=z, x=x, y=y)
    req = urllib.request.Request(url, headers={"User-Agent": "WestLakeAudit/1.0"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                data = r.read()
            if data:
                with open(path, "wb") as f:
                    f.write(data)
                return path
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            if attempt == 2:
                print(f"  ! tile {z}/{x}/{y} failed: {e}")
                return None
            time.sleep(1.0 + attempt)
    return None


def main():
    x0, y0 = lonlat_to_tile(BBOX["west"], BBOX["north"], ZOOM)
    x1, y1 = lonlat_to_tile(BBOX["east"], BBOX["south"], ZOOM)
    tx0, ty0 = int(math.floor(x0)), int(math.floor(y0))
    tx1, ty1 = int(math.floor(x1)), int(math.floor(y1))
    cols = tx1 - tx0 + 1
    rows = ty1 - ty0 + 1
    total = cols * rows
    print(f"[sat] zoom {ZOOM}: {cols} x {rows} = {total} tiles")

    mosaic = Image.new("RGB", (cols * TILE, rows * TILE))
    got = 0
    for j in range(rows):
        for i in range(cols):
            p = fetch_tile(ZOOM, tx0 + i, ty0 + j)
            if not p:
                continue
            try:
                im = Image.open(p).convert("RGB")
                mosaic.paste(im, (i * TILE, j * TILE))
                got += 1
            except Exception as e:
                print(f"  ! decode failed {p}: {e}")
    print(f"[sat] fetched {got}/{total} tiles")

    if got == 0:
        print("[sat] FAILED: no tiles")
        return 1

    out_png = os.path.join(OUT, f"xihu-satellite-z{ZOOM}.png")
    mosaic.save(out_png)
    print(f"[sat] wrote {out_png}  {mosaic.size[0]}x{mosaic.size[1]}")

    # --- statistics that the material thresholds can be argued from -----------
    #
    # Classify pixels into broad covers by simple colour rules. These are crude, but
    # the point is to get the RATIO of "green vegetation" to "bare/rock" and see
    # which parts of the basin are actually bare — which is what `rockT` claims.
    px = mosaic.load()
    w, h = mosaic.size
    buckets = {"vegetation": 0, "water": 0, "bare": 0, "built": 0, "other": 0}
    # Per-quadrant tallies so "north shore is built up" becomes measurable.
    quad = [[{k: 0 for k in buckets} for _ in range(2)] for _ in range(2)]
    for y in range(0, h, 2):
        for x in range(0, w, 2):
            r, g, b = px[x, y]
            mx = max(r, g, b)
            mn = min(r, g, b)
            sat = 0 if mx == 0 else (mx - mn) / mx
            if b > r + 12 and b > 40:
                k = "water"
            elif g > r + 10 and g > b + 6 and sat > 0.18:
                k = "vegetation"
            elif mx > 150 and sat < 0.16:
                k = "built"
            elif mx > 60:
                k = "bare"
            else:
                k = "other"
            buckets[k] += 1
            quad[0 if y < h // 2 else 1][0 if x < w // 2 else 1][k] += 1

    total_px = sum(buckets.values()) or 1
    print("\n[sat] overall cover (sampled every 2nd pixel):")
    for k, v in sorted(buckets.items(), key=lambda kv: -kv[1]):
        print(f"    {k:<12} {v / total_px * 100:6.2f}%")
    print("\n[sat] per quadrant (NW, NE / SW, SE):")
    for row in range(2):
        line = []
        for col in range(2):
            q = quad[row][col]
            t = sum(q.values()) or 1
            line.append(
                f"veg {q['vegetation']/t*100:5.1f}% bare {q['bare']/t*100:5.1f}%"
            )
        print("    " + " | ".join(line))

    print(
        "\n[sat] Attribution: Esri, Maxar, Earthstar Geographics and the GIS User "
        "Community.\n[sat] One-off verification artefact — not redistributed."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
