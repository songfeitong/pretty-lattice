import {
  type RefObject,
  useCallback,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type { Quaternion } from "three";

import type { SceneSpec } from "../../api/scene";
import {
  areExportProjectedSizesEqual,
  prepareFigureExport,
  type PreparedFigureExport,
} from "../../export/prepareFigureExport";
import { createCameraPoseSnapshot } from "../../scene/cameraPose";
import {
  deriveExportProjectedScale,
  type ComponentOpacityState,
  type ComponentVisibilityState,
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

  const prepareCurrentExport = useCallback((): PreparedFigureExport | null => {
    if (!scene || !visibleScene) {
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
      return null;
    }

    let preparedResult: PreparedFigureExport | null = null;
    const cameraPose = createCameraPoseSnapshot(cameraOrientationRef.current);

    store.update((current) => {
      const prepared = prepareFigureExport({
        cameraPose,
        fileName: selectedFileName,
        figure: {
          ...current.figure,
          display: {
            opacity: componentOpacity,
            showCrystalAxisLabels,
            structureLineWidth,
            unitCellLineStyle,
            visibility: componentVisibility,
          },
          lighting: {
            strength: lightStrength,
          },
          style,
        },
        projection: current.exportProjection,
        scene,
      });
      preparedResult = prepared;

      const projectionUnchanged =
        prepared.projection === current.exportProjection ||
        (areExportProjectedSizesEqual(
          prepared.projection.projectedSize,
          current.exportProjection.projectedSize,
        ) &&
          prepared.projection.pixelsPerProjectedUnit ===
            current.exportProjection.pixelsPerProjectedUnit);
      const settingsUnchanged = prepared.settings === current.figure.export;

      if (projectionUnchanged && settingsUnchanged) {
        return current;
      }

      return {
        ...current,
        exportProjection: projectionUnchanged
          ? current.exportProjection
          : prepared.projection,
        figure: settingsUnchanged
          ? current.figure
          : {
              ...current.figure,
              export: prepared.settings,
            },
      };
    });

    return preparedResult;
  }, [
    cameraOrientationRef,
    componentOpacity,
    componentVisibility,
    lightStrength,
    scene,
    selectedFileName,
    showCrystalAxisLabels,
    store,
    structureLineWidth,
    style,
    unitCellLineStyle,
    visibleScene,
  ]);

  const visibleExportProjectedSize = visibleScene
    ? exportProjection.projectedSize
    : null;

  const syncProjectedSizeForExportTab = useCallback(() => {
    prepareCurrentExport();
  }, [prepareCurrentExport]);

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
      const prepared = prepareCurrentExport();
      if (!prepared) {
        return;
      }
      const { createFigureExportFiles, downloadFigureExportFiles } = await import(
        "../exportFigure"
      );
      const exportFiles = await createFigureExportFiles(prepared.options);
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
    isExporting,
    prepareCurrentExport,
    scene,
    selectedFileName,
    store,
    t,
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
