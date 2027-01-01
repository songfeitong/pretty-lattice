import {
  BatchedMesh, BufferGeometry, Color, ConeGeometry, CylinderGeometry,
  Float32BufferAttribute, Matrix4, Quaternion, SphereGeometry, Vector3,
} from "three";

import { setBatchedInstanceRgba } from "../scene/batchedInstanceRgba";
import type { StructureMaterialTarget } from "../scene/materialPresetResolver";
import { EXPORT_SCENE_MESH_DETAIL_PRESETS } from "../scene/StructureSceneObjects";
import { localPoint, type PreparedRenderDocument } from "./projection";
import {
  isVisible, type DocumentMesh, type MaterialPreset, type RenderDocument, type Shading, type Vec3,
} from "./schema";

export function effectiveMaterial(
  item: { shading?: Shading; material?: MaterialPreset },
  sceneMaterial: MaterialPreset,
): MaterialPreset {
  return item.shading === "unlit" ? "2d" : (item.material ?? sceneMaterial);
}

export interface SolidBatch {
  material: MaterialPreset;
  target: StructureMaterialTarget;
  mesh: BatchedMesh;
  side?: DocumentMesh["side"];
  flatShading?: boolean;
}

// Three r171 indexes the wall, top and bottom separately. Keep only the
// exterior cap so a translucent split bond has no disc at its midpoint.
function halfCylinder(segments: number, cap: "top" | "bottom") {
  const geometry = new CylinderGeometry(1, 1, 1, segments);
  const indices = geometry.getIndex()!.array;
  const kept: number[] = [];
  for (const group of geometry.groups) {
    if (group.materialIndex === 0 || group.materialIndex === (cap === "top" ? 1 : 2)) {
      kept.push(...indices.slice(group.start, group.start + group.count));
    }
  }
  geometry.clearGroups();
  geometry.setIndex(kept);
  return geometry;
}

function allocateBatch(count: number, geometries: BufferGeometry[]) {
  const mesh = new BatchedMesh(
    count,
    geometries.reduce((n, g) => n + g.getAttribute("position").count, 0),
    geometries.reduce((n, g) => n + g.getIndex()!.count, 0),
  );
  for (const geometry of geometries) {
    mesh.addGeometry(geometry);
    geometry.dispose();
  }
  return mesh;
}

export function meshPositions(mesh: DocumentMesh, origin: Vec3): number[] {
  return mesh.vertices.flatMap(point => localPoint(point, origin));
}

function surfaceBatch(items: DocumentMesh[], origin: Vec3) {
  const mesh = new BatchedMesh(
    items.length,
    items.reduce((n, item) => n + item.vertices.length, 0),
    items.reduce((n, item) => n + 3 * item.triangles.length, 0),
  );
  for (const item of items) {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(meshPositions(item, origin), 3));
    geometry.setIndex(item.triangles.flat());
    if (item.normals) {
      const normals = new Float32BufferAttribute(3 * item.normals.length, 3);
      item.normals.forEach(([x, y, z], i) => {
        const scale = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
        const length = Math.hypot(x / scale, y / scale, z / scale);
        normals.setXYZ(i, x / scale / length, y / scale / length, z / scale / length);
      });
      geometry.setAttribute("normal", normals);
    } else if (!item.flatShading) {
      geometry.computeVertexNormals();
    }
    const id = mesh.addInstance(mesh.addGeometry(geometry));
    geometry.dispose();
    setBatchedInstanceRgba(mesh, id, new Color(item.color), item.opacity);
  }
  return mesh;
}

export interface Tube {
  material: MaterialPreset;
  kind: "cylinder" | "arrow";
  shape: 0 | 1 | 2 | 3;
  start: Vec3;
  end: Vec3;
  radius: number;
  color: string;
  opacity: number;
}

export function* tubeParts({ document: doc, origin }: PreparedRenderDocument): Generator<Tube> {
  const mid = new Vector3();
  for (const c of doc.cylinders) {
    if (!isVisible(c)) continue;
    const start = localPoint(c.start, origin);
    const end = localPoint(c.end, origin);
    const { radius, opacity } = c;
    const material = effectiveMaterial(c, doc.material);
    if (c.startColor === c.endColor) {
      yield { kind: "cylinder", shape: 0, start, end, radius, color: c.startColor, opacity, material };
    } else {
      const middle = mid.set(...start).lerp(new Vector3(...end), 0.5).toArray();
      yield { kind: "cylinder", shape: 1, start, end: middle, radius, color: c.startColor, opacity, material };
      yield { kind: "cylinder", shape: 2, start: middle, end, radius, color: c.endColor, opacity, material };
    }
  }
  for (const arrow of doc.arrows) {
    if (!isVisible(arrow)) continue;
    const start = localPoint(arrow.start, origin);
    const end = localPoint(arrow.end, origin);
    const { color, opacity } = arrow;
    const material = effectiveMaterial(arrow, doc.material);
    const tip = new Vector3(...end);
    const base = mid.set(...start).sub(tip).setLength(arrow.headLength).add(tip).toArray();
    yield { kind: "arrow", shape: 0, start, end: base, radius: arrow.shaftRadius, color, opacity, material };
    yield { kind: "arrow", shape: 3, start: base, end, radius: arrow.headRadius, color, opacity, material };
  }
}

export type SolidGroup =
  | { kind: "sphere"; items: RenderDocument["spheres"] }
  | { kind: "cylinder" | "arrow"; items: Tube[] }
  | { kind: "mesh"; items: DocumentMesh[] };

export function buildSolidBatch(
  group: SolidGroup, material: MaterialPreset, { document: doc, origin }: PreparedRenderDocument, transparent: boolean,
): SolidBatch {
  const detail = EXPORT_SCENE_MESH_DETAIL_PRESETS[doc.export.meshQuality];
  const segments = detail.bondRadialSegments;
  const matrix = new Matrix4();
  const color = new Color();

  function batch(mesh: BatchedMesh, target: StructureMaterialTarget) {
    // Peeling selects the nearest fragment independently of instance order.
    mesh.sortObjects = !transparent;
    return { mesh, target, material };
  }
  if (group.kind === "mesh") {
    const { side = "double", flatShading = false } = group.items[0]!;
    return {
      ...batch(surfaceBatch(group.items, origin), "polyhedron"),
      side, flatShading,
    };
  }
  if (group.kind === "sphere") {
    const mesh = allocateBatch(group.items.length, [
      new SphereGeometry(1, detail.sphereWidthSegments, detail.sphereHeightSegments),
    ]);
    for (const sphere of group.items) {
      const id = mesh.addInstance(0);
      const { radius } = sphere;
      matrix.makeScale(radius, radius, radius).setPosition(...localPoint(sphere.center, origin));
      mesh.setMatrixAt(id, matrix);
      setBatchedInstanceRgba(mesh, id, color.set(sphere.color), sphere.opacity);
    }
    return batch(mesh, "atom");
  }

  const mesh = allocateBatch(group.items.length, [
    new CylinderGeometry(1, 1, 1, segments),
    halfCylinder(segments, "bottom"),
    halfCylinder(segments, "top"),
    new ConeGeometry(1, 1, segments),
  ]);
  const axis = new Vector3(0, 1, 0);
  const rotation = new Quaternion();
  const scale = new Vector3();
  const center = new Vector3();
  const delta = new Vector3();
  for (const { shape, start, end, radius, color: hex, opacity } of group.items) {
    const id = mesh.addInstance(shape);
    center.set(...start);
    delta.set(...end).sub(center);
    center.addScaledVector(delta, 0.5);
    scale.set(radius, delta.length(), radius);
    rotation.setFromUnitVectors(axis, delta.normalize());
    mesh.setMatrixAt(id, matrix.compose(center, rotation, scale));
    setBatchedInstanceRgba(mesh, id, color.set(hex), opacity);
  }
  return batch(mesh, "bond");
}
