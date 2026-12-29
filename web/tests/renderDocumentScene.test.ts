import { expect, test } from "bun:test";
import { Matrix4, Vector3 } from "three";
import { buildLineBatches } from "../src/renderDocument/lineBatches";
import { localPoint, prepareRenderDocument } from "../src/renderDocument/projection";
import { documentFog } from "../src/renderDocument/RenderDocumentScene";
import { buildSolidBatches } from "../src/renderDocument/solidBatches";
import { allPrimitives, end, fixture, line, paint } from "./renderDocumentFixture";

test("solid batches split by alpha, preserve outer caps and place cone tip at the endpoint", () => {
  const doc = allPrimitives();
  doc.spheres.push({ ...paint, center: end, radius: 0.1, opacity: 0.7 });
  doc.cylinders.push({ ...doc.cylinders[0]!, endColor: "#00ffff", opacity: 1 });
  const prepared = prepareRenderDocument(doc);
  const batches = buildSolidBatches(prepared);
  expect(batches.map(b => [b.target, b.transparent, b.mesh.instanceCount])).toEqual([
    ["atom", false, 1], ["bond", false, 3], ["polyhedron", false, 1],
    ["atom", true, 1], ["bond", true, 2],
  ]);
  const bond = batches[1]!.mesh;
  const tip = new Vector3(0, 0.5, 0).applyMatrix4(bond.getMatrixAt(2, new Matrix4()));
  expect(tip.distanceTo(new Vector3(...localPoint(end, prepared.origin)))).toBeLessThan(1e-6);
  const split = batches[4]!.mesh;
  for (const id of [1, 2]) {
    const { start, count } = split.getGeometryRangeAt(id)!;
    expect(count).toBe(12 * 9);
    const ys = new Set<number>();
    for (let i = start; i < start + count; i++) {
      const index = split.geometry.index!.getX(i);
      const normalY = split.geometry.getAttribute("normal").getY(index);
      if (normalY) ys.add(normalY);
    }
    expect([...ys]).toEqual([id === 1 ? -1 : 1]);
  }
  for (const { mesh } of batches) mesh.dispose();
});

test("mesh boundary excludes coplanar diagonal and each independent dash restarts", () => {
  const doc = allPrimitives();
  const dash = { length: 0.5, gap: 0.3 };
  doc.lines = [
    { ...line, dash, opacity: 0.2 },
    { ...line, dash, end: [0, 3, 0], color: "#ff0000", opacity: 0.8 },
  ];
  doc.export.supersampling = 4;
  const lines = buildLineBatches(prepareRenderDocument(doc));
  expect(lines).toHaveLength(2);
  const { material, geometry } = lines[0]!;
  expect(material.linewidth).toBe(4);
  expect(material.dashSize).toBe(0.5);
  expect(material.gapSize).toBe(0.3);
  expect(Array.from(geometry.getAttribute("instanceDistanceStart").array)).toEqual([0, 0]);
  expect(Array.from(geometry.getAttribute("instanceDistanceEnd").array)).toEqual([2, 3]);
  expect(geometry.getAttribute("instanceOpacity").getX(1)).toBeCloseTo(0.8);
  expect(lines[1]!.material.linewidth).toBe(8);
  expect(lines[1]!.material.depthWrite).toBe(false);
  expect(lines[1]!.geometry.getAttribute("instanceStart").count).toBe(4);
  for (const line of lines) {
    line.geometry.dispose();
    line.material.dispose();
  }
});

test("GPU transforms and buffers retain local subpixel detail", () => {
  const doc = allPrimitives();
  const offset = 1e6;
  doc.spheres = [{ ...paint, center: [offset + 0.02, 0, 0], radius: 1 }];
  doc.cylinders = [];
  doc.arrows = [];
  doc.meshes[0]!.vertices = [[offset, 0, 0], [offset + 0.02, 0, 0], [offset, 1, 0]];
  doc.meshes[0]!.triangles = [[0, 1, 2]];
  doc.lines = [{ ...line, start: [offset, 0, 0], end: [offset + 0.02, 0, 0] }];
  const prepared = prepareRenderDocument(doc);
  const solids = buildSolidBatches(prepared);
  const lines = buildLineBatches(prepared);
  const point = new Vector3().setFromMatrixPosition(solids[0]!.mesh.getMatrixAt(0, new Matrix4()));
  expect(point.x).toBeCloseTo(0, 8);
  expect(solids[1]!.mesh.geometry.getAttribute("position").getX(0)).toBeCloseTo(-0.02, 8);
  expect(lines[0]!.geometry.getAttribute("instanceStart").getX(0)).toBeCloseTo(-0.02, 8);
  for (const { mesh } of solids) mesh.dispose();
  for (const line of lines) {
    line.geometry.dispose();
    line.material.dispose();
  }
});

test("depth fog uses the opaque background and visible depth range", () => {
  const doc = fixture({ background: "#aabbcc", fog: { start: 0.25, amount: 0.5 } });
  const prepared = prepareRenderDocument(doc);
  const fog = documentFog(prepared)!;
  expect(fog.color.getHexString()).toBe("aabbcc");
  expect(fog.near).toBe(prepared.cameraDistance - 0.5);
  expect(fog.far).toBe(fog.near + 3);
  doc.background = "transparent";
  expect(documentFog(prepared)).toBeNull();
});
