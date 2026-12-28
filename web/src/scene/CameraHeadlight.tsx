import { useFrame, useThree } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import { type Camera, DirectionalLight, Object3D, Vector3 } from "three";

import { PREVIEW_HEADLIGHT_INTENSITY } from "./renderAppearance";
import type { VectorTuple } from "./viewMath";

const DEFAULT_HEADLIGHT_TARGET: VectorTuple = [0, 0, 0];
const DEFAULT_CAMERA_RELATIVE_LIGHT_OFFSET = [0.32, 0.22, 0] as const;
const MIN_LIGHT_DISTANCE = 4;

export function syncCameraHeadlight(
  light: DirectionalLight,
  targetObject: Object3D,
  camera: Pick<Camera, "position" | "quaternion">,
  cameraRelativeLightOffset: Vector3,
  target: Vector3,
  scratchOffset = new Vector3(),
) {
  const lightDistance = Math.max(
    camera.position.distanceTo(target),
    MIN_LIGHT_DISTANCE,
  );
  scratchOffset
    .copy(cameraRelativeLightOffset)
    .multiplyScalar(lightDistance)
    .applyQuaternion(camera.quaternion);

  light.position.copy(camera.position).add(scratchOffset);
  targetObject.position.copy(target);
  light.updateMatrixWorld();
  targetObject.updateMatrixWorld();
}

export function CameraHeadlight({
  color,
  intensity = PREVIEW_HEADLIGHT_INTENSITY,
  intensityScale = 1,
  offset = DEFAULT_CAMERA_RELATIVE_LIGHT_OFFSET,
  target = DEFAULT_HEADLIGHT_TARGET,
}: {
  color?: string | number;
  intensity?: number;
  intensityScale?: number;
  offset?: readonly [number, number, number];
  target?: VectorTuple;
}) {
  const { camera } = useThree();
  const lightRef = useRef<DirectionalLight | null>(null);
  const lightOffsetRef = useRef(new Vector3());
  const cameraRelativeLightOffset = useMemo(
    () => new Vector3(...offset),
    [offset],
  );
  const targetVector = useMemo(
    () => new Vector3(target[0], target[1], target[2]),
    [target[0], target[1], target[2]],
  );
  const targetObject = useMemo(() => {
    const object = new Object3D();
    object.position.copy(targetVector);
    return object;
  }, [targetVector]);

  useLayoutEffect(() => {
    const light = lightRef.current;
    if (!light) {
      return;
    }

    syncCameraHeadlight(
      light,
      targetObject,
      camera,
      cameraRelativeLightOffset,
      targetVector,
      lightOffsetRef.current,
    );
  }, [camera, cameraRelativeLightOffset, targetObject, targetVector]);

  useFrame(() => {
    const light = lightRef.current;
    if (!light) {
      return;
    }

    syncCameraHeadlight(
      light,
      targetObject,
      camera,
      cameraRelativeLightOffset,
      targetVector,
      lightOffsetRef.current,
    );
  });

  return (
    <>
      <primitive object={targetObject} />
      <directionalLight
        ref={lightRef}
        color={color}
        intensity={intensity * intensityScale}
        target={targetObject}
      />
    </>
  );
}
