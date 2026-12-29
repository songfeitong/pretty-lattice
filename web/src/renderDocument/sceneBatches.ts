import { buildLineBatch, lineSegments, type Segment } from "./lineBatches";
import type { PreparedRenderDocument } from "./projection";
import { isVisible, lineStyleKey, type RenderDocument } from "./schema";
import { buildSolidBatch, tubeParts, type SolidBatch, type SolidGroup, type Tube } from "./solidBatches";

function buckets() {
  return {
    spheres: [] as RenderDocument["spheres"],
    cylinders: [] as Tube[],
    arrows: [] as Tube[],
    meshes: [] as RenderDocument["meshes"],
    strokes: new Map<string, Segment[]>(),
  };
}

function buildPass(items: ReturnType<typeof buckets>, prepared: PreparedRenderDocument, transparent: boolean) {
  const solids: SolidBatch[] = [];
  function emit(group: SolidGroup) {
    if (group.items.length) solids.push(buildSolidBatch(group, prepared, transparent));
  }
  emit({ kind: "sphere", items: items.spheres });
  emit({ kind: "cylinder", items: items.cylinders });
  emit({ kind: "arrow", items: items.arrows });
  emit({ kind: "mesh", items: items.meshes });
  const lines = Array.from(items.strokes.values(), segments =>
    buildLineBatch(segments, prepared.document.export.supersampling));
  return { solids, lines };
}

export function buildSceneBatches(prepared: PreparedRenderDocument) {
  const { document: doc } = prepared;
  const solid = buckets();
  const translucent = buckets();
  const pass = ({ opacity }: { opacity: number }) => opacity < 1 ? translucent : solid;

  for (const sphere of doc.spheres) {
    if (isVisible(sphere)) pass(sphere).spheres.push(sphere);
  }
  for (const tube of tubeParts(prepared)) {
    const group = pass(tube);
    (tube.kind === "arrow" ? group.arrows : group.cylinders).push(tube);
  }
  for (const mesh of doc.meshes) {
    if (isVisible(mesh) && mesh.triangles.length) pass(mesh).meshes.push(mesh);
  }
  for (const segment of lineSegments(prepared)) {
    const { strokes } = pass(segment.style);
    const key = lineStyleKey(segment.style);
    const group = strokes.get(key);
    if (group) group.push(segment);
    else strokes.set(key, [segment]);
  }

  const opaque = buildPass(solid, prepared, false);
  const transparent = buildPass(translucent, prepared, true);
  function dispose() {
    for (const { solids, lines } of [opaque, transparent]) {
      for (const { mesh } of solids) mesh.dispose();
      for (const line of lines) {
        line.geometry.dispose();
        line.material.dispose();
      }
    }
  }
  return { opaque, transparent, dispose };
}
