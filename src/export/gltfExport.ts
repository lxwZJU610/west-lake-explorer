/**
 * GLB export — turns a three.js subtree into a downloadable `.glb`.
 *
 * Caveats handled here
 * --------------------
 * 1. **Helper objects.** Camera helpers, grids, light gizmos, water proxies and
 *    label anchors live in the scene but must not appear in the exported model.
 *    Anything carrying `userData.excludeFromExport === true` is temporarily
 *    hidden and restored afterwards, even if the export throws.
 * 2. **Empty objects.** `GLTFExporter` on a subtree with no renderable geometry
 *    produces an empty file, which reads as a silent failure. We detect that up
 *    front and raise a clear error instead.
 * 3. **Object URLs.** Revoked in a `finally` block so repeated exports do not
 *    leak blob memory.
 */

import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import type { Object3D } from "three";

/** One exportable scene group, matched by the ids in the export menu. */
export interface ExportTarget {
  id: string;
  label: string;
  object: Object3D;
}

/** Options accepted by `exportObjectToGLB`. */
export interface ExportOptions {
  /** Emit binary `.glb` (default) or JSON `.gltf`. */
  binary?: boolean;
  /** Download filename without extension. Defaults to `west-lake-<id>`. */
  filename?: string;
}

/** Restores every temporarily hidden object when called. */
type Restore = () => void;

/**
 * Hide every descendant flagged `userData.excludeFromExport`, and return a
 * function that puts the original visibility back.
 */
function hideExcluded(root: Object3D): Restore {
  const changed: Array<{ object: Object3D; wasVisible: boolean }> = [];

  root.traverse((child) => {
    if (child.userData && child.userData.excludeFromExport === true && child.visible) {
      changed.push({ object: child, wasVisible: child.visible });
      child.visible = false;
    }
  });

  return () => {
    for (const { object, wasVisible } of changed) {
      object.visible = wasVisible;
    }
    changed.length = 0;
  };
}

/**
 * Count meshes with geometry under `root`, so we can fail early on an empty
 * subtree instead of downloading a useless zero-byte file.
 */
function countRenderableMeshes(root: Object3D): number {
  let count = 0;
  root.traverse((child) => {
    // `isMesh` covers Mesh, SkinnedMesh and InstancedMesh alike.
    const mesh = child as Object3D & { isMesh?: boolean; geometry?: unknown };
    if (mesh.isMesh === true && mesh.geometry) count += 1;
  });
  return count;
}

/** Trigger a browser download of `blob` under `filename`. */
function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noopener";
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    // Give the browser a tick to start the download before revoking.
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

/** Strip characters that browsers dislike in a download filename. */
function sanitizeFilename(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").trim();
  return cleaned.length > 0 ? cleaned : "west-lake-export";
}

/**
 * Run the exporter and return the result as a Blob.
 *
 * Shared by both public entry points so the option set and error wrapping stay
 * identical between them.
 */
async function parseToBlob(
  object: Object3D,
  binary: boolean,
  label: string
): Promise<Blob> {
  if (countRenderableMeshes(object) === 0) {
    throw new Error(`「${label}」没有可导出的网格几何体。`);
  }

  const restore = hideExcluded(object);
  const exporter = new GLTFExporter();

  try {
    const result = await exporter.parseAsync(object, {
      binary,
      onlyVisible: true,
      // Vertex colours are used by the terrain and vegetation, so keep them.
      includeCustomExtensions: false,
    });

    if (binary) {
      if (!(result instanceof ArrayBuffer)) {
        throw new Error("导出器未返回二进制数据。");
      }
      if (result.byteLength === 0) {
        throw new Error(`「${label}」导出结果为空。`);
      }
      return new Blob([result], { type: "model/gltf-binary" });
    }

    const json = JSON.stringify(result, null, 2);
    return new Blob([json], { type: "model/gltf+json" });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`导出「${label}」失败：${reason}`);
  } finally {
    // Restore visibility even when the export threw.
    restore();
  }
}

/**
 * Export one named group and trigger a download as `west-lake-<id>.glb`.
 *
 * Rejects with a friendly `Error` when the group has no geometry or the
 * exporter fails.
 */
export async function exportObjectToGLB(
  target: ExportTarget,
  opts: ExportOptions = {}
): Promise<void> {
  const binary = opts.binary ?? true;
  const extension = binary ? "glb" : "gltf";
  const base = sanitizeFilename(opts.filename ?? `west-lake-${target.id}`);

  const blob = await parseToBlob(target.object, binary, target.label);
  downloadBlob(blob, `${base}.${extension}`);
}

/**
 * Produce the GLB bytes for one target WITHOUT triggering a download.
 *
 * The UI path (`exportObjectToGLB`) ends in `downloadBlob`, which a headless
 * acceptance harness cannot observe. This returns the same bytes so the tests can
 * parse the container and assert it is a real glTF binary containing meshes,
 * materials and UVs — the difference between "the export button exists" and "the
 * export actually produces a usable model file".
 */
export async function exportObjectToArrayBuffer(target: ExportTarget): Promise<ArrayBuffer> {
  const blob = await parseToBlob(target.object, true, target.label);
  return blob.arrayBuffer();
}

/**
 * Export a whole scene (or any root object) under an explicit filename.
 *
 * `filename` may include the extension; when it does not, the extension implied
 * by the binary flag is appended.
 */
export async function exportSceneToGLB(
  root: Object3D,
  filename: string
): Promise<void> {
  const binary = true;
  const base = sanitizeFilename(filename).replace(/\.(glb|gltf)$/i, "");

  const blob = await parseToBlob(root, binary, filename);
  downloadBlob(blob, `${base}.glb`);
}

/**
 * Export several groups as one merged GLB.
 *
 * A `Group` wrapper is used so the individual objects keep their own local
 * transforms; the wrapper itself carries no transform of its own.
 */
export async function exportManyToGLB(
  targets: ExportTarget[],
  filename = "west-lake-scene"
): Promise<void> {
  if (targets.length === 0) {
    throw new Error("没有选中任何可导出的分组。");
  }

  // Import lazily so this module stays cheap when only single exports are used.
  const { Group } = await import("three");
  const wrapper = new Group();
  wrapper.name = sanitizeFilename(filename);

  // Re-parenting would mutate the live scene, so clone the subtrees instead.
  for (const target of targets) {
    const clone = target.object.clone(true);
    clone.name = target.id;
    wrapper.add(clone);
  }

  const blob = await parseToBlob(wrapper, true, filename);
  downloadBlob(blob, `${sanitizeFilename(filename)}.glb`);
}

/** Human-readable byte size, used by the UI when reporting an export. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** exponent;
  const digits = exponent === 0 ? 0 : value < 10 ? 1 : 0;
  return `${value.toFixed(digits)} ${units[exponent]}`;
}
