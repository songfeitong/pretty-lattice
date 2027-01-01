import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { Matrix4, NoBlending, Vector3 } from "three";
import { lineSegments } from "../src/renderDocument/lineBatches";
import { localPoint, prepareRenderDocument } from "../src/renderDocument/projection";
import { documentFog } from "../src/renderDocument/RenderDocumentScene";
import { buildSceneBatches } from "../src/renderDocument/sceneBatches";
import { allPrimitives, end, fixture, line, paint, tiltedPlane } from "./renderDocumentFixture";

test("solid batches split by alpha, preserve outer caps and place cone tip at the endpoint", () => {
  const doc = allPrimitives();
  doc.spheres.push({ ...paint, center: end, radius: 0.1, opacity: 0.7 });
  doc.cylinders.push({ ...doc.cylinders[0]!, endColor: "#00ffff", opacity: 1 });
  const prepared = prepareRenderDocument(doc);
  const { opaque, transparent, dispose } = buildSceneBatches(prepared);
  expect(opaque.solids.map(b => [b.target, b.mesh.instanceCount])).toEqual([
    ["atom", 1], ["bond", 1], ["bond", 2], ["polyhedron", 1],
  ]);
  expect(transparent.solids.map(b => [b.target, b.mesh.instanceCount])).toEqual([
    ["atom", 1], ["bond", 2],
  ]);
  const arrow = opaque.solids[2]!.mesh;
  const tip = new Vector3(0, 0.5, 0).applyMatrix4(arrow.getMatrixAt(1, new Matrix4()));
  expect(tip.distanceTo(new Vector3(...localPoint(end, prepared.origin)))).toBeLessThan(1e-6);
  const split = transparent.solids[1]!.mesh;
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

test("both opacity passes separate unlit solids, including split cylinders and arrow heads", () => {
  const doc = fixture({ spheres: [] });
  const source = allPrimitives();
  for (const opacity of [1, 0.5]) {
    for (const shading of ["lit", "unlit"] as const) {
      doc.spheres.push({ ...source.spheres[0]!, opacity, shading });
      doc.cylinders.push({ ...source.cylinders[0]!, opacity, shading });
      doc.arrows.push({ ...source.arrows[0]!, opacity, shading });
      doc.meshes.push({ ...source.meshes[0]!, opacity, shading, edges: null });
    }
    doc.spheres.push({ ...source.spheres[0]!, opacity });
    doc.lines.push({ ...line, opacity });
  }
  const { opaque, transparent, maxTransparentLayers, dispose } = buildSceneBatches(prepareRenderDocument(doc));
  for (const pass of [opaque, transparent]) {
    expect(pass.solids.map(b => [b.material, b.target, b.mesh.instanceCount])).toEqual([
      ["modern-matte", "atom", 2], ["modern-matte", "bond", 2], ["modern-matte", "bond", 2],
      ["modern-matte", "polyhedron", 1],
      ["2d", "atom", 1], ["2d", "bond", 2], ["2d", "bond", 2], ["2d", "polyhedron", 1],
    ]);
  }
  expect(maxTransparentLayers).toBe(16);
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
  const { opaque, transparent, dispose } = buildSceneBatches(prepareRenderDocument(doc));
  expect(opaque.lines).toHaveLength(1);
  expect(transparent.lines).toHaveLength(1);
  const { material, geometry } = transparent.lines[0]!;
  expect(material.linewidth).toBe(4);
  expect(material.dashSize).toBe(0.5);
  expect(material.gapSize).toBe(0.3);
  expect(Array.from(geometry.getAttribute("instanceDistanceStart").array)).toEqual([0, 0]);
  expect(Array.from(geometry.getAttribute("instanceDistanceEnd").array)).toEqual([2, 3]);
  expect(geometry.getAttribute("instanceOpacity").getX(1)).toBeCloseTo(0.8);
  expect(opaque.lines[0]!.material.linewidth).toBe(8);
  expect(opaque.lines[0]!.material.depthWrite).toBe(true);
  expect(material).toMatchObject({ depthWrite: true, transparent: false, blending: NoBlending });
  expect(opaque.lines[0]!.geometry.getAttribute("instanceStart").count).toBe(4);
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
  const { opaque: { solids, lines }, dispose } = buildSceneBatches(prepared);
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

test("tilted plane z = x keeps both spheres in one batch for either diagonal", () => {
  for (const flip of [false, true]) {
    const doc = tiltedPlane(flip);
    doc.lines.push({ ...line, color: "#00ff00", start: [-1, 0, 2], end: [1, 0, 2] });
    const { opaque, transparent, dispose } = buildSceneBatches(prepareRenderDocument(doc));
    expect(opaque.lines[0]!.material).toMatchObject({ depthTest: true, depthWrite: true, transparent: false });
    expect(transparent.solids.map(({ mesh, target }) => [target, mesh.instanceCount])).toEqual([
      ["atom", 2], ["polyhedron", 1],
    ]);
    for (const { mesh } of transparent.solids) expect(mesh.sortObjects).toBe(false);
    dispose();
  }
});

test("512 depth-interleaved spheres and lines share one sphere geometry and one stroke batch", () => {
  const doc = fixture({ spheres: [] });
  for (let i = 0; i < 512; i++) {
    doc.spheres.push({ center: [0, 0, 2 * i], radius: 0.2, color: "#00ff00", opacity: 0.5 });
    const z = 2 * i + 1;
    doc.lines.push({ ...line, start: [-1, 0, z], end: [1, 0, z], opacity: 0.2 + i / 1024 });
  }
  const { opaque, transparent, dispose } = buildSceneBatches(prepareRenderDocument(doc));
  expect(opaque).toEqual({ solids: [], lines: [] });
  expect(transparent.solids).toHaveLength(1);
  expect(transparent.lines).toHaveLength(1);
  const { mesh } = transparent.solids[0]!;
  expect(mesh.instanceCount).toBe(512);
  expect(mesh.getGeometryIdAt(0)).toBe(mesh.getGeometryIdAt(511));
  expect(transparent.lines[0]!.geometry.getAttribute("instanceOpacity").count).toBe(512);
  dispose();
});

test("ten thousand transparent spheres retain input order in one batch", () => {
  const doc = fixture({ spheres: Array.from({ length: 10_000 }, (_, i) => ({
    ...paint, center: [i, 0, 0], radius: 0.5, opacity: 0.6,
  })) });
  doc.camera.outward = [-1, 0, 0];
  const { transparent: { solids }, dispose } = buildSceneBatches(prepareRenderDocument(doc));
  expect(solids).toHaveLength(1);
  const { mesh } = solids[0]!;
  expect(mesh.instanceCount).toBe(10_000);
  expect(mesh.getMatrixAt(0, new Matrix4()).elements[12]).toBe(-4999.5);
  expect(mesh.getMatrixAt(9999, new Matrix4()).elements[12]).toBe(4999.5);
  dispose();
});

test("split cylinders, arrows, mesh edges and line styles batch independently of depth", () => {
  const doc = allPrimitives();
  doc.spheres = [];
  doc.cylinders[0]!.start = [0, 0, -4];
  doc.cylinders[0]!.end = [0, 0, 4];
  doc.arrows = [{ ...doc.arrows[0]!, start: [1, 0, 3], end: [1, 0, 7], headLength: 2, opacity: 0.5 }];
  doc.meshes[0]!.opacity = 0.5;
  doc.meshes[0]!.edges!.opacity = 0.5;
  doc.lines = [-1, 1, 5].map(z => ({ ...line, start: [0, 0, z], end: [1, 0, z], opacity: 0.4 }));
  const { transparent: { solids, lines }, dispose } = buildSceneBatches(prepareRenderDocument(doc));
  expect(solids.map(({ mesh, target }) => [target, mesh.instanceCount])).toEqual([
    ["bond", 2], ["bond", 2], ["polyhedron", 1],
  ]);
  expect(lines.map(l => l.geometry.getAttribute("instanceStart").count)).toEqual([3, 4]);
  for (const l of lines) {
    expect(l.material).toMatchObject({ depthTest: true, depthWrite: true, transparent: false, blending: NoBlending });
  }
  dispose();
});

test("deduplicates shared mesh edges with identical style while preserving distinct styles and explicit doc.lines", () => {
  const sharedEdge = { color: "#cfd6e2" as const, opacity: 0.6, widthPx: 1 };
  // Two adjacent squares in z = 0 sharing the vertical edge (1,0,0)-(1,1,0) with reversed winding.
  const leftSquare = {
    vertices: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] as [number, number, number][],
    triangles: [[0, 1, 2], [0, 2, 3]] as [number, number, number][],
    color: "#336699" as const,
    opacity: 0.5,
    depthMode: "shell" as const,
    edges: sharedEdge,
  };
  const rightSquare = {
    vertices: [[1, 1, 0], [1, 0, 0], [2, 0, 0], [2, 1, 0]] as [number, number, number][],
    triangles: [[0, 1, 2], [0, 2, 3]] as [number, number, number][],
    color: "#336699" as const,
    opacity: 0.5,
    depthMode: "shell" as const,
    edges: { ...sharedEdge, color: "#CFD6E2" as const },
  };
  // Same shared edge deduplicated across the two squares: 4 + 4 - 1 = 7 edges.
  const dedupDoc = fixture({ spheres: [], meshes: [leftSquare, rightSquare] });
  expect(Array.from(lineSegments(prepareRenderDocument(dedupDoc)))).toHaveLength(7);

  // Distinct color, opacity, or widthPx on the adjacent mesh preserves both copies of the shared edge (4 + 4 = 8).
  for (const variant of [
    { ...sharedEdge, color: "#ff0000" as const },
    { ...sharedEdge, opacity: 0.8 },
    { ...sharedEdge, widthPx: 2 },
  ]) {
    const distinctDoc = fixture({
      spheres: [],
      meshes: [leftSquare, { ...rightSquare, edges: variant }],
    });
    expect(Array.from(lineSegments(prepareRenderDocument(distinctDoc)))).toHaveLength(8);
  }

  // Explicit doc.lines are never deduplicated against each other or against mesh edges.
  const explicitLinesDoc = fixture({
    spheres: [],
    meshes: [leftSquare, rightSquare],
    lines: [
      { start: [1, 0, 0], end: [1, 1, 0], ...sharedEdge, dash: null },
      { start: [1, 1, 0], end: [1, 0, 0], ...sharedEdge, dash: null },
    ],
  });
  expect(Array.from(lineSegments(prepareRenderDocument(explicitLinesDoc)))).toHaveLength(9);

  // High-zoom distinct triangles 0.00008 Å apart (4 px at 50000 px/Å) must NOT be merged.
  const triA = {
    vertices: [[0, 0, 0], [0.001, 0, 0], [0, 0.001, 0]] as [number, number, number][],
    triangles: [[0, 1, 2]] as [number, number, number][],
    color: "#336699" as const,
    opacity: 1,
    depthMode: "shell" as const,
    edges: sharedEdge,
  };
  const triB = {
    ...triA,
    vertices: [[0, 0, 0.00008], [0.001, 0, 0.00008], [0, 0.001, 0.00008]] as [number, number, number][],
  };
  const highZoomFrame = { mode: "fixed" as const, widthPx: 200, heightPx: 200, pixelsPerAngstrom: 50_000 };
  const segsAB = Array.from(lineSegments(prepareRenderDocument(fixture({ frame: highZoomFrame, spheres: [], meshes: [triA, triB] }))));
  const segsBA = Array.from(lineSegments(prepareRenderDocument(fixture({ frame: highZoomFrame, spheres: [], meshes: [triB, triA] }))));
  expect(segsAB).toHaveLength(6);
  expect(segsBA).toHaveLength(6);

  // Truly shared vertices at 50000 px/Å are still deduplicated (3 + 3 - 1 = 5 edges).
  const triShared = {
    ...triA,
    vertices: [[0, 0, 0], [0.001, 0, 0], [0.001, -0.001, 0]] as [number, number, number][],
  };
  expect(Array.from(lineSegments(prepareRenderDocument(fixture({ frame: highZoomFrame, spheres: [], meshes: [triA, triShared] }))))).toHaveLength(5);
});

const browser = process.env.PRETTY_LATTICE_BROWSER;
if (browser) test("Chrome SwiftShader preserves mixed shading, per-pixel peeling and overflow diagnostics", async () => {
  const bundle = await Bun.build({
    entrypoints: [`${import.meta.dir}/renderDocumentPixels.ts`],
    target: "browser",
    define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
  });
  if (!bundle.success) throw new AggregateError(bundle.logs);
  const dir = await mkdtemp(`${tmpdir()}/pretty-lattice-peel-`);
  try {
    const script = await bundle.outputs[0]!.text();
    await Bun.write(`${dir}/test.html`, `<!doctype html><body><script type="module">${script.replaceAll("</script", "<\\/script")}</script>`);
    const proc = Bun.spawnSync([
      browser, "--headless", "--no-first-run", `--user-data-dir=${dir}/profile`,
      "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--virtual-time-budget=600000",
      "--dump-dom", pathToFileURL(`${dir}/test.html`).href,
    ], { timeout: 25_000 });
    const output = proc.stdout.toString().match(/<pre>(.*?)<\/pre>/)?.[1];
    if (!output || proc.exitCode) throw new Error(proc.stderr.toString());
    const {
      left, right, identical, closeLeft, closeRight, opaqueTiltedLeft, frontEdgeWidthPx,
      mixed, eight, nine, occluded, error,
    } = JSON.parse(output);
    if (error) throw new Error(error);
    expect(identical).toBe(true);
    expect(closeLeft).toEqual(right);
    expect(closeRight).toEqual(left);
    expect(opaqueTiltedLeft).toEqual([255, 0, 0, 255]);
    expect(frontEdgeWidthPx).toBe(4);
    for (const sample of mixed) {
      expect(sample.left).toEqual([33, 145, 140, 255]);
      expect(sample.right).toEqual(sample.left);
      expect(sample.sphere).not.toEqual(sample.edge);
      expect(sample.sphere[3]).toBe(255);
      expect(sample.edge[3]).toBe(255);
    }
    expect(eight).toEqual([]);
    expect(occluded).toEqual([]);
    expect(nine).toEqual([{
      code: "transparent-depth-peeling-overflow", path: "",
      message: "More than 8 overlapping transparent layers detected; deeper layers were clipped.",
    }]);
    for (const [pixel, expected] of [[left, [85, 169, 0, 192]], [right, [169, 85, 0, 192]]]) {
      for (let i = 0; i < 4; i++) expect(Math.abs(pixel[i] - expected[i])).toBeLessThanOrEqual(1);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
