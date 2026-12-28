import {
  type RefObject,
  useCallback,
  useState,
} from "react";
import type { Quaternion } from "three";

import type { SceneSpec } from "../../api/scene";
import { createCameraPoseSnapshot } from "../../scene/cameraPose";
import { computeStructureExportProjectedSize } from "../../scene/exportFrame";
import {
  createFigureExportFiles,
  downloadFigureExportFiles,
} from "../exportFigure";
import {
  deriveExportProjectedScale,
  syncExportSettingsProjectedSize,
  type ComponentOpacityState,
  type ComponentVisibilityState,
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

  const prepareExportSettings = useCallback(() => {
    const projectedSize = computeCurrentExportProjectedSize();
    if (projectedSize === null) {
      return store.getState().figure.export;
    }

    let resolvedSettings = store.getState().figure.export;
    store.update((current) => {
      const nextExportSettings = syncExportSettingsProjectedSize(
        current.figure.export,
        projectedSize,
        current.exportProjection.pixelsPerProjectedUnit,
      );
      resolvedSettings = nextExportSettings;
      return {
        ...current,
        exportProjection: {
          ...current.exportProjection,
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

  const visibleExportProjectedSize = visibleScene
    ? exportProjection.projectedSize
    : null;

  const syncProjectedSizeForExportTab = useCallback(() => {
    const projectedSize = computeCurrentExportProjectedSize();
    if (projectedSize === null) {
      return;
    }

    store.update((current) => {
      const nextExportSettings = syncExportSettingsProjectedSize(
        current.figure.export,
        projectedSize,
        current.exportProjection.pixelsPerProjectedUnit,
      );
      return {
        ...current,
        exportProjection: {
          ...current.exportProjection,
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
  }, [computeCurrentExportProjectedSize, store]);

  const handleExportSettingsChange = useCallback(
    (nextExportSettings: ExportSettingsState) => {
      store.update((current) => ({
        ...current,
        exportError: null,
        exportProjection: {
          ...current.exportProjection,
          pixelsPerProjectedUnit: deriveExportProjectedScale(
            current.figure.export,
            nextExportSettings,
            current.exportProjection.projectedSize,
            current.exportProjection.pixelsPerProjectedUnit,
          ),
        },
        figure: {
          ...current.figure,
          export: nextExportSettings,
        },
      }));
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
          : "Could not export this structure figure.";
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
