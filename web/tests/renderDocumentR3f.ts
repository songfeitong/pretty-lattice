// Run outside the GUI test process, where other suites mock @react-three/fiber.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Color, type Material, type OrthographicCamera, type Scene, type WebGLRenderer, type WebGLRenderTarget } from "three";

import type { SceneSpec } from "../src/api/scene";
import { executeRenderJob, type RenderJobPayload } from "../src/render/executeRenderJob";
import { runRenderWorkerLoop } from "../src/render/workerLoop";
import {
  disposeOffscreenExportRenderer,
  setOffscreenExportRendererRuntimeForTesting,
} from "../src/scene/exportRenderer";
import { allPrimitives, fixture, label } from "./renderDocumentFixture";

GlobalRegistrator.register();
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==", "base64");
const draws: unknown[] = [];
const context = {
  drawImage() {},
  clearRect() {},
  fillText(...args: unknown[]) { draws.push(args); },
};
HTMLCanvasElement.prototype.getContext = (() => context) as unknown as typeof HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.toBlob = callback => callback(new Blob([png], { type: "image/png" }));
const fontEvents: string[] = [];
Object.assign(globalThis, {
  FontFace: class {
    constructor(family: string) { fontEvents.push(family); }
    async load() { await Promise.resolve(); fontEvents.push("loaded"); }
  },
  fetch: async () => new Response(await Bun.file(`${import.meta.dir}/../src/assets/fonts/Geist-Regular.ttf`).arrayBuffer()),
});
Object.defineProperty(document, "fonts", { value: { add() { fontEvents.push("added"); } } });

let creates = 0;
let resets = 0;
const frames: unknown[] = [];
const draws3d: string[] = [];
let target: WebGLRenderTarget | null = null;
const targets = new Set<WebGLRenderTarget>();
let disposed = 0;
setOffscreenExportRendererRuntimeForTesting({
  createWebGLRenderer(canvas) {
    creates++;
    return {
      domElement: canvas,
      autoClear: true,
      getClearColor: () => new Color(),
      getClearAlpha: () => 0,
      setRenderTarget(next: WebGLRenderTarget | null) {
        target = next;
        if (next && !targets.has(next)) {
          targets.add(next);
          next.addEventListener("dispose", () => disposed++);
        }
      },
      render(scene: Scene, camera: OrthographicCamera) {
        draws3d.push(!target ? "canvas" : target.depthTexture ? "depth" : "accumulate");
        if (!scene.isScene) return;
        const children = scene.children.flatMap(c => c.type === "Group" ? c.visible ? c.children : [] : [c]);
        frames.push({
          background: scene.background instanceof Color
            ? scene.background.getHex(target ? "srgb-linear" : "srgb") : null,
          fog: scene.fog?.color.getHexString(target ? "srgb-linear" : "srgb") ?? null,
          zoom: camera.zoom,
          children: children.map(c => c.type),
          materials: children.flatMap(c => {
            if (!("isBatchedMesh" in c) || !("material" in c)) return [];
            const { type, toneMapped, fog } = c.material as Material & { fog: boolean };
            return [{ type, toneMapped, fog }];
          }),
          passes: children.flatMap(c => {
            if (!("material" in c)) return [];
            const { depthTest, depthWrite, transparent, blending } = c.material as Material;
            return [{ depthTest, depthWrite, transparent, blending }];
          }),
        });
      },
      resetState() { resets++; },
      setPixelRatio() {},
      setSize() {},
      setClearColor() {},
      setScissorTest() {},
      getContext: () => ({
        getContextAttributes: () => ({ premultipliedAlpha: true }),
        getParameter: () => "R3F test renderer",
        isContextLost: () => false,
      }),
      dispose() {},
      forceContextLoss() {},
    } as unknown as WebGLRenderer;
  },
});

const crystal: RenderJobPayload = {
  fileName: "Al2O3.cif",
  scene: await Bun.file(`${import.meta.dir}/../public/examples/Al2O3.scene.json`).json() as SceneSpec,
  sourceSha256: "a".repeat(64),
  spec: { version: 1, export: { widthPx: 160, heightPx: 128, supersampling: 1, format: "png" } },
};
const doc = allPrimitives();
doc.meshes[0]!.opacity = 0.5;
doc.cylinders[0]!.shading = "unlit";
doc.arrows[0]!.shading = "unlit";
doc.background = "#123abc";
doc.fog = { start: 0.1, amount: 0.7 };
doc.labels = [{ ...label, anchor: [1, 0, 0], align: "center", offsetPx: [2, 3] }];
for (const valign of ["baseline", "middle", "top", "bottom"] as const) {
  doc.labels.push({ ...doc.labels[0]!, valign, text: "Co", fontSizePx: 40 });
}
const job = { kind: "document", fileName: "figure.json", document: doc } as const;
const stages: string[] = [];
await executeRenderJob(crystal);
const result = await executeRenderJob(job, { onStageChange(stage) { stages.push(stage); } });
await executeRenderJob({ ...crystal, kind: "crystal" });

doc.export.format = "pdf";
const pdf = await executeRenderJob(job);
const pdfDrawCount = draws.length;
const queue = [
  { job: { ...job, document: null }, jobToken: "invalid" },
  { job: { ...job, document: fixture({
    labels: [{ ...label, text: "🦊", offsetPx: [1000, 0] }],
    fog: doc.fog,
  }) }, jobToken: "valid" },
  { shutdown: true },
];
const uploads: unknown[] = [];
const worker = await runRenderWorkerLoop("session", {
  fetchFn: (async (url: string, options: RequestInit) => {
    if (url.endsWith("/next-job")) return Response.json(queue.shift());
    if (url.endsWith("/error")) uploads.push(JSON.parse(String(options.body)));
    else uploads.push(JSON.parse(String((options.body as FormData).get("meta"))));
    return new Response("ok");
  }) as typeof fetch,
});
await disposeOffscreenExportRenderer();
console.log(JSON.stringify({
  creates, resets, frames, draws3d, targets: targets.size, disposed, stages, draws, fontEvents, pdfDrawCount,
  png: result.meta, pdf: Buffer.from(await pdf.blob.arrayBuffer()).toString("base64"),
  pdfMeta: pdf.meta, uploads, worker,
}));
