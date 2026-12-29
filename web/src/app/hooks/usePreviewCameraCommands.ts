import {
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import { Quaternion } from "three";

import type { SceneSpec } from "../../api/scene";
import type { CameraInteractionStore } from "../../model/cameraInteractionStore";
import type { PreviewFpsStore } from "../../model/previewFpsStore";
import {
  DEFAULT_VIEW_SCALE,
  setFigureLightStrength,
  setPreviewDragSensitivity,
  setPreviewInteractionLocked,
  setPreviewInteractionMode,
  setPreviewMouseInertia,
  setPreviewShowFpsOverlay,
  type CameraCommandKind,
  type InteractionMode,
} from "../../model";
import {
  applyCrystalCameraRoll,
  computeCrystalCameraPose,
  createDefaultCrystalCameraState,
  secondaryDirectionForPrimaryChange,
  stateFromViewVectorsExact,
  stateWithDirectAxis,
  stateWithPrimaryDirection,
  vectorsFromCameraQuaternion,
  type CrystalAxisLabel,
  type CrystalCameraPrimaryDirection,
  type CrystalCameraScreenDirection,
  type CrystalCameraState,
} from "../../scene/crystalCamera";
import {
  useFigureWorkspaceSelector,
  useFigureWorkspaceStore,
} from "../state/figureWorkspaceStore";

interface UsePreviewCameraCommandsOptions {
  cameraInteractionStore: CameraInteractionStore;
  previewFpsStore: PreviewFpsStore;
  scene: SceneSpec | null;
}

export function usePreviewCameraCommands({
  cameraInteractionStore,
  previewFpsStore,
  scene,
}: UsePreviewCameraCommandsOptions) {
  const store = useFigureWorkspaceStore();
  const camera = useFigureWorkspaceSelector(store, (state) => state.figure.camera);
  const lightStrength = useFigureWorkspaceSelector(
    store,
    (state) => state.figure.lighting.strength,
  );
  const previewSettings = useFigureWorkspaceSelector(
    store,
    (state) => state.previewSettings,
  );
  const cameraCommand = useFigureWorkspaceSelector(
    store,
    (state) => state.cameraCommand,
  );

  const [cameraOrientationVersion, setCameraOrientationVersion] = useState(0);
  const [isCameraCommandAnimationActive, setIsCameraCommandAnimationActive] =
    useState(false);
  const [isCameraControlsInteractionActive, setIsCameraControlsInteractionActive] =
    useState(false);
  const [isCameraRollInteractionActive, setIsCameraRollInteractionActive] =
    useState(false);
  const [cameraControlsFrozenState, setCameraControlsFrozenState] =
    useState<CrystalCameraState | null>(null);
  const cameraOrientationRef = useRef(new Quaternion());
  const orientationGizmoFrameRequestRef = useRef<(() => void) | null>(null);
  const cameraControlFreezeCandidateRef = useRef<CrystalCameraState | null>(null);
  const cameraRollInteractionBaseStateRef = useRef<CrystalCameraState | null>(null);
  const isCameraCommandAnimationActiveRef = useRef(false);
  const isCameraControlsInteractionActiveRef = useRef(false);
  const isCameraRollInteractionActiveRef = useRef(false);

  const cellVectors = scene?.cell.vectors;

  const cameraControlsPanelState = useMemo<CrystalCameraState>(() => {
    return cameraControlsFrozenState ?? camera;
  }, [camera, cameraControlsFrozenState]);

  const dispatchCameraCommand = useCallback(
    (kind: CameraCommandKind, nextCamera: CrystalCameraState) => {
      store.update((current) => ({
        ...current,
        cameraCommand: {
          camera: nextCamera,
          id: current.cameraCommand.id + 1,
          kind,
        },
        figure: {
          ...current.figure,
          camera: nextCamera,
        },
      }));
    },
    [store],
  );

  const syncCameraOrientationToViewState = useCallback(() => {
    setCameraOrientationVersion((version) => version + 1);
    if (!cellVectors) {
      return;
    }

    const poseVectors = vectorsFromCameraQuaternion(cameraOrientationRef.current);
    store.update((current) => ({
      ...current,
      figure: {
        ...current.figure,
        camera: stateFromViewVectorsExact(
          cellVectors,
          current.figure.camera.primary,
          current.figure.camera.secondary,
          poseVectors.up,
          poseVectors.outward,
          current.figure.camera.primaryBasis,
        ),
      },
    }));
  }, [cellVectors, store]);

  const clearCameraDerivedUiFreezeState = useCallback(() => {
    cameraControlFreezeCandidateRef.current = null;
    cameraRollInteractionBaseStateRef.current = null;
    isCameraCommandAnimationActiveRef.current = false;
    isCameraControlsInteractionActiveRef.current = false;
    isCameraRollInteractionActiveRef.current = false;
    setIsCameraCommandAnimationActive(false);
    setIsCameraControlsInteractionActive(false);
    setIsCameraRollInteractionActive(false);
    setCameraControlsFrozenState(null);
  }, []);

  const syncFrozenCameraControls = useCallback(
    (bumpOrientationVersion = false) => {
      if (
        isCameraCommandAnimationActiveRef.current ||
        isCameraControlsInteractionActiveRef.current ||
        isCameraRollInteractionActiveRef.current
      ) {
        return;
      }

      cameraControlFreezeCandidateRef.current = null;
      setCameraControlsFrozenState(null);
      if (bumpOrientationVersion) {
        setCameraOrientationVersion((version) => version + 1);
      }
    },
    [],
  );

  const syncCameraAfterWorkspaceReset = useCallback(
    (nextScene: SceneSpec | null) => {
      const nextCellVectors = nextScene?.cell.vectors;
      const nextCameraState = store.getState().figure.camera;
      cameraOrientationRef.current.copy(
        computeCrystalCameraPose(nextCellVectors ?? [], nextCameraState, 1).quaternion,
      );
      clearCameraDerivedUiFreezeState();
      cameraInteractionStore.requestViewScale(DEFAULT_VIEW_SCALE);
      previewFpsStore.setFpsSnapshot(0);
      setCameraOrientationVersion((version) => version + 1);
    },
    [cameraInteractionStore, clearCameraDerivedUiFreezeState, previewFpsStore, store],
  );

  const startAnimatedCameraCommand = useCallback(
    (cameraState: CrystalCameraState) => {
      // Hold the pre-command panel snapshot; PreviewCameraController's layout effect
      // synchronously activates the freeze before paint only when an animation starts.
      cameraControlFreezeCandidateRef.current = cameraControlsPanelState;
      dispatchCameraCommand("animate", cameraState);
    },
    [cameraControlsPanelState, dispatchCameraCommand],
  );

  const handleInteractionModeChange = useCallback(
    (interactionMode: InteractionMode) => {
      store.update((current) => ({
        ...current,
        previewSettings: setPreviewInteractionMode(
          current.previewSettings,
          interactionMode,
        ),
      }));
    },
    [store],
  );

  const handleDragSensitivityChange = useCallback(
    (dragSensitivity: number) => {
      store.update((current) => ({
        ...current,
        previewSettings: setPreviewDragSensitivity(
          current.previewSettings,
          dragSensitivity,
        ),
      }));
    },
    [store],
  );

  const handleMouseInertiaChange = useCallback(
    (mouseInertia: boolean) => {
      store.update((current) => ({
        ...current,
        previewSettings: setPreviewMouseInertia(
          current.previewSettings,
          mouseInertia,
        ),
      }));
    },
    [store],
  );

  const handleLightStrengthChange = useCallback(
    (nextLightStrength: number) => {
      store.update((current) => ({
        ...current,
        figure: {
          ...current.figure,
          lighting: setFigureLightStrength(
            current.figure.lighting,
            nextLightStrength,
          ),
        },
      }));
    },
    [store],
  );

  const handleInteractionLockedChange = useCallback(
    (interactionLocked: boolean) => {
      store.update((current) => ({
        ...current,
        previewSettings: setPreviewInteractionLocked(
          current.previewSettings,
          interactionLocked,
        ),
      }));
    },
    [store],
  );

  const handleResetView = useCallback(() => {
    const resetCameraState = createDefaultCrystalCameraState(cellVectors);

    clearCameraDerivedUiFreezeState();
    cameraInteractionStore.requestViewScale(DEFAULT_VIEW_SCALE);
    cameraOrientationRef.current.copy(
      computeCrystalCameraPose(cellVectors ?? [], resetCameraState, 1).quaternion,
    );
    dispatchCameraCommand("reset", resetCameraState);
    setCameraOrientationVersion((version) => version + 1);
  }, [
    cameraInteractionStore,
    cellVectors,
    clearCameraDerivedUiFreezeState,
    dispatchCameraCommand,
  ]);

  const handleCameraOrientationChange = useCallback(() => {
    if (
      isCameraCommandAnimationActiveRef.current ||
      isCameraControlsInteractionActiveRef.current ||
      isCameraRollInteractionActiveRef.current
    ) {
      return;
    }

    syncCameraOrientationToViewState();
  }, [syncCameraOrientationToViewState]);

  const requestOrientationGizmoFrame = useCallback(() => {
    orientationGizmoFrameRequestRef.current?.();
  }, []);

  const handleCameraStateChange = useCallback(
    (cameraState: CrystalCameraState) => {
      startAnimatedCameraCommand(cameraState);
    },
    [startAnimatedCameraCommand],
  );

  const handleShowFpsOverlayChange = useCallback(
    (nextShowFpsOverlay: boolean) => {
      store.update((current) => ({
        ...current,
        previewSettings: setPreviewShowFpsOverlay(
          current.previewSettings,
          nextShowFpsOverlay,
        ),
      }));
      if (!nextShowFpsOverlay) {
        previewFpsStore.setFpsSnapshot(0);
      }
    },
    [previewFpsStore, store],
  );

  const handleCameraPrimaryChange = useCallback(
    (primary: CrystalCameraPrimaryDirection) => {
      if (!cellVectors) {
        return;
      }

      clearCameraDerivedUiFreezeState();
      store.update((current) => {
        const secondary = secondaryDirectionForPrimaryChange(
          current.figure.camera.primary,
          current.figure.camera.secondary,
          primary,
        );

        return {
          ...current,
          figure: {
            ...current.figure,
            camera: stateWithPrimaryDirection(
              cellVectors,
              cameraOrientationRef.current,
              primary,
              secondary,
              current.figure.camera.primaryBasis,
            ),
          },
        };
      });
    },
    [cellVectors, clearCameraDerivedUiFreezeState, store],
  );

  const handleCameraSecondaryChange = useCallback(
    (secondary: CrystalCameraScreenDirection) => {
      if (!cellVectors) {
        return;
      }

      clearCameraDerivedUiFreezeState();
      store.update((current) => {
        if (secondary === current.figure.camera.primary) {
          return current;
        }

        return {
          ...current,
          figure: {
            ...current.figure,
            camera: stateWithPrimaryDirection(
              cellVectors,
              cameraOrientationRef.current,
              current.figure.camera.primary,
              secondary,
              current.figure.camera.primaryBasis,
            ),
          },
        };
      });
    },
    [cellVectors, clearCameraDerivedUiFreezeState, store],
  );

  const handleCameraRollPreviewStart = useCallback(() => {
    if (!cellVectors) {
      return;
    }

    cameraRollInteractionBaseStateRef.current = cameraControlsPanelState;
    isCameraRollInteractionActiveRef.current = true;
    setIsCameraRollInteractionActive(true);
  }, [cameraControlsPanelState, cellVectors]);

  const handleCameraRollPreviewChange = useCallback(
    (rollDegrees: number) => {
      if (!cellVectors) {
        return;
      }

      const baseCameraState =
        cameraRollInteractionBaseStateRef.current ?? cameraControlsPanelState;
      cameraInteractionStore.requestCameraState(
        applyCrystalCameraRoll(cellVectors, baseCameraState, rollDegrees),
      );
    },
    [cameraControlsPanelState, cameraInteractionStore, cellVectors],
  );

  const handleCameraRollChange = useCallback(
    (rollDegrees: number) => {
      if (!cellVectors) {
        return;
      }

      const baseCameraState =
        cameraRollInteractionBaseStateRef.current ?? store.getState().figure.camera;
      const nextCameraState = applyCrystalCameraRoll(
        cellVectors,
        baseCameraState,
        rollDegrees,
      );
      cameraRollInteractionBaseStateRef.current = null;
      isCameraRollInteractionActiveRef.current = false;
      setIsCameraRollInteractionActive(false);
      syncFrozenCameraControls();
      dispatchCameraCommand("snap", nextCameraState);
    },
    [cellVectors, dispatchCameraCommand, store, syncFrozenCameraControls],
  );

  const handleGizmoAxisClick = useCallback(
    (axis: CrystalAxisLabel) => {
      if (!cellVectors) {
        return;
      }

      startAnimatedCameraCommand(
        stateWithDirectAxis(cellVectors, store.getState().figure.camera, axis),
      );
    },
    [cellVectors, startAnimatedCameraCommand, store],
  );

  const handleCameraCommandAnimationActiveChange = useCallback(
    (isActive: boolean) => {
      isCameraCommandAnimationActiveRef.current = isActive;
      setIsCameraCommandAnimationActive(isActive);

      if (isActive) {
        setCameraControlsFrozenState(cameraControlFreezeCandidateRef.current);
        return;
      }

      cameraControlFreezeCandidateRef.current = null;
      syncFrozenCameraControls(true);
    },
    [syncFrozenCameraControls],
  );

  const handleCameraControlsInteractionActiveChange = useCallback(
    (isActive: boolean, quaternionSnapshot?: Quaternion) => {
      isCameraControlsInteractionActiveRef.current = isActive;
      setIsCameraControlsInteractionActive(isActive);

      if (isActive) {
        cameraControlFreezeCandidateRef.current = cameraControlsPanelState;
        setCameraControlsFrozenState(cameraControlsPanelState);
        return;
      }

      cameraControlFreezeCandidateRef.current = null;
      if (quaternionSnapshot) {
        cameraOrientationRef.current.copy(quaternionSnapshot);
      }
      syncCameraOrientationToViewState();
      syncFrozenCameraControls();
    },
    [cameraControlsPanelState, syncCameraOrientationToViewState, syncFrozenCameraControls],
  );

  return {
    camera,
    cameraCommand,
    cameraControlsPanelState,
    cameraOrientationRef,
    cameraOrientationVersion,
    handleCameraCommandAnimationActiveChange,
    handleCameraControlsInteractionActiveChange,
    handleCameraOrientationChange,
    handleCameraPrimaryChange,
    handleCameraRollChange,
    handleCameraRollPreviewChange,
    handleCameraRollPreviewStart,
    handleCameraSecondaryChange,
    handleCameraStateChange,
    handleDragSensitivityChange,
    handleGizmoAxisClick,
    handleInteractionLockedChange,
    handleInteractionModeChange,
    handleLightStrengthChange,
    handleMouseInertiaChange,
    handleResetView,
    handleShowFpsOverlayChange,
    isCameraCommandAnimationActive,
    isCameraControlsInteractionActive,
    isCameraRollInteractionActive,
    lightStrength,
    orientationGizmoFrameRequestRef,
    previewSettings,
    requestOrientationGizmoFrame,
    syncCameraAfterWorkspaceReset,
  };
}
