import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const browser = process.env.PRETTY_LATTICE_BROWSER;
if (browser) test("Chrome SwiftShader renders binary surfaces, depth-peeled RGBA8 slices and releases resources", async () => {
  const bundle = await Bun.build({
    entrypoints: [`${import.meta.dir}/volumePixels.ts`],
    target: "browser",
    define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
  });
  if (!bundle.success) throw new AggregateError(bundle.logs);
  const dir = await mkdtemp(`${tmpdir()}/pretty-lattice-volume-`);
  try {
    const script = await bundle.outputs[0]!.text();
    await Bun.write(`${dir}/test.html`, `<!doctype html><body><script type="module">${script.replaceAll("</script", "<\\/script")}</script>`);
    const proc = Bun.spawnSync([
      browser, "--headless", "--no-first-run", `--user-data-dir=${dir}/profile`,
      "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--virtual-time-budget=60000000",
      "--dump-dom", pathToFileURL(`${dir}/test.html`).href,
    ], { timeout: 40_000 });
    const output = proc.stdout.toString().match(/<pre>(.*?)<\/pre>/)?.[1];
    if (!output || proc.exitCode) throw new Error(proc.stderr.toString());
    const { meshes, grazing, slices, counts, error, stack } = JSON.parse(output);
    if (error) throw new Error(error + stack);
    expect(meshes.front.driver).toContain("SwiftShader");
    expect(meshes.changed).toBeGreaterThan(500);
    expect(meshes.identical).toBe(true);
    expect(meshes.explicit[3]).toBe(255);
    expect(meshes.faces[3]).toBe(255);
    expect(meshes.explicit).not.toEqual(meshes.faces);
    expect(meshes.materials).toContain("Mesh:0.6:0.1:false");
    expect(meshes.materials).toContain("Mesh:0.6:0.1:true");
    expect(meshes.materials).toContain("Mesh:0.2:0:false");
    expect(meshes.materials).toContain("BatchedMesh:0.4:0.05:false");
    expect(meshes.materials).toContain("BatchedMesh:0.4:0.4:false");
    expect(meshes.glossyMatteLeft).not.toEqual(meshes.glossyMatteRight);
    expect(meshes.mixed2dLeft).toEqual([255, 0, 0, 255]);
    expect(meshes.mixed2dCenter[0]).toBeGreaterThan(100);
    expect(meshes.mixed2dCenter[3]).toBe(255);
    expect(meshes.mixed2dRight).toEqual([0, 255, 0, 255]);
    expect(meshes.mixed).toEqual(meshes.reverse);
    expect(meshes.mixed).toEqual([60, 158, 37, 255]);
    const overflow = ["transparent-depth-peeling-overflow"];
    expect(meshes.front.warnings).toEqual([]);
    expect(meshes.double.warnings).toEqual(overflow);
    expect(grazing).toEqual({ alpha: Array(9).fill(128), warnings: [] });
    expect(slices.errors).toEqual([0, 0, 0]);
    expect(slices.layerError).toBe(0);
    expect(slices.corners).toEqual([[33, 145, 140, 255], [11, 22, 33, 255], [248, 16, 41, 255], [5, 99, 247, 255]]);
    expect(slices.hole).toEqual(slices.eight);
    expect(slices.holeWarnings).toEqual([]);
    expect(slices.nineWarnings).toEqual(overflow);
    expect(slices.intersection).toEqual([
      [[127, 128, 0, 255], [255, 0, 0, 255]],
      [[64, 128, 0, 255], [128, 64, 0, 255]],
    ]);
    expect(counts).toEqual(Array(10).fill({ geometries: 0, textures: 0, liveBuffers: 0, materials: 0 }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);
