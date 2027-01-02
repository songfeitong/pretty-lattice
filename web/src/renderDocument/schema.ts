import { Vector3 } from "three";

import { EXPORT_RENDER_DIMENSION_MAX, EXPORT_RENDER_PIXEL_MAX } from "../model/exportSettings";
import { cameraBasis } from "./basis";
import { validateDocumentLegend } from "./legendSchema";

export type Vec3 = [number, number, number];
export type HexColor = `#${string}`;

type Validator<T> = (value: unknown, path: string) => T;

function optional<T>(validate: Validator<T>) {
  return Object.assign((value: unknown, path: string) => validate(value, path), { optional: true as const });
}

function invalid(path: string, reason: string): never {
  throw new Error(`Invalid RenderDocument at ${path || "/"}: ${reason}.`);
}

// Validate in place. Copying hundreds of thousands of tuples would double
// peak memory before the GPU buffers are even allocated.
function object<Fields extends Record<string, Validator<unknown>>>(fields: Fields) {
  type OptionalKeys = {
    [K in keyof Fields]: Fields[K] extends { optional: true } ? K : never
  }[keyof Fields];
  type Shape = { [K in Exclude<keyof Fields, OptionalKeys>]: ReturnType<Fields[K]> }
    & { [K in OptionalKeys]?: ReturnType<Fields[K]> };
  const entries = Object.entries(fields);
  return (value: unknown, path: string): Shape => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      invalid(path, "expected an object");
    }
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(fields, key)) invalid(`${path}/${key}`, "unknown field");
    }
    for (const [key, validate] of entries) {
      const child = `${path}/${key}`;
      if (!Object.hasOwn(value, key)) {
        if ("optional" in validate) continue;
        invalid(child, "required field");
      }
      validate((value as Record<string, unknown>)[key], child);
    }
    return value as Shape;
  };
}

function array<T>(validate: Validator<T>, max = Infinity): Validator<T[]> {
  return (value, path) => {
    if (!Array.isArray(value)) invalid(path, "expected an array");
    if (value.length > max) invalid(path, `maximum count is ${max}`);
    for (let i = 0; i < value.length; i++) validate(value[i], `${path}/${i}`);
    return value;
  };
}

function nullable<T>(validate: Validator<T>): Validator<T | null> {
  return (value, path) => value === null ? null : validate(value, path);
}

function choice<const T extends string | number>(...options: T[]): Validator<T> {
  return (value, path) => {
    if (!options.includes(value as T)) invalid(path, `expected ${options.join(" or ")}`);
    return value as T;
  };
}

function finite(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) invalid(path, "expected a finite number");
  return value;
}

function numberWhere(test: (n: number) => boolean, description: string): Validator<number> {
  return (value, path) => {
    const n = finite(value, path);
    if (!test(n)) invalid(path, description);
    return n;
  };
}

const positive = numberWhere(n => n > 0, "must be positive");
const nonnegative = numberWhere(n => n >= 0, "must be nonnegative");
const fraction = numberWhere(n => n >= 0 && n <= 1, "must be in [0, 1]");
const pixels = numberWhere(n => Number.isInteger(n) && n >= 64 && n <= 6000, "expected an integer in [64, 6000]");

function vec3(value: unknown, path: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) invalid(path, "expected three coordinates");
  for (let i = 0; i < 3; i++) finite(value[i], `${path}/${i}`);
  return value as Vec3;
}

function hex(value: unknown, path: string): HexColor {
  if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value)) invalid(path, "expected #RRGGBB");
  return value as HexColor;
}

function sha256(value: unknown, path: string) {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) {
    invalid(path, "expected a lowercase SHA-256 digest");
  }
  return value;
}

const dimensions = { widthPx: pixels, heightPx: pixels };
const fit = object({ mode: choice("fit"), ...dimensions, paddingPx: nonnegative });
const fixed = object({ mode: choice("fixed"), ...dimensions, pixelsPerAngstrom: positive });

function frame(value: unknown, path: string) {
  if (value && typeof value === "object" && "mode" in value && value.mode === "fixed") {
    return fixed(value, path);
  }
  const result = fit(value, path);
  if (2 * result.paddingPx >= Math.min(result.widthPx, result.heightPx)) {
    invalid(`${path}/paddingPx`, "padding leaves no drawable area");
  }
  return result;
}

export const MATERIAL_PRESETS = [
  "modern-matte", "classic-matte", "glossy", "metallic", "2-5d", "2d",
] as const;
const materialPreset = choice(...MATERIAL_PRESETS);
export type MaterialPreset = ReturnType<typeof materialPreset>;
const material = optional(materialPreset);
const paint = { color: hex, opacity: fraction };
const shading = optional(choice("lit", "unlit"));
const solidPaint = { ...paint, shading, material };
const segment = { start: vec3, end: vec3 };
const stroke = { ...paint, widthPx: positive };
const meshPaint = {
  ...solidPaint,
  side: optional(choice("front", "double")),
  flatShading: optional((value, path) => {
    if (typeof value !== "boolean") invalid(path, "expected a boolean");
    return value;
  }),
};
const MAX_TRIANGLES = 500_000;
const MAX_BUFFERS = 64;
const MAX_BUFFER_BYTES = 32 * 1024 * 1024;
function edgePair(value: unknown, path: string): [number, number] {
  if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isSafeInteger)) {
    invalid(path, "expected two integer indices");
  }
  return value as [number, number];
}

function edgeKey(a: number, b: number) {
  return a < b ? `${a},${b}` : `${b},${a}`;
}

const mesh = object({
  vertices: array(vec3),
  triangles: array(vec3, MAX_TRIANGLES),
  normals: optional(array(vec3)),
  ...meshPaint,
  depthMode: choice("shell"),
  edges: nullable(object(stroke)),
  edgeIndices: optional(array(edgePair, 3 * MAX_TRIANGLES)),
});

const meshBuffer = object({
  sha256,
  layout: choice("p3f32-n3f32-i3u32-le"),
  meshOrigin: vec3,
  vertexCount: numberWhere(n => Number.isSafeInteger(n) && n >= 3, "expected an integer >= 3"),
  triangleCount: numberWhere(n => Number.isInteger(n) && n >= 1 && n <= MAX_TRIANGLES,
    "expected an integer in [1, 500000]"),
  ...meshPaint,
});
const sliceDimension = numberWhere(n => Number.isInteger(n) && n >= 1 && n <= 4096,
  "expected an integer in [1, 4096]");
const slicePlane = object({
  sha256,
  layout: choice("rgba8-srgb"),
  width: sliceDimension,
  height: sliceDimension,
  origin: vec3,
  u: vec3,
  v: vec3,
  opacity: fraction,
  filter: optional(choice("nearest", "linear")),
});

const documentSchema = object({
  version: choice(1),
  camera: object({ outward: vec3, up: vec3, target: vec3 }),
  frame,
  background: (value, path): "transparent" | HexColor => value === "transparent" ? value : hex(value, path),
  material: materialPreset,
  lighting: object({ intensityScale: nonnegative }),
  fog: nullable(object({ start: fraction, amount: fraction })),
  spheres: array(object({ center: vec3, radius: positive, ...solidPaint }), 100_000),
  cylinders: array(object({
    ...segment, radius: positive, startColor: hex, endColor: hex, opacity: fraction, shading, material,
  }), 250_000),
  arrows: array(object({
    ...segment, shaftRadius: positive, headRadius: positive, headLength: positive, ...solidPaint,
  }), 100_000),
  meshes: array(mesh),
  meshBuffers: optional(array(meshBuffer, MAX_BUFFERS)),
  slices: optional(array(slicePlane, MAX_BUFFERS)),
  lines: array(object({
    ...segment, ...stroke, dash: nullable(object({ length: positive, gap: positive })),
  }), 250_000),
  labels: array(object({
    anchor: vec3,
    offsetPx(value, path): [number, number] {
      if (!Array.isArray(value) || value.length !== 2) invalid(path, "expected two offsets");
      finite(value[0], path);
      finite(value[1], path);
      return value as [number, number];
    },
    text(value, path) {
      if (typeof value !== "string" || !value.length) invalid(path, "expected non-empty text");
      return value;
    },
    font: optional(sha256),
    fontSizePx: positive,
    ...paint,
    align: choice("left", "center", "right"),
    valign: optional(choice("baseline", "middle", "top", "bottom")),
  }), 10_000),
  legend: optional(validateDocumentLegend),
  export: object({
    format: choice("png", "pdf"),
    supersampling: choice(1, 2, 4),
    meshQuality: choice("low", "medium", "high", "xhigh"),
  }),
});

export type RenderDocument = ReturnType<typeof documentSchema>;
export type Shading = ReturnType<typeof shading>;
export type DocumentMesh = RenderDocument["meshes"][number];
export type MeshBuffer = ReturnType<typeof meshBuffer>;
export type SlicePlane = ReturnType<typeof slicePlane>;
export type DocumentLine = RenderDocument["lines"][number];
export type DocumentLabel = RenderDocument["labels"][number];
export type Stroke = NonNullable<DocumentMesh["edges"]> & { dash?: DocumentLine["dash"] };
export const MAX_LINE_STYLE_BATCHES = 256;

export function isVisible({ opacity }: { opacity: number }): boolean {
  return opacity > 0.0001;
}

export function lineStyleKey({ widthPx, dash, opacity }: Stroke): string {
  return [widthPx, dash?.length, dash?.gap, opacity < 1].join(":");
}

export function documentBufferSizes(doc: RenderDocument) {
  const sizes = new Map<string, number>();
  let total = 0;
  function add(id: string, size: number, path: string) {
    if (!Number.isSafeInteger(size) || size > MAX_BUFFER_BYTES) invalid(path, "buffer exceeds 32 MiB");
    if (sizes.has(id)) {
      if (sizes.get(id) !== size) invalid(path, "conflicting sizes for the same buffer");
      return;
    }
    sizes.set(id, size);
    if (sizes.size > MAX_BUFFERS) invalid(path, "maximum number of distinct buffers is 64");
    total += size;
    if (total > MAX_BUFFER_BYTES) invalid(path, "total buffer budget exceeds 32 MiB");
  }
  doc.meshBuffers?.forEach(({ sha256, vertexCount, triangleCount }, i) => {
    add(sha256, 24 * vertexCount + 12 * triangleCount, `/meshBuffers/${i}`);
  });
  const meshes = new Set(sizes.keys());
  doc.slices?.forEach(({ sha256, width, height }, i) => {
    if (meshes.has(sha256)) invalid(`/slices/${i}/sha256`, "a mesh buffer cannot also be a slice");
    add(sha256, 4 * width * height, `/slices/${i}`);
  });
  return sizes;
}

export function validateRenderDocument(value: unknown): RenderDocument {
  const doc = documentSchema(value, "");
  cameraBasis(doc.camera.outward, doc.camera.up);
  const fonts = new Set<string>();
  doc.labels.forEach(({ font }, index) => {
    if (font) fonts.add(font);
    if (fonts.size > 16) invalid(`/labels/${index}/font`, "maximum number of distinct custom fonts is 16");
  });
  if (doc.legend?.font) {
    fonts.add(doc.legend.font);
    if (fonts.size > 16) invalid("/legend/font", "maximum number of distinct custom fonts is 16");
  }

  const w = doc.frame.widthPx * doc.export.supersampling;
  const h = doc.frame.heightPx * doc.export.supersampling;
  if (w > EXPORT_RENDER_DIMENSION_MAX || h > EXPORT_RENDER_DIMENSION_MAX || w * h > EXPORT_RENDER_PIXEL_MAX) {
    invalid("/export/supersampling", "render pixel budget exceeded");
  }

  for (const key of ["cylinders", "arrows", "lines"] as const) {
    doc[key].forEach((item, index) => {
      const { start, end } = item;
      const length = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2]);
      if (length < 1e-10) invalid(`/${key}/${index}`, "segment is shorter than 1e-10");
      if ("headLength" in item && item.headLength >= length) {
        invalid(`/arrows/${index}/headLength`, "must be shorter than the arrow");
      }
    });
  }

  const styles = new Set<string>();
  function checkStyle(stroke: Stroke, path: string) {
    if (!isVisible(stroke)) return;
    styles.add(lineStyleKey(stroke));
    if (styles.size > MAX_LINE_STYLE_BATCHES) {
      invalid(path, `maximum number of distinct line styles is ${MAX_LINE_STYLE_BATCHES}`);
    }
  }
  doc.lines.forEach((line, index) => checkStyle(line, `/lines/${index}`));

  const ab = new Vector3();
  const ac = new Vector3();
  let count = 0;
  doc.meshes.forEach(({ vertices, triangles, edges, edgeIndices, normals, flatShading }, index) => {
    if (normals) {
      const path = `/meshes/${index}`;
      if (flatShading) invalid(`${path}/flatShading`, "flat shading conflicts with explicit normals");
      if (normals.length !== vertices.length) invalid(`${path}/normals`, "expected one normal per vertex");
      normals.forEach((normal, i) => {
        if (Math.hypot(...normal) <= 1e-12) invalid(`${path}/normals/${i}`, "normal is too short");
      });
    }
    if (edges && triangles.length) checkStyle(edges, `/meshes/${index}/edges`);
    count += triangles.length;
    if (count > MAX_TRIANGLES) invalid("/meshes", "total triangle budget exceeded");
    const edgePath = `/meshes/${index}/edgeIndices`;
    if (edgeIndices && (!edges || !edgeIndices.length || edgeIndices.length > 3 * triangles.length)) {
      invalid(edgePath, "expected an edge style and triangle edges");
    }
    const pending = edgeIndices && new Set(edgeIndices.map(([a, b]) => edgeKey(a, b)));
    if (pending && pending.size !== edgeIndices!.length) invalid(edgePath, "duplicate edge");
    triangles.forEach(([a, b, c], i) => {
      if (a === b || b === c || a === c ||
          ![a, b, c].every(v => Number.isInteger(v) && v >= 0 && v < vertices.length)) {
        invalid(`/meshes/${index}/triangles/${i}`, "expected three distinct in-bounds integer indices");
      }
      const origin = vertices[a]!;
      const second = vertices[b]!;
      const third = vertices[c]!;
      ab.set(second[0] - origin[0], second[1] - origin[1], second[2] - origin[2]);
      ac.set(third[0] - origin[0], third[1] - origin[1], third[2] - origin[2]);
      const normal = ab.cross(ac);
      if (normal.x === 0 && normal.y === 0 && normal.z === 0) {
        invalid(`/meshes/${index}/triangles/${i}`, "degenerate triangle");
      }
      if (pending?.size) {
        pending.delete(edgeKey(a, b));
        pending.delete(edgeKey(b, c));
        pending.delete(edgeKey(c, a));
      }
    });
    if (pending?.size) invalid(edgePath, "expected edges of the supplied triangles");
  });
  doc.meshBuffers?.forEach(({ triangleCount }, i) => {
    count += triangleCount;
    if (count > MAX_TRIANGLES) invalid(`/meshBuffers/${i}/triangleCount`, "total triangle budget exceeded");
  });
  doc.slices?.forEach(({ u, v }, i) => {
    const normal = ab.set(...u).cross(ac.set(...v));
    if (!(Math.hypot(normal.x, normal.y, normal.z) > 1e-10)) invalid(`/slices/${i}`, "degenerate slice plane");
  });
  documentBufferSizes(doc);
  return doc;
}
