import { Quaternion, Vector3 } from "three";

import { applyCameraPose, type CameraPoseTarget } from "./cameraPose";
import type { CrystalCameraPose } from "./crystalCamera";

export const CAMERA_COMMAND_ANIMATION_DURATION_MS = 260;

const CAMERA_TARGET = new Vector3(0, 0, 0);
const CAMERA_LOCAL_FORWARD = new Vector3(0, 0, 1);
const CAMERA_LOCAL_UP = new Vector3(0, 1, 0);

export interface CameraPoseAnimation {
  durationMs: number;
  startDistance: number;
  startQuaternion: Quaternion;
  startTimeMs: number;
  targetDistance: number;
  targetPose: CrystalCameraPose;
  targetQuaternion: Quaternion;
  targetSpan: number;
}

export function createCameraPoseAnimation(
  camera: { position: Vector3; quaternion: Quaternion },
  targetPose: CrystalCameraPose,
  targetSpan: number,
  nowMs = performance.now(),
): CameraPoseAnimation {
  return {
    durationMs: CAMERA_COMMAND_ANIMATION_DURATION_MS,
    startDistance: Math.max(camera.position.distanceTo(CAMERA_TARGET), 1e-6),
    startQuaternion: camera.quaternion.clone().normalize(),
    startTimeMs: nowMs,
    targetDistance: Math.max(targetPose.distance, 1e-6),
    targetPose,
    targetQuaternion: targetPose.quaternion.clone().normalize(),
    targetSpan,
  };
}

export function applyCameraPoseAnimationFrame(
  camera: CameraPoseTarget,
  animation: CameraPoseAnimation,
  nowMs: number,
): boolean {
  const progress = Math.max(
    0,
    Math.min(1, (nowMs - animation.startTimeMs) / animation.durationMs),
  );

  if (progress >= 1) {
    applyCameraPose(camera, animation.targetPose, animation.targetSpan);
    return true;
  }

  const easedProgress = easeOutCubic(progress);
  const quaternion = animation.startQuaternion
    .clone()
    .slerp(animation.targetQuaternion, easedProgress);
  const outward = CAMERA_LOCAL_FORWARD.clone()
    .applyQuaternion(quaternion)
    .normalize();
  const up = CAMERA_LOCAL_UP.clone().applyQuaternion(quaternion).normalize();
  const distance =
    animation.startDistance +
    (animation.targetDistance - animation.startDistance) * easedProgress;

  camera.position.copy(outward.multiplyScalar(distance));
  camera.up.copy(up);
  camera.lookAt(CAMERA_TARGET.x, CAMERA_TARGET.y, CAMERA_TARGET.z);
  return false;
}

export function easeOutCubic(progress: number): number {
  return 1 - (1 - progress) ** 3;
}
