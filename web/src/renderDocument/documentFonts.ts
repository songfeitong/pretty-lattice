import type { Font } from "@pdf-lib/fontkit";

import { geistRegularBytes } from "../export/pdfTextExport";
import type { DocumentLabel } from "./schema";

export type FontLoader = (sha256: string) => Promise<Uint8Array>;
// pdf-lib emits unkerned glyph advances. Match those advances in Canvas.
export const FONT_FEATURES = { kern: false, liga: false };
const SYMBOL_URL = new URL("../assets/fonts/PrettyLatticeSymbols-Regular.ttf", import.meta.url).href;
const MAX_CUSTOM_FONTS = 8;
const MAX_CUSTOM_BYTES = 64 * 1024 * 1024;

export function fontCapHeight(font: Font): number {
  if (Number.isFinite(font.capHeight) && font.capHeight > 0) return font.capHeight;
  const height = font.layout("H", FONT_FEATURES).bbox.maxY;
  if (Number.isFinite(height) && height > 0) return height;
  return 0.7 * (Number.isFinite(font.ascent) && font.ascent > 0 ? font.ascent : font.unitsPerEm);
}

async function customFontBytes(id: string, loadFont?: FontLoader) {
  if (!loadFont) throw new Error("Missing document font loader.");
  const subtle = globalThis.crypto?.subtle;
  if (!subtle?.digest) throw new Error("Custom font verification requires Web Crypto in a secure context.");
  const bytes = await loadFont(id);
  if (String.fromCharCode(...bytes.subarray(0, 4)) === "ttcf") {
    throw new Error("TrueType font collections (ttcf) are unsupported.");
  }
  const hash = await subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  const actual = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  if (actual !== id) throw new Error(`SHA-256 mismatch for document font ${id}.`);
  return bytes;
}

async function loadDocumentFont(id: string, loadFont?: FontLoader) {
  let bytes: Uint8Array;
  let familyName: string;
  if (id === "geist") {
    bytes = await geistRegularBytes();
    familyName = "PrettyLatticeDocumentGeist";
  } else if (id === "symbols") {
    const response = await fetch(SYMBOL_URL);
    if (!response.ok) throw new Error("Failed to load document symbol font.");
    bytes = new Uint8Array(await response.arrayBuffer());
    familyName = "PrettyLatticeSymbols";
  } else {
    bytes = await customFontBytes(id, loadFont);
    familyName = `PrettyLatticeFont_${id}`;
  }
  const module = await import("@pdf-lib/fontkit");
  const fontkit = module.default ?? module;
  const font = fontkit.create(bytes);
  const capHeight = fontCapHeight(font);
  const face = new FontFace(familyName, bytes.slice().buffer, {
    featureSettings: '"kern" 0, "liga" 0',
  });
  await face.load();
  document.fonts.add(face);
  return { bytes, font, fontkit, familyName, face, capHeight };
}

type DocumentFont = Awaited<ReturnType<typeof loadDocumentFont>>;
export type DocumentFonts = ReadonlyMap<string, DocumentFont>;
const cache = new Map<string, DocumentFont>();

export function clearDocumentFontCache() {
  for (const { face } of cache.values()) document.fonts.delete(face);
  cache.clear();
}

// The worker handles one job at a time. Keep all of its faces registered
// until drawing finishes, even when a single document exceeds the LRU budget.
export async function withDocumentFonts<T>(
  labels: readonly DocumentLabel[],
  loadFont: FontLoader | undefined,
  draw: (fonts: DocumentFonts) => T | Promise<T>,
) {
  const ids = new Set(["geist", "symbols"]);
  for (const { font } of labels) if (font) ids.add(font);
  try {
    for (const id of ids) {
      const entry = cache.get(id) ?? await loadDocumentFont(id, loadFont);
      cache.delete(id);
      cache.set(id, entry);
    }
    return await draw(cache);
  } finally {
    const custom = [...cache].filter(([id]) => id !== "geist" && id !== "symbols");
    let bytes = custom.reduce((sum, [, font]) => sum + font.bytes.byteLength, 0);
    for (const [index, [id, font]] of custom.entries()) {
      if (custom.length - index <= MAX_CUSTOM_FONTS && bytes <= MAX_CUSTOM_BYTES) break;
      document.fonts.delete(font.face);
      bytes -= font.bytes.byteLength;
      cache.delete(id);
    }
  }
}
