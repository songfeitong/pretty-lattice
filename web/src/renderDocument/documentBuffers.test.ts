import { afterEach, expect, mock, test } from "bun:test";
import { LinearFilter, NearestFilter, SRGBColorSpace } from "three";

import { allPrimitives, fixture, paint, start } from "../../tests/renderDocumentFixture";
import { runOneShotRenderJob } from "../render/bootstrap";
import { executeRenderJob } from "../render/executeRenderJob";
import { runRenderWorkerLoop } from "../render/workerLoop";
import { clearDocumentBufferCache, resolveDocumentBuffers } from "./documentBuffers";
import { prepareRenderDocument, projectPoint } from "./projection";
import { buildSceneBatches } from "./sceneBatches";
import { validateRenderDocument, type MeshBuffer, type SlicePlane, type Vec3 } from "./schema";

const digest = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const bytes = new Uint8Array(84);
new Float32Array(bytes.buffer).set([0, 0, 0, 0.002, 0, 0, 0, 0.001, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
new Uint32Array(bytes.buffer, 72).set([0, 1, 2]);
const mesh: MeshBuffer = {
  ...paint, sha256: digest(bytes), layout: "p3f32-n3f32-i3u32-le",
  vertexCount: 3, triangleCount: 1, meshOrigin: [1_000_000.25, -500_000.5, 12.125],
};
const rgba = new Uint8Array([10, 20, 30, 255, 40, 50, 60, 0]);
const slice: SlicePlane = {
  sha256: digest(rgba), layout: "rgba8-srgb", width: 2, height: 1, opacity: 1,
  origin: start, u: [1, 1, 2], v: [-1, 1, 4],
};
const inline = allPrimitives().meshes[0]!;
afterEach(clearDocumentBufferCache);

test("inline normals are finite, nonzero, per vertex and exclusive with flat shading", () => {
  const normals: Vec3[] = inline.vertices.map(() => [3, 4, 0]);
  const check = (patch: object) => validateRenderDocument(fixture({ meshes: [{ ...inline, ...patch }] }));
  for (const value of [null, [], [...normals, start], [start, ...normals.slice(1)],
    [[0, 0, 1e-12], ...normals.slice(1)], [[Infinity, 0, 1], ...normals.slice(1)]]) {
    expect(() => check({ normals: value })).toThrow("/meshes/0/normals");
  }
  for (const flatShading of [null, 1, "false", true]) {
    expect(() => check({ normals, flatShading })).toThrow("/meshes/0/flatShading");
  }
  for (const side of [null, "back"]) expect(() => check({ side })).toThrow("/meshes/0/side");
  const doc = check({ normals, flatShading: false, side: "double" });
  doc.meshes.push(inline, { ...inline, flatShading: true }, { ...inline, side: "front" },
    { ...inline, edges: null }, { ...inline, edges: { ...inline.edges!, opacity: 0 } });
  const batches = buildSceneBatches(prepareRenderDocument(doc));
  const solids = batches.opaque.solids.filter(b => b.target === "polyhedron");
  expect(solids.map(b => [b.side, b.flatShading, b.mesh.instanceCount])).toEqual([
    ["double", false, 4], ["double", true, 1], ["front", false, 1],
  ]);
  const attr = solids[0]!.mesh.geometry.getAttribute("normal");
  expect(attr.getX(0)).toBeCloseTo(0.6);
  expect(attr.getY(0)).toBeCloseTo(0.8);
  expect(attr.getZ(4)).toBeCloseTo(1);
  batches.dispose();
});

test("strict buffer metadata validates both shapes, span, byte, count and shared triangle budgets", () => {
  const check = (patch: object) => validateRenderDocument({ ...fixture(), ...patch });
  for (const key of ["meshBuffers", "slices"]) {
    for (const value of [null, Array(65).fill(key === "meshBuffers" ? mesh : slice)]) {
      expect(() => check({ [key]: value })).toThrow("/" + key);
    }
  }
  for (const patch of [{ vertexCount: 2 }, { vertexCount: 3.2 }, { vertexCount: Number.MAX_SAFE_INTEGER },
    { triangleCount: 0 }, { triangleCount: 500001 }, { triangleCount: 1.5 }, { meshOrigin: [0, NaN, 0] },
    { side: null }, { flatShading: null }, { flatShading: 1 }, { shading: null }, { side: "back" },
    { sha256: "A".repeat(64) }, { layout: "rgba8-srgb" }, { opacity: 2 }]) {
    expect(() => check({ meshBuffers: [{ ...mesh, ...patch }] })).toThrow("/meshBuffers/0");
  }
  for (const patch of [{ width: 0 }, { height: 4097 }, { width: 1.5 }, { filter: null }, { filter: "smooth" },
    { sha256: "ab" }, { layout: null }, { v: slice.u }, { v: [1e-12, 0, 0] }, { opacity: -1 },
    { width: 4096, height: 4096 }]) {
    expect(() => check({ slices: [{ ...slice, ...patch }] })).toThrow("/slices/0");
  }
  expect(() => check({ slices: [{ ...slice, sha256: mesh.sha256 }], meshBuffers: [mesh] })).toThrow("cannot also be a slice");
  const large = { ...slice, width: 4096, height: 2048 };
  check({ slices: [large, large] });
  expect(() => check({ slices: [large], meshBuffers: [mesh] })).toThrow("total buffer budget");
  expect(() => check({ slices: [large, slice] })).toThrow("conflicting sizes");
  const slices = Array.from({ length: 64 }, (_, i) => ({ ...slice, sha256: i.toString(16).padStart(64, "0") }));
  expect(() => check({ slices, meshBuffers: [mesh] })).toThrow("distinct buffers");
  check({ meshes: [inline], meshBuffers: [{ ...mesh, triangleCount: 499998 }] });
  expect(() => check({ meshes: [inline], meshBuffers: [{ ...mesh, triangleCount: 499999 }] })).toThrow("triangle budget");
});

test("resolution rejects malformed binary data before GPU use, including cached size mismatches", async () => {
  const doc = fixture({ meshBuffers: [mesh] });
  await expect(executeRenderJob({ kind: "document", fileName: "test", document: doc })).rejects.toThrow("buffer loader");
  expect(() => prepareRenderDocument(doc)).toThrow("resolved document buffers");
  await expect(resolveDocumentBuffers(doc, async () => bytes.slice(1))).rejects.toThrow("byte length");
  await expect(resolveDocumentBuffers(doc, async () => new Uint8Array(84))).rejects.toThrow("SHA-256 mismatch");
  await resolveDocumentBuffers(doc, async () => bytes);
  await expect(resolveDocumentBuffers(fixture({ meshBuffers: [{ ...mesh, vertexCount: 4 }] }), async () => bytes))
    .rejects.toThrow("byte length");
  const crypto = globalThis.crypto;
  try {
    Object.assign(globalThis, { crypto: undefined });
    await expect(resolveDocumentBuffers(doc, async () => bytes)).rejects.toThrow("Web Crypto");
    await resolveDocumentBuffers(fixture());
  } finally {
    Object.assign(globalThis, { crypto });
  }
  for (const [offset, value, reason] of [
    [0, NaN, "position"], [8, Infinity, "position"], [9, Infinity, "normal"], [11, 0, "normal"],
    [11, 1e-7, "normal"], [20, 3, "indices"], [19, 2, "indices"], [7, 0, "Degenerate"],
  ] as const) {
    const bad = bytes.slice();
    if (offset >= 18) new Uint32Array(bad.buffer)[offset] = value;
    else new Float32Array(bad.buffer)[offset] = value;
    const invalid = fixture({ meshBuffers: [{ ...mesh, sha256: digest(bad) }] });
    await expect(resolveDocumentBuffers(invalid, async () => bad)).rejects.toThrow(reason);
  }
});

test("zero-copy mesh attributes and camera fit retain subpixel precision at a distant origin", async () => {
  const doc = fixture({ spheres: [], meshBuffers: [mesh, { ...mesh, opacity: 0, meshOrigin: start }] });
  const load = mock(async () => bytes);
  const buffers = await resolveDocumentBuffers(doc, load);
  expect(load).toHaveBeenCalledTimes(1);
  expect(buffers.meshBuffers[0]).toBe(buffers.meshBuffers[1]!);
  const prepared = prepareRenderDocument(doc, buffers);
  const batches = buildSceneBatches(prepared);
  const direct = batches.passes[0]!.direct.meshes[0]!.mesh;
  const resolvedBuffer = buffers.meshBuffers[0]!.positions.buffer;
  expect(direct.geometry.getAttribute("position").array.buffer).toBe(resolvedBuffer);
  expect(direct.geometry.getAttribute("normal").array.buffer).toBe(resolvedBuffer);
  expect(direct.geometry.index!.array.buffer).toBe(resolvedBuffer);
  expect(resolvedBuffer).not.toBe(bytes.buffer);
  const [x, y, z] = mesh.meshOrigin;
  const { projection } = prepared;
  expect(Math.abs(projectPoint(projection, [x + 0.002, y, z])[0] - 291)).toBeLessThan(0.02);
  expect(Math.abs(projectPoint(projection, [x, y + 0.001, z])[1] - 30.25)).toBeLessThan(0.02);
  expect(Math.abs(direct.position.x * projection.pixelsPerAngstrom + 140.5)).toBeLessThan(0.02);
  expect(prepared.origin[2]).toBe(z);
  batches.dispose();
});

test("slice corners frame depth and width, binary masks peel only with interpolation or opacity", async () => {
  const partial = rgba.slice();
  partial[3] = 128;
  const slices: SlicePlane[] = [
    slice, { ...slice, filter: "nearest" }, { ...slice, filter: "nearest", opacity: 0.5 },
    { ...slice, filter: "nearest", sha256: digest(partial) }, { ...slice, opacity: 0, origin: mesh.meshOrigin },
  ];
  const doc = fixture({ spheres: [], slices });
  const buffers = await resolveDocumentBuffers(doc, async id => id === slice.sha256 ? rgba : partial);
  const prepared = prepareRenderDocument(doc, buffers);
  expect(prepared.origin).toEqual([0, 1, 3]);
  expect(prepared.depthSpan).toBe(6);
  expect(prepared.cameraDistance).toBe(6);
  expect(prepared.projection.pixelsPerAngstrom).toBe(90.5);
  const batches = buildSceneBatches(prepared);
  const opaque = batches.passes[0]!.direct;
  const transparent = batches.passes[1]!.direct;
  expect(opaque.slices).toHaveLength(1);
  expect(batches.maxTransparentLayers).toBe(3);
  expect(transparent.slices.map(s => s.material.map!.minFilter)).toEqual([LinearFilter, NearestFilter, NearestFilter]);
  const { geometry, material } = opaque.slices[0]!;
  expect(material.map!.image.data).toEqual(rgba);
  expect(material.map).toMatchObject({ flipY: false, generateMipmaps: false, colorSpace: SRGBColorSpace });
  expect(Array.from(geometry.index!.array)).toEqual([0, 1, 2, 0, 2, 3]);
  const disposed = mock(() => {});
  for (const obj of [geometry, material, material.map!]) obj.addEventListener("dispose", disposed);
  batches.dispose();
  expect(disposed).toHaveBeenCalledTimes(3);
});

test("meshBuffer framing ignores unreferenced vertices, slice textures deduplicate, and cache isolates mutations", async () => {
  const meshBytes = new Uint8Array(24 * 4 + 12);
  new Float32Array(meshBytes.buffer, 0, 12).set([0, 0, 0, 1, 0, 0, 0, 1, 0, 1e6, 0, 0]);
  new Float32Array(meshBytes.buffer, 48, 12).set([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
  new Uint32Array(meshBytes.buffer, 96, 3).set([0, 1, 2]);
  const meshSha = digest(meshBytes);
  const doc = fixture({
    spheres: [],
    meshBuffers: [{ ...mesh, sha256: meshSha, meshOrigin: [0, 0, 0], vertexCount: 4, triangleCount: 1 }],
  });
  const buffers = await resolveDocumentBuffers(doc, async () => meshBytes);
  const prepared = prepareRenderDocument(doc, buffers);
  // Only vertices 0..2 span [0, 1], not the unused vertex at x=1e6.
  expect(prepared.projection.pixelsPerAngstrom).toBeGreaterThan(100);

  // Repeated references to the same slice asset share one GPU DataTexture.
  const sliceBytes = new Uint8Array([10, 20, 30, 255]);
  const sliceSha = digest(sliceBytes);
  const repeatedSlices = Array.from({ length: 8 }, (_, i) => ({
    ...slice, sha256: sliceSha, width: 1, height: 1, origin: [0, 0, i] as [number, number, number],
  }));
  const sliceDoc = fixture({ spheres: [], slices: repeatedSlices });
  const resolvedA = await resolveDocumentBuffers(sliceDoc, async () => sliceBytes);
  const batches = buildSceneBatches(prepareRenderDocument(sliceDoc, resolvedA));
  const uniqueTextures = new Set(batches.passes[0]!.direct.slices.map(m => m.material.map));
  expect(uniqueTextures.size).toBe(1);
  batches.dispose();

  // Mutating returned RGBA bytes must not poison the verified SHA-256 LRU cache.
  resolvedA.slices[0]!.rgba[0] = 250;
  const resolvedB = await resolveDocumentBuffers(sliceDoc, async () => {
    throw new Error("should hit verified cache");
  });
  expect(resolvedB.slices[0]!.rgba[0]).toBe(10);
});

test("verified bytes use LRU eviction, including a hot entry and unaligned input", async () => {
  const assets = new Map<string, Uint8Array>();
  const slices = Array.from({ length: 33 }, (_, i) => {
    const data = new Uint8Array([0, i, 0, 0, 255]).subarray(1);
    const sha256 = digest(data);
    assets.set(sha256, data);
    return { ...slice, sha256, width: 1 };
  });
  const load = mock(async (id: string) => assets.get(id)!);
  const use = (items: SlicePlane[]) => resolveDocumentBuffers(fixture({ slices: items }), load);
  await use(slices.slice(0, 32));
  await use([slices[0]!, slices[32]!]);
  await use([slices[0]!]);
  expect(load).toHaveBeenCalledTimes(33);
  await use([slices[1]!]);
  expect(load).toHaveBeenCalledTimes(34);
});

test("one-shot and worker fetch authenticated buffers and report HTTP errors in resolve", async () => {
  const job = { kind: "document", fileName: "test", document: fixture({ slices: [slice] }) };
  const queue = [{ jobToken: "job/token", job }, { shutdown: true }];
  const requests: unknown[] = [], errors: unknown[] = [];
  const deps = {
    disposeRenderer: async () => {},
    fetchFn: (async (url: string, options: RequestInit) => {
      if (url === "/api/render-job") return Response.json(job);
      if (url.endsWith("/next-job")) return Response.json(queue.shift());
      if (url.endsWith("/error")) {
        errors.push(JSON.parse(String(options.body)));
        return new Response("ok");
      }
      requests.push([url, options]);
      return new Response("denied", { status: 403 });
    }) as typeof fetch,
  };
  await runOneShotRenderJob("one", deps);
  await runRenderWorkerLoop("session", deps);
  expect(requests).toEqual([
    [`/api/render-job/buffers/${slice.sha256}`, {
      method: "GET", cache: "no-store", headers: { "x-pretty-lattice-render-token": "one" },
    }],
    [`/api/render-worker/jobs/job%2Ftoken/buffers/${slice.sha256}`, {
      method: "GET", cache: "no-store",
      headers: { "x-pretty-lattice-render-token": "job/token", "x-pretty-lattice-session-token": "session" },
    }],
  ]);
  expect(errors).toHaveLength(2);
  for (const error of errors) expect(error).toMatchObject({ code: "render-buffer-fetch-failed", stage: "resolve" });
});

test("per-object material validates presets, rejects null, buckets cleanly, and triggers 2d fallback lights", async () => {
  const base = allPrimitives();
  for (const key of ["spheres", "cylinders", "arrows", "meshes"] as const) {
    for (const bad of [null, "glass", 42]) {
      const next = structuredClone(base);
      (next[key][0] as Record<string, unknown>).material = bad;
      expect(() => validateRenderDocument(next)).toThrow(`/${key}/0/material`);
    }
  }
  for (const bad of [null, "glass"]) {
    expect(() => validateRenderDocument(fixture({ meshBuffers: [{ ...mesh, material: bad as never }] })))
      .toThrow("/meshBuffers/0/material");
  }

  const mixed = fixture({
    material: "2d",
    spheres: [
      { center: [0, 0, 0], radius: 0.4, color: "#ff0000", opacity: 1 },
      { center: [1, 0, 0], radius: 0.4, color: "#00ff00", opacity: 1, material: "glossy" },
      { center: [2, 0, 0], radius: 0.4, color: "#0000ff", opacity: 1, material: "glossy", shading: "unlit" },
    ],
  });
  const batches = buildSceneBatches(prepareRenderDocument(validateRenderDocument(mixed)));
  expect(batches.hasLitObjects).toBe(true);
  expect(batches.opaque.solids.map(s => [s.material, s.mesh.instanceCount])).toEqual([
    ["glossy", 1],
    ["2d", 2],
  ]);
  batches.dispose();

  const pure2d = fixture({
    material: "2d",
    spheres: [{ center: [0, 0, 0], radius: 0.4, color: "#ff0000", opacity: 1, material: "glossy", shading: "unlit" }],
  });
  const pureBatches = buildSceneBatches(prepareRenderDocument(validateRenderDocument(pure2d)));
  expect(pureBatches.hasLitObjects).toBe(false);
  pureBatches.dispose();
});
