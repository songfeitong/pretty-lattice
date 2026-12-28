import { Box3, Vector3 } from "three";

import type { SceneSpec } from "../api/scene";
import type { PreviewSafeArea } from "../model/layout";
import type { AtomRadiusStyleModel } from "../model/objectStyles";
import {
  computeCrystalCameraPose,
  createDefaultCrystalCameraState,
  type CrystalCameraPose,
  type CrystalCameraState,
} from "./crystalCamera";
import { cellCenter, cellCorners } from "./sceneGeometry";
import {
  type CameraFitBounds,
  computeStandardCameraPose,
  type StandardCameraPose,
  type VectorTuple,
} from "./viewMath";

const NARROW_VIEWPORT_BREAKPOINT = 760;
const NARROW_VIEWPORT_SAFE_AREA: PreviewSafeArea = {
  bottom: 132,
  left: 16,
  right: 88,
  top: 476,
};

export interface SceneStructureLayout {
  cameraFitBounds: CameraFitBounds;
  depthFadingBackOffset: number;
  depthFadingFrontOffset: number;
  groupPosition: VectorTuple;
  span: number;
  standardPose: StandardCameraPose;
}

export interface SceneLayout extends SceneStructureLayout {
  cameraPose: CrystalCameraPose;
}

export function computeSceneLayout(
  scene: SceneSpec,
  _atomRadiusModel: AtomRadiusStyleModel = "uniform",
  cameraState?: CrystalCameraState,
): SceneLayout {
  const structureLayout = computeSceneStructureLayout(scene);
  const cameraPose = computeCrystalCameraPose(
    scene.cell.vectors,
    cameraState ?? createDefaultCrystalCameraState(scene.cell.vectors),
    structureLayout.span,
  );
  const depthFadingRange = computeDepthFadingRange(
    scene,
    structureLayout.groupPosition,
    cameraPose.outward,
    structureLayout.span,
  );

  return {
    ...structureLayout,
    cameraPose,
    depthFadingBackOffset: depthFadingRange.backOffset,
    depthFadingFrontOffset: depthFadingRange.frontOffset,
  };
}

export function computeSceneStructureLayout(
  scene: SceneSpec,
  _atomRadiusModel: AtomRadiusStyleModel = "uniform",
): SceneStructureLayout {
  const points = cellCorners(scene.cell.vectors);
  const box = new Box3().setFromPoints(points);
  const center = cellCenter(scene.cell.vectors);
  const size = box.getSize(new Vector3());
  const span = Math.max(1, size.x, size.y, size.z);
  const standardPose = computeStandardCameraPose(scene.cell.vectors, span);
  const groupPosition: VectorTuple = [-center.x, -center.y, -center.z];
  const defaultCameraPose = computeCrystalCameraPose(
    scene.cell.vectors,
    createDefaultCrystalCameraState(scene.cell.vectors),
    span,
  );

  const depthFadingRange = computeDepthFadingRange(
    scene,
    groupPosition,
    standardPose.outward,
    span,
  );

  return {
    cameraFitBounds: computeProjectedCameraFitBounds(
      scene,
      groupPosition,
      defaultCameraPose,
    ),
    depthFadingBackOffset: depthFadingRange.backOffset,
    depthFadingFrontOffset: depthFadingRange.frontOffset,
    groupPosition,
    span,
    standardPose,
  };
}

export function centeredDepthFadingPoints(
  scene: SceneSpec,
  groupPosition: VectorTuple,
): Float32Array {
  const [offsetX, offsetY, offsetZ] = groupPosition;
  if (scene.atoms.length > 0) {
    const points = new Float32Array(scene.atoms.length * 3);
    for (let index = 0; index < scene.atoms.length; index += 1) {
      const [x, y, z] = scene.atoms[index]!.position;
      const base = index * 3;
      points[base] = x + offsetX;
      points[base + 1] = y + offsetY;
      points[base + 2] = z + offsetZ;
    }
    return points;
  }

  const corners = cellCorners(scene.cell.vectors);
  const points = new Float32Array(corners.length * 3);
  for (let index = 0; index < corners.length; index += 1) {
    const corner = corners[index]!;
    const base = index * 3;
    points[base] = corner.x + offsetX;
    points[base + 1] = corner.y + offsetY;
    points[base + 2] = corner.z + offsetZ;
  }
  return points;
}

export function computeDepthFadingRangeFromPoints(
  centeredPoints: Float32Array,
  outward: VectorTuple | Vector3,
  span: number,
): { backOffset: number; frontOffset: number } {
  const rawX = Array.isArray(outward) ? outward[0] : outward.x;
  const rawY = Array.isArray(outward) ? outward[1] : outward.y;
  const rawZ = Array.isArray(outward) ? outward[2] : outward.z;
  const length = Math.hypot(rawX, rawY, rawZ);
  const ox = length > 1e-12 ? rawX / length : 0;
  const oy = length > 1e-12 ? rawY / length : 0;
  const oz = length > 1e-12 ? rawZ / length : 1;

  let nearestFrontProjection = 0;
  let nearestBackProjection = 0;

  for (let index = 0; index < centeredPoints.length; index += 3) {
    const projected =
      centeredPoints[index]! * ox +
      centeredPoints[index + 1]! * oy +
      centeredPoints[index + 2]! * oz;
    if (projected > nearestFrontProjection) {
      nearestFrontProjection = projected;
    }
    if (projected < nearestBackProjection) {
      nearestBackProjection = projected;
    }
  }

  const minimumOffset = 0.01 * Math.max(1, span);

  return {
    backOffset: Math.max(minimumOffset, -nearestBackProjection),
    frontOffset: -nearestFrontProjection,
  };
}

export function computeDepthFadingRange(
  scene: SceneSpec,
  groupPosition: VectorTuple,
  outward: VectorTuple | Vector3,
  span: number,
): { backOffset: number; frontOffset: number } {
  return computeDepthFadingRangeFromPoints(
    centeredDepthFadingPoints(scene, groupPosition),
    outward,
    span,
  );
}

function computeProjectedCameraFitBounds(
  scene: SceneSpec,
  groupPosition: VectorTuple,
  cameraPose: Pick<CrystalCameraPose, "cameraUp" | "outward">,
): CameraFitBounds {
  const outward = new Vector3(...cameraPose.outward).normalize();
  const cameraUp = new Vector3(...cameraPose.cameraUp).normalize();
  const right = cameraUp.clone().cross(outward).normalize();
  const screenUp = outward.clone().cross(right).normalize();
  const offset = new Vector3(...groupPosition);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  function includePoint(point: Vector3 | VectorTuple) {
    const localPoint = Array.isArray(point)
      ? new Vector3(...point)
      : point.clone();
    localPoint.add(offset);
    const x = localPoint.dot(right);
    const y = localPoint.dot(screenUp);

    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }

  for (const corner of cellCorners(scene.cell.vectors)) {
    includePoint(corner);
  }

  return {
    projectedHeight: Math.max(1, maxY - minY),
    projectedWidth: Math.max(1, maxX - minX),
  };
}

export function previewSafeAreaForViewport(
  safeArea: PreviewSafeArea,
  viewportWidth: number,
): PreviewSafeArea {
  if (viewportWidth > NARROW_VIEWPORT_BREAKPOINT) {
    return safeArea;
  }

  return {
    bottom: Math.max(safeArea.bottom, NARROW_VIEWPORT_SAFE_AREA.bottom),
    left: NARROW_VIEWPORT_SAFE_AREA.left,
    right: NARROW_VIEWPORT_SAFE_AREA.right,
    top: Math.max(safeArea.top, NARROW_VIEWPORT_SAFE_AREA.top),
  };
}
