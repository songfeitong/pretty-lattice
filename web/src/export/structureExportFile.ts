import {
  validateExportSettings,
  visibleSceneForComponents,
} from "../model";
import type { RasterExportBounds } from "../scene/exportRenderer";
import { encodeRasterTextPdf } from "./pdfTextExport";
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

export async function createStructureExportResult({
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
}: CreateFigureExportOptions): Promise<StructureExportResult> {
  const validation = validateExportSettings(settings);
  if (!validation.valid) {
    throw new Error("Export settings are invalid.");
  }

  const visibleScene = visibleSceneForComponents(
    scene,
    componentVisibility,
    style.objectStyles,
  );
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

  if (settings.format === "pdf") {
    return {
      contentBounds: rasterImage.contentBounds,
      file: {
        blob: await encodeRasterTextPdf(rasterImage, {
          background: settings.background,
          halo: false,
          strictFonts,
        }),
        fileName: `${exportFileStem(fileName)}.pdf`,
        format: "pdf",
        height: rasterImage.height,
        width: rasterImage.width,
      },
    };
  }

  return {
    contentBounds: rasterImage.contentBounds,
    file: {
      blob: rasterImage.blob,
      fileName: `${exportFileStem(fileName)}.${settings.format}`,
      format: settings.format,
      height: rasterImage.height,
      width: rasterImage.width,
    },
  };
}

export async function createStructureExportFile(
  options: CreateFigureExportOptions,
): Promise<FigureExportFile> {
  const result = await createStructureExportResult(options);
  return result.file;
}
