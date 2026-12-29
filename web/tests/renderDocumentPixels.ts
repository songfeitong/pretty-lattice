import { prepareRenderDocument } from "../src/renderDocument/projection";
import { renderDocumentCanvas } from "../src/renderDocument/RenderDocumentScene";
import { disposeOffscreenExportRenderer } from "../src/scene/exportRenderer";
import { tiltedPlane } from "./renderDocumentFixture";

async function pixels(doc: ReturnType<typeof tiltedPlane>) {
  const canvas = await renderDocumentCanvas(prepareRenderDocument(doc));
  return canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
}

function center(data: Uint8ClampedArray, x: number) {
  const i = 4 * (100 * 321 + 160 + 70 * x);
  return Array.from(data.subarray(i, i + 4));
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
  });
} catch (error) {
  result.textContent = JSON.stringify({ error: String(error) });
} finally {
  await disposeOffscreenExportRenderer();
  document.body.replaceChildren(result);
}
