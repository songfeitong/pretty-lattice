import { Color, InstancedBufferAttribute } from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";

import { extractPolyhedronEdgePositions } from "../scene/BatchedPolyhedra";
import { isVisible, localPoint, type PreparedRenderDocument } from "./projection";
import type { DocumentLine } from "./schema";
import { meshPositions } from "./solidBatches";

type Stroke = Pick<DocumentLine, "color" | "widthPx" | "opacity" | "dash">;

interface LineBatch {
  style: Stroke;
  edges: boolean;
  positions: number[];
  colors: number[];
  opacities: number[];
  lengths: number[];
}

function createLine(batch: LineBatch, supersampling: number) {
  const { style, positions, colors, opacities, lengths, edges } = batch;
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
    depthWrite: false,
    transparent: edges || style.opacity < 1,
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
      material.fragmentShader.replace("float alpha = opacity;", "float alpha = opacity * vOpacity;");
  }
  const line = new LineSegments2(geometry, material);
  line.renderOrder = edges ? 2 : 1;
  return line;
}

export function buildLineBatches({ document: doc, origin }: PreparedRenderDocument) {
  const groups = new Map<string, LineBatch>();
  const color = new Color();
  function append(style: Stroke, positions: number[], edges: boolean) {
    const { widthPx, dash, opacity } = style;
    const key = [edges, widthPx, dash?.length, dash?.gap, opacity < 1].join(":");
    let batch = groups.get(key);
    if (!batch) {
      batch = { style, edges, positions: [], colors: [], opacities: [], lengths: [] };
      groups.set(key, batch);
    }
    const { r, g, b } = color.set(style.color);
    for (let i = 0; i < positions.length; i += 6) {
      const x = positions[i]!, y = positions[i + 1]!, z = positions[i + 2]!;
      const u = positions[i + 3]!, v = positions[i + 4]!, w = positions[i + 5]!;
      batch.positions.push(x, y, z, u, v, w);
      batch.colors.push(r, g, b, r, g, b);
      if (opacity < 1) batch.opacities.push(opacity);
      if (dash) batch.lengths.push(Math.hypot(u - x, v - y, w - z));
    }
  }
  for (const line of doc.lines) {
    if (!isVisible(line)) continue;
    append(line, [...localPoint(line.start, origin), ...localPoint(line.end, origin)], false);
  }
  for (const mesh of doc.meshes) {
    if (!mesh.edges || !isVisible(mesh.edges)) continue;
    const positions = extractPolyhedronEdgePositions(meshPositions(mesh, origin), mesh.triangles.flat());
    if (positions.length) append({ ...mesh.edges, dash: null }, positions, true);
  }
  return Array.from(groups.values(), batch => createLine(batch, doc.export.supersampling));
}
