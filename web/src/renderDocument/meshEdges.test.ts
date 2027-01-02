import { expect, test } from "bun:test";

import { allPrimitives, fixture } from "../../tests/renderDocumentFixture";
import { lineSegments } from "./lineBatches";
import { prepareRenderDocument } from "./projection";
import { validateRenderDocument, type DocumentMesh } from "./schema";

test("fixed edges survive bending and cross-mesh deduplication without a new diagonal", () => {
  const mesh = allPrimitives().meshes[0]!;
  mesh.vertices[2]![2] = 0.5;
  const count = (...meshes: DocumentMesh[]) => {
    const doc = validateRenderDocument(fixture({ meshes }));
    return [...lineSegments(prepareRenderDocument(doc))].length;
  };
  expect(count(mesh)).toBe(5);
  mesh.edgeIndices = [[0, 1], [1, 2], [2, 3], [3, 0]];
  expect(count(mesh, mesh)).toBe(4);
  mesh.vertices[2]![2] = 0;
  expect(count(mesh)).toBe(4);
});

test("reject malformed pairs, missing styles, non-edges and duplicates", () => {
  const mesh = allPrimitives().meshes[0]!;
  const check = (patch: object) => validateRenderDocument(fixture({ meshes: [{ ...mesh, ...patch }] }));
  for (const edgeIndices of [null, [], [[1]], [[0, 1, 2]], [[0.1, 1]], [[1, 3]], [[0, 4]],
    [[0, 0]], [[0, 1], [1, 0]]]) {
    expect(() => check({ edgeIndices })).toThrow("/meshes/0/edgeIndices");
  }
  expect(() => check({ edges: null, edgeIndices: [[0, 1]] })).toThrow("/meshes/0/edgeIndices");
});
