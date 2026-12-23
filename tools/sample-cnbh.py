"""Sample Wu (2022) CNBH-10m within mapped footprints. See docs/CITY.md."""
import json
import sys
from pathlib import Path

import numpy as np
import rasterio
from rasterio.warp import transform
from shapely import Polygon, contains_xy


def sample(row, image):
    coords = np.array(row[-1]).reshape(-1, 2)
    lon = 120.1384 + coords[:, 0] / 962462.85
    lat = 30.246 - coords[:, 1] / 1111329.2
    x, y = transform("EPSG:4326", image.crs, lon, lat)
    col, line = ~image.transform * (np.array(x), np.array(y))
    poly = Polygon(zip(col, line))
    if not poly.is_valid:
        return None
    i, j, right, bottom = poly.bounds
    a, b = int(i), int(j)
    c, d = int(right) + 1, int(bottom) + 1
    if a < 0 or b < 0 or c > image.width or d > image.height:
        return None
    inside = contains_xy(poly, np.arange(a, c) + 0.5, np.arange(b, d)[:, None] + 0.5)
    pixels = image.read(1, window=((b, d), (a, c)))[inside]
    valid = pixels[(pixels >= 3) & (pixels <= 320)]
    if len(valid) < 3 or len(valid) < 0.6 * len(pixels):
        return None
    return round(float(np.median(valid)), 1)


with rasterio.open(sys.argv[1]) as image:
    buildings = json.loads(Path("public/models/hangzhou.json").read_text(encoding="utf8"))["buildings"]
    samples = {}
    check = []
    for row in buildings:
        height = sample(row, image)
        if height is None:
            continue
        if row[4] in ("estimate", "cnbh"):
            samples[row[0]] = height
        elif row[4] == "osm":
            check.append((row[3], height))
    if not samples or not check:
        raise ValueError("No matching samples or control heights")
    print("Matched", len(samples), "percentiles", np.percentile(list(samples.values()), [0, 25, 50, 90, 100]))
    controls = np.array(check)
    for lo, hi in [(0, 30), (30, 60), (60, 321)]:
        rows = controls[(controls[:, 0] >= lo) & (controls[:, 0] < hi)]
        if len(rows):
            print(lo, hi, len(rows), "median OSM/CNBH", np.median(rows, axis=0),
                  "median absolute difference", np.median(abs(rows[:, 0] - rows[:, 1])))
    Path("data/cnbh.json").write_text(json.dumps(samples, sort_keys=True, separators=(",", ":")) + "\n", encoding="utf8")
