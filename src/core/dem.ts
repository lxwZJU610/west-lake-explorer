/**
 * Real-terrain elevation from a satellite DEM.
 *
 * Data source
 * -----------
 * AWS Open Data "Terrain Tiles" (Terrarium encoding), derived from SRTM,
 * GMTED2010 and national elevation models. Public domain / open data.
 *   https://registry.opendata.aws/terrain-tiles/
 *   https://github.com/tilezen/joerd/blob/master/docs/formats.md#terrarium
 *
 * Fetched by `data/fetch-dem.cjs` into `data/dem_xihu.json` as a regular
 * lon/lat grid, validated by `tools/verify-dem.mjs` (18 assertions, incl. lake
 * surface flatness and known hill heights).
 *
 * Coordinate contract
 * -------------------
 * The scene uses a local East-North-Up metre frame (see core/geo.ts):
 *   +X = east, +Z = south, +Y = up, 1 unit = 1 metre, Y = 0 is LAKE SURFACE.
 *
 * The DEM gives heights above SEA LEVEL, and West Lake's surface sits at about
 * 7-10 m ASL. So a raw DEM value cannot be used as a scene Y directly: the lake
 * would appear several metres up in the air. Everything here is therefore
 * converted to "metres above the lake surface" by subtracting the measured lake
 * datum.
 */
import demData from "../../data/dem_xihu.json";
import { toLocal } from "./geo";

/** Shape of the baked DEM file. */
interface DemFile {
  source: string;
  license: string;
  zoom: number;
  bbox: { south: number; north: number; west: number; east: number };
  gridSize: number;
  /** grid[row][col], row 0 = north, col 0 = west, metres above SEA level. */
  grid: number[][];
  minElevation: number;
  maxElevation: number;
}

const dem = demData as unknown as DemFile;
const { bbox, gridSize, grid } = dem;

/**
 * Lake surface height above sea level, metres.
 *
 * Measured from the DEM itself over open water rather than hard-coded, so the
 * whole scene stays consistent with the data: if the DEM were replaced by a
 * different product, the datum follows automatically.
 *
 * Real West Lake surface is ~7 m ASL; this DEM resolves it at ~10 m.
 */
function measureLakeDatum(): number {
  const samples = [
    [30.2485, 120.1396], // 湖心亭
    [30.2395, 120.1398], // 三潭印月
    [30.246, 120.1384], // lake centre
    [30.2605, 120.1465], // near 断桥
    [30.235, 120.135], // south basin
    [30.251, 120.145], // north-east basin
  ];
  let sum = 0;
  for (const [lat, lon] of samples) sum += rawElevationAt(lat, lon);
  return sum / samples.length;
}

/** Lake surface elevation in metres ASL, measured from the DEM. */
export const LAKE_DATUM_ASL = measureLakeDatum();

/**
 * Bilinear sample of the DEM at a WGS84 coordinate.
 * Returns metres above SEA level.
 */
export function rawElevationAt(lat: number, lon: number): number {
  // Normalised grid coordinates (col 0 = west, row 0 = north).
  const fx = ((lon - bbox.west) / (bbox.east - bbox.west)) * (gridSize - 1);
  const fy = ((bbox.north - lat) / (bbox.north - bbox.south)) * (gridSize - 1);

  // Outside the sampled area: clamp to the edge sample. The scene's far hills
  // extend past the DEM, and clamping keeps the terrain continuous instead of
  // dropping to zero at the boundary.
  const cx = Math.max(0, Math.min(gridSize - 1, fx));
  const cy = Math.max(0, Math.min(gridSize - 1, fy));

  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(gridSize - 1, x0 + 1);
  const y1 = Math.min(gridSize - 1, y0 + 1);
  const tx = cx - x0;
  const ty = cy - y0;

  const h00 = grid[y0][x0];
  const h10 = grid[y0][x1];
  const h01 = grid[y1][x0];
  const h11 = grid[y1][x1];

  return (h00 * (1 - tx) + h10 * tx) * (1 - ty) + (h01 * (1 - tx) + h11 * tx) * ty;
}

/**
 * Elevation ABOVE LAKE SURFACE in metres, at a scene-space position.
 *
 * This is the function the terrain mesh and every prop should use: it returns
 * 0 at the waterline and positive values on land, matching the scene's Y axis.
 */
export function elevationAboveLakeAtScene(x: number, z: number): number {
  // Invert the local projection to get back to degrees.
  const lat = 30.246 - z / 111132.92;
  const lon = 120.1384 + x / 96246.285;
  return rawElevationAt(lat, lon) - LAKE_DATUM_ASL;
}

/**
 * Convenience wrapper matching the old `heightAt(x, z)` signature: metres above
 * the lake surface at a scene position.
 */
export function demHeightAt(x: number, z: number): number {
  return elevationAboveLakeAtScene(x, z);
}

/** Coverage test: is this scene position inside the sampled DEM area? */
export function isInsideDem(x: number, z: number): boolean {
  const [near] = toLocal(bbox.north, bbox.west);
  void near;
  const lat = 30.246 - z / 111132.92;
  const lon = 120.1384 + x / 96246.285;
  return lat >= bbox.south && lat <= bbox.north && lon >= bbox.west && lon <= bbox.east;
}

/** Diagnostics for the UI / audit: where the DEM came from and its range. */
export const DEM_INFO = {
  source: dem.source,
  license: dem.license,
  zoom: dem.zoom,
  bbox: dem.bbox,
  gridSize: dem.gridSize,
  minElevationASL: dem.minElevation,
  maxElevationASL: dem.maxElevation,
  lakeDatumASL: LAKE_DATUM_ASL,
  maxElevationAboveLake: dem.maxElevation - LAKE_DATUM_ASL,
} as const;
