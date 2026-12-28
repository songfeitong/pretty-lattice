import {
  createContext,
  useContext,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import type { SceneSpec } from "../../api/scene";
import {
  createDefaultExportProjectionState,
  createDefaultFigureDocumentState,
  createDefaultPreviewSettingsState,
  pruneObjectStylesForScene,
  type CameraCommand,
  type ExportProjectionState,
  type FigureBondingState,
  type FigureDocumentState,
  type PreviewSettingsState,
} from "../../model";
import { createDefaultCrystalCameraState } from "../../scene/crystalCamera";
import {
  DEFAULT_SELECTION_ACTIVATION,
  readSelectionActivation,
  writeSelectionActivation,
  type SelectionActivation,
} from "../../selection/selectionActivationPreference";
import type { CommonPanelTab } from "../controls/commonPanel/CommonControlsPanel";
import type { InspectorSidebarTab } from "../inspector/InspectorSidebar";
import type { ObjectsPanelTab } from "../inspector/ObjectsPanel";

export type InspectedSceneObject =
  | { kind: "atom"; id: string }
  | { kind: "bond"; id: string }
  | null;

export type PulsedSceneObject = Exclude<InspectedSceneObject, null> & {
  token: number;
};

export interface FigureWorkspaceState {
  activeCommonPanelTab: CommonPanelTab;
  activeInspectorTab: InspectorSidebarTab;
  activeObjectsTab: ObjectsPanelTab;
  atomLocateRequest: { atomId: string; token: number } | null;
  bondLocateRequest: { bondId: string; token: number } | null;
  bondObjectsResetToken: number;
  cameraCommand: CameraCommand;
  exportError: string | null;
  exportProjection: ExportProjectionState;
  figure: FigureDocumentState;
  inspectedSceneObject: InspectedSceneObject;
  isInspectorOpen: boolean;
  isStructureSummaryCollapsed: boolean;
  previewSettings: PreviewSettingsState;
  pulsedSceneObject: PulsedSceneObject | null;
  selectionActivation: SelectionActivation;
}

export interface FigureWorkspaceStore {
  getState: () => FigureWorkspaceState;
  initializeForLaunchedScene: (
    scene: SceneSpec,
    figure: FigureDocumentState,
  ) => void;
  pruneObjectStylesForScene: (scene: SceneSpec) => void;
  resetAll: (scene: SceneSpec) => void;
  resetForNewScene: (scene: SceneSpec | null) => void;
  setBondingState: (bonding: FigureBondingState) => void;
  subscribe: (listener: () => void) => () => void;
  update: (
    updater: (state: FigureWorkspaceState) => FigureWorkspaceState,
  ) => void;
}

export function createInitialFigureWorkspaceState(
  scene: SceneSpec | null = null,
): FigureWorkspaceState {
  const camera = createDefaultCrystalCameraState(scene?.cell.vectors);
  return {
    activeCommonPanelTab: "display",
    activeInspectorTab: "settings",
    activeObjectsTab: "atoms",
    atomLocateRequest: null,
    bondLocateRequest: null,
    bondObjectsResetToken: 0,
    cameraCommand: {
      camera,
      id: 0,
      kind: "reset",
    },
    exportError: null,
    exportProjection: createDefaultExportProjectionState(),
    figure: createDefaultFigureDocumentState(scene, camera),
    inspectedSceneObject: null,
    isInspectorOpen: false,
    isStructureSummaryCollapsed: true,
    previewSettings: createDefaultPreviewSettingsState(scene),
    pulsedSceneObject: null,
    selectionActivation: readSelectionActivation(),
  };
}

export function createFigureWorkspaceStore(
  initialScene: SceneSpec | null = null,
): FigureWorkspaceStore {
  let state = createInitialFigureWorkspaceState(initialScene);
  const listeners = new Set<() => void>();

  function emit() {
    for (const listener of listeners) {
      listener();
    }
  }

  function update(
    updater: (currentState: FigureWorkspaceState) => FigureWorkspaceState,
  ) {
    const nextState = updater(state);
    if (nextState === state) {
      return;
    }
    state = nextState;
    emit();
  }

  function initializeForLaunchedScene(
    scene: SceneSpec,
    figure: FigureDocumentState,
  ) {
    update((current) => ({
      ...current,
      activeCommonPanelTab: "display",
      atomLocateRequest: null,
      bondLocateRequest: null,
      bondObjectsResetToken: current.bondObjectsResetToken + 1,
      cameraCommand: {
        camera: figure.camera,
        id: current.cameraCommand.id + 1,
        kind: "reset",
      },
      exportError: null,
      exportProjection: createDefaultExportProjectionState(),
      figure,
      inspectedSceneObject: null,
      isInspectorOpen: false,
      isStructureSummaryCollapsed: true,
      previewSettings: createDefaultPreviewSettingsState(scene),
      pulsedSceneObject: null,
    }));
  }

  function resetForNewScene(scene: SceneSpec | null) {
    const nextCamera = createDefaultCrystalCameraState(scene?.cell.vectors);
    update((current) => ({
      ...current,
      activeCommonPanelTab: "display",
      atomLocateRequest: null,
      bondLocateRequest: null,
      bondObjectsResetToken: current.bondObjectsResetToken + 1,
      cameraCommand: {
        camera: nextCamera,
        id: current.cameraCommand.id + 1,
        kind: "reset",
      },
      exportError: null,
      exportProjection: createDefaultExportProjectionState(),
      figure: createDefaultFigureDocumentState(scene, nextCamera),
      inspectedSceneObject: null,
      isInspectorOpen: false,
      isStructureSummaryCollapsed: true,
      previewSettings: createDefaultPreviewSettingsState(scene),
      pulsedSceneObject: null,
    }));
  }

  function resetAll(scene: SceneSpec) {
    writeSelectionActivation(DEFAULT_SELECTION_ACTIVATION);
    const nextCamera = createDefaultCrystalCameraState(scene.cell.vectors);
    update((current) => ({
      ...current,
      atomLocateRequest: null,
      bondLocateRequest: null,
      bondObjectsResetToken: current.bondObjectsResetToken + 1,
      cameraCommand: {
        camera: nextCamera,
        id: current.cameraCommand.id + 1,
        kind: "reset",
      },
      exportError: null,
      exportProjection: createDefaultExportProjectionState(),
      figure: createDefaultFigureDocumentState(scene, nextCamera),
      inspectedSceneObject: null,
      isStructureSummaryCollapsed: true,
      previewSettings: createDefaultPreviewSettingsState(scene),
      pulsedSceneObject: null,
      selectionActivation: DEFAULT_SELECTION_ACTIVATION,
    }));
  }

  function pruneForScene(scene: SceneSpec) {
    update((current) => {
      const nextObjectStyles = pruneObjectStylesForScene(
        current.figure.style.objectStyles,
        scene,
      );
      if (nextObjectStyles === current.figure.style.objectStyles) {
        return current;
      }
      return {
        ...current,
        figure: {
          ...current.figure,
          style: {
            ...current.figure.style,
            objectStyles: nextObjectStyles,
          },
        },
      };
    });
  }

  function setBondingState(bonding: FigureBondingState) {
    update((current) => ({
      ...current,
      figure: {
        ...current.figure,
        bonding,
      },
    }));
  }

  return {
    getState: () => state,
    initializeForLaunchedScene,
    pruneObjectStylesForScene: pruneForScene,
    resetAll,
    resetForNewScene,
    setBondingState,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update,
  };
}

const FigureWorkspaceContext = createContext<FigureWorkspaceStore | null>(null);

export function FigureWorkspaceProvider({
  children,
  store,
}: {
  children: ReactNode;
  store?: FigureWorkspaceStore;
}) {
  const [defaultStore] = useState(() => store ?? createFigureWorkspaceStore());
  return (
    <FigureWorkspaceContext.Provider value={defaultStore}>
      {children}
    </FigureWorkspaceContext.Provider>
  );
}

export function useFigureWorkspaceStore(): FigureWorkspaceStore {
  const contextStore = useContext(FigureWorkspaceContext);
  const [fallbackStore] = useState(() =>
    contextStore ? null : createFigureWorkspaceStore(),
  );
  return contextStore ?? fallbackStore!;
}

export function useFigureWorkspaceSelector<T>(
  store: FigureWorkspaceStore,
  selector: (state: FigureWorkspaceState) => T,
): T {
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}
