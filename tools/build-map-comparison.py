#!/usr/bin/env python
"""
build-map-comparison.py
-------------------------------------------------------------------------------
Builds the "model layout vs. real map" acceptance material for stage one.

Inputs (all in artifacts/stage1-acceptance/):
  reference-geometry.json   OSM reference geometry + map extent (from
                            tools/stage1-acceptance-data.mjs)
  10-map-model.png          orthographic north-up model render, same extent
  12-map-model-debug.png    the same with the in-engine debug overlay

Outputs:
  20-map-osm-reference.png  real OSM raster (tile.openstreetmap.de, z15) at the
                            exact model extent, with our OSM-derived vectors
                            drawn on top  -> validates that the vectors ARE the
                            real map
  21-map-model-vectors.png  the model render with the same vectors and a
                            translucent water fill -> shows whether the built
                            geometry lands on the real geography
  22-map-side-by-side.png   the two panels side by side, with a legend
  23-map-blend.png          50/50 blend of the georeferenced raster and the
                            model render

It also measures how well the OSM *tile imagery* agrees with the OSM *lake
polygon* after georeferencing (water-mask IoU). A low score would mean the
comparison itself is misregistered, which would make every other conclusion
here unsafe, so the script fails loudly if that number is bad.

Attribution: base map (c) OpenStreetMap contributors, ODbL 1.0; tiles served by
tile.openstreetmap.de. This is a one-off verification artefact, not a
redistributed basemap.

Usage: python tools/build-map-comparison.py
"""
import io
import json
import math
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
import time
import urllib.request

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT = os.path.join(ROOT, "artifacts", "stage1-acceptance")
CACHE = os.path.join(OUT, "tiles")
FONT_PATH = "C:/Windows/Fonts/msyh.ttc"

ZOOM = 15
TILE = 256
UA = "west-lake-explorer-stage1-verification/1.0 (one-off acceptance render)"

# Colours used for the vector overlay (kept in sync with the in-engine overlay).
C_SHORE = (0, 229, 255)
C_CAUSE = (255, 154, 0)
C_POI = (255, 45, 111)
C_WATER_FILL = (40, 120, 255)


def load_font(size):
    try:
        return ImageFont.truetype(FONT_PATH, size)
    except Exception:
        return ImageFont.load_default()


# ---------------------------------------------------------------- projection --
def world_to_lonlat(x, z, origin):
    lon = origin["lon"] + x / 96246.285
    lat = origin["lat"] - z / 111132.92
    return lon, lat


def lonlat_to_mercator_px(lon, lat, zoom):
    scale = TILE * (2 ** zoom)
    px = (lon + 180.0) / 360.0 * scale
    sin_lat = math.sin(math.radians(lat))
    py = (0.5 - math.log((1 + sin_lat) / (1 - sin_lat)) / (4 * math.pi)) * scale
    return px, py


# ------------------------------------------------------------------- tiles ----
def fetch_tile(z, tx, ty):
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, f"{z}_{tx}_{ty}.png")
    if os.path.exists(path) and os.path.getsize(path) > 0:
        return Image.open(path).convert("RGB")
    url = f"https://a.tile.openstreetmap.de/{z}/{tx}/{ty}.png"
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    for attempt in range(4):
        try:
            data = urllib.request.urlopen(req, timeout=40).read()
            with open(path, "wb") as f:
                f.write(data)
            return Image.open(io.BytesIO(data)).convert("RGB")
        except Exception as exc:  # noqa: BLE001 - retry, then report
            if attempt == 3:
                raise RuntimeError(f"tile {z}/{tx}/{ty} failed: {exc}") from exc
            time.sleep(2 + attempt * 3)
    raise RuntimeError("unreachable")


def build_mosaic(extent, origin):
    """Fetch every tile covering the extent and return (mosaic, origin_px)."""
    half = extent["halfSize"]
    corners = [
        (extent["centreX"] - half, extent["centreZ"] - half),
        (extent["centreX"] + half, extent["centreZ"] + half),
    ]
    lons, lats = [], []
    for x, z in corners:
        lon, lat = world_to_lonlat(x, z, origin)
        lons.append(lon)
        lats.append(lat)
    # North is the smaller mercator y, so take min/max from the projected corners.
    pts = [lonlat_to_mercator_px(lon, lat, ZOOM) for lon in lons for lat in lats]
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    tx0 = int(math.floor(min(xs) / TILE))
    tx1 = int(math.floor(max(xs) / TILE))
    ty0 = int(math.floor(min(ys) / TILE))
    ty1 = int(math.floor(max(ys) / TILE))
    w = (tx1 - tx0 + 1) * TILE
    h = (ty1 - ty0 + 1) * TILE
    mosaic = Image.new("RGB", (w, h))
    n = 0
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            mosaic.paste(fetch_tile(ZOOM, tx, ty), ((tx - tx0) * TILE, (ty - ty0) * TILE))
            n += 1
    print(f"[map] fetched {n} tiles at z{ZOOM} ({w}x{h} px mosaic)")
    return mosaic, (tx0 * TILE, ty0 * TILE)


# ---------------------------------------------------------------- geometry ----
def world_to_px(x, z, extent, size):
    """World metres -> pixel in the acceptance map image (north-up)."""
    left = extent["centreX"] - extent["halfSize"]
    top = extent["centreZ"] - extent["halfSize"]
    mpp = (extent["halfSize"] * 2) / size
    return ((x - left) / mpp, (z - top) / mpp)


def draw_vectors(draw, geom, extent, size, width=3, labels=True, label_font=None):
    outer = geom["shoreline"]["outer"]
    holes = geom["shoreline"]["holes"]
    for ring in outer:
        pts = [world_to_px(x, z, extent, size) for x, z in ring]
        draw.line(pts + [pts[0]], fill=C_SHORE, width=width, joint="curve")
    for ring in holes:
        pts = [world_to_px(x, z, extent, size) for x, z in ring]
        draw.line(pts + [pts[0]], fill=C_SHORE, width=1, joint="curve")
    for key, cw in geom["causeways"].items():
        pts = [world_to_px(x, z, extent, size) for x, z in cw["centreline"]]
        draw.line(pts, fill=C_CAUSE, width=width, joint="curve")
        for b in cw["bridges"]:
            bx, by = world_to_px(b["x"], b["z"], extent, size)
            draw.line([(bx - 9, by - 9), (bx + 9, by + 9)], fill=C_CAUSE, width=2)
            draw.line([(bx - 9, by + 9), (bx + 9, by - 9)], fill=C_CAUSE, width=2)
    for a in geom["anchors"]:
        px, py = world_to_px(a["x"], a["z"], extent, size)
        draw.ellipse([px - 4, py - 4, px + 4, py + 4], outline=C_POI, width=2)
        if labels and label_font is not None:
            draw.text((px + 7, py - 9), a["name"], font=label_font, fill=C_POI)


def water_mask_from_polygon(outer, holes, extent, size):
    """Rasterise the lake polygon (even-odd) into a PIL mask."""
    mask = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(mask)
    for ring in outer:
        pts = [world_to_px(x, z, extent, size) for x, z in ring]
        d.polygon(pts, fill=255)
    for ring in holes:
        pts = [world_to_px(x, z, extent, size) for x, z in ring]
        d.polygon(pts, fill=0)
    return mask


def water_mask_from_tiles(georef):
    """Classify the OSM Carto water colour (#aad3df-ish) in the georeferenced raster."""
    px = georef.load()
    w, h = georef.size
    mask = Image.new("L", (w, h), 0)
    out = mask.load()
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y][:3]
            # OSM Carto water: light blue, blue clearly above red, and not white.
            if b > 150 and b - r > 25 and g > 120 and not (r > 225 and g > 235 and b > 235):
                out[x, y] = 255
    return mask


def iou(a, b):
    pa, pb = a.load(), b.load()
    w, h = a.size
    inter = uni = 0
    for y in range(0, h, 2):
        for x in range(0, w, 2):
            va = pa[x, y] > 127
            vb = pb[x, y] > 127
            if va and vb:
                inter += 1
            if va or vb:
                uni += 1
    return (inter / uni) if uni else 0.0


# -------------------------------------------------------------------- main ----
def main():
    with open(os.path.join(OUT, "reference-geometry.json"), encoding="utf-8") as f:
        geom = json.load(f)
    extent = geom["mapExtent"]
    origin = geom["projection"]["origin"]
    size = extent["pixels"]

    model = Image.open(os.path.join(OUT, "10-map-model.png")).convert("RGB")
    if model.size != (size, size):
        model = model.resize((size, size), Image.LANCZOS)

    mosaic, (mox, moy) = build_mosaic(extent, origin)

    # Affine transform: output pixel (u, v) -> mosaic pixel.
    # Sample the world position of two output pixels, then build the linear map
    # through the projection (which is linear in x/z but not in pixel space, so
    # three correspondences pin the affine approximation down).
    def out_to_mosaic(u, v):
        mpp = (extent["halfSize"] * 2) / size
        x = extent["centreX"] - extent["halfSize"] + u * mpp
        z = extent["centreZ"] - extent["halfSize"] + v * mpp
        lon, lat = world_to_lonlat(x, z, origin)
        pxx, pyy = lonlat_to_mercator_px(lon, lat, ZOOM)
        return pxx - mox, pyy - moy

    p00 = out_to_mosaic(0, 0)
    pu = out_to_mosaic(1, 0)
    pv = out_to_mosaic(0, 1)
    a, d = pu[0] - p00[0], pv[0] - p00[0]
    b, e = pu[1] - p00[1], pv[1] - p00[1]
    georef = mosaic.transform(
        (size, size), Image.AFFINE, (a, b, p00[0], d, e, p00[1]), resample=Image.BILINEAR
    )

    # ---------------------------------------------------------- panel A ------
    font_big = load_font(30)
    font_small = load_font(17)
    font_label = load_font(15)

    ref = georef.copy()
    draw = ImageDraw.Draw(ref)
    draw_vectors(draw, geom, extent, size, width=3, label_font=font_label)
    draw.text((14, 10), "OSM 底图 + 本工程使用的 OSM 矢量", font=font_small, fill=(20, 20, 20))
    draw.text(
        (14, size - 26),
        "底图 © OpenStreetMap contributors (ODbL) — tile.openstreetmap.de z15",
        font=font_label,
        fill=(30, 30, 30),
    )
    ref.save(os.path.join(OUT, "20-map-osm-reference.png"))

    # ---------------------------------------------------------- panel B ------
    # Water fill at low alpha so the geometry underneath stays visible.
    water_task = water_mask_from_polygon(
        geom["shoreline"]["outer"], geom["shoreline"]["holes"], extent, size
    )
    overlay = model.copy()
    tint = Image.new("RGB", (size, size), C_WATER_FILL)
    overlay = Image.composite(
        Image.blend(overlay, tint, 0.22), overlay, water_task
    )
    draw = ImageDraw.Draw(overlay)
    draw_vectors(draw, geom, extent, size, width=3, label_font=font_label)
    draw.text((14, 10), "模型俯视图（正交、正北向上）+ 同一套矢量", font=font_small, fill=(255, 255, 255))
    overlay.save(os.path.join(OUT, "21-map-model-vectors.png"))

    # ---------------------------------------------------------- panel C ------
    gap = 24
    header = 56
    width = size * 2 + gap
    sheet = Image.new("RGB", (width, size + header + 34), (250, 249, 246))
    sd = ImageDraw.Draw(sheet)
    sd.text((18, 14), "西湖地理骨架验收：模型布局 vs. 真实地图（同一 4000 m 范围，正北向上）", font=font_big, fill=(24, 24, 24))
    sheet.paste(ref, (0, header))
    sheet.paste(overlay, (size + gap, header))
    legend_y = header + size + 8
    for i, (col, text) in enumerate(
        [
            (C_SHORE, "OSM 湖岸线（relation 2308774）"),
            (C_CAUSE, "苏堤/白堤中心线（OSM ways）"),
            (C_POI, "景点锚点（OSM node/way）"),
        ]
    ):
        x = 20 + i * 420
        sd.line([(x, legend_y + 8), (x + 30, legend_y + 8)], fill=col, width=4)
        sd.text((x + 38, legend_y), text, font=font_small, fill=(30, 30, 30))
    sheet.save(os.path.join(OUT, "22-map-side-by-side.png"))

    # ---------------------------------------------------------- panel D ------
    blend = Image.blend(georef, model, 0.5)
    bd = ImageDraw.Draw(blend)
    bd.text((14, 10), "50/50 叠加：真实地图 × 模型俯视", font=font_small, fill=(255, 255, 255))
    blend.save(os.path.join(OUT, "23-map-blend.png"))

    # ------------------------------------------------ quantitative check ------
    tile_water = water_mask_from_tiles(georef)
    score = iou(tile_water, water_task)
    print(f"[map] water-mask IoU (OSM tile imagery vs OSM lake polygon) = {score:.3f}")

    report = {
        "zoom": ZOOM,
        "mosaicPixels": mosaic.size,
        "georeferencing": {
            "modelMetresPerPixel": (extent["halfSize"] * 2) / size,
            "tileMetresPerPixel": 156543.03392 * math.cos(math.radians(origin["lat"])) / (2 ** ZOOM),
        },
        "waterMaskIoU": round(score, 4),
        "outputs": [
            "20-map-osm-reference.png",
            "21-map-model-vectors.png",
            "22-map-side-by-side.png",
            "23-map-blend.png",
        ],
        "attribution": "base map © OpenStreetMap contributors, ODbL 1.0; tiles tile.openstreetmap.de",
    }
    with open(os.path.join(OUT, "map-comparison-report.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)

    if score < 0.80:
        print(
            "[map] FAIL: the georeferenced OSM imagery does not agree with the OSM lake "
            "polygon, so the comparison is misregistered."
        )
        return 1
    print("[map] PASS: georeferencing agrees with the OSM lake polygon.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
