import { useCallback, useEffect, useRef } from "react";
import { Camera, MOUSE, OrthographicCamera, Quaternion, TOUCH, Vector3 } from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TrackballControls } from "three/examples/jsm/controls/TrackballControls.js";

import type { PreviewSafeArea } from "../model/layout";
import {
  BASE_ORBIT_DRAG_SENSITIVITY,
  BASE_TRACKBALL_DRAG_SENSITIVITY,
  MAX_VIEW_SCALE,
  MIN_VIEW_SCALE,
  type InteractionMode,
} from "../model/viewState";

export type CameraControls = OrbitControls | TrackballControls;

interface CameraControlsStateSource {
  keyState?: number;
  state?: number;
}

interface CameraControlsInteractionState {
  active: boolean;
  idleFrames: number;
  lastQuaternion: Quaternion;
  lastZoom: number;
  waitingForIdle: boolean;
}

const CAMERA_TARGET = new Vector3(0, 0, 0);
const CAMERA_CONTROLS_IDLE_EPSILON_RADIANS = 0.0005;
const CAMERA_CONTROLS_IDLE_FRAMES = 1;
const CAMERA_CONTROLS_IDLE_ZOOM_EPSILON = 0.0005;
const CAMERA_CONTROLS_STATE_NONE = -1;
const CAMERA_CONTROLS_STATE_ROTATE = 0;
const CAMERA_CONTROLS_STATE_TOUCH_ROTATE = 3;
const CAMERA_CONTROLS_STATE_ORBIT_TOUCH_DOLLY_ROTATE = 6;
const TRACKBALL_ZOOM_SPEED = 1.2;
const TRACKBALL_DYNAMIC_DAMPING_FACTOR = 0.2;
const TRACKBALL_NO_INERTIA_ROTATE_RESPONSE_MULTIPLIER = 1.6;
const TRACKBALL_NO_INERTIA_ZOOM_RESPONSE_MULTIPLIER = 4;

export function useCameraControls({
  camera,
  domElement,
  dragSensitivity,
  effectiveMouseInertia,
  effectiveSafeArea,
  fitZoom,
  interactionLocked,
  interactionMode,
  onCancelAnimation,
  onCameraControlsInteractionActiveChange,
  onControlsChange,
  requestFrame,
  resetCounter = 0,
  viewportHeight,
  viewportWidth,
}: {
  camera: Camera;
  domElement: HTMLElement;
  dragSensitivity: number;
  effectiveMouseInertia: boolean;
  effectiveSafeArea: PreviewSafeArea;
  fitZoom: number;
  interactionLocked: boolean;
  interactionMode: InteractionMode;
  onCancelAnimation: () => void;
  onCameraControlsInteractionActiveChange?: (
    isActive: boolean,
    quaternionSnapshot?: Quaternion,
  ) => void;
  onControlsChange: (camera: OrthographicCamera) => void;
  requestFrame: () => void;
  resetCounter?: number;
  viewportHeight: number;
  viewportWidth: number;
}) {
  const controlsRef = useRef<CameraControls | null>(null);
  const cleanupControlsRef = useRef<(() => void) | null>(null);
  const cameraControlsInteractionRef = useRef<CameraControlsInteractionState>({
    active: false,
    idleFrames: 0,
    lastQuaternion: new Quaternion(),
    lastZoom: camera instanceof OrthographicCamera ? camera.zoom : 0,
    waitingForIdle: false,
  });
  const onCameraControlsInteractionActiveChangeRef = useRef(
    onCameraControlsInteractionActiveChange,
  );
  onCameraControlsInteractionActiveChangeRef.current =
    onCameraControlsInteractionActiveChange;
  const onCancelAnimationRef = useRef(onCancelAnimation);
  onCancelAnimationRef.current = onCancelAnimation;
  const onControlsChangeRef = useRef(onControlsChange);
  onControlsChangeRef.current = onControlsChange;

  const dragSensitivityRef = useRef(dragSensitivity);
  const effectiveMouseInertiaRef = useRef(effectiveMouseInertia);
  const fitZoomRef = useRef(fitZoom);
  const interactionLockedRef = useRef(interactionLocked);
  dragSensitivityRef.current = dragSensitivity;
  effectiveMouseInertiaRef.current = effectiveMouseInertia;
  fitZoomRef.current = fitZoom;
  interactionLockedRef.current = interactionLocked;
  void effectiveSafeArea;

  const trackballDirectFlushPendingRef = useRef(false);
  const trackballInertiaPendingRef = useRef(false);
  // Three.js r171 TrackballControls retains _lastAngle/_lastAxis while
  // staticMoving is true, so recreate TrackballControls when inertia toggles.
  const trackballInertiaKey =
    interactionMode === "trackball" ? effectiveMouseInertia : false;

  const getCameraZoomSnapshot = useCallback(
    () => (camera instanceof OrthographicCamera ? camera.zoom : 0),
    [camera],
  );

  const startCameraControlsInteraction = useCallback(() => {
    const interaction = cameraControlsInteractionRef.current;
    interaction.idleFrames = 0;
    interaction.lastQuaternion.copy(camera.quaternion);
    interaction.lastZoom = getCameraZoomSnapshot();
    interaction.waitingForIdle = false;

    if (interaction.active) {
      requestFrame();
      return;
    }

    interaction.active = true;
    onCameraControlsInteractionActiveChangeRef.current?.(true);
    requestFrame();
  }, [camera, getCameraZoomSnapshot, requestFrame]);

  const finishCameraControlsInteraction = useCallback(() => {
    const interaction = cameraControlsInteractionRef.current;
    if (!interaction.active) {
      return;
    }

    interaction.active = false;
    interaction.idleFrames = 0;
    interaction.lastQuaternion.copy(camera.quaternion);
    interaction.lastZoom = getCameraZoomSnapshot();
    interaction.waitingForIdle = false;
    onCameraControlsInteractionActiveChangeRef.current?.(
      false,
      camera.quaternion.clone(),
    );
  }, [camera, getCameraZoomSnapshot]);

  const requestCameraControlsInteractionFinish = useCallback(() => {
    const interaction = cameraControlsInteractionRef.current;
    if (!interaction.active) {
      return;
    }

    interaction.idleFrames = 0;
    interaction.lastQuaternion.copy(camera.quaternion);
    interaction.lastZoom = getCameraZoomSnapshot();
    interaction.waitingForIdle = true;
    requestFrame();
  }, [camera, getCameraZoomSnapshot, requestFrame]);

  const settleCameraControlsInteraction = useCallback(() => {
    const interaction = cameraControlsInteractionRef.current;
    if (!interaction.active || !interaction.waitingForIdle) {
      return;
    }

    const nextZoom = getCameraZoomSnapshot();
    const orientationDelta = interaction.lastQuaternion.angleTo(camera.quaternion);
    const zoomDelta = Math.abs(nextZoom - interaction.lastZoom);
    interaction.lastQuaternion.copy(camera.quaternion);
    interaction.lastZoom = nextZoom;

    if (
      orientationDelta > CAMERA_CONTROLS_IDLE_EPSILON_RADIANS ||
      zoomDelta > CAMERA_CONTROLS_IDLE_ZOOM_EPSILON
    ) {
      interaction.idleFrames = 0;
      return;
    }

    interaction.idleFrames += 1;
    if (interaction.idleFrames >= CAMERA_CONTROLS_IDLE_FRAMES) {
      finishCameraControlsInteraction();
    }
  }, [camera, finishCameraControlsInteraction, getCameraZoomSnapshot]);

  const clearTrackballPending = useCallback(() => {
    trackballDirectFlushPendingRef.current = false;
    trackballInertiaPendingRef.current = false;
  }, []);

  const syncTargetAndUpdate = useCallback(() => {
    const controls = controlsRef.current;
    if (!controls) {
      return;
    }
    controls.target.copy(CAMERA_TARGET);
    clearTrackballPending();
    controls.update();
  }, [clearTrackballPending]);

  const disposeControlsInstance = useCallback((notifyInteractionEnd = true) => {
    if (!notifyInteractionEnd) {
      const interaction = cameraControlsInteractionRef.current;
      interaction.active = false;
      interaction.idleFrames = 0;
      interaction.waitingForIdle = false;
    }

    const cleanup = cleanupControlsRef.current;
    cleanupControlsRef.current = null;
    cleanup?.();
  }, []);

  const createControlsInstance = useCallback(() => {
    disposeControlsInstance(true);

    const controls =
      interactionMode === "trackball"
        ? new TrackballControls(camera, domElement)
        : new OrbitControls(camera, domElement);

    function handleControlsStart() {
      if (isCameraDirectionControlsInteraction(controls)) {
        startCameraControlsInteraction();
      }
      onCancelAnimationRef.current();
      requestFrame();
    }
    function handleControlsEnd() {
      requestCameraControlsInteractionFinish();
      requestFrame();
    }
    function handleControlsChange() {
      if (camera instanceof OrthographicCamera) {
        onControlsChangeRef.current(camera);
      }
    }

    const activePointerIds = new Set<number>();
    function markTrackballEventFlushed() {
      if (!effectiveMouseInertiaRef.current && controls instanceof TrackballControls) {
        trackballDirectFlushPendingRef.current = true;
      }
    }
    function handlePointerDown(event: PointerEvent) {
      activePointerIds.add(event.pointerId);
      requestFrame();
    }
    function handlePointerMove() {
      if (activePointerIds.size > 0) {
        if (
          !effectiveMouseInertiaRef.current &&
          controls instanceof TrackballControls
        ) {
          flushTrackballControlsAfterPointerMove();
        } else {
          requestFrame();
        }
      }
    }
    function handlePointerEnd(event: PointerEvent) {
      activePointerIds.delete(event.pointerId);
      requestFrame();
    }
    function handleLostPointerCapture() {
      activePointerIds.clear();
      requestFrame();
    }
    function handleWheel() {
      if (!effectiveMouseInertiaRef.current) {
        flushTrackballControlsAfterWheel();
      }
      requestFrame();
    }
    function flushTrackballControlsAfterPointerMove() {
      if (!(controls instanceof TrackballControls)) {
        return;
      }

      queueMicrotask(() => {
        if (controlsRef.current !== controls || activePointerIds.size === 0) {
          return;
        }

        // Trackball adds its active pointermove listener after ours, on
        // pointerdown. Queueing lets Trackball record this event's latest
        // delta before the no-inertia direct flush.
        controls.update();
        markTrackballEventFlushed();
        requestFrame();
      });
    }
    function flushTrackballControlsAfterWheel() {
      if (!(controls instanceof TrackballControls)) {
        return;
      }

      controls.update();
      markTrackballEventFlushed();
    }

    configureCameraControls(
      controls,
      interactionMode,
      interactionLockedRef.current,
      fitZoomRef.current,
      dragSensitivityRef.current,
      effectiveMouseInertiaRef.current,
    );
    clearTrackballPending();
    controls.target.copy(CAMERA_TARGET);
    resizeCameraControls(controls);
    controls.addEventListener("start", handleControlsStart);
    controls.addEventListener("end", handleControlsEnd);
    controls.addEventListener("change", handleControlsChange);
    domElement.addEventListener("lostpointercapture", handleLostPointerCapture);
    domElement.addEventListener("pointercancel", handlePointerEnd);
    domElement.addEventListener("pointerdown", handlePointerDown);
    domElement.addEventListener("pointermove", handlePointerMove);
    domElement.addEventListener("pointerup", handlePointerEnd);
    domElement.addEventListener("wheel", handleWheel);
    controls.update();
    requestFrame();
    controlsRef.current = controls;

    cleanupControlsRef.current = () => {
      controls.removeEventListener("start", handleControlsStart);
      controls.removeEventListener("end", handleControlsEnd);
      controls.removeEventListener("change", handleControlsChange);
      domElement.removeEventListener("lostpointercapture", handleLostPointerCapture);
      domElement.removeEventListener("pointercancel", handlePointerEnd);
      domElement.removeEventListener("pointerdown", handlePointerDown);
      domElement.removeEventListener("pointermove", handlePointerMove);
      domElement.removeEventListener("pointerup", handlePointerEnd);
      domElement.removeEventListener("wheel", handleWheel);
      finishCameraControlsInteraction();
      controls.dispose();
      if (controlsRef.current === controls) {
        controlsRef.current = null;
      }
    };
  }, [
    camera,
    clearTrackballPending,
    disposeControlsInstance,
    domElement,
    finishCameraControlsInteraction,
    interactionMode,
    requestCameraControlsInteractionFinish,
    requestFrame,
    startCameraControlsInteraction,
  ]);

  // Synchronously replace controls before applying reset poses so active
  // Trackball inertia cannot run during layout-effect updates.
  const resetControlsInstance = useCallback(
    (beforeCreate?: () => void) => {
      disposeControlsInstance(false);
      beforeCreate?.();
      createControlsInstance();
    },
    [createControlsInstance, disposeControlsInstance],
  );

  useEffect(() => {
    createControlsInstance();
    return () => {
      disposeControlsInstance(true);
    };
  }, [
    createControlsInstance,
    disposeControlsInstance,
    resetCounter,
    trackballInertiaKey,
  ]);

  useEffect(() => {
    const controls = controlsRef.current;
    if (!controls) {
      return;
    }

    configureCameraControls(
      controls,
      interactionMode,
      interactionLocked,
      fitZoom,
      dragSensitivity,
      effectiveMouseInertia,
    );
    clearTrackballPending();
    controls.target.copy(CAMERA_TARGET);
    controls.update();
    requestFrame();
  }, [
    clearTrackballPending,
    dragSensitivity,
    effectiveMouseInertia,
    fitZoom,
    interactionLocked,
    interactionMode,
    requestFrame,
    resetCounter,
  ]);

  useEffect(() => {
    resizeCameraControls(controlsRef.current);
    requestFrame();
  }, [requestFrame, viewportHeight, viewportWidth]);

  const updateControlsForFrame = useCallback((): boolean => {
    const controls = controlsRef.current;
    if (!controls) {
      return false;
    }

    if (
      controls instanceof TrackballControls &&
      trackballDirectFlushPendingRef.current
    ) {
      trackballDirectFlushPendingRef.current = false;
      return false;
    }

    trackballDirectFlushPendingRef.current = false;
    controls.update();
    return true;
  }, []);

  const hasPendingTrackballInertia = useCallback(
    (controlsUpdated: boolean, cameraMoved: boolean): boolean => {
      const pending =
        effectiveMouseInertiaRef.current &&
        controlsRef.current instanceof TrackballControls &&
        trackballInertiaPendingRef.current;
      if (pending && controlsUpdated && !cameraMoved) {
        trackballInertiaPendingRef.current = false;
      }
      if (cameraMoved) {
        trackballInertiaPendingRef.current = true;
      }
      return pending;
    },
    [],
  );

  return {
    clearTrackballPending,
    controlsRef,
    hasPendingTrackballInertia,
    resetControlsInstance,
    settleCameraControlsInteraction,
    syncTargetAndUpdate,
    updateControlsForFrame,
  };
}

function configureCameraControls(
  controls: CameraControls,
  interactionMode: InteractionMode,
  interactionLocked: boolean,
  fitZoom: number,
  dragSensitivity: number,
  mouseInertia: boolean,
) {
  controls.enabled = !interactionLocked;
  controls.minZoom = fitZoom * MIN_VIEW_SCALE;
  controls.maxZoom = fitZoom * MAX_VIEW_SCALE;

  if (interactionMode === "trackball" && controls instanceof TrackballControls) {
    const rotateResponseMultiplier = mouseInertia
      ? 1
      : TRACKBALL_NO_INERTIA_ROTATE_RESPONSE_MULTIPLIER;
    const zoomResponseMultiplier = mouseInertia
      ? 1
      : TRACKBALL_NO_INERTIA_ZOOM_RESPONSE_MULTIPLIER;
    controls.rotateSpeed =
      BASE_TRACKBALL_DRAG_SENSITIVITY * dragSensitivity * rotateResponseMultiplier;
    controls.zoomSpeed = TRACKBALL_ZOOM_SPEED * zoomResponseMultiplier;
    controls.dynamicDampingFactor = TRACKBALL_DYNAMIC_DAMPING_FACTOR;
    controls.staticMoving = !mouseInertia;
    controls.noPan = true;
    controls.noZoom = interactionLocked;
    controls.noRotate = interactionLocked;
    controls.mouseButtons.LEFT = MOUSE.ROTATE;
    controls.mouseButtons.MIDDLE = MOUSE.DOLLY;
    controls.mouseButtons.RIGHT = null;
    return;
  }

  if (interactionMode === "orbit" && controls instanceof OrbitControls) {
    controls.rotateSpeed = BASE_ORBIT_DRAG_SENSITIVITY * dragSensitivity;
    controls.enableDamping = false;
    controls.enablePan = false;
    controls.enableRotate = !interactionLocked;
    controls.enableZoom = !interactionLocked;
    controls.mouseButtons.LEFT = MOUSE.ROTATE;
    controls.mouseButtons.MIDDLE = MOUSE.DOLLY;
    controls.mouseButtons.RIGHT = null;
    controls.touches.ONE = TOUCH.ROTATE;
    controls.touches.TWO = TOUCH.DOLLY_ROTATE;
  }
}

function resizeCameraControls(controls: CameraControls | null) {
  if (controls instanceof TrackballControls) {
    controls.handleResize();
  }
}

function isCameraDirectionControlsInteraction(controls: CameraControls): boolean {
  const stateSource = controls as CameraControlsStateSource;
  const state =
    stateSource.keyState !== undefined &&
    stateSource.keyState !== CAMERA_CONTROLS_STATE_NONE
      ? stateSource.keyState
      : stateSource.state;

  return (
    state === CAMERA_CONTROLS_STATE_ROTATE ||
    state === CAMERA_CONTROLS_STATE_TOUCH_ROTATE ||
    state === CAMERA_CONTROLS_STATE_ORBIT_TOUCH_DOLLY_ROTATE
  );
}
