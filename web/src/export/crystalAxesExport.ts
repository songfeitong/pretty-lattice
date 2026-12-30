import type { SceneSpec } from "../api/scene";
import type { CameraPoseSnapshot } from "../scene/cameraPose";
import type {
  RasterExportCanvas,
  RasterExportImage,
  RenderCrystalAxesCanvasOptions,
} from "../scene/exportRenderer";
import type {
  ExportBackground,
  ExportFormat,
  ExportSupersampling,
} from "../model";
import {
  exportBackgroundColor,
  exportTextColor,
  rasterFormatForExportFormat,
} from "./rasterCanvas";
import { rasterExportFile } from "./rasterExportFile";
import type { FigureExportFile } from "./types";

const CRYSTAL_AXIS_EXPORT_SIZE_RATIO = 1;
export const CRYSTAL_AXIS_LABEL_HALO_COLOR = "#ffffff";

interface CrystalAxesExportOptions {
  background: ExportBackground;
  cameraPose: CameraPoseSnapshot;
  format: ExportFormat;
  scene: SceneSpec;
  showCrystalAxisLabels: boolean;
  size: number;
  supersampling: ExportSupersampling;
}

export async function createCrystalAxesExportFile(
  options: CrystalAxesExportOptions & { fileName: string; strictFonts?: boolean },
): Promise<FigureExportFile> {
  const image = await renderCrystalAxesForExport(options);
  return rasterExportFile(image, options);
}

function crystalAxesCanvasOptions({
  background,
  cameraPose,
  format,
  scene,
  showCrystalAxisLabels,
  size,
  supersampling,
}: CrystalAxesExportOptions): RenderCrystalAxesCanvasOptions {
  return {
    cameraPose,
    cellVectors: scene.cell.vectors,
    includeLabelTextItems: format === "pdf" && showCrystalAxisLabels,
    labelColor: exportTextColor(background),
    labelHaloColor: CRYSTAL_AXIS_LABEL_HALO_COLOR,
    showLabelHalo:
      format !== "pdf" && background !== "black" && showCrystalAxisLabels,
    showLabels: format !== "pdf" && showCrystalAxisLabels,
    size,
    supersampling,
  };
}

export async function renderCrystalAxesCanvasForExport(
  options: CrystalAxesExportOptions,
): Promise<RasterExportCanvas> {
  const { renderCrystalAxesRasterCanvas } = await import("../scene/exportRenderer");
  return renderCrystalAxesRasterCanvas(crystalAxesCanvasOptions(options));
}

export async function renderCrystalAxesForExport(
  options: CrystalAxesExportOptions,
): Promise<RasterExportImage> {
  const { renderCrystalAxesRasterImage } = await import("../scene/exportRenderer");
  return renderCrystalAxesRasterImage({
    ...crystalAxesCanvasOptions(options),
    backgroundColor: exportBackgroundColor(options.background),
    imageFormat: rasterFormatForExportFormat(options.format),
  });
}

export function crystalAxisExportSize(referenceSize: number): number {
  return Math.round(referenceSize * CRYSTAL_AXIS_EXPORT_SIZE_RATIO);
}
