import type { SceneSpec } from "../api/scene";
import { validateExportSettings } from "../model";
import type { RasterExportBounds } from "../scene/exportRenderer";
import { rasterExportFile } from "./rasterExportFile";
import { renderExportRaster } from "./structureRasterExport";
import type {
  CreateFigureExportOptions,
  FigureExportFile,
} from "./types";
import { exportFileStem } from "./fileNames";

export interface StructureExportResult {
  contentBounds?: RasterExportBounds;
  file: FigureExportFile;
}

export async function createStructureExportResult(
  {
    cameraPose,
    componentOpacity,
    componentVisibility,
    fileName,
    lightStrength,
    scene,
    settings,
    strictFonts,
    style,
    structureLineWidth,
    unitCellLineStyle,
  }: CreateFigureExportOptions,
  visibleScene: SceneSpec | null,
): Promise<StructureExportResult> {
  const validation = validateExportSettings(settings);
  if (!validation.valid) {
    throw new Error("Export settings are invalid.");
  }

  if (!visibleScene) {
    throw new Error("No structure is available to export.");
  }

  const rasterImage = await renderExportRaster({
    cameraPose,
    colorSourceAtoms: scene.atoms,
    componentOpacity,
    componentVisibility,
    lightStrength,
    settings,
    style,
    structureLineWidth,
    unitCellLineStyle,
    visibleScene,
  });

  return {
    contentBounds: rasterImage.contentBounds,
    file: await rasterExportFile(rasterImage, {
      background: settings.background,
      fileName: `${exportFileStem(fileName)}.${settings.format}`,
      format: settings.format,
      strictFonts,
    }),
  };
}
