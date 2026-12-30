import { expect, test } from "bun:test";
import { validateRenderDocument } from "../src/renderDocument/schema";
import { allPrimitives, fixture, label, line, start } from "./renderDocumentFixture";

test("label.font is an optional lowercase SHA-256 digest with a 16-font document budget", () => {
  const digest = "a0123456789bcdef".repeat(4);
  for (const font of [null, undefined, false, 1, [digest], "", "./font.ttf",
    digest.toUpperCase(), digest.slice(1), digest + "a", "g".repeat(64)]) {
    expect(() => validateRenderDocument({ ...fixture(), labels: [{ ...label, font }] }))
      .toThrow("/labels/0/font");
  }
  const labels = Array.from({ length: 16 }, (_, i) => ({ ...label, font: i.toString(16).repeat(64) }));
  const doc = fixture({ labels: [label, ...labels, ...labels] });
  expect(validateRenderDocument(doc)).toBe(doc);
  doc.labels.push({ ...label, font: digest });
  expect(() => validateRenderDocument(doc)).toThrow("/labels/33/font");
});

test("accepts the complete wire shape and only the three nullable fields", () => {
  const doc = allPrimitives();
  doc.meshes[0]!.edges = null;
  expect(validateRenderDocument(doc)).toEqual(doc);
  for (const field of Object.keys(doc).filter(key => key !== "fog")) {
    expect(() => validateRenderDocument({ ...doc, [field]: null })).toThrow(`/${field}`);
  }
  for (const version of [true, 0, "1", 1.5, 2]) {
    expect(() => validateRenderDocument({ ...doc, version })).toThrow("/version");
  }
  expect(() => validateRenderDocument({ ...doc, extra: 1 })).toThrow("/extra");
  expect(() => validateRenderDocument({ ...doc, lines: [{ ...line, cap: null }] })).toThrow("/lines/0/cap");
  expect(() => validateRenderDocument({ ...doc, lines: [{ ...line, dash: undefined }] })).toThrow("/dash");
  expect(() => validateRenderDocument({ ...doc, labels: [{}] })).toThrow("/labels/0/anchor");
});

test("shading and valign are optional only on their respective primitives and reject invalid values", () => {
  const doc = allPrimitives();
  expect(validateRenderDocument(doc)).toBe(doc);
  for (const key of ["spheres", "cylinders", "arrows", "meshes"] as const) {
    const withShading = (shading: unknown) => ({ ...doc, [key]: [{ ...doc[key][0], shading }] });
    for (const value of ["lit", "unlit"] as const) expect(validateRenderDocument(withShading(value))[key][0]!.shading).toBe(value);
    for (const value of ["flat", null, false, undefined]) {
      expect(() => validateRenderDocument(withShading(value))).toThrow(`/${key}/0/shading`);
    }
  }
  const withValign = (valign: unknown) => ({ ...doc, labels: [{ ...doc.labels[0], valign }] });
  for (const value of ["baseline", "middle", "top", "bottom"] as const) {
    expect(validateRenderDocument(withValign(value)).labels[0]!.valign).toBe(value);
  }
  for (const value of ["center", null, 0, undefined]) {
    expect(() => validateRenderDocument(withValign(value))).toThrow("/labels/0/valign");
  }
  expect(() => validateRenderDocument({ ...doc, lines: [{ ...line, shading: "lit" }] }))
    .toThrow("/lines/0/shading");
});

test("checks camera, segments, triangles, paint and label values without coercion", () => {
  const doc = allPrimitives();
  const invalid = (key: string, patch: object) => {
    const source = doc[key as keyof typeof doc];
    const value = Array.isArray(source) ? [{ ...source[0], ...patch }] : { ...source as object, ...patch };
    expect(() => validateRenderDocument({ ...doc, [key]: value })).toThrow(`/${key}`);
  };
  invalid("camera", { up: [0, 0, -2] });
  invalid("camera", { outward: start });
  invalid("camera", { up: [1e-12, 0, 1] });
  invalid("camera", { target: [1, 2, NaN] });
  invalid("lighting", { intensityScale: Infinity });
  invalid("fog", { start: 0, amount: 1.01 });
  invalid("spheres", { opacity: -0.1 });
  invalid("spheres", { color: "#abc" });
  invalid("spheres", { radius: 0 });
  invalid("cylinders", { end: [0, 0, 1e-11] });
  invalid("arrows", { headLength: 2 });
  invalid("lines", { end: start });
  invalid("lines", { dash: { length: 1, gap: 0 } });
  invalid("labels", { text: "" });
  invalid("labels", { offsetPx: [false, 0] });
  invalid("meshes", { edges: { widthPx: -1, color: "#123456", opacity: 0 } });
  invalid("meshes", { vertices: [start, [1, 0, 0], [2, 0, 0]], triangles: [[0, 1, 2]] });
  for (const triangle of [[1, 1, 0], [1, 0, 4], [0, 2.5, 1], [-1, 1, 0]]) {
    invalid("meshes", { triangles: [triangle] });
  }
  expect(validateRenderDocument(fixture({ lines: [{ ...line, end: [0, 0, 1e-10] }] }))).toBeDefined();
});

test("frame discriminant, padding and supersampled dimensions are strict", () => {
  const doc = fixture();
  const frame = { ...doc.frame, widthPx: 2048, heightPx: 2048 };
  doc.export.supersampling = 4;
  validateRenderDocument({ ...doc, frame });
  for (const patch of [
    { widthPx: 2049 }, { heightPx: 63 }, { widthPx: 64.1 }, { paddingPx: 1024 },
    { mode: "fixed" }, { pixelsPerAngstrom: 2 }, { mode: "auto" },
  ]) {
    expect(() => validateRenderDocument({ ...doc, frame: { ...frame, ...patch } })).toThrow();
  }
  expect(() => validateRenderDocument(fixture({ frame: {
    mode: "fixed", widthPx: 64, heightPx: 64, pixelsPerAngstrom: 0,
  } }))).toThrow("/pixelsPerAngstrom");
});

test("enforces instance budgets before traversal and triangle budget across meshes", () => {
  for (const [field, max] of Object.entries({
    spheres: 100_000, arrows: 100_000, cylinders: 250_000, lines: 250_000, labels: 10_000,
  })) {
    expect(() => validateRenderDocument({ ...fixture(), [field]: Array(max + 1) })).toThrow("maximum count");
  }
  const mesh = { ...allPrimitives().meshes[0]!, triangles: Array(250_001).fill([0, 1, 2]) };
  expect(() => validateRenderDocument(fixture({ meshes: [mesh, mesh] }))).toThrow("total triangle");
});

test("matches shared Python/TS RenderDocument v1 conformance fixtures", async () => {
  const fixtureFile = Bun.file(
    new URL(
      "../../tests/fixtures/render_document_v1_conformance.json",
      import.meta.url,
    ),
  );
  const fixtures = (await fixtureFile.json()) as {
    valid: Array<{ name: string; document: Record<string, unknown> }>;
    invalid: Array<{ name: string; patch: Record<string, unknown> }>;
  };
  const base = fixtures.valid[0]!.document;

  for (const validCase of fixtures.valid) {
    const validated = validateRenderDocument(validCase.document);
    expect(validated.version).toBe(1);
  }

  for (const invalidCase of fixtures.invalid) {
    const payload = { ...base, ...invalidCase.patch };
    expect(() => validateRenderDocument(payload)).toThrow();
  }
});

test("limits distinct visible stroke styles across lines and mesh edges to 256", () => {
  const doc = fixture({ lines: Array.from({ length: 256 }, (_, i) => ({ ...line, widthPx: i + 1 })) });
  doc.lines.push({ ...line, color: "#ff0000" }, { ...line, widthPx: 257, opacity: 0.0001 });
  doc.meshes = allPrimitives().meshes;
  expect(validateRenderDocument(doc)).toBe(doc);
  for (const patch of [{ widthPx: 257 }, { dash: { length: 1, gap: 2 } }, { opacity: 0.5 }]) {
    doc.lines.push({ ...line, ...patch });
    expect(() => validateRenderDocument(doc)).toThrow("distinct line styles is 256");
    doc.lines.pop();
  }
  doc.meshes[0]!.edges!.widthPx = 257;
  expect(() => validateRenderDocument(doc)).toThrow("/meshes/0/edges");
});
