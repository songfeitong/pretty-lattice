import { OrthographicCamera, Quaternion, Vector3 } from "three";

import type { StandardCameraPose, VectorTuple } from "./viewMath";

export interface CameraPoseSnapshot {
  projection: "orthographic";
  quaternion: [number, number, number, number];
  target: VectorTuple;
}

export interface CameraPoseTarget {
  lookAt: (x: number, y: number, z: number) => void;
  position: Vector3;
  quaternion: Quaternion;
  up: Vector3;
}

const CAMERA_FORWARD = new Vector3(0, 0, -1);
const CAMERA_OUTWARD = new Vector3(0, 0, 1);
const CAMERA_UP = new Vector3(0, 1, 0);

export function createCameraPoseSnapshot(
  orientation: Quaternion,
  target: VectorTuple = [0, 0, 0],
): CameraPoseSnapshot {
  return {
    projection: "orthographic",
    quaternion: [orientation.x, orientation.y, orientation.z, orientation.w],
    target,
  };
}

export function cameraOutwardFromSnapshot(pose: CameraPoseSnapshot): VectorTuple {
  const outward = CAMERA_OUTWARD.clone()
    .applyQuaternion(quaternionFromSnapshot(pose))
    .normalize();
  return [outward.x, outward.y, outward.z];
}

export function applyCameraPose(
  camera: CameraPoseTarget,
  pose: StandardCameraPose,
  span: number,
) {
  const cameraDistance = Math.max(4, pose.distance);
  camera.position.set(...pose.cameraPosition);
  camera.up.set(...pose.cameraUp);
  camera.lookAt(...pose.target);

  if (camera instanceof OrthographicCamera) {
    camera.near = 0.01;
    camera.far = Math.max(1000, cameraDistance + span * 8);
    camera.updateProjectionMatrix();
  }

  camera.position.set(...pose.cameraPosition);
}

export function applyCameraPoseSnapshot(
  camera: CameraPoseTarget,
  pose: CameraPoseSnapshot,
  distance: number,
  span: number,
) {
  const quaternion = quaternionFromSnapshot(pose);
  const target = new Vector3(...pose.target);
  const forward = CAMERA_FORWARD.clone().applyQuaternion(quaternion).normalize();
  const up = CAMERA_UP.clone().applyQuaternion(quaternion).normalize();
  const cameraDistance = Math.max(4, distance);
  const cameraPosition = target.clone().sub(forward.clone().multiplyScalar(cameraDistance));

  applyCameraPose(
    camera,
    {
      cameraPosition: [cameraPosition.x, cameraPosition.y, cameraPosition.z],
      cameraUp: [up.x, up.y, up.z],
      distance: cameraDistance,
      outward: [-forward.x, -forward.y, -forward.z],
      target: pose.target,
    },
    span,
  );
  camera.quaternion.copy(quaternion);
}

function quaternionFromSnapshot(pose: CameraPoseSnapshot): Quaternion {
  return new Quaternion(...pose.quaternion).normalize();
}
