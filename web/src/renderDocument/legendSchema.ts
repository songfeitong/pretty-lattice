import type { MaterialPresetId } from "../model/materialPresets";
import { MATERIAL_PRESETS, type HexColor } from "./schema";

export const LEGEND_SWATCH_KINDS = [
  "sphere",
  "face",
  "isosurface",
  "line",
  "arrow",
] as const;
export type DocumentLegendSwatchKind = (typeof LEGEND_SWATCH_KINDS)[number];
export type DocumentLegendLayout = "horizontal" | "vertical";
export type DocumentLegendPosition = "bottom" | "right" | "top" | "left";

export interface DocumentLegendDash {
  gap: number;
  length: number;
}

export interface DocumentLegendEntry {
  color: HexColor;
  dash?: DocumentLegendDash;
  edgeColor?: HexColor;
  edgeOpacity?: number;
  edgeWidthPx?: number;
  kind: DocumentLegendSwatchKind;
  label: string;
  lineWidth?: number;
  material?: MaterialPresetId;
  opacity?: number;
  scale?: number;
  secondaryColor?: HexColor;
  shading?: "lit" | "unlit";
}

export interface DocumentLegend {
  entries: DocumentLegendEntry[];
  font?: string;
  fontSizePx?: number;
  gapPx?: number;
  itemGapPx?: number;
  layout?: DocumentLegendLayout;
  paddingPx?: number;
  position?: DocumentLegendPosition;
  swatchSizePx?: number;
  textColor?: HexColor;
  textGapPx?: number;
}

export interface LegendDocument {
  background: "transparent" | HexColor;
  entries: DocumentLegendEntry[];
  export: {
    format: "png" | "pdf";
    supersampling: 1 | 2 | 4;
  };
  font?: string;
  fontSizePx: number;
  itemGapPx?: number;
  layout: DocumentLegendLayout;
  paddingPx?: number;
  swatchSizePx?: number;
  textColor?: HexColor;
  textGapPx?: number;
  version: 1;
}

const MAX_LEGEND_ENTRIES = 128;
const MAX_LABEL_LENGTH = 256;

function invalid(path: string, reason: string): never {
  throw new Error(`Invalid LegendDocument at ${path || "/"}: ${reason}.`);
}

function asObject(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    invalid(path, "expected an object");
  }
  return value as Record<string, unknown>;
}

function checkAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, path: string) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) invalid(`${path}/${key}`, "unknown field");
  }
}

function checkHex(value: unknown, path: string): HexColor {
  if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value)) {
    invalid(path, "expected #RRGGBB");
  }
  return value.toLowerCase() as HexColor;
}

function checkSha256(value: unknown, path: string): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) {
    invalid(path, "expected a lowercase SHA-256 digest");
  }
  return value;
}

function checkFinite(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    invalid(path, "expected a finite number");
  }
  return value;
}

function checkPositive(value: unknown, path: string): number {
  const n = checkFinite(value, path);
  if (n <= 0) invalid(path, "must be positive");
  return n;
}

function checkNonnegative(value: unknown, path: string): number {
  const n = checkFinite(value, path);
  if (n < 0) invalid(path, "must be nonnegative");
  return n;
}

function checkFraction(value: unknown, path: string): number {
  const n = checkFinite(value, path);
  if (n < 0 || n > 1) invalid(path, "must be in [0, 1]");
  return n;
}

function checkChoice<const T extends string | number>(
  value: unknown,
  options: readonly T[],
  path: string,
): T {
  if (!options.includes(value as T)) {
    invalid(path, `expected ${options.join(" or ")}`);
  }
  return value as T;
}

const ENTRY_KEYS = new Set([
  "label",
  "kind",
  "color",
  "secondaryColor",
  "opacity",
  "material",
  "shading",
  "scale",
  "edgeColor",
  "edgeOpacity",
  "edgeWidthPx",
  "dash",
  "lineWidth",
]);

const DASH_KEYS = new Set(["length", "gap"]);

function validateEntry(raw: unknown, path: string): DocumentLegendEntry {
  const obj = asObject(raw, path);
  checkAllowedKeys(obj, ENTRY_KEYS, path);

  if (typeof obj.label !== "string" || [...obj.label].length > MAX_LABEL_LENGTH) {
    invalid(`${path}/label`, `expected a string up to ${MAX_LABEL_LENGTH} characters`);
  }
  const kind = checkChoice(obj.kind, LEGEND_SWATCH_KINDS, `${path}/kind`);
  const color = checkHex(obj.color, `${path}/color`);

  const entry: DocumentLegendEntry = { color, kind, label: obj.label };
  if (obj.secondaryColor !== undefined) {
    entry.secondaryColor = checkHex(obj.secondaryColor, `${path}/secondaryColor`);
  }
  if (obj.opacity !== undefined) {
    entry.opacity = checkFraction(obj.opacity, `${path}/opacity`);
  }
  if (obj.material !== undefined) {
    entry.material = checkChoice(obj.material, MATERIAL_PRESETS, `${path}/material`);
  }
  if (obj.shading !== undefined) {
    entry.shading = checkChoice(obj.shading, ["lit", "unlit"] as const, `${path}/shading`);
  }
  if (obj.scale !== undefined) {
    const scale = checkFinite(obj.scale, `${path}/scale`);
    if (scale < 0.5 || scale > 1.35) invalid(`${path}/scale`, "must be in [0.5, 1.35]");
    entry.scale = scale;
  }
  if (obj.edgeColor !== undefined) {
    entry.edgeColor = checkHex(obj.edgeColor, `${path}/edgeColor`);
  }
  if (obj.edgeOpacity !== undefined) {
    entry.edgeOpacity = checkFraction(obj.edgeOpacity, `${path}/edgeOpacity`);
  }
  if (obj.edgeWidthPx !== undefined) {
    entry.edgeWidthPx = checkPositive(obj.edgeWidthPx, `${path}/edgeWidthPx`);
  }
  if (obj.dash !== undefined) {
    const dashObj = asObject(obj.dash, `${path}/dash`);
    checkAllowedKeys(dashObj, DASH_KEYS, `${path}/dash`);
    entry.dash = {
      gap: checkPositive(dashObj.gap, `${path}/dash/gap`),
      length: checkPositive(dashObj.length, `${path}/dash/length`),
    };
  }
  if (obj.lineWidth !== undefined) {
    const lw = checkFinite(obj.lineWidth, `${path}/lineWidth`);
    if (lw < 0.25 || lw > 4) invalid(`${path}/lineWidth`, "must be in [0.25, 4]");
    entry.lineWidth = lw;
  }
  return entry;
}

function validateEntries(raw: unknown, path: string): DocumentLegendEntry[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_LEGEND_ENTRIES) {
    invalid(path, `expected 1 to ${MAX_LEGEND_ENTRIES} entries`);
  }
  return raw.map((item, i) => validateEntry(item, `${path}/${i}`));
}

const DOCUMENT_LEGEND_KEYS = new Set([
  "entries",
  "layout",
  "position",
  "fontSizePx",
  "font",
  "textColor",
  "swatchSizePx",
  "paddingPx",
  "gapPx",
  "itemGapPx",
  "textGapPx",
]);

export function validateDocumentLegend(raw: unknown, path = "/legend"): DocumentLegend {
  const obj = asObject(raw, path);
  checkAllowedKeys(obj, DOCUMENT_LEGEND_KEYS, path);
  const legend: DocumentLegend = {
    entries: validateEntries(obj.entries, `${path}/entries`),
  };
  if (obj.layout !== undefined) {
    legend.layout = checkChoice(obj.layout, ["horizontal", "vertical"] as const, `${path}/layout`);
  }
  if (obj.position !== undefined) {
    legend.position = checkChoice(
      obj.position,
      ["bottom", "right", "top", "left"] as const,
      `${path}/position`,
    );
  }
  if (obj.fontSizePx !== undefined) {
    const fs = checkPositive(obj.fontSizePx, `${path}/fontSizePx`);
    if (fs > 512) invalid(`${path}/fontSizePx`, "must be <= 512");
    legend.fontSizePx = fs;
  }
  if (obj.font !== undefined) {
    legend.font = checkSha256(obj.font, `${path}/font`);
  }
  if (obj.textColor !== undefined) {
    legend.textColor = checkHex(obj.textColor, `${path}/textColor`);
  }
  if (obj.swatchSizePx !== undefined) {
    const ss = checkPositive(obj.swatchSizePx, `${path}/swatchSizePx`);
    if (ss > 1024) invalid(`${path}/swatchSizePx`, "must be <= 1024");
    legend.swatchSizePx = ss;
  }
  if (obj.paddingPx !== undefined) {
    legend.paddingPx = checkNonnegative(obj.paddingPx, `${path}/paddingPx`);
  }
  if (obj.gapPx !== undefined) {
    legend.gapPx = checkNonnegative(obj.gapPx, `${path}/gapPx`);
  }
  if (obj.itemGapPx !== undefined) {
    legend.itemGapPx = checkNonnegative(obj.itemGapPx, `${path}/itemGapPx`);
  }
  if (obj.textGapPx !== undefined) {
    legend.textGapPx = checkNonnegative(obj.textGapPx, `${path}/textGapPx`);
  }
  return legend;
}

const STANDALONE_LEGEND_KEYS = new Set([
  "version",
  "entries",
  "layout",
  "background",
  "fontSizePx",
  "font",
  "textColor",
  "swatchSizePx",
  "paddingPx",
  "itemGapPx",
  "textGapPx",
  "export",
]);

const EXPORT_KEYS = new Set(["format", "supersampling"]);

export function validateLegendDocument(raw: unknown): LegendDocument {
  const obj = asObject(raw, "");
  checkAllowedKeys(obj, STANDALONE_LEGEND_KEYS, "");
  const version =
    obj.version === undefined ? 1 : checkChoice(obj.version, [1] as const, "/version");
  const entries = validateEntries(obj.entries, "/entries");
  const layout =
    obj.layout === undefined
      ? "horizontal"
      : checkChoice(obj.layout, ["horizontal", "vertical"] as const, "/layout");
  const background =
    obj.background === undefined || obj.background === "transparent"
      ? "transparent"
      : checkHex(obj.background, "/background");
  const fontSizePx =
    obj.fontSizePx === undefined ? 28 : checkPositive(obj.fontSizePx, "/fontSizePx");
  if (fontSizePx > 512) invalid("/fontSizePx", "must be <= 512");

  let format: "png" | "pdf" = "png";
  let supersampling: 1 | 2 | 4 = 2;
  if (obj.export !== undefined) {
    const expObj = asObject(obj.export, "/export");
    checkAllowedKeys(expObj, EXPORT_KEYS, "/export");
    format = checkChoice(expObj.format, ["png", "pdf"] as const, "/export/format");
    supersampling = checkChoice(
      expObj.supersampling,
      [1, 2, 4] as const,
      "/export/supersampling",
    );
  }

  const doc: LegendDocument = {
    background,
    entries,
    export: { format, supersampling },
    fontSizePx,
    layout,
    version,
  };
  if (obj.font !== undefined) {
    doc.font = checkSha256(obj.font, "/font");
  }
  if (obj.textColor !== undefined) {
    doc.textColor = checkHex(obj.textColor, "/textColor");
  }
  if (obj.swatchSizePx !== undefined) {
    const ss = checkPositive(obj.swatchSizePx, "/swatchSizePx");
    if (ss > 1024) invalid("/swatchSizePx", "must be <= 1024");
    doc.swatchSizePx = ss;
  }
  if (obj.paddingPx !== undefined) {
    doc.paddingPx = checkNonnegative(obj.paddingPx, "/paddingPx");
  }
  if (obj.itemGapPx !== undefined) {
    doc.itemGapPx = checkNonnegative(obj.itemGapPx, "/itemGapPx");
  }
  if (obj.textGapPx !== undefined) {
    doc.textGapPx = checkNonnegative(obj.textGapPx, "/textGapPx");
  }
  return doc;
}
