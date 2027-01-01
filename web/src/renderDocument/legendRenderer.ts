import {
  drawLegendSwatch,
  hexToRgb,
  relativeLuminance,
  swatchSlotWidth,
  type LegendSwatchSpec,
} from "../export/legendSwatch";
import { createRasterPdf, drawDocumentLabels, savePdfBlob } from "../export/pdfTextExport";
import {
  assertExportCanvasSize,
  canvasToPngBlob,
  downsampleCanvas,
  exportAccessoryReferenceSize,
} from "../export/rasterCanvas";
import type { FigureSpecWarning } from "../model/figureSpecResolver";
import {
  FONT_FEATURES,
  withDocumentFonts,
  type DocumentFonts,
  type FontLoader,
} from "./documentFonts";
import {
  drawLaidOutLabelsOnCanvas,
  layoutLabels,
  measureTextRuns,
  type LaidOutLabel,
} from "./labelRenderer";
import type {
  DocumentLegend,
  DocumentLegendEntry,
  DocumentLegendLayout,
  DocumentLegendPosition,
  LegendDocument,
} from "./legendSchema";
import type { PreparedRenderDocument, ProjectionMetadata } from "./projection";
import type { HexColor } from "./schema";

const DARK_TEXT = "#202020" as HexColor;
const LIGHT_TEXT = "#eeeeee" as HexColor;

interface ResolvedLegendStyle {
  fontSizePx: number;
  gapPx: number;
  itemGapPx: number;
  layout: DocumentLegendLayout;
  paddingPx: number;
  position: DocumentLegendPosition;
  swatchSizePx: number;
  textColor: HexColor;
  textGapPx: number;
}

function defaultTextColorForBackground(background: "transparent" | HexColor): HexColor {
  if (background === "transparent") return DARK_TEXT;
  return relativeLuminance(hexToRgb(background)) < 0.35 ? LIGHT_TEXT : DARK_TEXT;
}

function entryToSwatch(entry: DocumentLegendEntry): LegendSwatchSpec {
  return {
    color: entry.color,
    dash: entry.dash ?? null,
    edgeColor: entry.edgeColor ?? null,
    edgeOpacity: entry.edgeOpacity,
    edgeWidthPx: entry.edgeWidthPx,
    kind: entry.kind,
    lineWidth: entry.lineWidth,
    material: entry.material ?? "modern-matte",
    opacity: entry.opacity ?? 1,
    scale: entry.scale ?? 1,
    secondaryColor: entry.secondaryColor ?? null,
    shading: entry.shading ?? "lit",
  };
}

function resolveLegendStyle(
  legend: {
    fontSizePx?: number;
    gapPx?: number;
    itemGapPx?: number;
    layout?: DocumentLegendLayout;
    paddingPx?: number;
    position?: DocumentLegendPosition;
    swatchSizePx?: number;
    textColor?: HexColor;
    textGapPx?: number;
  },
  background: "transparent" | HexColor,
  defaultFontSizePx: number,
): ResolvedLegendStyle {
  const layout = legend.layout ?? "horizontal";
  const position = legend.position ?? (layout === "vertical" ? "right" : "bottom");
  const fontSizePx = legend.fontSizePx ?? defaultFontSizePx;
  const swatchSizePx = legend.swatchSizePx ?? Math.round(fontSizePx * 0.95);
  // Quantize spacing to integer pixels so canvas dimensions, draw offsets and
  // projection adjustments always agree exactly.
  const paddingPx = Math.round(legend.paddingPx ?? fontSizePx * 0.25);
  const itemGapPx = Math.round(
    legend.itemGapPx ?? fontSizePx * (layout === "vertical" ? 0.8 : 1.05),
  );
  const textGapPx = Math.round(legend.textGapPx ?? fontSizePx * 0.45);
  const gapPx = Math.round(legend.gapPx ?? fontSizePx * 0.75);
  const textColor = legend.textColor ?? defaultTextColorForBackground(background);
  return {
    fontSizePx,
    gapPx,
    itemGapPx,
    layout,
    paddingPx,
    position,
    swatchSizePx,
    textColor,
    textGapPx,
  };
}

function layoutLegendBlock(
  entries: readonly DocumentLegendEntry[],
  fontId: string | undefined,
  style: ResolvedLegendStyle,
  fonts: DocumentFonts,
  warnings: FigureSpecWarning[],
  warningPrefix: string,
) {
  const { font, capHeight } = fonts.get(fontId ?? "geist")!;
  const halfCapPx = (capHeight / 2) * style.fontSizePx / font.unitsPerEm;
  const swatches = entries.map(entryToSwatch);
  const maxScale = Math.max(1, ...swatches.map((s) => s.scale ?? 1));

  const measured = entries.map((entry, index) => {
    const swatch = swatches[index]!;
    const hasText = entry.label.length > 0;
    const text = hasText
      ? measureTextRuns(
          entry.label,
          fontId,
          style.fontSizePx,
          fonts,
          `${warningPrefix}/${index}/label`,
          warnings,
        )
      : { runs: [], width: 0 };
    // Compute actual glyph ink bounds so superscripts (e.g. Å³) and fallback
    // fonts never clip against the canvas edge even when paddingPx === 0.
    let inkAbove = halfCapPx;
    let inkBelow = halfCapPx;
    let inkLeftOverhang = 0;
    let inkRightWidth = text.width;
    if (hasText && text.runs.length) {
      let cursor = 0;
      for (const run of text.runs) {
        inkAbove = Math.max(inkAbove, run.bbox.maxY);
        inkBelow = Math.max(inkBelow, -run.bbox.minY);
        inkLeftOverhang = Math.max(inkLeftOverhang, -(cursor + run.bbox.minX));
        inkRightWidth = Math.max(inkRightWidth, cursor + run.bbox.maxX);
        cursor += run.width;
      }
    }
    const slotWidth = Math.max(
      Math.ceil(style.swatchSizePx * (swatch.scale ?? 1)),
      swatchSlotWidth(swatch, style.swatchSizePx),
    );
    return {
      entry,
      hasText,
      inkAbove,
      inkBelow,
      inkLeftOverhang,
      inkRightWidth,
      slotWidth,
      swatch,
      text,
    };
  });

  const anyText = measured.some((m) => m.hasText);
  const swatchHeight = Math.ceil(style.swatchSizePx * maxScale);
  const maxInkAbove = anyText ? Math.max(...measured.filter((m) => m.hasText).map((m) => m.inkAbove)) : 0;
  const maxInkBelow = anyText ? Math.max(...measured.filter((m) => m.hasText).map((m) => m.inkBelow)) : 0;
  const maxHalfExtent = Math.max(
    swatchHeight / 2,
    anyText ? Math.max(maxInkAbove - halfCapPx, maxInkBelow + halfCapPx, style.fontSizePx * 0.575) : 0,
  );
  // Ensure centered baseline y_center + halfCapPx leaves room for both maxInkAbove and maxInkBelow.
  const requiredAboveCenter = Math.max(swatchHeight / 2, anyText ? maxInkAbove - halfCapPx : 0);
  const requiredBelowCenter = Math.max(swatchHeight / 2, anyText ? maxInkBelow + halfCapPx : 0);
  const centerYOffset = Math.ceil(Math.max(requiredAboveCenter, maxHalfExtent));
  const itemHeight = Math.max(
    swatchHeight,
    Math.ceil(centerYOffset + Math.max(requiredBelowCenter, swatchHeight / 2)),
  );
  const maxSlotWidth = Math.max(1, ...measured.map((m) => m.slotWidth));

  const items: {
    slotWidth: number;
    swatch: LegendSwatchSpec;
    x: number;
    y: number;
  }[] = [];
  const labels: LaidOutLabel[] = [];

  let width = 1;
  let height = 1;

  if (style.layout === "vertical") {
    let maxRowWidth = 1;
    measured.forEach((m, index) => {
      const x = style.paddingPx;
      const y = style.paddingPx + index * (itemHeight + style.itemGapPx);
      items.push({ slotWidth: maxSlotWidth, swatch: m.swatch, x, y });
      if (m.hasText) {
        let cursor = x + maxSlotWidth + style.textGapPx + Math.ceil(m.inkLeftOverhang);
        const baselineY = y + centerYOffset + halfCapPx;
        const runs = m.text.runs.map((run) => {
          const positioned = { ...run, x: cursor };
          cursor += run.width;
          return positioned;
        });
        labels.push({
          align: "left",
          anchor: [0, 0, 0],
          baselineY,
          color: style.textColor,
          font: fontId,
          fontSizePx: style.fontSizePx,
          offsetPx: [0, 0],
          opacity: 1,
          runs,
          text: m.entry.label,
          valign: "middle",
        });
        maxRowWidth = Math.max(
          maxRowWidth,
          maxSlotWidth + style.textGapPx + Math.ceil(m.inkLeftOverhang + m.inkRightWidth),
        );
      } else {
        maxRowWidth = Math.max(maxRowWidth, maxSlotWidth);
      }
    });
    width = Math.max(1, Math.ceil(style.paddingPx * 2 + maxRowWidth));
    height = Math.max(
      1,
      Math.ceil(
        style.paddingPx * 2 +
          measured.length * itemHeight +
          Math.max(0, measured.length - 1) * style.itemGapPx,
      ),
    );
  } else {
    let cursorX = style.paddingPx;
    measured.forEach((m, index) => {
      const x = cursorX;
      const y = style.paddingPx;
      items.push({ slotWidth: m.slotWidth, swatch: m.swatch, x, y });
      let itemWidth = m.slotWidth;
      if (m.hasText) {
        let textCursor = x + m.slotWidth + style.textGapPx + Math.ceil(m.inkLeftOverhang);
        const baselineY = y + centerYOffset + halfCapPx;
        const runs = m.text.runs.map((run) => {
          const positioned = { ...run, x: textCursor };
          textCursor += run.width;
          return positioned;
        });
        labels.push({
          align: "left",
          anchor: [0, 0, 0],
          baselineY,
          color: style.textColor,
          font: fontId,
          fontSizePx: style.fontSizePx,
          offsetPx: [0, 0],
          opacity: 1,
          runs,
          text: m.entry.label,
          valign: "middle",
        });
        itemWidth = m.slotWidth + style.textGapPx + Math.ceil(m.inkLeftOverhang + m.inkRightWidth);
      }
      cursorX += itemWidth + (index < measured.length - 1 ? style.itemGapPx : 0);
    });
    width = Math.max(1, Math.ceil(cursorX + style.paddingPx));
    height = Math.max(1, Math.ceil(style.paddingPx * 2 + itemHeight));
  }

  return { centerYOffset, height, itemHeight, items, labels, width };
}

function renderSwatchesCanvas(
  layout: ReturnType<typeof layoutLegendBlock>,
  style: ResolvedLegendStyle,
  background: "transparent" | HexColor,
  contrastBackground: "transparent" | HexColor,
  supersampling: 1 | 2 | 4,
): HTMLCanvasElement {
  const renderWidth = layout.width * supersampling;
  const renderHeight = layout.height * supersampling;
  assertExportCanvasSize(renderWidth, renderHeight, "legend");
  const canvas = document.createElement("canvas");
  canvas.width = renderWidth;
  canvas.height = renderHeight;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Could not prepare the legend canvas.");
  }

  context.scale(supersampling, supersampling);
  if (background !== "transparent") {
    context.fillStyle = background;
    context.fillRect(0, 0, layout.width, layout.height);
  } else {
    context.clearRect(0, 0, layout.width, layout.height);
  }

  const swatchBg = contrastBackground === "transparent" ? null : contrastBackground;
  for (const item of layout.items) {
    // Center swatches on the same optical centerYOffset as the text cap-height.
    drawLegendSwatch(
      context,
      item.swatch,
      item.x,
      item.y,
      item.slotWidth,
      layout.centerYOffset * 2,
      style.swatchSizePx,
      swatchBg,
    );
  }

  return supersampling === 1
    ? canvas
    : downsampleCanvas(canvas, layout.width, layout.height);
}

function shiftLabels(labels: readonly LaidOutLabel[], dx: number, dy: number): LaidOutLabel[] {
  if (dx === 0 && dy === 0) return [...labels];
  return labels.map((label) => ({
    ...label,
    baselineY: label.baselineY + dy,
    runs: label.runs.map((run) => ({ ...run, x: run.x + dx })),
  }));
}

export async function encodeLegendDocument(
  doc: LegendDocument,
  warnings: FigureSpecWarning[],
  loadFont?: FontLoader,
): Promise<{ blob: Blob; height: number; width: number }> {
  const fontRefs = doc.font ? [{ font: doc.font }] : [];
  return withDocumentFonts(fontRefs, loadFont, async (fonts) => {
    const style = resolveLegendStyle(doc, doc.background, doc.fontSizePx);
    const block = layoutLegendBlock(doc.entries, doc.font, style, fonts, warnings, "/entries");
    const canvas = renderSwatchesCanvas(
      block,
      style,
      doc.background,
      doc.background,
      doc.export.supersampling,
    );

    if (doc.export.format === "png") {
      if (block.labels.length) {
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Could not prepare legend text canvas.");
        drawLaidOutLabelsOnCanvas(ctx, block.labels, fonts);
      }
      return {
        blob: await canvasToPngBlob(canvas),
        height: block.height,
        width: block.width,
      };
    }

    const { pdf, page } = await createRasterPdf({
      blob: await canvasToPngBlob(canvas),
      height: block.height,
      width: block.width,
    });
    if (block.labels.length) {
      await drawDocumentLabels(page, block.labels, fonts, FONT_FEATURES);
    }
    return {
      blob: await savePdfBlob(pdf),
      height: block.height,
      width: block.width,
    };
  });
}

export async function encodeDocumentWithLegend(
  prepared: PreparedRenderDocument,
  sceneCanvas: HTMLCanvasElement,
  legend: DocumentLegend,
  warnings: FigureSpecWarning[],
  loadFont?: FontLoader,
): Promise<{
  blob: Blob;
  height: number;
  projection: ProjectionMetadata;
  width: number;
}> {
  const { document: doc, projection } = prepared;
  const sceneW = projection.widthPx;
  const sceneH = projection.heightPx;
  const referenceSize = exportAccessoryReferenceSize({ height: sceneH, width: sceneW });
  const defaultFontSize = Math.max(14, Math.min(64, Math.round(referenceSize * 0.038)));
  const fontRefs = [
    ...doc.labels,
    ...(legend.font ? [{ font: legend.font }] : []),
  ];

  return withDocumentFonts(fontRefs, loadFont, async (fonts) => {
    const style = resolveLegendStyle(legend, doc.background, defaultFontSize);
    const block = layoutLegendBlock(
      legend.entries,
      legend.font,
      style,
      fonts,
      warnings,
      "/legend/entries",
    );
    const legendCanvas = renderSwatchesCanvas(
      block,
      style,
      "transparent",
      doc.background,
      doc.export.supersampling,
    );

    let totalW = sceneW;
    let totalH = sceneH;
    let sceneX = 0;
    let sceneY = 0;
    let legX = 0;
    let legY = 0;

    if (style.position === "bottom") {
      totalW = Math.max(sceneW, block.width);
      totalH = sceneH + style.gapPx + block.height;
      sceneX = Math.floor((totalW - sceneW) / 2);
      sceneY = 0;
      legX = Math.floor((totalW - block.width) / 2);
      legY = sceneH + style.gapPx;
    } else if (style.position === "top") {
      totalW = Math.max(sceneW, block.width);
      totalH = block.height + style.gapPx + sceneH;
      sceneX = Math.floor((totalW - sceneW) / 2);
      sceneY = block.height + style.gapPx;
      legX = Math.floor((totalW - block.width) / 2);
      legY = 0;
    } else if (style.position === "right") {
      totalW = sceneW + style.gapPx + block.width;
      totalH = Math.max(sceneH, block.height);
      sceneX = 0;
      sceneY = Math.floor((totalH - sceneH) / 2);
      legX = sceneW + style.gapPx;
      legY = Math.floor((totalH - block.height) / 2);
    } else {
      totalW = block.width + style.gapPx + sceneW;
      totalH = Math.max(sceneH, block.height);
      sceneX = block.width + style.gapPx;
      sceneY = Math.floor((totalH - sceneH) / 2);
      legX = 0;
      legY = Math.floor((totalH - block.height) / 2);
    }

    assertExportCanvasSize(totalW, totalH, "combined document");

    const composite = document.createElement("canvas");
    composite.width = totalW;
    composite.height = totalH;
    const ctx = composite.getContext("2d");
    if (!ctx) {
      throw new Error("Could not prepare the combined document canvas.");
    }
    if (doc.background !== "transparent") {
      ctx.fillStyle = doc.background;
      ctx.fillRect(0, 0, totalW, totalH);
    } else {
      ctx.clearRect(0, 0, totalW, totalH);
    }
    ctx.drawImage(sceneCanvas, sceneX, sceneY, sceneW, sceneH);
    ctx.drawImage(legendCanvas, legX, legY, block.width, block.height);

    const sceneLabels = doc.labels.length
      ? shiftLabels(layoutLabels(prepared, fonts, warnings), sceneX, sceneY)
      : [];
    const legendLabels = shiftLabels(block.labels, legX, legY);

    const ppa = projection.pixelsPerAngstrom;
    const adjustedProjection: ProjectionMetadata = {
      ...projection,
      centerOffsetAngstrom: [
        projection.centerOffsetAngstrom[0] + (totalW / 2 - sceneW / 2 - sceneX) / ppa,
        projection.centerOffsetAngstrom[1] - (totalH / 2 - sceneH / 2 - sceneY) / ppa,
      ],
      heightPx: totalH,
      widthPx: totalW,
    };

    if (doc.export.format === "png") {
      if (sceneLabels.length) {
        // Clip scene labels to the original scene viewport so overflow labels
        // never bleed into the legend strip.
        ctx.save();
        ctx.beginPath();
        ctx.rect(sceneX, sceneY, sceneW, sceneH);
        ctx.clip();
        drawLaidOutLabelsOnCanvas(ctx, sceneLabels, fonts);
        ctx.restore();
      }
      if (legendLabels.length) {
        drawLaidOutLabelsOnCanvas(ctx, legendLabels, fonts);
      }
      return {
        blob: await canvasToPngBlob(composite),
        height: totalH,
        projection: adjustedProjection,
        width: totalW,
      };
    }

    const { pdf, page } = await createRasterPdf({
      blob: await canvasToPngBlob(composite),
      height: totalH,
      width: totalW,
    });
    if (sceneLabels.length) {
      const { clip, endPath, popGraphicsState, pushGraphicsState, rectangle } = await import("pdf-lib");
      page.pushOperators(
        pushGraphicsState(),
        rectangle(sceneX, totalH - sceneY - sceneH, sceneW, sceneH),
        clip(),
        endPath(),
      );
      await drawDocumentLabels(page, sceneLabels, fonts, FONT_FEATURES);
      page.pushOperators(popGraphicsState());
    }
    if (legendLabels.length) {
      await drawDocumentLabels(page, legendLabels, fonts, FONT_FEATURES);
    }
    return {
      blob: await savePdfBlob(pdf),
      height: totalH,
      projection: adjustedProjection,
      width: totalW,
    };
  });
}
