import { visibleSceneForComponents } from "../model";
import { rasterExportFile } from "./rasterExportFile";
import { renderCombinedExportRaster } from "./combinedExportRaster";
import type {
  CreateFigureExportOptions,
  FigureExportFile,
} from "./types";
import { exportFileStem } from "./fileNames";

export async function createCombinedExportFile({
  cameraPose,
  componentOpacity,
  componentVisibility,
  fileName,
  lightStrength,
  scene,
  settings,
  showCrystalAxisLabels,
  strictFonts,
  style,
  structureLineWidth,
  unitCellLineStyle,
}: CreateFigureExportOptions): Promise<FigureExportFile> {
  const visibleScene = visibleSceneForComponents(
    scene,
    componentVisibility,
    style.objectStyles,
  );
  const rasterImage = await renderCombinedExportRaster({
    cameraPose,
    componentOpacity,
    componentVisibility,
    lightStrength,
    scene,
    settings,
    showCrystalAxisLabels,
    style,
    structureLineWidth,
    unitCellLineStyle,
    visibleScene,
  });

  return rasterExportFile(rasterImage, {
    background: settings.background,
    fileName: `${exportFileStem(fileName)}.${settings.format}`,
    format: settings.format,
    strictFonts,
  });
}
