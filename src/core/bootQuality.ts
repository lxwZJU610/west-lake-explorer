import type { QualityTier as Tier } from "./types";
const valid = (v: string | null): v is Tier => v === "low" || v === "medium" || v === "high";
export function bootQuality(search: string, auto: () => Tier, storage: () => Storage) {
  const query = new URLSearchParams(search);
  if (query.getAll("safe").includes("1")) return { safe: true, name: "low" as Tier };
  const forced = query.get("quality");
  const key = "westlake.quality.v1";
  try {
    if (forced === "auto") storage().removeItem(key);
    else if (valid(forced) && query.get("remember") === "1") storage().setItem(key, forced);
    else if (!valid(forced)) {
      const saved = storage().getItem(key);
      if (valid(saved)) return { safe: false, name: saved };
    }
  } catch { /* private browsing */ }
  return { safe: false, name: valid(forced) ? forced : auto() };
}
export const smallTouch = (coarse: boolean, w: number, h: number) =>
  coarse && Math.min(w,h) < 700 && Math.max(w,h) < 900;
