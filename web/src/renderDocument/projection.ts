import { OrthographicCamera, Vector3 } from "three";

import { cameraBasis } from "./basis";
import type { ResolvedDocumentBuffers } from "./documentBuffers";
import { isVisible, type RenderDocument, type SlicePlane, type Vec3 } from "./schema";

export interface ProjectionMetadata {
  widthPx: number;
  heightPx: number;
  pixelsPerAngstrom: number;
  right: Vec3;
  up: Vec3;
  outward: Vec3;
  target: Vec3;
  centerOffsetAngstrom: [number, number];
  pixelConvention: "canvas-edge";
}

export interface PreparedRenderDocument {
  document: RenderDocument;
  buffers: ResolvedDocumentBuffers;
  projection: ProjectionMetadata;
  origin: Vec3;
  depthSpan: number;
  cameraDistance: number;
}

export function localPoint(point: Vec3, origin: Vec3): Vec3 {
  return [point[0] - origin[0], point[1] - origin[1], point[2] - origin[2]];
}

export function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function projectPoint(projection: ProjectionMetadata, point: Vec3): [number, number] {
  const { widthPx, heightPx, pixelsPerAngstrom: s, right, up, target, centerOffsetAngstrom: [cx, cy] } = projection;
  const relative = localPoint(point, target);
  return [
    widthPx / 2 + s * (dot(relative, right) - cx),
    heightPx / 2 - s * (dot(relative, up) - cy),
  ];
}

export function sliceCorners({ origin, u, v }: SlicePlane, reference: Vec3): Vec3[] {
  const [x, y, z] = localPoint(origin, reference);
  return [
    [x, y, z],
    [x + u[0], y + u[1], z + u[2]],
    [x + u[0] + v[0], y + u[1] + v[1], z + u[2] + v[2]],
    [x + v[0], y + v[1], z + v[2]],
  ];
}

export function prepareRenderDocument(
  document: RenderDocument,
  buffers: ResolvedDocumentBuffers = { meshBuffers: [], slices: [] },
): PreparedRenderDocument {
  if (buffers.meshBuffers.length !== (document.meshBuffers?.length ?? 0) ||
      buffers.slices.length !== (document.slices?.length ?? 0)) {
    throw new Error("Missing or mismatched resolved document buffers.");
  }
  const { camera, frame } = document;
  const { widthPx, heightPx } = frame;
  const { target } = camera;
  const { n, r, u } = cameraBasis(camera.outward, camera.up);
  const outward = n.toArray();
  const right = r.toArray();
  const up = u.toArray();

  let left = Infinity, bottom = Infinity, back = Infinity;
  let rightmost = -Infinity, top = -Infinity, front = -Infinity;
  function includeDepth(d: number, radius: number) {
    back = Math.min(back, d - radius);
    front = Math.max(front, d + radius);
  }
  function include(point: Vec3, radius = 0, depthRadius = radius) {
    return includeRelative(...localPoint(point, target), radius, depthRadius);
  }
  function includeRelative(x: number, y: number, z: number, radius = 0, depthRadius = radius) {
    const a = x * right[0] + y * right[1] + z * right[2];
    const b = x * up[0] + y * up[1] + z * up[2];
    const d = x * outward[0] + y * outward[1] + z * outward[2];
    left = Math.min(left, a - radius);
    rightmost = Math.max(rightmost, a + radius);
    bottom = Math.min(bottom, b - radius);
    top = Math.max(top, b + radius);
    includeDepth(d, depthRadius);
    return d;
  }

  for (const sphere of document.spheres) {
    if (isVisible(sphere)) include(sphere.center, sphere.radius);
  }
  // Framing uses the full radius at both ends. Fog sees only the
  // component of the cross-section parallel to the viewing direction.
  const axis = new Vector3();
  const perpendicular = new Vector3();
  function radialDepth(start: Vec3, end: Vec3) {
    axis.set(...localPoint(end, start)).normalize();
    return perpendicular.crossVectors(axis, n).length();
  }
  for (const cylinder of document.cylinders) {
    if (!isVisible(cylinder)) continue;
    const extent = cylinder.radius * radialDepth(cylinder.start, cylinder.end);
    include(cylinder.start, cylinder.radius, extent);
    include(cylinder.end, cylinder.radius, extent);
  }
  for (const arrow of document.arrows) {
    if (!isVisible(arrow)) continue;
    const radius = Math.max(arrow.shaftRadius, arrow.headRadius);
    const radial = radialDepth(arrow.start, arrow.end);
    include(arrow.start, radius, arrow.shaftRadius * radial);
    const tip = include(arrow.end, radius, 0);
    includeDepth(tip - arrow.headLength * axis.dot(n), radius * radial);
  }
  let maxLineWidthPx = 0;
  for (const mesh of document.meshes) {
    const { vertices, triangles, edges } = mesh;
    if (!triangles.length) continue;
    if (edges && isVisible(edges)) maxLineWidthPx = Math.max(maxLineWidthPx, edges.widthPx);
    else if (!isVisible(mesh)) continue;
    for (const triangle of triangles) {
      for (const index of triangle) include(vertices[index]!);
    }
  }
  document.meshBuffers?.forEach((item, i) => {
    if (!isVisible(item)) return;
    const [dx, dy, dz] = localPoint(item.meshOrigin, target);
    const { positions, indices } = buffers.meshBuffers[i]!;
    const seen = new Uint8Array(item.vertexCount);
    for (let j = 0; j < indices.length; j++) {
      const index = indices[j]!;
      if (seen[index]) continue;
      seen[index] = 1;
      const base = 3 * index;
      includeRelative(dx + positions[base]!, dy + positions[base + 1]!, dz + positions[base + 2]!);
    }
  });
  for (const slice of document.slices ?? []) {
    if (isVisible(slice)) for (const corner of sliceCorners(slice, target)) includeRelative(...corner);
  }
  for (const line of document.lines) {
    if (!isVisible(line)) continue;
    maxLineWidthPx = Math.max(maxLineWidthPx, line.widthPx);
    include(line.start);
    include(line.end);
  }

  let cx = 0, cy = 0, pixelsPerAngstrom: number;
  if (frame.mode === "fit") {
    if (back === Infinity) throw new Error("Cannot fit a document with no visible geometry.");
    const padding = frame.paddingPx + Math.ceil(maxLineWidthPx / 2);
    if (2 * padding >= Math.min(widthPx, heightPx)) {
      throw new Error("Cannot fit document: padding and stroke width leave no drawable area.");
    }
    const dx = rightmost - left;
    const dy = top - bottom;
    if (!dx && !dy) throw new Error("Cannot fit geometry with zero projected span on both axes.");
    cx = (left + rightmost) / 2;
    cy = (bottom + top) / 2;
    pixelsPerAngstrom = Math.min(
      dx ? (widthPx - 2 * padding) / dx : Infinity,
      dy ? (heightPx - 2 * padding) / dy : Infinity,
    );
  } else {
    pixelsPerAngstrom = frame.pixelsPerAngstrom;
  }

  const depthMid = back === Infinity ? 0 : (front + back) / 2;
  const depthSpan = back === Infinity ? 0 : front - back;
  const origin = new Vector3(...target)
    .addScaledVector(r, cx)
    .addScaledVector(u, cy)
    .addScaledVector(n, depthMid)
    .toArray();
  if (!origin.every(Number.isFinite) || !Number.isFinite(depthSpan) ||
      !Number.isFinite(pixelsPerAngstrom) || pixelsPerAngstrom <= 0) {
    throw new Error("Document exceeds the numeric range of the projection.");
  }
  return {
    document,
    buffers,
    origin,
    depthSpan,
    cameraDistance: Math.max(4, depthSpan),
    projection: {
      widthPx, heightPx, pixelsPerAngstrom, right, up, outward, target,
      centerOffsetAngstrom: [cx, cy],
      pixelConvention: "canvas-edge",
    },
  };
}

export function configureDocumentCamera(camera: OrthographicCamera, prepared: PreparedRenderDocument) {
  const { projection, cameraDistance } = prepared;
  const { widthPx, heightPx, pixelsPerAngstrom: s, up, outward } = projection;
  camera.position.set(...outward).multiplyScalar(cameraDistance);
  camera.up.set(...up);
  camera.lookAt(0, 0, 0);
  camera.left = -widthPx / (2 * s);
  camera.right = -camera.left;
  camera.top = heightPx / (2 * s);
  camera.bottom = -camera.top;
  camera.zoom = 1;
  camera.near = cameraDistance * 0.1;
  camera.far = cameraDistance * 2;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
}
