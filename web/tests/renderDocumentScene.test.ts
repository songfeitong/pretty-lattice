import { expect, test } from "bun:test";
import { Matrix4, Vector3 } from "three";
import { localPoint, prepareRenderDocument } from "../src/renderDocument/projection";
import { documentFog } from "../src/renderDocument/RenderDocumentScene";
import { buildSceneBatches } from "../src/renderDocument/sceneBatches";
import { allPrimitives, end, fixture, line, paint } from "./renderDocumentFixture";

test("solid batches split by alpha, preserve outer caps and place cone tip at the endpoint", () => {
  const doc = allPrimitives();
  doc.spheres.push({ ...paint, center: end, radius: 0.1, opacity: 0.7 });
  doc.cylinders.push({ ...doc.cylinders[0]!, endColor: "#00ffff", opacity: 1 });
  const prepared = prepareRenderDocument(doc);
  const { solids: batches, dispose } = buildSceneBatches(prepared);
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
  dispose();
});

test("mesh boundary excludes coplanar diagonal and each independent dash restarts", () => {
  const doc = allPrimitives();
  const dash = { length: 0.5, gap: 0.3 };
  doc.lines = [
    { ...line, dash, opacity: 0.2 },
    { ...line, dash, end: [0, 3, 0], color: "#ff0000", opacity: 0.8 },
  ];
  doc.export.supersampling = 4;
  const { lines, dispose } = buildSceneBatches(prepareRenderDocument(doc));
  expect(lines).toHaveLength(2);
  const { material, geometry } = lines[1]!;
  expect(material.linewidth).toBe(4);
  expect(material.dashSize).toBe(0.5);
  expect(material.gapSize).toBe(0.3);
  expect(Array.from(geometry.getAttribute("instanceDistanceStart").array)).toEqual([0, 0]);
  expect(Array.from(geometry.getAttribute("instanceDistanceEnd").array)).toEqual([2, 3]);
  expect(geometry.getAttribute("instanceOpacity").getX(1)).toBeCloseTo(0.8);
  expect(lines[0]!.material.linewidth).toBe(8);
  expect(lines[0]!.material.depthWrite).toBe(true);
  expect(material.depthWrite).toBe(false);
  expect(lines[0]!.geometry.getAttribute("instanceStart").count).toBe(4);
  dispose();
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
  const { solids, lines, dispose } = buildSceneBatches(prepared);
  const point = new Vector3().setFromMatrixPosition(solids[0]!.mesh.getMatrixAt(0, new Matrix4()));
  expect(point.x).toBeCloseTo(0, 8);
  expect(solids[1]!.mesh.geometry.getAttribute("position").getX(0)).toBeCloseTo(-0.02, 8);
  expect(lines[0]!.geometry.getAttribute("instanceStart").getX(0)).toBeCloseTo(-0.02, 8);
  dispose();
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

test("a plane splits translucent spheres into ordered runs after depth-writing lines", () => {
  const doc = fixture({
    material: "2d",
    spheres: [
      { center: [1.3, 0, 1], radius: 0.45, color: "#00ff00", opacity: 0.5 },
      { center: [0, 0, -1], radius: 0.45, color: "#00ff00", opacity: 0.5 },
    ],
    meshes: [{
      vertices: [[-2, -1, 0], [2, -1, 0], [2, 1, 0], [-2, 1, 0], [0, 0, 1e6]],
      triangles: [[0, 1, 2], [0, 2, 3]], color: "#ff0000", opacity: 0.5, depthMode: "shell", edges: null,
    }],
    lines: [{ ...line, color: "#00ff00", start: [-1, 0, 2], end: [1, 0, 2] }],
  });
  const prepared = prepareRenderDocument(doc);
  const { solids, lines, dispose } = buildSceneBatches(prepared);
  expect(lines[0]!.material).toMatchObject({ depthTest: true, depthWrite: true, transparent: false });
  expect(lines[0]!.renderOrder).toBe(0);
  expect(solids.map(({ mesh, target }) => [target, mesh.renderOrder])).toEqual([
    ["atom", 1], ["polyhedron", 2], ["atom", 3],
  ]);
  for (const batch of solids) {
    expect(batch.transparent).toBe(true);
    expect(batch.depthWrite).toBe(false);
    expect(batch.mesh.sortObjects).toBe(false);
  }
  const worldZ = (i: number) =>
    solids[i]!.mesh.getMatrixAt(0, new Matrix4()).elements[14] + prepared.origin[2];
  expect(worldZ(0)).toBeCloseTo(-1);
  expect(worldZ(2)).toBeCloseTo(1);
  dispose();
});

test("ten thousand transparent spheres stay in one depth-ordered draw batch", () => {
  const doc = fixture({ spheres: Array.from({ length: 10_000 }, (_, i) => ({
    ...paint, center: [i, 0, 0], radius: 0.5, opacity: 0.6,
  })) });
  doc.camera.outward = [-1, 0, 0];
  const { solids, dispose } = buildSceneBatches(prepareRenderDocument(doc));
  expect(solids).toHaveLength(1);
  const { mesh } = solids[0]!;
  expect(mesh.instanceCount).toBe(10_000);
  expect(mesh.getMatrixAt(0, new Matrix4()).elements[12]).toBe(4999.5);
  expect(mesh.getMatrixAt(9999, new Matrix4()).elements[12]).toBe(-4999.5);
  dispose();
});

test("split cylinders, arrow parts, mesh edges and line styles share the same depth order", () => {
  const doc = allPrimitives();
  doc.spheres = [];
  doc.cylinders[0]!.start = [0, 0, -4];
  doc.cylinders[0]!.end = [0, 0, 4];
  doc.arrows = [{ ...doc.arrows[0]!, start: [1, 0, 3], end: [1, 0, 7], headLength: 2, opacity: 0.5 }];
  doc.meshes[0]!.opacity = 0.5;
  doc.meshes[0]!.edges!.opacity = 0.5;
  doc.lines = [-1, 1, 5].map(z => ({ ...line, start: [0, 0, z], end: [1, 0, z], opacity: 0.4 }));
  const { solids, lines, dispose } = buildSceneBatches(prepareRenderDocument(doc));
  expect(solids.map(({ mesh, target }) => [target, mesh.renderOrder, mesh.instanceCount])).toEqual([
    ["bond", 1, 1], ["polyhedron", 3, 1], ["bond", 6, 1], ["bond", 7, 1], ["bond", 9, 1],
  ]);
  expect(lines.map(l => [l.renderOrder, l.geometry.getAttribute("instanceStart").count])).toEqual([
    [2, 1], [4, 4], [5, 1], [8, 1],
  ]);
  for (const l of lines) {
    expect(l.material).toMatchObject({ depthTest: true, depthWrite: false, transparent: true });
  }
  dispose();
});
