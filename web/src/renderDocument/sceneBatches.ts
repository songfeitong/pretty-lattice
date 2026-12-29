import { buildLineBatch, lineSegments, type Segment } from "./lineBatches";
import { dot, localPoint, type PreparedRenderDocument } from "./projection";
import { isVisible, lineStyleKey, type DocumentMesh, type RenderDocument, type Vec3 } from "./schema";
import { buildSolidBatch, tubeParts, type SolidBatch, type SolidRun, type Tube } from "./solidBatches";

type Sphere = RenderDocument["spheres"][number];
type Item = { depth: number } & (
  | { kind: "sphere"; value: Sphere }
  | { kind: "cylinder" | "arrow"; value: Tube }
  | { kind: "mesh"; value: DocumentMesh }
  | { kind: "line"; value: Segment; key: string }
);

type Run = SolidRun | { kind: "line"; items: Segment[]; key: string };

function transparentRuns(items: Item[]) {
  // Stable sort preserves document order at equal depth, with edges after faces.
  items.sort((a, b) => a.depth - b.depth);
  const runs: Run[] = [];
  for (const item of items) {
    const last = runs.at(-1);
    switch (item.kind) {
      case "sphere":
        if (last?.kind === item.kind) last.items.push(item.value);
        else runs.push({ kind: item.kind, items: [item.value] });
        break;
      case "cylinder":
      case "arrow":
        if (last?.kind === item.kind) last.items.push(item.value);
        else runs.push({ kind: item.kind, items: [item.value] });
        break;
      case "mesh":
        if (last?.kind === item.kind) last.items.push(item.value);
        else runs.push({ kind: item.kind, items: [item.value] });
        break;
      case "line":
        if (last?.kind === item.kind && last.key === item.key) last.items.push(item.value);
        else runs.push({ kind: item.kind, key: item.key, items: [item.value] });
    }
  }
  return runs;
}

export function buildSceneBatches(prepared: PreparedRenderDocument) {
  const { document: doc, origin, projection: { outward } } = prepared;
  const spheres: Sphere[] = [];
  const tubes: Tube[] = [];
  const meshes: DocumentMesh[] = [];
  const strokes = new Map<string, Segment[]>();
  const transparent: Item[] = [];
  const depth = (point: Vec3) => dot(localPoint(point, origin), outward);

  for (const sphere of doc.spheres) {
    if (!isVisible(sphere)) continue;
    if (sphere.opacity >= 1) spheres.push(sphere);
    else transparent.push({ kind: "sphere", value: sphere, depth: depth(sphere.center) });
  }
  for (const tube of tubeParts(prepared)) {
    if (tube.opacity >= 1) tubes.push(tube);
    else transparent.push({
      kind: tube.kind, value: tube, depth: (dot(tube.start, outward) + dot(tube.end, outward)) / 2,
    });
  }
  for (const mesh of doc.meshes) {
    if (!isVisible(mesh) || !mesh.triangles.length) continue;
    if (mesh.opacity >= 1) meshes.push(mesh);
    else {
      const indices = new Set<number>();
      for (const triangle of mesh.triangles) for (const index of triangle) indices.add(index);
      let sum = 0;
      for (const index of indices) sum += depth(mesh.vertices[index]!);
      transparent.push({ kind: "mesh", value: mesh, depth: sum / indices.size });
    }
  }
  for (const segment of lineSegments(prepared)) {
    const key = lineStyleKey(segment.style);
    if (segment.style.opacity >= 1) {
      const group = strokes.get(key);
      if (group) group.push(segment);
      else strokes.set(key, [segment]);
    } else {
      transparent.push({
        kind: "line", key, value: segment,
        depth: (dot(segment.start, outward) + dot(segment.end, outward)) / 2,
      });
    }
  }

  const solids: SolidBatch[] = [];
  const lines: ReturnType<typeof buildLineBatch>[] = [];
  function emit(run: Run, order: number) {
    if (!run.items.length) return;
    if (run.kind === "line") {
      const line = buildLineBatch(run.items, doc.export.supersampling);
      line.renderOrder = order;
      lines.push(line);
    } else {
      const batch = buildSolidBatch(run, prepared, order > 0);
      batch.mesh.renderOrder = order;
      solids.push(batch);
    }
  }
  emit({ kind: "sphere", items: spheres }, 0);
  emit({ kind: "cylinder", items: tubes }, 0);
  emit({ kind: "mesh", items: meshes }, 0);
  for (const [key, items] of strokes) emit({ kind: "line", key, items }, 0);
  transparentRuns(transparent).forEach((run, i) => emit(run, i + 1));
  function dispose() {
    for (const { mesh } of solids) mesh.dispose();
    for (const line of lines) {
      line.geometry.dispose();
      line.material.dispose();
    }
  }
  return { solids, lines, dispose };
}
