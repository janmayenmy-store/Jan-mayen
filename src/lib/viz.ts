/**
 * Chart tokens. Single-series charts use INK; previous-period comparison uses COMPARE (grey).
 * SERIES is a muted Nordic categorical palette validated with the dataviz validator (light surface):
 * lightness band, chroma floor, adjacent CVD ΔE ≥ 10.0, normal-vision ΔE ≥ 19.6 — all PASS.
 * Slot 4 (ochre) is < 3:1 contrast, so every multi-series chart ships with a legend + table view.
 * Assign slots in fixed order by entity (never by rank); fold anything past 6 into "Other".
 */
export const INK = "#141414";
export const COMPARE = "#bdbab5";
export const GRID = "#efedea";
export const AXIS = "#8a8a8f";
export const SERIES = ["#3b6ea5", "#d0703c", "#2e9a85", "#c99a1e", "#b35d8f", "#4c8a2c"] as const;

/** Stable colour per social network so a platform keeps its hue on every chart. */
export const PLATFORM_COLOR: Record<string, string> = {
  instagram: SERIES[0],
  tiktok: SERIES[1],
  facebook: SERIES[2],
  threads: SERIES[3],
  pinterest: SERIES[4],
  other: SERIES[5],
};
