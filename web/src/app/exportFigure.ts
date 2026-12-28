import {
  baseColorSchemeForStyle,
  deriveElementLegendEntries,
  elementColorOverridesForStyle,
  validateExportSettings,
  visibleSceneForComponents,
} from "../model";
import type { RasterExportBounds } from "../scene/exportRenderer";
import type {
  CreateFigureExportOptions,
  FigureExportFile,
} from "../export/types";
import {
  createFigureExportZipBlob,
  createZipBlob,
  downloadBlob,
  downloadFigureExportFiles as downloadFigureExportFilesWithStem,
  downloadFigureExportZip as downloadFigureExportZipWithStem,
} from "../export/zipExport";
import {
  createLegendExportFile,
  legendExportStyle,
} from "../export/legendExport";
import {
  createCrystalAxesExportFile,
  crystalAxisExportSize,
} from "../export/crystalAxesExport";
import {
  createStructureExportFile,
  createStructureExportResult,
} from "../export/structureExportFile";
import { createCombinedExportFile } from "../export/combinedExportFile";
import { exportFileStem } from "../export/fileNames";
import { exportAccessoryReferenceSize } from "../export/rasterCanvas";

export type {
  CreateFigureExportOptions,
  FigureExportFile,
} from "../export/types";
export {
  createFigureExportZipBlob,
  createZipBlob,
  downloadBlob,
};

export async function createFigureExportFiles(
  options: CreateFigureExportOptions,
): Promise<FigureExportFile[]> {
  const {
    bondVisibilityOverrides,
    cameraPose,
    componentVisibility,
    fileName,
    scene,
    settings,
    showCrystalAxisLabels,
    strictFonts,
    style,
  } = options;
  const validation = validateExportSettings(settings);
  if (!validation.valid) {
    throw new Error("Export settings are invalid.");
  }

  if (settings.combineComponents) {
    return [await createCombinedExportFile(options)];
  }

  const files: FigureExportFile[] = [];
  const stem = exportFileStem(fileName);
  const visibleScene = visibleSceneForComponents(
    scene,
    componentVisibility,
    style.objectStyles,
    bondVisibilityOverrides,
  );
  let structureBounds: RasterExportBounds | undefined;

  if (settings.components.structure) {
    const structureResult = await createStructureExportResult(options);
    structureBounds = structureResult.contentBounds;
    files.push(structureResult.file);
  }

  const accessoryReferenceSize = exportAccessoryReferenceSize(
    structureBounds ?? {
      height: settings.height,
      width: settings.width,
    },
  );

  if (settings.components.crystalAxes) {
    files.push(
      await createCrystalAxesExportFile({
        cameraPose,
        fileName: `${stem}-crystal-axes.${settings.format}`,
        format: settings.format,
        background: settings.background,
        scene,
        showCrystalAxisLabels,
        size: crystalAxisExportSize(settings, accessoryReferenceSize),
        strictFonts,
        supersampling: settings.supersampling,
      }),
    );
  }

  if (settings.components.legend) {
    const colorScheme = baseColorSchemeForStyle(style);
    const elementColorOverrides = elementColorOverridesForStyle(scene.atoms, style);
    files.push(
      await createLegendExportFile({
        entries: deriveElementLegendEntries(
          visibleScene,
          colorScheme,
          elementColorOverrides,
        ),
        fileName: `${stem}-legend.${settings.format}`,
        format: settings.format,
        background: settings.background,
        layout: settings.legendLayout,
        strictFonts,
        style: legendExportStyle(settings, accessoryReferenceSize),
        supersampling: settings.supersampling,
      }),
    );
  }

  return files;
}

export async function createFigureExportFile(
  options: CreateFigureExportOptions,
): Promise<FigureExportFile> {
  return createStructureExportFile(options);
}

export async function downloadFigureExportZip(
  files: FigureExportFile[],
  sourceFileName: string | null,
) {
  await downloadFigureExportZipWithStem(files, sourceFileName, exportFileStem);
}

export async function downloadFigureExportFiles(
  files: FigureExportFile[],
  sourceFileName: string | null,
) {
  await downloadFigureExportFilesWithStem(files, sourceFileName, exportFileStem);
}
