/**
 * Core shared types for the West Lake Explorer scene.
 *
 * All spatial values are in METRES, in the scene's local ENU frame:
 *   +X = east, +Z = south, +Y = up (0 = lake water surface level).
 *
 * Use `geo.ts` to convert real WGS84 coordinates into this frame.
 */

/** A point in the local scene frame. */
export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

/** A 2D footprint point (x, z) in local metres. */
export type Point2 = [number, number];

/** Water surface height (metres, local Y). The lake is the datum. */
export const WATER_LEVEL = 0;

/**
 * A clickable point of interest.
 *
 * Positions are real: they come from OSM anchors converted through `toLocal()`.
 */
export interface Poi {
  /** Stable machine id, e.g. "leifeng". */
  id: string;
  /** Chinese display name, e.g. "雷峰塔". */
  name: string;
  /** Short English / pinyin label for compact UI. */
  nameEn: string;
  /** One-line Chinese summary shown in the list. */
  tagline: string;
  /** Multi-sentence Chinese description for the info panel. */
  description: string;
  /** Focus point in local metres (usually the base of the structure). */
  position: Vec3Like;
  /** Suggested camera position when this POI is selected. */
  camera: Vec3Like;
  /** Which of the Ten Scenes of West Lake this belongs to, if any. */
  tenScenes?: string;
  /** Provenance note: which OSM object / source backs this position. */
  source: string;
  /** True when the position is a documented approximation rather than surveyed. */
  approximate?: boolean;
  /**
   * Height above `position.y`, in metres, at which this POI's floating label and
   * click proxy should sit. Must match the real building height: a fixed height
   * for every POI puts small objects' labels far above them.
   */
  labelHeight?: number;
}

/** A group of scene content that can be toggled and exported as one unit. */
export interface ExportableGroup {
  /** Group id used in the export menu, e.g. "leifeng". */
  id: string;
  /** Chinese label shown to the user. */
  label: string;
  /** The three.js group. */
  object: import("three").Object3D;
}

/** Quality tiers control geometry detail and vegetation counts. */
export type QualityTier = "low" | "medium" | "high";
