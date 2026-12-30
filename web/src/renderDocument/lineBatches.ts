import { Color, InstancedBufferAttribute, NoBlending } from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";

import {
  extractPolyhedronEdgePositions,
  polyhedronEdgeSegmentKey,
} from "../scene/BatchedPolyhedra";
import { localPoint, type PreparedRenderDocument } from "./projection";
import { isVisible, lineStyleKey, type Stroke, type Vec3 } from "./schema";
import { meshPositions } from "./solidBatches";

export interface Segment {
  style: Stroke;
  start: Vec3;
  end: Vec3;
}

export function* lineSegments({ document: doc, origin }: PreparedRenderDocument): Generator<Segment> {
  for (const line of doc.lines) {
    if (!isVisible(line)) continue;
    yield { style: line, start: localPoint(line.start, origin), end: localPoint(line.end, origin) };
  }
  const seenMeshEdges = new Set<string>();
  for (const mesh of doc.meshes) {
    if (!mesh.edges || !isVisible(mesh.edges) || !mesh.triangles.length) continue;
    const styleKey = `${lineStyleKey(mesh.edges)}|${mesh.edges.color.toLowerCase()}|${mesh.edges.opacity}`;
    const p = extractPolyhedronEdgePositions(meshPositions(mesh, origin), mesh.triangles.flat());
    for (let i = 0; i < p.length; i += 6) {
      const x0 = p[i]!;
      const y0 = p[i + 1]!;
      const z0 = p[i + 2]!;
      const x1 = p[i + 3]!;
      const y1 = p[i + 4]!;
      const z1 = p[i + 5]!;
      const edgeKey = `${styleKey}|${polyhedronEdgeSegmentKey(x0, y0, z0, x1, y1, z1)}`;
      if (seenMeshEdges.has(edgeKey)) continue;
      seenMeshEdges.add(edgeKey);
      yield {
        style: mesh.edges,
        start: [x0, y0, z0],
        end: [x1, y1, z1],
      };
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
