import { useFrame, useThree } from "@react-three/fiber";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { OrthographicCamera, Quaternion } from "three";

import type { CameraInteractionStore } from "../model/cameraInteractionStore";
import type { PreviewSafeArea } from "../model/layout";
import { clampViewScale, type InteractionMode } from "../model/viewState";
import { applyCameraPose } from "./cameraPose";
import {
  applyCameraPoseAnimationFrame,
  createCameraPoseAnimation,
  type CameraPoseAnimation,
} from "./cameraPoseAnimation";
import {
  computeCrystalCameraPose,
  type CrystalCameraPose,
} from "./crystalCamera";
import type { SceneLayout } from "./sceneLayout";
import { previewSafeAreaForViewport } from "./sceneLayout";
import { useCameraControls } from "./useCameraControls";
import {
  applyOrthographicFrustum,
  computeCameraFitZoom,
  computeOrthographicFrustum,
  type VectorTuple,
} from "./viewMath";

const CAMERA_CONTROLS_IDLE_EPSILON_RADIANS = 0.0005;
const CAMERA_CONTROLS_IDLE_ZOOM_EPSILON = 0.0005;
const VIEW_SCALE_SYNC_EPSILON = 0.0005;
const FRUSTUM_SYNC_EPSILON = 0.000001;

export function PreviewCameraController({
  cameraAnimatedCommandVersion,
  cameraCommandVersion,
  cameraInteractionStore,
  cameraPose,
  cellVectors,
  interactionLocked,
  interactionMode,
  dragSensitivity,
  layout,
  mouseInertia,
  reducedMotion,
  onCameraCommandAnimationActiveChange,
  onCameraControlsInteractionActiveChange,
  resetCounter,
  safeArea,
}: {
  cameraAnimatedCommandVersion: number;
  cameraCommandVersion: number;
  cameraInteractionStore: CameraInteractionStore;
  cameraPose: CrystalCameraPose;
  cellVectors: VectorTuple[];
  interactionLocked: boolean;
  interactionMode: InteractionMode;
  dragSensitivity: number;
  layout: SceneLayout;
  mouseInertia: boolean;
  reducedMotion: boolean;
  onCameraCommandAnimationActiveChange?: (isActive: boolean) => void;
  onCameraControlsInteractionActiveChange?: (
    isActive: boolean,
    quaternionSnapshot?: Quaternion,
  ) => void;
  resetCounter: number;
  safeArea: PreviewSafeArea;
}) {
  const { camera, gl, invalidate, size } = useThree();
  const cameraAnimationRef = useRef<CameraPoseAnimation | null>(null);
  const isCameraAnimationActiveRef = useRef(false);
  const onCameraCommandAnimationActiveChangeRef = useRef(
    onCameraCommandAnimationActiveChange,
  );
  const cameraPoseRef = useRef(cameraPose);
  const hasAppliedInitialPoseRef = useRef(false);
  const lastCameraAnimatedCommandVersionRef = useRef(cameraAnimatedCommandVersion);
  const lastCameraCommandVersionRef = useRef(cameraCommandVersion);
  const lastFrameCameraQuaternionRef = useRef(new Quaternion());
  const lastLayoutSpanRef = useRef(layout.span);
  const lastResetCounterRef = useRef(resetCounter);
  const syncedViewScaleRef = useRef(cameraInteractionStore.getViewScaleSnapshot());
  const effectiveMouseInertia = mouseInertia && !reducedMotion;

  cameraPoseRef.current = cameraPose;
  onCameraCommandAnimationActiveChangeRef.current =
    onCameraCommandAnimationActiveChange;

  const effectiveSafeArea = useMemo(
    () => previewSafeAreaForViewport(safeArea, size.width),
    [safeArea, size.width],
  );
  const fitZoom = useMemo(
    () =>
      computeCameraFitZoom(
        layout.cameraFitBounds,
        size.width,
        size.height,
        effectiveSafeArea,
      ),
    [effectiveSafeArea, layout.cameraFitBounds, size.height, size.width],
  );

  const invalidateRef = useRef(invalidate);
  invalidateRef.current = invalidate;

  const requestFrame = useCallback(() => {
    invalidateRef.current();
  }, []);

  const setCameraAnimationActive = useCallback(
    (isActive: boolean, forceNotify = false) => {
      if (isCameraAnimationActiveRef.current === isActive && !forceNotify) {
        return;
      }

      isCameraAnimationActiveRef.current = isActive;
      onCameraCommandAnimationActiveChangeRef.current?.(isActive);
    },
    [],
  );

  const cancelAnimation = useCallback(() => {
    cameraAnimationRef.current = null;
    setCameraAnimationActive(false);
  }, [setCameraAnimationActive]);

  const getCameraZoomSnapshot = useCallback(
    () => (camera instanceof OrthographicCamera ? camera.zoom : 0),
    [camera],
  );

  const publishCameraViewScaleSnapshot = useCallback(
    (nextViewScale: number) => {
      if (
        Math.abs(nextViewScale - syncedViewScaleRef.current) <
        VIEW_SCALE_SYNC_EPSILON
      ) {
        return;
      }

      syncedViewScaleRef.current = nextViewScale;
      cameraInteractionStore.setViewScaleSnapshot(nextViewScale);
    },
    [cameraInteractionStore],
  );

  const handleControlsChange = useCallback(
    (orthographicCamera: OrthographicCamera) => {
      const nextViewScale = syncOrthographicFrustumToCameraZoom(
        orthographicCamera,
        fitZoom,
        size.width,
        size.height,
        effectiveSafeArea,
      );

      publishCameraViewScaleSnapshot(nextViewScale);
      requestFrame();
    },
    [
      effectiveSafeArea,
      fitZoom,
      publishCameraViewScaleSnapshot,
      requestFrame,
      size.height,
      size.width,
    ],
  );

  const {
    clearTrackballPending,
    hasPendingTrackballInertia,
    settleCameraControlsInteraction,
    syncTargetAndUpdate,
    updateControlsForFrame,
  } = useCameraControls({
    camera,
    domElement: gl.domElement,
    dragSensitivity,
    effectiveMouseInertia,
    effectiveSafeArea,
    fitZoom,
    interactionLocked,
    interactionMode,
    onCancelAnimation: cancelAnimation,
    onCameraControlsInteractionActiveChange,
    onControlsChange: handleControlsChange,
    requestFrame,
    resetCounter,
    viewportHeight: size.height,
    viewportWidth: size.width,
  });

  useLayoutEffect(() => {
    const commandChanged =
      cameraCommandVersion !== lastCameraCommandVersionRef.current;
    const animatedCommandChanged =
      cameraAnimatedCommandVersion !==
      lastCameraAnimatedCommandVersionRef.current;
    const resetChanged = resetCounter !== lastResetCounterRef.current;
    const layoutSpanChanged =
      Math.abs(layout.span - lastLayoutSpanRef.current) > 1e-8;
    const shouldAnimate =
      hasAppliedInitialPoseRef.current &&
      commandChanged &&
      animatedCommandChanged &&
      !resetChanged &&
      !layoutSpanChanged &&
      !reducedMotion;

    lastCameraCommandVersionRef.current = cameraCommandVersion;
    lastCameraAnimatedCommandVersionRef.current = cameraAnimatedCommandVersion;
    lastResetCounterRef.current = resetCounter;
    lastLayoutSpanRef.current = layout.span;
    hasAppliedInitialPoseRef.current = true;

    clearTrackballPending();

    if (shouldAnimate) {
      cameraAnimationRef.current = createCameraPoseAnimation(
        camera,
        cameraPoseRef.current,
        layout.span,
      );
      setCameraAnimationActive(true);
      requestFrame();
      return;
    }

    cameraAnimationRef.current = null;
    setCameraAnimationActive(false, commandChanged && animatedCommandChanged);
    applyCameraPose(camera, cameraPoseRef.current, layout.span);
    syncTargetAndUpdate();
    requestFrame();
  }, [
    camera,
    cameraAnimatedCommandVersion,
    cameraCommandVersion,
    clearTrackballPending,
    layout.span,
    reducedMotion,
    requestFrame,
    resetCounter,
    setCameraAnimationActive,
    syncTargetAndUpdate,
  ]);

  useLayoutEffect(() => {
    const nextViewScale = cameraInteractionStore.getViewScaleSnapshot();
    syncedViewScaleRef.current = nextViewScale;

    if (!(camera instanceof OrthographicCamera)) {
      return;
    }

    syncOrthographicFrustumToZoom(
      camera,
      size.width,
      size.height,
      fitZoom * nextViewScale,
      effectiveSafeArea,
    );
    requestFrame();
  }, [
    camera,
    cameraInteractionStore,
    effectiveSafeArea,
    fitZoom,
    requestFrame,
    size.height,
    size.width,
  ]);

  useEffect(() => {
    if (!(camera instanceof OrthographicCamera)) {
      return;
    }

    return cameraInteractionStore.subscribeViewScaleCommand(() => {
      const { viewScale: commandViewScale } =
        cameraInteractionStore.getViewScaleCommandSnapshot();
      const nextViewScale = clampViewScale(commandViewScale);
      syncedViewScaleRef.current = nextViewScale;
      syncOrthographicFrustumToZoom(
        camera,
        size.width,
        size.height,
        fitZoom * nextViewScale,
        effectiveSafeArea,
      );
      requestFrame();
    });
  }, [
    camera,
    cameraInteractionStore,
    effectiveSafeArea,
    fitZoom,
    requestFrame,
    size.height,
    size.width,
  ]);

  useEffect(() => {
    return cameraInteractionStore.subscribeCameraStateCommand(() => {
      const { cameraState } =
        cameraInteractionStore.getCameraStateCommandSnapshot();
      if (!cameraState) {
        return;
      }

      cameraAnimationRef.current = null;
      setCameraAnimationActive(false);
      applyCameraPose(
        camera,
        computeCrystalCameraPose(cellVectors, cameraState, layout.span),
        layout.span,
      );
      syncTargetAndUpdate();
      requestFrame();
    });
  }, [
    camera,
    cameraInteractionStore,
    cellVectors,
    layout.span,
    requestFrame,
    setCameraAnimationActive,
    syncTargetAndUpdate,
  ]);

  useEffect(() => {
    return () => setCameraAnimationActive(false);
  }, [setCameraAnimationActive]);

  useFrame(() => {
    const previousFrameQuaternion = lastFrameCameraQuaternionRef.current.copy(
      camera.quaternion,
    );
    const previousFrameZoom = getCameraZoomSnapshot();
    const animation = cameraAnimationRef.current;
    let controlsUpdated = false;
    if (animation) {
      const isComplete = applyCameraPoseAnimationFrame(
        camera,
        animation,
        performance.now(),
      );
      if (isComplete) {
        cameraAnimationRef.current = null;
        setCameraAnimationActive(false);
      }
      syncTargetAndUpdate();
      controlsUpdated = true;
    } else {
      controlsUpdated = updateControlsForFrame();
    }

    if (camera instanceof OrthographicCamera) {
      const nextViewScale = syncOrthographicFrustumToCameraZoom(
        camera,
        fitZoom,
        size.width,
        size.height,
        effectiveSafeArea,
      );
      publishCameraViewScaleSnapshot(nextViewScale);
    }

    settleCameraControlsInteraction();

    const cameraMoved =
      previousFrameQuaternion.angleTo(camera.quaternion) >
        CAMERA_CONTROLS_IDLE_EPSILON_RADIANS ||
      Math.abs(getCameraZoomSnapshot() - previousFrameZoom) >
        CAMERA_CONTROLS_IDLE_ZOOM_EPSILON;
    const pendingInertia = hasPendingTrackballInertia(
      controlsUpdated,
      cameraMoved,
    );
    if (cameraMoved || cameraAnimationRef.current || pendingInertia) {
      requestFrame();
    }
  });

  return null;
}

function syncOrthographicFrustumToCameraZoom(
  camera: OrthographicCamera,
  fitZoom: number,
  width: number,
  height: number,
  safeArea: PreviewSafeArea,
): number {
  const nextViewScale = clampViewScale(camera.zoom / fitZoom);
  const nextZoom = fitZoom * nextViewScale;

  syncOrthographicFrustumToZoom(camera, width, height, nextZoom, safeArea);

  return nextViewScale;
}

function syncOrthographicFrustumToZoom(
  camera: OrthographicCamera,
  width: number,
  height: number,
  zoom: number,
  safeArea: PreviewSafeArea,
) {
  const frustum = computeOrthographicFrustum(width, height, zoom, safeArea);

  if (
    Math.abs(camera.zoom - zoom) > FRUSTUM_SYNC_EPSILON ||
    Math.abs(camera.left - frustum.left) > FRUSTUM_SYNC_EPSILON ||
    Math.abs(camera.right - frustum.right) > FRUSTUM_SYNC_EPSILON ||
    Math.abs(camera.top - frustum.top) > FRUSTUM_SYNC_EPSILON ||
    Math.abs(camera.bottom - frustum.bottom) > FRUSTUM_SYNC_EPSILON
  ) {
    applyOrthographicFrustum(camera, width, height, zoom, safeArea);
  }
}
