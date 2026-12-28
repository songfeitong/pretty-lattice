import {
  type RefObject,
  useCallback,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type { Quaternion } from "three";

import type { SceneSpec } from "../../api/scene";
import { createCameraPoseSnapshot } from "../../scene/cameraPose";
import { computeStructureExportProjectedSize } from "../../scene/exportFrame";
import {
  createFigureExportFiles,
  downloadFigureExportFiles,
} from "../exportFigure";
import {
  computeExportProjectedScale,
  deriveExportProjectedScale,
  syncExportSettingsProjectedSize,
  type ComponentOpacityState,
  type ComponentVisibilityState,
  type ExportProjectedSize,
  type ExportSettingsChangeMetadata,
  type ExportSettingsState,
  type StyleState,
  type StructureLineWidthState,
  type UnitCellLineStyle,
} from "../../model";
import {
  useFigureWorkspaceSelector,
  useFigureWorkspaceStore,
} from "../state/figureWorkspaceStore";

interface UseFigureExportControllerOptions {
  cameraOrientationRef: RefObject<Quaternion>;
  componentOpacity: ComponentOpacityState;
  componentVisibility: ComponentVisibilityState;
  lightStrength: number;
  scene: SceneSpec | null;
  selectedFileName: string | null;
  showCrystalAxisLabels: boolean;
  style: StyleState;
  structureLineWidth: StructureLineWidthState;
  unitCellLineStyle: UnitCellLineStyle;
  visibleScene: SceneSpec | null;
}

export function useFigureExportController({
  cameraOrientationRef,
  componentOpacity,
  componentVisibility,
  lightStrength,
  scene,
  selectedFileName,
  showCrystalAxisLabels,
  style,
  structureLineWidth,
  unitCellLineStyle,
  visibleScene,
}: UseFigureExportControllerOptions) {
  const { t } = useTranslation();
  const store = useFigureWorkspaceStore();
  const [isExporting, setIsExporting] = useState(false);
  const exportError = useFigureWorkspaceSelector(store, (state) => state.exportError);
  const exportProjection = useFigureWorkspaceSelector(
    store,
    (state) => state.exportProjection,
  );
  const exportSettings = useFigureWorkspaceSelector(
    store,
    (state) => state.figure.export,
  );

  const computeCurrentExportProjectedSize = useCallback(() => {
    if (!visibleScene) {
      return null;
    }

    return computeStructureExportProjectedSize({
      cameraPose: createCameraPoseSnapshot(cameraOrientationRef.current),
      componentOpacity,
      scene: visibleScene,
      showAtoms: componentVisibility.atoms,
      showUnitCell: componentVisibility.unitCell,
      style,
    });
  }, [
    cameraOrientationRef,
    componentOpacity,
    componentVisibility.atoms,
    componentVisibility.unitCell,
    style,
    visibleScene,
  ]);

  const syncProjectedSize = useCallback((): ExportSettingsState => {
    const projectedSize = computeCurrentExportProjectedSize();
    if (projectedSize === null) {
      store.update((current) =>
        current.exportProjection.projectedSize === null
          ? current
          : {
              ...current,
              exportProjection: {
                ...current.exportProjection,
                projectedSize: null,
              },
            },
      );
      return store.getState().figure.export;
    }

    let resolvedSettings = store.getState().figure.export;
    store.update((current) => {
      const previousProjection = current.exportProjection;
      const projectedSizeChanged = !areExportProjectedSizesEqual(
        previousProjection.projectedSize,
        projectedSize,
      );
      const hasValidScale =
        previousProjection.pixelsPerProjectedUnit !== null &&
        Number.isFinite(previousProjection.pixelsPerProjectedUnit) &&
        previousProjection.pixelsPerProjectedUnit > 0;
      const nextPixelsPerProjectedUnit = current.figure.export.aspectRatioLocked
        ? hasValidScale
          ? previousProjection.pixelsPerProjectedUnit
          : computeExportProjectedScale(current.figure.export, projectedSize)
        : null;
      const scaleChanged =
        nextPixelsPerProjectedUnit !== previousProjection.pixelsPerProjectedUnit;

      // Avoid re-rounding user-entered dimensions when projected bounds did not
      // change and the locked scale is already initialized.
      const nextExportSettings =
        projectedSizeChanged || scaleChanged
          ? syncExportSettingsProjectedSize(
              current.figure.export,
              projectedSize,
              nextPixelsPerProjectedUnit,
            )
          : current.figure.export;
      resolvedSettings = nextExportSettings;

      if (
        !projectedSizeChanged &&
        !scaleChanged &&
        nextExportSettings === current.figure.export
      ) {
        return current;
      }

      return {
        ...current,
        exportProjection: {
          pixelsPerProjectedUnit: nextPixelsPerProjectedUnit,
          projectedSize,
        },
        figure:
          nextExportSettings === current.figure.export
            ? current.figure
            : {
                ...current.figure,
                export: nextExportSettings,
              },
      };
    });
    return resolvedSettings;
  }, [computeCurrentExportProjectedSize, store]);

  const prepareExportSettings = useCallback(
    () => syncProjectedSize(),
    [syncProjectedSize],
  );

  const visibleExportProjectedSize = visibleScene
    ? exportProjection.projectedSize
    : null;

  const syncProjectedSizeForExportTab = useCallback(() => {
    syncProjectedSize();
  }, [syncProjectedSize]);

  const handleExportSettingsChange = useCallback(
    (
      nextExportSettings: ExportSettingsState,
      metadata?: ExportSettingsChangeMetadata,
    ) => {
      store.update((current) => {
        const unchangedDimensionsWithEditMetadata =
          metadata?.editedDimension !== undefined &&
          nextExportSettings.width === current.figure.export.width &&
          nextExportSettings.height === current.figure.export.height &&
          nextExportSettings.aspectRatioLocked ===
            current.figure.export.aspectRatioLocked;
        return {
          ...current,
          exportError: null,
          exportProjection: {
            ...current.exportProjection,
            pixelsPerProjectedUnit: unchangedDimensionsWithEditMetadata
              ? current.exportProjection.pixelsPerProjectedUnit
              : deriveExportProjectedScale(
                  current.figure.export,
                  nextExportSettings,
                  current.exportProjection.projectedSize,
                  current.exportProjection.pixelsPerProjectedUnit,
                  metadata?.editedDimension,
                ),
          },
          figure: {
            ...current.figure,
            export: nextExportSettings,
          },
        };
      });
    },
    [store],
  );

  const handleExportFigure = useCallback(async () => {
    if (!scene || isExporting) {
      return;
    }

    setIsExporting(true);
    store.update((current) =>
      current.exportError === null ? current : { ...current, exportError: null },
    );

    try {
      const settingsForExport = prepareExportSettings();
      const exportFiles = await createFigureExportFiles({
        cameraPose: createCameraPoseSnapshot(cameraOrientationRef.current),
        componentOpacity,
        componentVisibility,
        fileName: selectedFileName,
        lightStrength,
        scene,
        settings: settingsForExport,
        showCrystalAxisLabels,
        style,
        structureLineWidth,
        unitCellLineStyle,
      });
      await downloadFigureExportFiles(exportFiles, selectedFileName);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : t("validation.exportFailed");
      store.update((current) => ({ ...current, exportError: message }));
    } finally {
      setIsExporting(false);
    }
  }, [
    cameraOrientationRef,
    componentOpacity,
    componentVisibility,
    isExporting,
    lightStrength,
    prepareExportSettings,
    scene,
    selectedFileName,
    showCrystalAxisLabels,
    store,
    style,
    structureLineWidth,
    t,
    unitCellLineStyle,
  ]);

  return {
    exportError,
    exportProjectedSize: visibleExportProjectedSize,
    exportSettings,
    handleExportFigure,
    handleExportSettingsChange,
    isExporting,
    syncProjectedSizeForExportTab,
  };
}

function areExportProjectedSizesEqual(
  left: ExportProjectedSize | null,
  right: ExportProjectedSize | null,
): boolean {
  if (left === right) {
    return true;
  }
  if (!left || !right) {
    return false;
  }
  return Math.abs(left.width - right.width) <= 1e-9 && Math.abs(left.height - right.height) <= 1e-9;
}
