import type { AtomSpec, SceneSpec } from "../api/scene";
import {
  baseColorSchemeForStyle,
  deriveElementLegendEntries,
  elementColorOverridesForStyle,
  resolveAtomAppearance,
  type ElementLegendEntry,
  type ExportBackground,
  type ExportFormat,
  type ExportLegendSwatchSizing,
  type StyleState,
} from "../model";
import type { RasterExportTextItem } from "../scene/exportRenderer";
import {
  computeRelativeSwatchScales,
  drawLegendSwatch,
  swatchSlotWidth,
  type LegendSwatchSpec,
} from "./legendSwatch";
import { encodeRasterTextPdf } from "./pdfTextExport";
import {
  assertExportCanvasSize,
  canvasToPngBlob,
  canvasToRasterBlob,
  downsampleCanvas,
  ensureExportFontsLoaded,
  exportBackgroundColor,
  exportTextColor,
  fillCanvasBackground,
  rasterFormatForExportFormat,
} from "./rasterCanvas";
import type { FigureExportFile } from "./types";

const LEGEND_FONT_FAMILY = "Geist, Helvetica Neue, Arial, sans-serif";
const LEGEND_EXPORT_FONT_RATIO = 0.045;

export interface LegendExportStyle {
  fontSize: number;
  horizontalGap: number;
  paddingX: number;
  paddingY: number;
  rowGap: number;
  swatchSize: number;
  textGap: number;
}

export interface LegendExportItem {
  label: string;
  swatch: LegendSwatchSpec;
}

export type LegendRenderEntry = ElementLegendEntry | LegendExportItem;

export function deriveExportLegendEntries(
  visibleScene: SceneSpec | null,
  style: StyleState,
  colorSourceAtoms?: readonly AtomSpec[],
): ElementLegendEntry[] {
  if (!visibleScene) {
    return [];
  }

  const colorScheme = baseColorSchemeForStyle(style);
  const elementColorOverrides = elementColorOverridesForStyle(
    colorSourceAtoms ?? visibleScene.atoms,
    style,
  );
  return deriveElementLegendEntries(
    visibleScene,
    colorScheme,
    elementColorOverrides,
  );
}

export function deriveExportLegendItems(
  visibleScene: SceneSpec | null,
  style: StyleState,
  options: {
    atomOpacity?: number;
    colorSourceAtoms?: readonly AtomSpec[];
    swatchSizing?: ExportLegendSwatchSizing;
  } = {},
): LegendExportItem[] {
  if (!visibleScene) {
    return [];
  }

  const colorScheme = baseColorSchemeForStyle(style);
  const elementColorOverrides = elementColorOverridesForStyle(
    options.colorSourceAtoms ?? visibleScene.atoms,
    style,
  );
  const atomOpacity = options.atomOpacity ?? 100;
  const elementOrder: string[] = [];
  const visibleByElement = new Map<
    string,
    { atom: AtomSpec; color: string; opacity: number; radius: number }[]
  >();

  for (const atom of visibleScene.atoms) {
    if (atom.isPeriodicImage) {
      continue;
    }
    const appearance = resolveAtomAppearance({
      atom,
      colorOverrides: elementColorOverrides,
      colorScheme,
      style: { ...style, atomOpacity },
    });
    if (!appearance.visible || appearance.opacity <= 0.01) {
      continue;
    }
    let group = visibleByElement.get(atom.element);
    if (!group) {
      group = [];
      visibleByElement.set(atom.element, group);
      elementOrder.push(atom.element);
    }
    group.push({
      atom,
      color: appearance.color,
      opacity: appearance.opacity / 100,
      radius: appearance.radius,
    });
  }

  // Resolve each element order-independently: if all visible sites of an element
  // share one appearance (e.g. a single overridden site), reflect it; if sites
  // differ, use the canonical element-level appearance so atom ordering never
  // flips the swatch color.
  const elementOnlyStyle: StyleState = {
    ...style,
    objectStyles: {
      ...style.objectStyles,
      atomOverrides: {},
    },
  };
  const resolved = elementOrder.map((element) => {
    const group = visibleByElement.get(element)!;
    const first = group[0]!;
    const uniformColor = group.every((item) => item.color === first.color);
    const uniformOpacity = group.every((item) => Math.abs(item.opacity - first.opacity) <= 1e-4);
    const uniformRadius = group.every((item) => Math.abs(item.radius - first.radius) <= 1e-4);
    if (uniformColor && uniformOpacity && uniformRadius) {
      return {
        color: first.color,
        element,
        opacity: first.opacity,
        radius: first.radius,
      };
    }
    const canonical = resolveAtomAppearance({
      atom: first.atom,
      colorOverrides: elementColorOverrides,
      colorScheme,
      style: { ...elementOnlyStyle, atomOpacity },
    });
    return {
      color: uniformColor ? first.color : canonical.color,
      element,
      opacity: uniformOpacity ? first.opacity : canonical.opacity / 100,
      radius: uniformRadius ? first.radius : canonical.radius,
    };
  });

  const scales =
    options.swatchSizing === "relative"
      ? computeRelativeSwatchScales(resolved.map((item) => item.radius))
      : resolved.map(() => 1);

  return resolved.map((item, index) => ({
    label: item.element,
    swatch: {
      color: item.color,
      kind: "sphere",
      material: style.materialPreset,
      opacity: item.opacity,
      scale: scales[index] ?? 1,
      shading: "lit",
    },
  }));
}

export async function createLegendExportFile({
  background,
  entries,
  fileName,
  format,
  layout,
  strictFonts,
  style,
  supersampling,
}: {
  background: ExportBackground;
  entries: readonly LegendRenderEntry[];
  fileName: string;
  format: ExportFormat;
  layout: "horizontal" | "vertical";
  strictFonts?: boolean;
  style: LegendExportStyle;
  supersampling: number;
}): Promise<FigureExportFile> {
  const renderedLegend = await renderLegendCanvas({
    background,
    entries,
    includeText: format !== "pdf",
    layout,
    style,
    supersampling,
  });

  if (format === "pdf") {
    return {
      blob: await encodeRasterTextPdf(
        {
          blob: await canvasToPngBlob(renderedLegend.canvas),
          height: renderedLegend.canvas.height,
          textItems: renderedLegend.textItems,
          width: renderedLegend.canvas.width,
        },
        { background, halo: false, strictFonts },
      ),
      fileName,
      format,
      height: renderedLegend.canvas.height,
      width: renderedLegend.canvas.width,
    };
  }

  return {
    blob: await canvasToRasterBlob(
      renderedLegend.canvas,
      rasterFormatForExportFormat(format),
      exportBackgroundColor(background),
    ),
    fileName,
    format,
    height: renderedLegend.canvas.height,
    width: renderedLegend.canvas.width,
  };
}

export async function renderLegendCanvas({
  background,
  entries,
  includeText,
  layout,
  style,
  supersampling,
  textBackground = background,
}: {
  background: ExportBackground;
  entries: readonly LegendRenderEntry[];
  includeText: boolean;
  layout: "horizontal" | "vertical";
  style: LegendExportStyle;
  supersampling: number;
  textBackground?: ExportBackground;
}): Promise<{ canvas: HTMLCanvasElement; textItems: RasterExportTextItem[] }> {
  await ensureExportFontsLoaded();

  const normalized = entries.map(normalizeLegendEntry);
  const metrics = measureLegend(normalized, layout, style);
  const outputWidth = Math.max(1, metrics.width);
  const outputHeight = Math.max(1, metrics.height);
  const renderWidth = outputWidth * supersampling;
  const renderHeight = outputHeight * supersampling;
  assertExportCanvasSize(renderWidth, renderHeight, "legend");
  const canvas = document.createElement("canvas");
  canvas.width = renderWidth;
  canvas.height = renderHeight;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Could not prepare the legend export canvas.");
  }

  context.scale(supersampling, supersampling);
  fillCanvasBackground(context, metrics.width, metrics.height, background);
  context.font = legendFont(style);
  context.textBaseline = "middle";
  context.fillStyle = exportTextColor(textBackground);

  const swatchBackground = exportBackgroundColor(textBackground);
  const textItems: RasterExportTextItem[] = [];
  for (const item of metrics.items) {
    drawLegendSwatch(
      context,
      item.entry.swatch,
      item.x,
      item.y,
      item.slotWidth,
      metrics.itemHeight,
      style.swatchSize,
      swatchBackground,
    );
    const textX = item.x + item.slotWidth + style.textGap;
    const textY = item.y + metrics.itemHeight / 2;
    textItems.push({
      fontStyle: "normal",
      fontWeight: 400,
      label: item.entry.label,
      size: style.fontSize,
      x: textX,
      y: textY,
    });

    if (includeText) {
      context.fillStyle = exportTextColor(textBackground);
      context.fillText(item.entry.label, textX, textY);
    }
  }

  return {
    canvas:
      supersampling === 1
        ? canvas
        : downsampleCanvas(canvas, outputWidth, outputHeight),
    textItems,
  };
}

export function legendExportStyle(referenceSize: number): LegendExportStyle {
  const fontSize = Math.round(referenceSize * LEGEND_EXPORT_FONT_RATIO);

  return {
    fontSize,
    horizontalGap: Math.round(fontSize * 1.05),
    paddingX: Math.round(fontSize * 0.2),
    paddingY: Math.round(fontSize * 0.2),
    rowGap: Math.round(fontSize * 0.85),
    swatchSize: Math.round(fontSize * 0.95),
    textGap: Math.round(fontSize * 0.45),
  };
}

function normalizeLegendEntry(entry: LegendRenderEntry): LegendExportItem {
  if ("swatch" in entry) {
    return entry;
  }
  return {
    label: entry.element,
    swatch: {
      color: entry.color,
      kind: "sphere",
    },
  };
}

function measureLegend(
  entries: LegendExportItem[],
  layout: "horizontal" | "vertical",
  style: LegendExportStyle,
) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Could not measure the legend export.");
  }

  context.font = legendFont(style);
  const maxScale = Math.max(
    1,
    ...entries.map((entry) => entry.swatch.scale ?? 1),
  );
  const maxSlotWidth = Math.max(
    Math.ceil(style.swatchSize * maxScale),
    ...entries.map((entry) => swatchSlotWidth(entry.swatch, style.swatchSize)),
  );
  const itemHeight = Math.max(
    Math.ceil(style.swatchSize * maxScale),
    style.fontSize,
  );

  if (layout === "vertical") {
    const itemWidths = entries.map(
      (entry) =>
        maxSlotWidth +
        style.textGap +
        Math.ceil(context.measureText(entry.label).width),
    );
    const maxItemWidth = Math.max(1, ...itemWidths);
    return {
      height:
        style.paddingY * 2 +
        entries.length * itemHeight +
        Math.max(0, entries.length - 1) * style.rowGap,
      itemHeight,
      items: entries.map((entry, index) => ({
        entry,
        slotWidth: maxSlotWidth,
        x: style.paddingX,
        y: style.paddingY + index * (itemHeight + style.rowGap),
      })),
      width: style.paddingX * 2 + maxItemWidth,
    };
  }

  let x = style.paddingX;
  const items = entries.map((entry) => {
    const slotWidth = Math.max(
      Math.ceil(style.swatchSize * (entry.swatch.scale ?? 1)),
      swatchSlotWidth(entry.swatch, style.swatchSize),
    );
    const width =
      slotWidth +
      style.textGap +
      Math.ceil(context.measureText(entry.label).width);
    const item = {
      entry,
      slotWidth,
      x,
      y: style.paddingY,
    };
    x += width + style.horizontalGap;
    return item;
  });
  return {
    height: style.paddingY * 2 + itemHeight,
    itemHeight,
    items,
    width: Math.max(1, x - style.horizontalGap + style.paddingX),
  };
}

function legendFont(style: LegendExportStyle) {
  return `400 ${style.fontSize}px ${LEGEND_FONT_FAMILY}`;
}
