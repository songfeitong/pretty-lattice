import { expect, test } from "bun:test";
import { decodePDFRawStream, PDFDocument, PDFRawStream } from "pdf-lib";
import { NoBlending } from "three";
import { PEEL_LAYERS } from "../src/renderDocument/depthPeeling";
import { executeRenderJob } from "../src/render/executeRenderJob";
import { fixture } from "./renderDocumentFixture";

test("document resolution and preparation fail before touching WebGL", async () => {
  const stages: string[] = [];
  for (const document of [null, fixture({ spheres: [] })]) {
    await expect(executeRenderJob(
      { kind: "document", fileName: "test", document },
      { onStageChange: stage => stages.push(stage) },
    )).rejects.toThrow();
  }
  expect(stages).toEqual(["resolve", "resolve", "prepare"]);
});

test("R3F pool isolates mixed jobs and exports Geist once at the same PNG and PDF baseline", async () => {
  const proc = Bun.spawnSync(["bun", "tests/renderDocumentR3f.ts"], {
    cwd: `${import.meta.dir}/..`, stderr: "pipe", stdout: "pipe",
  });
  if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
  const result = JSON.parse(proc.stdout.toString());
  expect(result.stages).toEqual(["resolve", "prepare", "render"]);
  expect(result.creates).toBe(1);
  expect(result.resets).toBe(5);
  const peeled = ["depth", ...Array(PEEL_LAYERS).fill(["depth", "accumulate"]).flat(), "canvas"];
  expect(result.draws3d).toEqual(["canvas", ...peeled, "canvas", ...peeled, "canvas"]);
  expect(result.targets).toBe(8);
  expect(result.disposed).toBe(result.targets);
  expect(result.frames[0]).toEqual(result.frames[PEEL_LAYERS + 2]);
  expect(result.frames[0].background).toBeNull();
  expect(result.frames[1].background).toBe(0x123abc);
  expect(result.frames[1].fog).toBe("123abc");
  expect(result.frames[1].children).toContain("LineSegments2");
  for (const frame of [result.frames[1], result.frames[2]]) {
    expect(frame.materials).toEqual([
      { type: "MeshStandardMaterial", toneMapped: true, fog: true },
      { type: "MeshBasicMaterial", toneMapped: false, fog: true },
    ]);
  }
  for (const pass of result.frames[1].passes) {
    expect(pass).toMatchObject({ depthTest: true, depthWrite: true, transparent: false });
  }
  for (const frame of result.frames.slice(2, PEEL_LAYERS + 2)) {
    expect(frame.background).toBeNull();
    expect(frame.fog).toBe("123abc");
    expect(frame.passes).toEqual(Array(2).fill({
      depthTest: true, depthWrite: true, transparent: false, blending: NoBlending,
    }));
  }
  expect(result.frames.at(-1).fog).toBeNull();
  expect(result.png).toMatchObject({
    kind: "document", width: 301, height: 201, mimeType: "image/png",
    webglRenderer: "R3F test renderer", projection: { pixelConvention: "canvas-edge" },
  });
  expect(result.pdfMeta.mimeType).toBe("application/pdf");
  expect(result.pdfMeta.projection).toEqual(result.png.projection);
  expect(result.fontEvents).toEqual([
    "PrettyLatticeDocumentGeist", "loaded", "added", "PrettyLatticeSymbols", "loaded", "added",
  ]);
  expect(result.pdfDrawCount).toBe(5);
  const [text, x, y] = result.draws[0];
  expect(text).toBe("Geist");
  const scale = (301 - 2 * (10 + 1)) / 3.3;
  expect(x).toBeCloseTo(150.5 + 0.35 * scale + 2 - 2.417 * 14 / 2, 8);
  expect(y).toBe(103.5);
  // Embedded Geist Regular: cap height 710, descent -295, units per em 1000.
  const offsets = [0, 0.355, 0.71, -0.295];
  for (const [i, offset] of offsets.entries()) {
    const [text, left, baseline] = result.draws[i + 1];
    expect(text).toBe("Co");
    expect(left).toBe(result.draws[1][1]);
    expect(baseline).toBeCloseTo(y + offset * 40, 8);
  }

  const pdf = await PDFDocument.load(Buffer.from(result.pdf, "base64"));
  expect(pdf.getPage(0).getSize()).toEqual({ width: 301, height: 201 });
  const streams = pdf.context.enumerateIndirectObjects().flatMap(([, obj]) =>
    obj instanceof PDFRawStream ? [Buffer.from(decodePDFRawStream(obj).decode()).toString("latin1")] : [],
  );
  const page = streams.find(s => s.includes(" Tj"))!;
  for (const [, left, baseline] of result.draws.slice(0, result.pdfDrawCount)) {
    expect(page).toContain(`1 0 0 1 ${left} ${201 - baseline} Tm`);
  }
  expect(page.match(/ Tj/g)).toHaveLength(5);
  expect(page.match(/ Do/g)).toHaveLength(1);
  const cmap = streams.find(s => s.includes("beginbfchar"))!;
  const counts = Array.from(cmap.matchAll(/(\d+) beginbfchar/g), m => Number(m[1]));
  expect(Math.max(...counts)).toBeLessThanOrEqual(100);
  const mapping = new Map(Array.from(cmap.matchAll(/<([0-9A-F]{4})> <([0-9A-F]{4})>/g),
    ([, glyph, unicode]) => [glyph, String.fromCharCode(parseInt(unicode!, 16))]));
  const glyphs = page.match(/<([0-9A-F]+)> Tj/)![1]!.match(/.{4}/g)!;
  expect(glyphs.map(code => mapping.get(code)).join("")).toBe("Geist");

  expect(result.worker).toEqual({ completedJobs: 1, failedJobs: 1, exitReason: "shutdown" });
  expect(result.uploads[0].stage).toBe("resolve");
  expect(result.uploads[1].warnings).toMatchObject([
    { code: "fog-disabled-for-transparent-background", path: "/fog" },
    { code: "missing-glyph", path: "/labels/0/text" },
    { code: "label-outside-frame", path: "/labels/0" },
  ]);
  expect(result.draws.at(-1)[0]).toBe("?");
});

test("opaque polyhedra keep polygonOffset (3, 1) under depth peeling while peeled polyhedra use (0, 4)", () => {
  const script = `
    import { GlobalRegistrator } from "@happy-dom/global-registrator";
    GlobalRegistrator.register();
    import { Color } from "three";
    import { prepareRenderDocument } from "./src/renderDocument/projection";
    import { renderDocumentCanvas } from "./src/renderDocument/RenderDocumentScene";
    import {
      disposeOffscreenExportRenderer,
      setOffscreenExportRendererRuntimeForTesting,
    } from "./src/scene/exportRenderer";
    import { allPrimitives } from "./tests/renderDocumentFixture";

    HTMLCanvasElement.prototype.getContext = () => ({
      drawImage() {},
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "high",
    });

    const polyOffsets = { opaque: null, transparent: null };
    let passIndex = 0;
    setOffscreenExportRendererRuntimeForTesting({
      createWebGLRenderer(canvas) {
        return {
          domElement: canvas,
          autoClear: true,
          getClearColor: () => new Color(),
          getClearAlpha: () => 0,
          setRenderTarget() {},
          render(scene) {
            if (!scene.isScene) return;
            const visibleMeshes = scene.children
              .flatMap((c) => (c.type === "Group" ? (c.visible ? c.children : []) : [c]))
              .filter((c) => "isBatchedMesh" in c && c.material?.polygonOffset);
            if (visibleMeshes.length) {
              const m = visibleMeshes[0].material;
              const info = {
                polygonOffset: m.polygonOffset,
                polygonOffsetFactor: m.polygonOffsetFactor,
                polygonOffsetUnits: m.polygonOffsetUnits,
              };
              if (passIndex === 0) polyOffsets.opaque = info;
              else if (!polyOffsets.transparent) polyOffsets.transparent = info;
              passIndex += 1;
            }
          },
          resetState() {},
          setPixelRatio() {},
          setSize() {},
          setClearColor() {},
          setScissorTest() {},
          getContext: () => ({
            getContextAttributes: () => ({ premultipliedAlpha: true }),
            isContextLost: () => false,
          }),
          dispose() {},
          forceContextLoss() {},
        };
      },
    });

    const doc = allPrimitives();
    doc.meshes = [
      { ...doc.meshes[0], opacity: 1 },
      { ...doc.meshes[0], opacity: 0.5 },
    ];
    await renderDocumentCanvas(prepareRenderDocument(doc));
    await disposeOffscreenExportRenderer();
    console.log(JSON.stringify(polyOffsets));
  `;
  const proc = Bun.spawnSync(["bun", "-e", script], {
    cwd: `${import.meta.dir}/..`,
    stderr: "pipe",
    stdout: "pipe",
  });
  if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
  const offsets = JSON.parse(proc.stdout.toString());
  expect(offsets).toEqual({
    opaque: { polygonOffset: true, polygonOffsetFactor: 0, polygonOffsetUnits: 16 },
    transparent: { polygonOffset: true, polygonOffsetFactor: 0, polygonOffsetUnits: 16 },
  });
});
