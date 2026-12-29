import { executeRenderJob } from "../src/render/executeRenderJob";
import { prepareRenderDocument } from "../src/renderDocument/projection";
import { renderDocumentCanvas } from "../src/renderDocument/RenderDocumentScene";
import type { DocumentMesh } from "../src/renderDocument/schema";
import { disposeOffscreenExportRenderer } from "../src/scene/exportRenderer";
import { fixture, tiltedPlane } from "./renderDocumentFixture";

async function pixels(doc: ReturnType<typeof tiltedPlane>) {
  const canvas = await renderDocumentCanvas(prepareRenderDocument(doc));
  return canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
}

function center(data: Uint8ClampedArray, x: number) {
  const i = 4 * (100 * 321 + 160 + 70 * x);
  return Array.from(data.subarray(i, i + 4));
}

async function mixedShading(peel: boolean) {
  const color = "#21918c";
  const tube = { shading: "unlit", radius: 0.15, startColor: color, endColor: color, opacity: 1 } as const;
  const data = await pixels(fixture({
    frame: { mode: "fixed", widthPx: 321, heightPx: 201, pixelsPerAngstrom: 70 },
    cylinders: [
      { ...tube, start: [-1.5, 0, 0], end: [-0.5, 0, 0] },
      { ...tube, start: [1, -0.5, -0.5], end: [1, 0.5, 0.5] },
    ],
    spheres: [
      { center: [0, 0, 0], radius: 0.4, color, opacity: 1 },
      { center: [0, 1, 0], radius: 0.2, color, opacity: peel ? 0.5 : 0 },
    ],
  }));
  return {
    left: center(data, -1), right: center(data, 1),
    sphere: center(data, 0), edge: center(data, -0.3),
  };
}

async function planes(count: number, occluded = false) {
  const meshes = Array.from({ length: count }, (_, z): DocumentMesh => ({
    vertices: [[-1, -1, z], [1, -1, z], [1, 1, z], [-1, 1, z]],
    triangles: [[0, 1, 2], [0, 2, 3]], depthMode: "shell", edges: null,
    color: z ? "#00ff00" : "#ff0000", shading: "unlit", opacity: occluded && z === 1 ? 1 : 0.2,
  }));
  const result = await executeRenderJob({
    kind: "document", fileName: "planes.json", document: fixture({ spheres: [], meshes }),
  });
  return result.meta.warnings;
}

const result = document.createElement("pre");
try {
  const doc = tiltedPlane(false);
  const a = await pixels(doc);
  const b = await pixels(tiltedPlane(true));
  // Sphere fronts just 0.02 Å behind and ahead of the plane at their centers.
  doc.spheres[0]!.center[2] = -1.22;
  doc.spheres[1]!.center[2] = 0.82;
  const close = await pixels(doc);
  result.textContent = JSON.stringify({
    left: center(a, -1), right: center(a, 1), identical: a.every((v, i) => v === b[i]),
    closeLeft: center(close, -1), closeRight: center(close, 1),
    mixed: [await mixedShading(false), await mixedShading(true)],
    eight: await planes(8), nine: await planes(9), occluded: await planes(10, true),
  });
} catch (error) {
  result.textContent = JSON.stringify({ error: String(error) });
} finally {
  await disposeOffscreenExportRenderer();
  document.body.replaceChildren(result);
}
