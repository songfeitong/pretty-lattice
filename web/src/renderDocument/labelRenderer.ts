import { createRasterPdf, drawDocumentLabels, savePdfBlob } from "../export/pdfTextExport";
import { canvasToPngBlob } from "../export/rasterCanvas";
import type { FigureSpecWarning } from "../model/figureSpecResolver";
import { FONT_FEATURES, withDocumentFonts, type DocumentFonts, type FontLoader } from "./documentFonts";
import { projectPoint, type PreparedRenderDocument } from "./projection";
import type { DocumentLabel } from "./schema";

export function splitTextRuns(
  text: string,
  fontId: string | undefined,
  fonts: DocumentFonts,
  missing: Set<string>,
) {
  const chain = fontId ? [fontId, "geist", "symbols"] : ["geist", "symbols"];
  const runs: { fontId: string; text: string }[] = [];
  for (const char of text) {
    const code = char.codePointAt(0)!;
    const match = chain.find(id => fonts.get(id)!.font.hasGlyphForCodePoint(code));
    if (!match) missing.add(`U+${code.toString(16).toUpperCase().padStart(4, "0")}`);
    const resolvedId = match ?? "geist";
    const resolvedText = match ? char : "?";
    const last = runs.at(-1);
    if (last?.fontId === resolvedId) last.text += resolvedText;
    else runs.push({ fontId: resolvedId, text: resolvedText });
  }
  return runs;
}

export function measureTextRuns(
  text: string,
  fontId: string | undefined,
  fontSizePx: number,
  fonts: DocumentFonts,
  warningPath: string,
  warnings: FigureSpecWarning[],
) {
  const missing = new Set<string>();
  const runs = splitTextRuns(text, fontId, fonts, missing).map(({ fontId: runFont, text: runText }) => {
    const { font } = fonts.get(runFont)!;
    const { advanceWidth, bbox } = font.layout(runText, FONT_FEATURES);
    const scale = fontSizePx / font.unitsPerEm;
    return {
      fontId: runFont, text: runText, x: 0, width: advanceWidth * scale,
      bbox: {
        minX: bbox.minX * scale, maxX: bbox.maxX * scale,
        minY: bbox.minY * scale, maxY: bbox.maxY * scale,
      },
    };
  });
  if (missing.size) {
    warnings.push({
      code: "missing-glyph",
      path: warningPath,
      message: `No available font covers ${[...missing].join(", ")}. Replaced with '?'.`,
    });
  }
  const width = runs.reduce((sum, run) => sum + run.width, 0);
  return { runs, width };
}

export function drawLaidOutLabelsOnCanvas(
  context: CanvasRenderingContext2D,
  labels: readonly LaidOutLabel[],
  fonts: DocumentFonts,
) {
  context.save?.();
  context.textBaseline = "alphabetic";
  context.textAlign = "left";
  context.fontKerning = "none";
  for (const label of labels) {
    context.fillStyle = label.color;
    context.globalAlpha = label.opacity;
    for (const run of label.runs) {
      context.font = `${label.fontSizePx}px "${fonts.get(run.fontId)!.familyName}"`;
      context.fillText(run.text, run.x, label.baselineY);
    }
  }
  context.restore?.();
}

export function layoutLabels(
  { document: doc, projection }: PreparedRenderDocument,
  fonts: DocumentFonts,
  warnings: FigureSpecWarning[],
) {
  return doc.labels.map((label, index) => {
    const { runs, width } = measureTextRuns(
      label.text,
      label.font,
      label.fontSizePx,
      fonts,
      `/labels/${index}/text`,
      warnings,
    );

    const { font, capHeight } = fonts.get(label.font ?? "geist")!;
    const vertical = { baseline: 0, middle: capHeight / 2, top: capHeight, bottom: font.descent };
    const [x, y] = projectPoint(projection, label.anchor);
    const shift = label.align === "right" ? width : label.align === "center" ? width / 2 : 0;
    const baselineY = y + label.offsetPx[1]
      + vertical[label.valign ?? "baseline"] * label.fontSizePx / font.unitsPerEm;
    let cursor = x + label.offsetPx[0] - shift;
    for (const run of runs) {
      run.x = cursor;
      cursor += run.width;
    }
    if (runs.some(({ x, bbox }) =>
      x + bbox.minX < 0 || x + bbox.maxX > projection.widthPx ||
      baselineY - bbox.maxY < 0 || baselineY - bbox.minY > projection.heightPx
    )) {
      warnings.push({
        code: "label-outside-frame",
        path: `/labels/${index}`,
        message: "Label extends outside the canvas and may be clipped.",
      });
    }
    return { ...label, runs, baselineY };
  });
}

export type LaidOutLabel = ReturnType<typeof layoutLabels>[number];

export async function encodeDocumentCanvas(
  prepared: PreparedRenderDocument,
  canvas: HTMLCanvasElement,
  warnings: FigureSpecWarning[],
  loadFont?: FontLoader,
): Promise<Blob> {
  const { document: doc, projection: { widthPx: width, heightPx: height } } = prepared;
  if (doc.export.format === "png") {
    if (doc.labels.length) {
      await withDocumentFonts(doc.labels, loadFont, fonts => {
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Could not prepare document label canvas.");
        drawLaidOutLabelsOnCanvas(context, layoutLabels(prepared, fonts, warnings), fonts);
      });
    }
    return canvasToPngBlob(canvas);
  }

  const { pdf, page } = await createRasterPdf({ blob: await canvasToPngBlob(canvas), width, height });
  if (doc.labels.length) {
    await withDocumentFonts(doc.labels, loadFont, fonts =>
      drawDocumentLabels(page, layoutLabels(prepared, fonts, warnings), fonts, FONT_FEATURES));
  }
  return savePdfBlob(pdf);
}
