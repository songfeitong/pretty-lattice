import type { SceneSpec } from "../api/scene";
import type { CameraPoseSnapshot } from "../scene/cameraPose";
import type {
  RasterExportBounds,
  RasterExportCanvas,
  RasterExportImage,
  RasterExportTextItem,
} from "../scene/exportRenderer";
import type {
  ComponentOpacityState,
  ComponentVisibilityState,
  ExportSettingsState,
  StyleState,
  StructureLineWidthState,
  UnitCellLineStyle,
} from "../model";
import {
  baseColorSchemeForStyle,
  deriveElementLegendEntries,
  elementColorOverridesForStyle,
} from "../model";
import {
  assertExportCanvasSize,
  canvasToPngBlob,
  canvasToRasterBlob,
  exportAccessoryReferenceSize,
  exportBackgroundColor,
  fillCanvasBackground,
  rasterFormatForExportFormat,
} from "./rasterCanvas";
import {
  legendExportStyle,
  renderLegendCanvas,
} from "./legendExport";
import { renderExportCanvas } from "./structureRasterExport";
import {
  crystalAxisExportSize,
  renderCrystalAxesCanvasForExport,
} from "./crystalAxesExport";

const EXPORT_ACCESSORY_PADDING_RATIO = 0.08;

export interface CombinedExportLayerRenderers {
  renderCrystalAxesCanvas?: typeof renderCrystalAxesCanvasForExport;
  renderStructureCanvas?: typeof renderExportCanvas;
}

export interface CombinedExportRasterOptions {
  cameraPose: CameraPoseSnapshot;
  componentOpacity: ComponentOpacityState;
  componentVisibility: ComponentVisibilityState;
  lightStrength: number;
  renderers?: CombinedExportLayerRenderers;
  scene: SceneSpec;
  settings: ExportSettingsState;
  showCrystalAxisLabels: boolean;
  style: StyleState;
  structureLineWidth: StructureLineWidthState;
  unitCellLineStyle: UnitCellLineStyle;
  visibleScene: SceneSpec | null;
}

export interface CombinedExportLayer {
  canvas: HTMLCanvasElement;
  height: number;
  textItems: RasterExportTextItem[];
  width: number;
  x: number;
  y: number;
}

export interface CombinedLayerRect {
  height: number;
  width: number;
  x: number;
  y: number;
}

export async function renderCombinedExportRaster({
  cameraPose,
  componentOpacity,
  componentVisibility,
  lightStrength,
  renderers,
  scene,
  settings,
  showCrystalAxisLabels,
  style,
  structureLineWidth,
  unitCellLineStyle,
  visibleScene,
}: CombinedExportRasterOptions): Promise<RasterExportImage> {
  const renderStructureLayer = renderers?.renderStructureCanvas ?? renderExportCanvas;
  const renderCrystalAxesLayer =
    renderers?.renderCrystalAxesCanvas ?? renderCrystalAxesCanvasForExport;
  const layers: CombinedExportLayer[] = [];
  let structureBounds: RasterExportBounds = fullLayerBounds(
    settings.width,
    settings.height,
  );

  if (settings.components.structure) {
    if (!visibleScene) {
      throw new Error("No structure is available to export.");
    }

    const structureCanvas: RasterExportCanvas = await renderStructureLayer({
      cameraPose,
      componentOpacity,
      componentVisibility,
      lightStrength,
      settings,
      style,
      structureLineWidth,
      unitCellLineStyle,
      visibleScene,
    });
    structureBounds = structureCanvas.contentBounds ?? structureBounds;
    layers.push({
      canvas: structureCanvas.canvas,
      height: structureCanvas.height,
      textItems: [],
      width: structureCanvas.width,
      x: 0,
      y: 0,
    });
  }

  const accessoryReferenceSize = exportAccessoryReferenceSize(structureBounds);
  const accessoryPadding = Math.round(
    accessoryReferenceSize * EXPORT_ACCESSORY_PADDING_RATIO,
  );

  if (settings.components.legend) {
    const colorScheme = baseColorSchemeForStyle(style);
    const elementColorOverrides = elementColorOverridesForStyle(scene.atoms, style);
    const renderedLegend = await renderLegendCanvas({
      background: "transparent",
      entries: deriveElementLegendEntries(
        visibleScene,
        colorScheme,
        elementColorOverrides,
      ),
      includeText: settings.format !== "pdf",
      layout: settings.legendLayout,
      style: legendExportStyle(settings, accessoryReferenceSize),
      supersampling: settings.supersampling,
      textBackground: settings.background,
    });
    const position = combinedLegendPosition(
      settings.legendLayout,
      structureBounds,
      renderedLegend.canvas.width,
      renderedLegend.canvas.height,
      accessoryPadding,
    );
    layers.push({
      canvas: renderedLegend.canvas,
      height: renderedLegend.canvas.height,
      textItems: settings.format === "pdf" ? renderedLegend.textItems : [],
      width: renderedLegend.canvas.width,
      x: position.x,
      y: position.y,
    });
  }

  if (settings.components.crystalAxes) {
    const crystalAxesCanvas = await renderCrystalAxesLayer({
      background: settings.background,
      cameraPose,
      format: settings.format,
      scene,
      showCrystalAxisLabels,
      size: crystalAxisExportSize(settings, accessoryReferenceSize),
      supersampling: settings.supersampling,
    });
    const position = combinedCrystalAxesPosition(
      structureBounds,
      crystalAxesCanvas.width,
      crystalAxesCanvas.height,
      accessoryPadding,
    );
    layers.push({
      canvas: crystalAxesCanvas.canvas,
      height: crystalAxesCanvas.height,
      textItems:
        settings.format === "pdf" ? (crystalAxesCanvas.textItems ?? []) : [],
      width: crystalAxesCanvas.width,
      x: position.x,
      y: position.y,
    });
  }

  const outputBounds = combinedLayerBounds(layers, settings.width, settings.height);
  assertExportCanvasSize(outputBounds.width, outputBounds.height, "combined");
  const canvas = document.createElement("canvas");
  canvas.width = outputBounds.width;
  canvas.height = outputBounds.height;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Could not prepare the combined export canvas.");
  }

  fillCanvasBackground(
    context,
    outputBounds.width,
    outputBounds.height,
    settings.background,
  );
  const textItems: RasterExportTextItem[] = [];
  const shiftX = -outputBounds.minX;
  const shiftY = -outputBounds.minY;
  for (const layer of layers) {
    const x = layer.x + shiftX;
    const y = layer.y + shiftY;
    context.drawImage(layer.canvas, x, y, layer.width, layer.height);
    textItems.push(...offsetTextItems(layer.textItems, x, y));
  }

  const blob =
    settings.format === "pdf"
      ? await canvasToPngBlob(canvas)
      : await canvasToRasterBlob(
          canvas,
          rasterFormatForExportFormat(settings.format),
          settings.format === "jpg"
            ? exportBackgroundColor(settings.background)
            : null,
        );
  return {
    blob,
    height: outputBounds.height,
    textItems,
    width: outputBounds.width,
  };
}

function combinedLegendPosition(
  legendLayout: "horizontal" | "vertical",
  structureBounds: RasterExportBounds,
  layerWidth: number,
  layerHeight: number,
  padding: number,
) {
  const centerY = (structureBounds.minY + structureBounds.maxY) / 2;
  if (legendLayout === "vertical") {
    return {
      x: structureBounds.maxX + padding,
      y: Math.round(centerY - layerHeight / 2),
    };
  }

  const centerX = (structureBounds.minX + structureBounds.maxX) / 2;
  return {
    x: Math.round(centerX - layerWidth / 2),
    y: structureBounds.maxY + padding,
  };
}

function combinedCrystalAxesPosition(
  structureBounds: RasterExportBounds,
  layerWidth: number,
  layerHeight: number,
  padding: number,
) {
  return {
    x: structureBounds.minX - layerWidth - padding,
    y: structureBounds.maxY - layerHeight,
  };
}

function fullLayerBounds(width: number, height: number): RasterExportBounds {
  return {
    height,
    maxX: width,
    maxY: height,
    minX: 0,
    minY: 0,
    width,
  };
}

export function combinedLayerBounds(
  layers: CombinedLayerRect[],
  baseWidth: number,
  baseHeight: number,
) {
  const bounds = layers.reduce(
    (current, layer) => ({
      maxX: Math.max(current.maxX, layer.x + layer.width),
      maxY: Math.max(current.maxY, layer.y + layer.height),
      minX: Math.min(current.minX, layer.x),
      minY: Math.min(current.minY, layer.y),
    }),
    {
      maxX: baseWidth,
      maxY: baseHeight,
      minX: 0,
      minY: 0,
    },
  );
  const minX = Math.floor(bounds.minX);
  const minY = Math.floor(bounds.minY);
  const maxX = Math.ceil(bounds.maxX);
  const maxY = Math.ceil(bounds.maxY);
  return {
    height: Math.max(1, maxY - minY),
    maxX,
    maxY,
    minX,
    minY,
    width: Math.max(1, maxX - minX),
  };
}

export function offsetTextItems(
  textItems: RasterExportTextItem[],
  offsetX: number,
  offsetY: number,
): RasterExportTextItem[] {
  return textItems.map((item) => ({
    ...item,
    x: item.x + offsetX,
    y: item.y + offsetY,
  }));
}
