import type { Font } from "@pdf-lib/fontkit";
import type { PDFDocument, PDFFont } from "pdf-lib";

import { createRasterPdf, geistRegularBytes, savePdfBlob } from "../export/pdfTextExport";
import { canvasToPngBlob, hexColorToRgbComponents } from "../export/rasterCanvas";
import type { FigureSpecWarning } from "../model/figureSpecResolver";
import { projectPoint, type PreparedRenderDocument } from "./projection";
import type { DocumentLabel } from "./schema";

const FONT_FEATURES = { kern: false, liga: false };
const FONT_FAMILY = "PrettyLatticeDocumentGeist";
let fontPromise: Promise<Awaited<ReturnType<typeof loadGeist>>> | undefined;

async function loadGeist() {
  const [bytes, module] = await Promise.all([geistRegularBytes(), import("@pdf-lib/fontkit")]);
  const fontkit = module.default ?? module;
  const font = fontkit.create(bytes);
  const face = new FontFace(FONT_FAMILY, bytes.slice().buffer, {
    featureSettings: '"kern" 0, "liga" 0',
  });
  await face.load();
  document.fonts.add(face);
  return { bytes, font, fontkit };
}

function documentFont() {
  return fontPromise ??= loadGeist().catch(error => {
    fontPromise = undefined;
    throw error;
  });
}

interface PositionedLabel extends DocumentLabel {
  baselineX: number;
  baselineY: number;
}

function layoutLabels(
  { document: doc, projection }: PreparedRenderDocument,
  font: Font,
  warnings: FigureSpecWarning[],
): PositionedLabel[] {
  return doc.labels.map((label, index) => {
    const missing = new Set<string>();
    const text = Array.from(label.text, char => {
      const code = char.codePointAt(0)!;
      if (font.hasGlyphForCodePoint(code)) return char;
      missing.add(`U+${code.toString(16).toUpperCase().padStart(4, "0")}`);
      return "?";
    }).join("");
    if (missing.size) {
      warnings.push({
        code: "missing-glyph",
        path: `/labels/${index}/text`,
        message: `Geist Regular lacks ${[...missing].join(", ")}. Replaced with '?'.`,
      });
    }

    // pdf-lib emits unkerned glyph advances. Match them in Canvas and use
    // the same TTF metrics for alignment in both output formats.
    const run = font.layout(text, FONT_FEATURES);
    const scale = label.fontSizePx / font.unitsPerEm;
    const width = scale * run.advanceWidth;
    const [x, y] = projectPoint(projection, label.anchor);
    const shift = label.align === "right" ? width : label.align === "center" ? width / 2 : 0;
    const baselineX = x + label.offsetPx[0] - shift;
    const baselineY = y + label.offsetPx[1];
    const { minX, maxX, minY, maxY } = run.bbox;
    if (baselineX + Math.min(0, minX * scale) < 0 ||
        baselineX + Math.max(width, maxX * scale) > projection.widthPx ||
        baselineY - Math.max(0, maxY * scale) < 0 ||
        baselineY - Math.min(0, minY * scale) > projection.heightPx) {
      warnings.push({
        code: "label-outside-frame",
        path: `/labels/${index}`,
        message: "Label extends outside the canvas and may be clipped.",
      });
    }
    return { ...label, text, baselineX, baselineY };
  });
}

export async function encodeDocumentCanvas(
  prepared: PreparedRenderDocument,
  canvas: HTMLCanvasElement,
  warnings: FigureSpecWarning[],
): Promise<Blob> {
  const { document: doc, projection: { widthPx: width, heightPx: height } } = prepared;
  const geist = doc.labels.length ? await documentFont() : null;
  const labels = geist ? layoutLabels(prepared, geist.font, warnings) : [];

  if (doc.export.format === "png") {
    if (labels.length) {
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Could not prepare document label canvas.");
      context.textBaseline = "alphabetic";
      context.textAlign = "left";
      context.fontKerning = "none";
      for (const label of labels) {
        context.font = `${label.fontSizePx}px "${FONT_FAMILY}"`;
        context.fillStyle = label.color;
        context.globalAlpha = label.opacity;
        context.fillText(label.text, label.baselineX, label.baselineY);
      }
    }
    return canvasToPngBlob(canvas);
  }

  const { pdf, page } = await createRasterPdf({ blob: await canvasToPngBlob(canvas), width, height });
  if (geist) {
    const { rgb } = await import("pdf-lib");
    pdf.registerFontkit(geist.fontkit);
    const font = await pdf.embedFont(geist.bytes, { features: FONT_FEATURES });
    for (const label of labels) {
      page.drawText(label.text, {
        color: rgb(...hexColorToRgbComponents(label.color)),
        font,
        opacity: label.opacity,
        size: label.fontSizePx,
        x: label.baselineX,
        y: height - label.baselineY,
      });
    }
    await splitUnicodeMapBlocks(pdf, font);
  }
  return savePdfBlob(pdf);
}

// pdf-lib puts the entire font in one bfchar block. PDF readers including
// Ghostscript ignore the map when it exceeds the 100-entry CMap limit.
async function splitUnicodeMapBlocks(pdf: PDFDocument, font: PDFFont) {
  const { PDFDict, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } = await import("pdf-lib");
  await pdf.flush();
  const dictionary = pdf.context.lookup(font.ref, PDFDict);
  const ref = dictionary.get(PDFName.of("ToUnicode"));
  if (!(ref instanceof PDFRef)) throw new Error("Missing Geist Unicode map.");
  const stream = pdf.context.lookup(ref);
  if (!(stream instanceof PDFRawStream)) throw new Error("Invalid Geist Unicode map.");
  const map = new TextDecoder().decode(decodePDFRawStream(stream).decode());
  const fixed = map.replace(/\d+ beginbfchar\n([\s\S]*?)endbfchar/g, (_, rows: string) => {
    const entries = rows.trim().split("\n");
    const blocks: string[] = [];
    for (let i = 0; i < entries.length; i += 100) {
      const group = entries.slice(i, i + 100);
      blocks.push([group.length + " beginbfchar", ...group, "endbfchar"].join("\n"));
    }
    return blocks.join("\n");
  });
  pdf.context.assign(ref, pdf.context.flateStream(fixed));
}
