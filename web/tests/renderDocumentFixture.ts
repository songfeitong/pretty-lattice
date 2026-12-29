import type { RenderDocument, Vec3 } from "../src/renderDocument/schema";

export const paint = { color: "#123abc", opacity: 1 } as const;
export const start: Vec3 = [0, 0, 0];
export const end: Vec3 = [2, 0, 0];
export const line = { start, end, ...paint, widthPx: 1, dash: null };
export const label = {
  ...paint, text: "Geist", align: "left", anchor: start, offsetPx: [0, 0], fontSizePx: 14,
} satisfies RenderDocument["labels"][number];

export function fixture(overrides: Partial<RenderDocument> = {}): RenderDocument {
  return {
    version: 1,
    camera: { outward: [0, 0, 1], up: [0, 1, 0], target: start },
    frame: { mode: "fit", widthPx: 301, heightPx: 201, paddingPx: 10 },
    background: "transparent",
    material: "modern-matte",
    lighting: { intensityScale: 1 },
    fog: null,
    spheres: [{ center: start, radius: 1, ...paint }],
    cylinders: [],
    arrows: [],
    lines: [],
    meshes: [],
    labels: [],
    export: { format: "png", supersampling: 1, meshQuality: "low" },
    ...overrides,
  };
}

export function allPrimitives(): RenderDocument {
  return fixture({
    cylinders: [{ start, end, radius: 0.2, startColor: "#00ffff", endColor: "#ff00aa", opacity: 0.55 }],
    arrows: [{ start, end, ...paint, shaftRadius: 0.1, headRadius: 0.3, headLength: 0.5 }],
    meshes: [{
      vertices: [start, end, [2, 1, 0], [0, 1, 0]], triangles: [[0, 1, 2], [0, 2, 3]],
      ...paint, depthMode: "shell", edges: { ...paint, widthPx: 2 },
    }],
    lines: [line],
    labels: [label],
  });
}

export function tiltedPlane(flip: boolean) {
  return fixture({
    frame: { mode: "fixed", widthPx: 321, heightPx: 201, pixelsPerAngstrom: 70 },
    material: "2d",
    spheres: [
      { center: [-1, 0, -0.3], radius: 0.2, color: "#00ff00", opacity: 0.5 },
      { center: [1, 0, 0.3], radius: 0.2, color: "#00ff00", opacity: 0.5 },
    ],
    meshes: [{
      vertices: [[-2, -1, -2], [2, -1, 2], [2, 1, 2], [-2, 1, -2], [0, 0, 1e6]],
      triangles: flip ? [[0, 1, 3], [1, 2, 3]] : [[0, 1, 2], [0, 2, 3]],
      color: "#ff0000", opacity: 0.5, depthMode: "shell", edges: null,
    }],
  });
}
