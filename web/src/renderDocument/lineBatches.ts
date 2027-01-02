import { Color, InstancedBufferAttribute, NoBlending } from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";

import { extractPolyhedronEdgePositions } from "../scene/BatchedPolyhedra";
import { localPoint, type PreparedRenderDocument } from "./projection";
import { isVisible, lineStyleKey, type Stroke, type Vec3 } from "./schema";
import { meshPositions } from "./solidBatches";

export interface Segment {
  style: Stroke;
  start: Vec3;
  end: Vec3;
}

const MAX_EDGE_DEDUP_TOLERANCE_WORLD = 1e-4;
const MAX_EDGE_DEDUP_TOLERANCE_PX = 0.05;

function pointsWithin(a: Vec3, b: Vec3, tolSq: number): boolean {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz <= tolSq;
}

function segmentsCoincide(aStart: Vec3, aEnd: Vec3, bStart: Vec3, bEnd: Vec3, tolSq: number): boolean {
  return (
    (pointsWithin(aStart, bStart, tolSq) && pointsWithin(aEnd, bEnd, tolSq)) ||
    (pointsWithin(aStart, bEnd, tolSq) && pointsWithin(aEnd, bStart, tolSq))
  );
}

export function* lineSegments(prepared: PreparedRenderDocument): Generator<Segment> {
  const { document: doc, origin, projection } = prepared;
  for (const line of doc.lines) {
    if (!isVisible(line)) continue;
    yield { style: line, start: localPoint(line.start, origin), end: localPoint(line.end, origin) };
  }
  // Keep cross-mesh deduplication below both 1e-4 Å and 0.05 px so high-zoom
  // scenes never merge visibly distinct edges, and verify actual endpoint distance.
  const tol = Math.min(
    MAX_EDGE_DEDUP_TOLERANCE_WORLD,
    MAX_EDGE_DEDUP_TOLERANCE_PX / Math.max(1, projection.pixelsPerAngstrom),
  );
  const tolSq = tol * tol;
  const invCell = 1 / tol;
  const seenByStyle = new Map<string, Map<string, Array<[Vec3, Vec3]>>>();

  for (const mesh of doc.meshes) {
    if (!mesh.edges || !isVisible(mesh.edges) || !mesh.triangles.length) continue;
    const styleKey = `${lineStyleKey(mesh.edges)}|${mesh.edges.color.toLowerCase()}|${mesh.edges.opacity}`;
    let buckets = seenByStyle.get(styleKey);
    if (!buckets) {
      buckets = new Map();
      seenByStyle.set(styleKey, buckets);
    }
    // A fixed cage can flex without gaining a diagonal across a polygonal face.
    const p = mesh.edgeIndices
      ? mesh.edgeIndices.flatMap(([a, b]) => [
          ...localPoint(mesh.vertices[a]!, origin), ...localPoint(mesh.vertices[b]!, origin),
        ])
      : extractPolyhedronEdgePositions(meshPositions(mesh, origin), mesh.triangles.flat());
    for (let i = 0; i < p.length; i += 6) {
      const start: Vec3 = [p[i]!, p[i + 1]!, p[i + 2]!];
      const end: Vec3 = [p[i + 3]!, p[i + 4]!, p[i + 5]!];
      const cx = Math.floor(((start[0] + end[0]) * 0.5) * invCell);
      const cy = Math.floor(((start[1] + end[1]) * 0.5) * invCell);
      const cz = Math.floor(((start[2] + end[2]) * 0.5) * invCell);
      let duplicate = false;
      search: for (let dx = -1; dx <= 1; dx += 1) {
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dz = -1; dz <= 1; dz += 1) {
            const entries = buckets.get(`${cx + dx},${cy + dy},${cz + dz}`);
            if (!entries) continue;
            for (const [prevStart, prevEnd] of entries) {
              if (segmentsCoincide(start, end, prevStart, prevEnd, tolSq)) {
                duplicate = true;
                break search;
              }
            }
          }
        }
      }
      if (duplicate) continue;
      const cellKey = `${cx},${cy},${cz}`;
      const list = buckets.get(cellKey);
      if (list) list.push([start, end]);
      else buckets.set(cellKey, [[start, end]]);
      yield { style: mesh.edges, start, end };
    }
  }
}

export function buildLineBatch(segments: Segment[], supersampling: number) {
  const style = segments[0]!.style;
  const positions: number[] = [];
  const colors: number[] = [];
  const opacities: number[] = [];
  const lengths: number[] = [];
  const color = new Color();
  for (const { start, end, style: stroke } of segments) {
    positions.push(...start, ...end);
    const { r, g, b } = color.set(stroke.color);
    colors.push(r, g, b, r, g, b);
    if (stroke.opacity < 1) opacities.push(stroke.opacity);
    if (stroke.dash) lengths.push(Math.hypot(...localPoint(end, start)));
  }
  const geometry = new LineSegmentsGeometry();
  geometry.setPositions(positions);
  geometry.setColors(colors);
  if (style.dash) {
    // Independent segments restart their dash pattern, unlike a polyline.
    geometry.setAttribute("instanceDistanceStart", new InstancedBufferAttribute(new Float32Array(lengths.length), 1));
    geometry.setAttribute("instanceDistanceEnd", new InstancedBufferAttribute(new Float32Array(lengths), 1));
  }
  const material = new LineMaterial({
    vertexColors: true,
    toneMapped: false,
    linewidth: style.widthPx * supersampling,
    worldUnits: false,
    depthTest: true,
    depthWrite: true,
    blending: NoBlending,
    fog: true,
    dashed: !!style.dash,
    ...(style.dash && { dashScale: 1, dashSize: style.dash.length, gapSize: style.dash.gap }),
  });
  if (style.opacity < 1) {
    // LineMaterial has per-instance RGB only. Keep varying alpha in one draw.
    geometry.setAttribute("instanceOpacity", new InstancedBufferAttribute(new Float32Array(opacities), 1));
    material.vertexShader = "attribute float instanceOpacity; varying float vOpacity;\n" +
      material.vertexShader.replace("void main() {", "void main() { vOpacity = instanceOpacity;");
    material.fragmentShader = "varying float vOpacity;\n" +
      material.fragmentShader.replace("float alpha = opacity;", "float alpha = opacity * vOpacity; if (alpha <= 0.0001) discard;");
  }
  return new LineSegments2(geometry, material);
}
