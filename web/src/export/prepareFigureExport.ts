import type { SceneSpec } from "../api/scene";
import {
  EXPORT_DIMENSION_MAX,
  EXPORT_DIMENSION_MIN,
  computeExportProjectedScale,
  createDefaultExportProjectionState,
  syncExportSettingsProjectedSize,
  visibleSceneForComponents,
  type ExportProjectedSize,
  type ExportProjectionState,
  type ExportSettingsState,
  type FigureDocumentState,
} from "../model";
import type { CameraPoseSnapshot } from "../scene/cameraPose";
import { computeStructureExportProjectedSize } from "../scene/exportFrame";
import type { CreateFigureExportOptions } from "./types";

export interface PrepareFigureExportInput {
  cameraPose: CameraPoseSnapshot;
  fileName: string | null;
  figure: FigureDocumentState;
  fitToAspect?: boolean;
  projection?: ExportProjectionState | null;
  scene: SceneSpec;
  strictFonts?: boolean;
}

export interface PreparedFigureExport {
  options: CreateFigureExportOptions;
  projection: ExportProjectionState;
  settings: ExportSettingsState;
}

export function prepareFigureExport({
  cameraPose,
  fileName,
  figure,
  fitToAspect = false,
  projection,
  scene,
  strictFonts,
}: PrepareFigureExportInput): PreparedFigureExport {
  const previousProjection = projection ?? createDefaultExportProjectionState();
  const visibleScene = visibleSceneForComponents(
    scene,
    figure.display.visibility,
    figure.style.objectStyles,
  );
  const projectedSize = visibleScene
    ? computeStructureExportProjectedSize({
        cameraPose,
        componentOpacity: figure.display.opacity,
        scene: visibleScene,
        showAtoms: figure.display.visibility.atoms,
        showUnitCell: figure.display.visibility.unitCell,
        style: figure.style,
      })
    : null;

  let nextProjection: ExportProjectionState;
  let nextSettings: ExportSettingsState;

  if (projectedSize === null) {
    nextProjection =
      previousProjection.projectedSize === null
        ? previousProjection
        : {
            ...previousProjection,
            projectedSize: null,
          };
    nextSettings = figure.export;
  } else if (fitToAspect) {
    // Single-pass fit keeps the limiting axis exact without mutating GUI aspectRatioLocked.
    const fittedSettings = fitExportDimensionsToProjectedSize(
      figure.export,
      projectedSize,
    );
    const projectedSizeChanged = !areExportProjectedSizesEqual(
      previousProjection.projectedSize,
      projectedSize,
    );
    const nextPixelsPerProjectedUnit = computeExportProjectedScale(
      fittedSettings,
      projectedSize,
    );
    const scaleChanged =
      nextPixelsPerProjectedUnit !== previousProjection.pixelsPerProjectedUnit;

    nextSettings = fittedSettings;
    nextProjection =
      !projectedSizeChanged && !scaleChanged
        ? previousProjection
        : {
            pixelsPerProjectedUnit: nextPixelsPerProjectedUnit,
            projectedSize,
          };
  } else {
    const lockAspect = figure.export.aspectRatioLocked;
    const projectedSizeChanged = !areExportProjectedSizesEqual(
      previousProjection.projectedSize,
      projectedSize,
    );
    const hasValidScale =
      previousProjection.pixelsPerProjectedUnit !== null &&
      Number.isFinite(previousProjection.pixelsPerProjectedUnit) &&
      previousProjection.pixelsPerProjectedUnit > 0;
    const nextPixelsPerProjectedUnit = lockAspect
      ? hasValidScale
        ? previousProjection.pixelsPerProjectedUnit
        : computeExportProjectedScale(figure.export, projectedSize)
      : null;
    const scaleChanged =
      nextPixelsPerProjectedUnit !== previousProjection.pixelsPerProjectedUnit;

    // Avoid re-rounding user-entered dimensions when projected bounds did not
    // change and the locked scale is already initialized.
    nextSettings =
      projectedSizeChanged || scaleChanged
        ? syncExportSettingsProjectedSize(
            figure.export,
            projectedSize,
            nextPixelsPerProjectedUnit,
          )
        : figure.export;

    nextProjection =
      !projectedSizeChanged && !scaleChanged
        ? previousProjection
        : {
            pixelsPerProjectedUnit: nextPixelsPerProjectedUnit,
            projectedSize,
          };
  }

  const options: CreateFigureExportOptions = {
    cameraPose,
    componentOpacity: figure.display.opacity,
    componentVisibility: figure.display.visibility,
    fileName,
    lightStrength: figure.lighting.strength,
    scene,
    settings: nextSettings,
    showCrystalAxisLabels: figure.display.showCrystalAxisLabels,
    ...(strictFonts !== undefined ? { strictFonts } : {}),
    style: figure.style,
    structureLineWidth: figure.display.structureLineWidth,
    unitCellLineStyle: figure.display.unitCellLineStyle,
  };

  return {
    options,
    projection: nextProjection,
    settings: nextSettings,
  };
}

export function areExportProjectedSizesEqual(
  left: ExportProjectedSize | null,
  right: ExportProjectedSize | null,
): boolean {
  if (left === right) {
    return true;
  }
  if (!left || !right) {
    return false;
  }
  return (
    Math.abs(left.width - right.width) <= 1e-9 &&
    Math.abs(left.height - right.height) <= 1e-9
  );
}

function fitExportDimensionsToProjectedSize(
  settings: ExportSettingsState,
  projectedSize: ExportProjectedSize,
): ExportSettingsState {
  if (
    !Number.isFinite(projectedSize.width) ||
    !Number.isFinite(projectedSize.height) ||
    projectedSize.width <= 0 ||
    projectedSize.height <= 0
  ) {
    return settings;
  }

  const aspect = projectedSize.width / projectedSize.height;
  const boxAspect = settings.width / settings.height;
  let nextWidth = settings.width;
  let nextHeight = settings.height;

  if (boxAspect > aspect) {
    nextWidth = Math.min(
      EXPORT_DIMENSION_MAX,
      Math.max(EXPORT_DIMENSION_MIN, Math.round(settings.height * aspect)),
    );
  } else {
    nextHeight = Math.min(
      EXPORT_DIMENSION_MAX,
      Math.max(EXPORT_DIMENSION_MIN, Math.round(settings.width / aspect)),
    );
  }

  if (nextWidth === settings.width && nextHeight === settings.height) {
    return settings;
  }

  return {
    ...settings,
    height: nextHeight,
    width: nextWidth,
  };
}
