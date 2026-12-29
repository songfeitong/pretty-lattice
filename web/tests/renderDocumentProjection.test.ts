import { expect, test } from "bun:test";
import { OrthographicCamera, Vector3 } from "three";
import {
  configureDocumentCamera, localPoint, prepareRenderDocument, projectPoint,
} from "../src/renderDocument/projection";
import type { Vec3 } from "../src/renderDocument/schema";
import { allPrimitives, fixture, label, line, paint, start } from "./renderDocumentFixture";

test("fit ignores labels and discarded alpha and has no implicit padding or zoom clamp", () => {
  const doc = fixture({
    spheres: [
      { ...paint, center: [10, 5, 2], radius: 2 },
      { ...paint, center: [1e7, 1e7, 1e7], radius: 1, opacity: 0.0001 },
    ],
    camera: { outward: [0, 0, 2], up: [0, 1, 1], target: [7, -3, 4] },
    labels: [{ ...label, anchor: [1e6, 0, 0] }],
  });
  const { projection, origin, depthSpan } = prepareRenderDocument(doc);
  expect(projection.centerOffsetAngstrom).toEqual([3, 8]);
  expect(origin).toEqual([10, 5, 2]);
  expect(depthSpan).toBe(4);
  expect(projection.pixelsPerAngstrom).toBe(181 / 4);
  expect(projectPoint(projection, [10, 7, 2])).toEqual([150.5, 10]);
  doc.spheres[0]!.radius = 1e6;
  expect(prepareRenderDocument(doc).projection.pixelsPerAngstrom).toBe(181 / 2e6);
});

test("fixed projection of an oblique scene agrees with the actual camera at all supersampling levels", () => {
  const target: Vec3 = [12, 8, -10];
  const doc = fixture({
    camera: { outward: [1, -2, 3], up: [0, 3, 1], target },
    frame: { mode: "fixed", widthPx: 307, heightPx: 199, pixelsPerAngstrom: 11 },
  });
  for (const k of [1, 2, 4] as const) {
    doc.export.supersampling = k;
    const prepared = prepareRenderDocument(doc);
    const { projection: p } = prepared;
    const camera = new OrthographicCamera();
    configureDocumentCamera(camera, prepared);
    expect(camera.zoom).toBe(1);
    expect(camera.right).toBe(307 / 22);
    expect(projectPoint(p, target)).toEqual([153.5, 99.5]);
    const n = new Vector3(...p.right).cross(new Vector3(...p.up));
    expect(n.distanceTo(new Vector3(...p.outward))).toBeLessThan(1e-14);
    const point: Vec3 = [1, 2, 3];
    const clip = new Vector3(...localPoint(point, prepared.origin)).project(camera);
    const [x, y] = projectPoint(p, point);
    expect((clip.x + 1) * 153.5).toBeCloseTo(x, 11);
    expect((1 - clip.y) * 99.5).toBeCloseTo(y, 11);
  }
});

test("one zero span fits, both zero or no visible geometry fail, fixed permits empty geometry", () => {
  const doc = fixture({ spheres: [], lines: [line] });
  expect(prepareRenderDocument(doc).projection.pixelsPerAngstrom).toBe(279 / 2);
  doc.lines = [{ ...line, end: [0, 0, 3] }];
  expect(() => prepareRenderDocument(doc)).toThrow("zero projected span");
  doc.lines = [{ ...line, opacity: 0 }];
  expect(() => prepareRenderDocument(doc)).toThrow("no visible geometry");
  doc.frame = { mode: "fixed", widthPx: 64, heightPx: 64, pixelsPerAngstrom: 2 };
  expect(prepareRenderDocument(doc).origin).toEqual(start);
});

test("local subtraction precedes float32 conversion at million-angstrom coordinates", () => {
  const a: Vec3 = [1_000_000, 0, 1e6];
  const b: Vec3 = [1_000_000.02, 0, 1e6];
  const { origin, projection } = prepareRenderDocument(fixture({
    spheres: [], lines: [{ ...line, start: a, end: b }],
  }));
  expect(Math.fround(a[0])).toBe(Math.fround(b[0]));
  expect(Math.fround(localPoint(a, origin)[0])).toBeCloseTo(-0.01, 8);
  expect(Math.fround(localPoint(b, origin)[0])).toBeCloseTo(0.01, 8);
  expect(projectPoint(projection, b)[0]).toBeCloseTo(290, 5);
});

test("axial cylinders and arrows fit by radius but use their physical extent for fog", () => {
  const doc = fixture({
    spheres: [],
    cylinders: [{ start, end: [0, 0, 2], radius: 3, startColor: paint.color, endColor: paint.color, opacity: 1 }],
    arrows: [{ start, end: [0, 0, 5], shaftRadius: 1, headRadius: 2, headLength: 1, ...paint }],
  });
  const prepared = prepareRenderDocument(doc);
  expect(prepared.depthSpan).toBe(5);
  expect(prepared.origin).toEqual([0, 0, 2.5]);
  expect(prepared.projection.pixelsPerAngstrom).toBe(181 / 6);
});

test("only indexed vertices contribute to mesh framing and depth, including edges alone", () => {
  const mesh = allPrimitives().meshes[0]!;
  mesh.vertices = [start, [1, 0, 0], [0, 1, 0]];
  mesh.triangles = [[0, 1, 2]];
  const doc = fixture({ spheres: [], meshes: [mesh] });
  for (const edgesOnly of [false, true]) {
    mesh.opacity = edgesOnly ? 0 : 1;
    mesh.edges = edgesOnly ? { ...paint, widthPx: 2 } : null;
    const before = prepareRenderDocument(doc);
    expect(before.projection.pixelsPerAngstrom).toBe(edgesOnly ? 179 : 181);
    mesh.vertices.push([1e6, 0, 0], [0, 0, -1e6]);
    const after = prepareRenderDocument(doc);
    expect(after.projection).toEqual(before.projection);
    expect(after.origin).toEqual(before.origin);
    expect(after.depthSpan).toBe(0);
    mesh.vertices.length = 3;
  }
});

test("fit reserves half the widest visible stroke in output pixels and rejects impossible padding", () => {
  const doc = fixture({
    spheres: [], lines: [{ ...line, widthPx: 40 }, { ...line, widthPx: 200, opacity: 0.0001 }],
  });
  doc.export.supersampling = 4;
  const { projection } = prepareRenderDocument(doc);
  expect(projectPoint(projection, line.start)[0] - 20).toBe(10);
  expect(projectPoint(projection, line.end)[0] + 20).toBe(291);

  const mesh = allPrimitives().meshes[0]!;
  mesh.edges = { ...paint, widthPx: 41 };
  doc.meshes.push(mesh);
  expect(prepareRenderDocument(doc).projection.pixelsPerAngstrom).toBe(239 / 2);
  mesh.edges.widthPx = 182;
  expect(() => prepareRenderDocument(doc)).toThrow("no drawable area");
  doc.frame = { mode: "fixed", widthPx: 301, heightPx: 201, pixelsPerAngstrom: 12 };
  expect(prepareRenderDocument(doc).projection.pixelsPerAngstrom).toBe(12);
});
