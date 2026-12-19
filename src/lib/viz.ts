/**
 * Chart tokens.
 * - ACCENT: the single-series colour (trend lines), 4.1:1 against the card surface.
 * - NEUTRAL_BAR: ordinary columns (3.1:1); the emphasised column uses the coral→rose gradient.
 * - COMPARE: previous-period overlay — recessive grey, drawn dashed and always named in a legend.
 * - SERIES: categorical palette validated with the dataviz validator on the card (#f7f6f3) and white
 *   surfaces: lightness band, chroma floor, adjacent CVD ΔE ≥ 10.8, normal-vision ΔE ≥ 20.4 — all PASS.
 *   Slot 4 (amber) is below 3:1 contrast, so every multi-series chart ships with a legend and a table view.
 * Assign slots in fixed order by entity (never by rank); fold anything past 6 into "Other".
 */
export const INK = "#16161d";
export const ACCENT = "#d0466a";
export const ACCENT_FROM = "#e0603d";
export const ACCENT_TO = "#c4397d";
export const NEUTRAL_BAR = "#8d8c96";
export const COMPARE = "#bcbab4";
export const GRID = "#e8e6e1";
export const AXIS = "#6c6c76";
export const SURFACE = "#f7f6f3";
export const SERIES = ["#2f6fe0", "#e0603d", "#0f9b82", "#e1a52a", "#c4397d", "#7a5ae0"] as const;

/** Stable colour per social network so a platform keeps its hue on every chart. */
export const PLATFORM_COLOR: Record<string, string> = {
  instagram: SERIES[0],
  tiktok: SERIES[1],
  facebook: SERIES[2],
  threads: SERIES[3],
  pinterest: SERIES[4],
  other: SERIES[5],
};
