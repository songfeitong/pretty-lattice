import {
  validateExportSettings,
  visibleSceneForComponents,
} from "../model";
import type { RasterExportBounds } from "../scene/exportRenderer";
import { createCombinedExportFile } from "./combinedExportFile";
import {
  createCrystalAxesExportFile,
  crystalAxisExportSize,
} from "./crystalAxesExport";
import { exportFileStem } from "./fileNames";
import {
  createLegendExportFile,
  deriveExportLegendEntries,
  legendExportStyle,
} from "./legendExport";
import { exportAccessoryReferenceSize } from "./rasterCanvas";
import {
  createStructureExportFile,
  createStructureExportResult,
} from "./structureExportFile";
import type {
  CreateFigureExportOptions,
  FigureExportFile,
} from "./types";

export interface CreateFigureExportFilesOptions {
  invalidSettingsMessage?: string;
}

export async function createFigureExportFiles(
  options: CreateFigureExportOptions,
  runtimeOptions: CreateFigureExportFilesOptions = {},
): Promise<FigureExportFile[]> {
  const {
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
    throw new Error(
      runtimeOptions.invalidSettingsMessage ??
        `Export settings are invalid (${validation.code}).`,
    );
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
    files.push(
      await createLegendExportFile({
        entries: deriveExportLegendEntries(visibleScene, style, scene.atoms),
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
