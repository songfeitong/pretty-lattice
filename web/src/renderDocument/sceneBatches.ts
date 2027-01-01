import { buildLineBatch, lineSegments, type Segment } from "./lineBatches";
import type { PreparedRenderDocument } from "./projection";
import { isVisible, lineStyleKey, MATERIAL_PRESETS, type MaterialPreset, type RenderDocument } from "./schema";
import {
  buildSolidBatch, effectiveMaterial, tubeParts, type SolidBatch, type SolidGroup, type Tube,
} from "./solidBatches";
import { buildSurfaceMeshes } from "./surfaceMeshes";

function solidBuckets() {
  return {
    spheres: [] as RenderDocument["spheres"],
    cylinders: [] as Tube[],
    arrows: [] as Tube[],
    meshes: new Map<string, RenderDocument["meshes"]>(),
  };
}

function buckets() {
  const byMaterial = new Map<MaterialPreset, ReturnType<typeof solidBuckets>>(
    MATERIAL_PRESETS.map(preset => [preset, solidBuckets()]),
  );
  return {
    byMaterial,
    strokes: new Map<string, Segment[]>(),
  };
}

function buildPass(items: ReturnType<typeof buckets>, prepared: PreparedRenderDocument, transparent: boolean) {
  const solids: SolidBatch[] = [];
  for (const preset of MATERIAL_PRESETS) {
    const group = items.byMaterial.get(preset)!;
    function emit(batch: SolidGroup) {
      if (batch.items.length) solids.push(buildSolidBatch(batch, preset, prepared, transparent));
    }
    emit({ kind: "sphere", items: group.spheres });
    emit({ kind: "cylinder", items: group.cylinders });
    emit({ kind: "arrow", items: group.arrows });
    for (const meshes of group.meshes.values()) emit({ kind: "mesh", items: meshes });
  }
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
    if (isVisible(sphere)) pass(sphere).byMaterial.get(effectiveMaterial(sphere, doc.material))!.spheres.push(sphere);
  }
  for (const tube of tubeParts(prepared)) {
    const group = pass(tube).byMaterial.get(tube.material)!;
    (tube.kind === "arrow" ? group.arrows : group.cylinders).push(tube);
  }
  for (const mesh of doc.meshes) {
    if (!isVisible(mesh) || !mesh.triangles.length) continue;
    const { meshes } = pass(mesh).byMaterial.get(effectiveMaterial(mesh, doc.material))!;
    const key = [mesh.side ?? "double", mesh.flatShading ?? false].join(":");
    const group = meshes.get(key);
    if (group) group.push(mesh);
    else meshes.set(key, [mesh]);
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
  // Convex front faces contribute at most one layer per instance. A single
  // double-sided mesh can fold back over itself once per triangle.
  const surfaces = buildSurfaceMeshes(prepared);
  let maxTransparentLayers = surfaces.maxTransparentLayers;
  for (const { target, mesh } of transparent.solids) {
    maxTransparentLayers += target === "polyhedron" ? mesh.geometry.index!.count / 3 : mesh.instanceCount;
  }
  for (const line of transparent.lines) maxTransparentLayers += line.geometry.instanceCount;
  function dispose() {
    surfaces.dispose();
    for (const { solids, lines } of [opaque, transparent]) {
      for (const { mesh } of solids) mesh.dispose();
      for (const line of lines) {
        line.geometry.dispose();
        line.material.dispose();
      }
    }
  }
  const passes = [
    { ...opaque, direct: surfaces.opaque, peel: false },
    { ...transparent, direct: surfaces.transparent, peel: true },
  ];
  const hasLitObjects = passes.some(p =>
    p.solids.some(s => s.material !== "2d")
    || p.direct.meshes.some(({ item }) => effectiveMaterial(item, doc.material) !== "2d"),
  );
  return { opaque, transparent, passes, maxTransparentLayers, hasLitObjects, dispose };
}
