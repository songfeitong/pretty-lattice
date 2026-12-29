import {
  BatchedMesh, BufferGeometry, Color, ConeGeometry, CylinderGeometry,
  Float32BufferAttribute, Matrix4, Quaternion, SphereGeometry, Vector3,
} from "three";

import { setBatchedInstanceRgba } from "../scene/batchedInstanceRgba";
import type { StructureMaterialTarget } from "../scene/materialPresetResolver";
import { EXPORT_SCENE_MESH_DETAIL_PRESETS } from "../scene/StructureSceneObjects";
import { isVisible, localPoint, type PreparedRenderDocument } from "./projection";
import type { DocumentMesh, Vec3 } from "./schema";

export interface SolidBatch {
  target: StructureMaterialTarget;
  transparent: boolean;
  mesh: BatchedMesh;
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
    geometry.computeVertexNormals();
    const id = mesh.addInstance(mesh.addGeometry(geometry));
    geometry.dispose();
    setBatchedInstanceRgba(mesh, id, new Color(item.color), item.opacity);
  }
  return mesh;
}

export function buildSolidBatches({ document: doc, origin }: PreparedRenderDocument): SolidBatch[] {
  const detail = EXPORT_SCENE_MESH_DETAIL_PRESETS[doc.export.meshQuality];
  const segments = detail.bondRadialSegments;
  const batches: SolidBatch[] = [];
  const matrix = new Matrix4();
  const color = new Color();
  const axis = new Vector3(0, 1, 0);
  const rotation = new Quaternion();
  const scale = new Vector3();
  const center = new Vector3();
  const delta = new Vector3();
  const from = new Vector3();
  const to = new Vector3();
  const mid = new Vector3();

  for (const transparent of [false, true]) {
    const inBatch = (item: { opacity: number }) => isVisible(item) && (item.opacity < 1) === transparent;
    const spheres = doc.spheres.filter(inBatch);
    if (spheres.length) {
      const mesh = allocateBatch(spheres.length, [
        new SphereGeometry(1, detail.sphereWidthSegments, detail.sphereHeightSegments),
      ]);
      for (const sphere of spheres) {
        const id = mesh.addInstance(0);
        const { radius } = sphere;
        matrix.makeScale(radius, radius, radius).setPosition(...localPoint(sphere.center, origin));
        mesh.setMatrixAt(id, matrix);
        setBatchedInstanceRgba(mesh, id, color.set(sphere.color), sphere.opacity);
      }
      batches.push({ mesh, target: "atom", transparent });
    }

    const cylinders = doc.cylinders.filter(inBatch);
    const arrows = doc.arrows.filter(inBatch);
    const count = cylinders.reduce((n, c) => n + (c.startColor === c.endColor ? 1 : 2), 2 * arrows.length);
    if (count) {
      const mesh = allocateBatch(count, [
        new CylinderGeometry(1, 1, 1, segments),
        halfCylinder(segments, "bottom"),
        halfCylinder(segments, "top"),
        new ConeGeometry(1, 1, segments),
      ]);
      function tube(shape: number, a: Vector3, b: Vector3, radius: number, hex: string, opacity: number) {
        const id = mesh.addInstance(shape);
        center.addVectors(a, b).multiplyScalar(0.5);
        delta.subVectors(b, a);
        scale.set(radius, delta.length(), radius);
        rotation.setFromUnitVectors(axis, delta.normalize());
        mesh.setMatrixAt(id, matrix.compose(center, rotation, scale));
        setBatchedInstanceRgba(mesh, id, color.set(hex), opacity);
      }
      for (const c of cylinders) {
        from.set(...localPoint(c.start, origin));
        to.set(...localPoint(c.end, origin));
        if (c.startColor === c.endColor) {
          tube(0, from, to, c.radius, c.startColor, c.opacity);
        } else {
          mid.lerpVectors(from, to, 0.5);
          tube(1, from, mid, c.radius, c.startColor, c.opacity);
          tube(2, mid, to, c.radius, c.endColor, c.opacity);
        }
      }
      for (const arrow of arrows) {
        from.set(...localPoint(arrow.start, origin));
        to.set(...localPoint(arrow.end, origin));
        mid.subVectors(from, to).setLength(arrow.headLength).add(to);
        tube(0, from, mid, arrow.shaftRadius, arrow.color, arrow.opacity);
        tube(3, mid, to, arrow.headRadius, arrow.color, arrow.opacity);
      }
      batches.push({ mesh, target: "bond", transparent });
    }
    const surfaces = doc.meshes.filter(item => inBatch(item) && item.triangles.length);
    if (surfaces.length) {
      batches.push({ mesh: surfaceBatch(surfaces, origin), target: "polyhedron", transparent });
    }
  }
  return batches;
}
