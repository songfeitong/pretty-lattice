import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import type { Font } from "@pdf-lib/fontkit";
import { decodePDFRawStream, PDFDocument, PDFRawStream } from "pdf-lib";

import { clearPdfFontCache } from "../src/export/pdfTextExport";
import type { FigureSpecWarning } from "../src/model/figureSpecResolver";
import { runOneShotRenderJob } from "../src/render/bootstrap";
import { renderFontLoader } from "../src/render/executeRenderJob";
import { runRenderWorkerLoop } from "../src/render/workerLoop";
import { clearDocumentFontCache, fontCapHeight, withDocumentFonts } from "../src/renderDocument/documentFonts";
import { encodeDocumentCanvas, layoutLabels } from "../src/renderDocument/labelRenderer";
import { prepareRenderDocument } from "../src/renderDocument/projection";
import * as scene from "../src/renderDocument/RenderDocumentScene";
import { fixture, label } from "./renderDocumentFixture";

const symbols = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₒₓₔₕₖₗₘₙₚₛₜᵢᵣᵤᵥᵦᵧᵨᵩᵪⱼαβγδεζηθικλμνξοπρςστυφχψωΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩÅÅ°±∓×÷·•−≤≥≈≠≡∞∝∂∇√∫∑∏ℏ∈∉∠⊥∥→←↑↓↔⇌⇒⇔∋∌";
const fontBytes = (name: string) => Bun.file(`${import.meta.dir}/../src/assets/fonts/${name}.ttf`).bytes();
const symbolBytes = await fontBytes("PrettyLatticeSymbols-Regular");
const italicBytes = await fontBytes("Geist-MediumItalic");
const digest = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const symbolId = digest(symbolBytes);
const italicId = digest(italicBytes);
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==", "base64");

function testCanvas() {
  const draws: { font: string; text: string; x: number; y: number }[] = [];
  const context = {
    font: "",
    fillText(text: string, x: number, y: number) { draws.push({ font: this.font, text, x, y }); },
  };
  const canvas = document.createElement("canvas");
  canvas.getContext = (() => context) as unknown as typeof canvas.getContext;
  canvas.toBlob = callback => callback(new Blob([png], { type: "image/png" }));
  return { canvas, context, draws };
}

const faces = new Set<FontFace>();
const originalFace = Object.getOwnPropertyDescriptor(globalThis, "FontFace");
const originalFonts = Object.getOwnPropertyDescriptor(document, "fonts");

beforeEach(() => {
  clearPdfFontCache();
  Object.defineProperty(globalThis, "FontFace", { configurable: true, value: class {
    constructor(readonly family: string) {}
    async load() { return this; }
  } });
  Object.defineProperty(document, "fonts", { configurable: true, value: faces });
  spyOn(globalThis, "fetch").mockImplementation((async (url: string) =>
    new Response(await Bun.file(new URL(url)).arrayBuffer())) as typeof fetch);
});

afterEach(() => {
  clearDocumentFontCache();
  clearPdfFontCache();
  mock.restore();
  if (originalFace) Object.defineProperty(globalThis, "FontFace", originalFace);
  else Reflect.deleteProperty(globalThis, "FontFace");
  if (originalFonts) Object.defineProperty(document, "fonts", originalFonts);
  else Reflect.deleteProperty(document, "fonts");
});

test("the symbol TTF covers the complete science set and Geist retains priority", async () => {
  const text = "Li⁺ O²⁻ Fe³⁺ V₀ ΔE σ μ Å ° → ↔ ⇌ " + symbols;
  const doc = fixture({ labels: [{ ...label, text, fontSizePx: 1 }] });
  await withDocumentFonts(doc.labels, undefined, async fonts => {
    const fallback = fonts.get("symbols")!;
    expect(fallback.bytes.length).toBeLessThan(45 * 1024);
    for (const char of symbols) expect(fallback.font.hasGlyphForCodePoint(char.codePointAt(0)!)).toBe(true);
    const warnings: FigureSpecWarning[] = [];
    const { runs } = layoutLabels(prepareRenderDocument(doc), fonts, warnings)[0]!;
    expect(warnings).toEqual([]);
    expect(runs.map(run => run.text).join("")).toBe(text);
    expect(runs.slice(0, 3)).toMatchObject([
      { fontId: "geist", text: "Li" }, { fontId: "symbols", text: "⁺" }, { fontId: "geist", text: " O²" },
    ]);
  });
});

test("cap height falls back through H, ascent and units per em", () => {
  function metrics(capHeight: number | undefined, maxY: number, ascent: number) {
    return fontCapHeight({ capHeight, ascent, unitsPerEm: 1000, layout: () => ({ bbox: { maxY } }) } as unknown as Font);
  }
  expect(metrics(720, 700, 800)).toBe(720);
  expect(metrics(undefined, 700, 800)).toBe(700);
  expect(metrics(NaN, -Infinity, 800)).toBe(560);
  expect(metrics(0, 0, NaN)).toBe(700);
});

test("multi-run horizontal alignment and shared baseline use the primary font even for fallback text", async () => {
  const doc = fixture();
  for (const align of ["left", "center", "right"] as const) {
    for (const valign of ["baseline", "middle", "top", "bottom"] as const) {
      doc.labels.push({ ...label, font: symbolId, text: "ABΔμC", fontSizePx: 20, align, valign });
    }
  }
  await withDocumentFonts(doc.labels, async () => symbolBytes, async fonts => {
    const { font } = fonts.get(symbolId)!;
    expect(font.capHeight).toBeUndefined();
    const warnings: FigureSpecWarning[] = [];
    const labels = layoutLabels(prepareRenderDocument(doc), fonts, warnings);
    expect(warnings).toEqual([]);
    for (const { runs, baselineY, align, valign } of labels) {
      expect(runs.map(run => [run.fontId, run.text])).toEqual([["geist", "AB"], [symbolId, "Δμ"], ["geist", "C"]]);
      const width = runs.reduce((sum, run) => sum + run.width, 0);
      const shift = { left: 0, center: 0.5, right: 1 }[align];
      expect(runs[0]!.x).toBeCloseTo(150.5 - shift * width, 8);
      for (const [i, run] of runs.entries()) {
        const face = fonts.get(run.fontId)!.font;
        expect(run.width).toBeCloseTo(20 * face.layout(run.text, { kern: false, liga: false }).advanceWidth / face.unitsPerEm, 8);
        if (i) expect(run.x).toBeCloseTo(runs[i - 1]!.x + runs[i - 1]!.width, 8);
      }
      const cap = font.ascent * 0.7;
      const offset = { baseline: 0, middle: cap / 2, top: cap, bottom: font.descent }[valign!];
      expect(baselineY).toBeCloseTo(100.5 + 20 * offset / font.unitsPerEm, 8);
    }
  });
});

test("only the second run clips, and absent codepoints are deduplicated and replaced in Geist", async () => {
  const doc = fixture({ labels: [
    { ...label, text: "iΔ", offsetPx: [144, 0] },
    { ...label, font: italicId, text: "A🦊🦊中⇌" },
  ] });
  const warnings: FigureSpecWarning[] = [];
  const { canvas, draws } = testCanvas();
  await encodeDocumentCanvas(prepareRenderDocument(doc), canvas, warnings, async () => italicBytes);
  expect(warnings).toMatchObject([
    { code: "label-outside-frame", path: "/labels/0" },
    { code: "missing-glyph", path: "/labels/1/text" },
  ]);
  expect(warnings[1]!.message.match(/U\+[0-9A-F]+/g)).toEqual(["U+1F98A", "U+4E2D"]);
  expect(draws.map(draw => draw.text)).toEqual(["i", "Δ", "A", "???", "⇌"]);
  expect(draws[3]!.font).toBe('14px "PrettyLatticeDocumentGeist"');
});

async function pdfStreams(blob: Blob) {
  const pdf = await PDFDocument.load(await blob.arrayBuffer());
  return pdf.context.enumerateIndirectObjects().flatMap(([, obj]) =>
    obj instanceof PDFRawStream ? [Buffer.from(decodePDFRawStream(obj).decode()).toString("latin1")] : [],
  );
}

test("PNG and small subset PDF share run positions, with one embedding per used font", async () => {
  const doc = fixture({ labels: [
    { ...label, font: italicId, text: "Fe³⁺", valign: "middle", align: "right" },
    { ...label, text: "Li⁺ ⇌ O²⁻", align: "center" },
  ] });
  const { canvas, context, draws } = testCanvas();
  const load = mock(async () => italicBytes);
  const prepared = prepareRenderDocument(doc);
  await encodeDocumentCanvas(prepared, canvas, [], load);
  expect(context).toMatchObject({ textBaseline: "alphabetic", textAlign: "left", fontKerning: "none" });
  expect(draws[0]!.font).toContain(italicId);
  expect(draws[1]!.font).toContain("PrettyLatticeSymbols");
  expect(draws[0]!.y).toBe(draws[1]!.y);
  doc.export.format = "pdf";
  const pdf = await encodeDocumentCanvas(prepared, canvas, [], load);
  expect(load).toHaveBeenCalledTimes(1);
  expect(pdf.size).toBeLessThan(30_000);
  const streams = await pdfStreams(pdf);
  const page = streams.find(s => s.includes(" Tj"))!;
  expect(page.match(/ Tj/g)).toHaveLength(draws.length);
  for (const { x, y } of draws) expect(page).toContain(`1 0 0 1 ${x} ${201 - y} Tm`);
  const maps = streams.filter(s => s.includes("beginbfchar"));
  expect(maps).toHaveLength(3);
  for (const map of maps) expect(Number(map.match(/(\d+) beginbfchar/)![1])).toBeLessThan(10);
});

test("all large subset ToUnicode maps are split into valid blocks and unused fonts stay out", async () => {
  const latin = Array.from({ length: 94 }, (_, i) => String.fromCharCode(i + 33)).join("") + "ÀÁÂÃÄÅÆÇÈÉÊË";
  const doc = fixture({ labels: [{ ...label, text: latin }, { ...label, font: symbolId, text: symbols }] });
  doc.export.format = "pdf";
  const warnings: FigureSpecWarning[] = [];
  const pdf = await encodeDocumentCanvas(prepareRenderDocument(doc), testCanvas().canvas, warnings, async () => symbolBytes);
  expect(warnings.some(warning => warning.code === "missing-glyph")).toBe(false);
  const maps = (await pdfStreams(pdf)).filter(s => s.includes("beginbfchar"));
  expect(maps).toHaveLength(2);
  for (const map of maps) {
    const blocks = [...map.matchAll(/(\d+) beginbfchar\n([\s\S]*?)endbfchar/g)];
    expect(blocks.length).toBeGreaterThan(1);
    for (const [, count, rows] of blocks) {
      expect(Number(count)).toBeLessThanOrEqual(100);
      expect(rows!.trim().split("\n")).toHaveLength(Number(count));
    }
  }
});

test("HTTP errors and unavailable Web Crypto never pass unverified bytes to fontkit", async () => {
  const { canvas } = testCanvas();
  const prepared = prepareRenderDocument(fixture({ labels: [{ ...label, font: italicId }] }));
  const fetchFn = mock(async () => new Response(italicBytes, { status: 403 }));
  const load = renderFontLoader(fetchFn as unknown as typeof fetch, "/api/render-job", {});
  await expect(encodeDocumentCanvas(prepared, canvas, [], load)).rejects.toThrow("HTTP 403");
  const crypto = globalThis.crypto;
  try {
    Object.assign(globalThis, { crypto: undefined });
    await expect(encodeDocumentCanvas(prepared, canvas, [], load)).rejects.toThrow("Web Crypto");
    await encodeDocumentCanvas(prepareRenderDocument(fixture({ labels: [label] })), canvas, []);
  } finally {
    Object.assign(globalThis, { crypto });
  }
  expect(fetchFn).toHaveBeenCalledTimes(1);
  expect(faces.size).toBe(2);
});

test("failed fetches, collections, digest mismatches and rejected faces do not poison the cache", async () => {
  const prepared = prepareRenderDocument(fixture({ labels: [{ ...label, font: italicId }] }));
  const { canvas } = testCanvas();
  const load = mock(async () => italicBytes);
  const render = () => encodeDocumentCanvas(prepared, canvas, [], load);
  load.mockRejectedValueOnce(new Error("offline"));
  await expect(render()).rejects.toThrow("offline");
  load.mockResolvedValueOnce(new TextEncoder().encode("ttcf"));
  await expect(render()).rejects.toThrow("ttcf");
  load.mockResolvedValueOnce(symbolBytes);
  await expect(render()).rejects.toThrow("SHA-256 mismatch");
  spyOn(FontFace.prototype, "load").mockRejectedValueOnce(new Error("bad face"));
  await expect(render()).rejects.toThrow("bad face");
  expect(faces.size).toBe(2);
  await render();
  await render();
  expect(load).toHaveBeenCalledTimes(5);
  expect(faces.size).toBe(3);
});

test("the LRU retains active job faces through drawing, evicts cold faces, and can be cleared", async () => {
  const assets = new Map<string, Uint8Array>();
  for (let i = 0; i < 9; i++) {
    const bytes = new Uint8Array(symbolBytes.length + 1);
    bytes.set(symbolBytes);
    bytes[symbolBytes.length] = i;
    assets.set(digest(bytes), bytes);
  }
  const ids = [...assets.keys()];
  const load = mock(async (id: string) => assets.get(id)!);
  const use = (ids: string[]) => withDocumentFonts(ids.map(font => ({ ...label, font })), load, async fonts => {
    for (const id of ids) expect(faces.has(fonts.get(id)!.face)).toBe(true);
  });
  await use(ids.slice(0, 8));
  await use([ids[0]!, ids[8]!]);
  expect(faces.size).toBe(10);
  expect([...faces].some(face => face.family.includes(ids[1]!))).toBe(false);
  await use([ids[0]!]);
  expect(load).toHaveBeenCalledTimes(9);
  await use(ids);
  expect(faces.size).toBe(10);
  clearDocumentFontCache();
  expect(faces.size).toBe(0);
});

test("one-shot and worker requests fetch verified fonts with job-scoped URLs and headers", async () => {
  const { canvas, draws } = testCanvas();
  spyOn(scene, "renderDocumentCanvas").mockResolvedValue(canvas);
  const job = (font: string) => ({
    kind: "document", fileName: "render.json", document: fixture({ labels: [{ ...label, font, text: "μ" }] }),
  });
  const requests: [string, RequestInit][] = [];
  const queue = [{ job: job(symbolId), jobToken: "worker/job?" }, { shutdown: true }];
  const fetchFn = (async (url: string, options: RequestInit) => {
    if (url === "/api/render-job") return Response.json(job(italicId));
    if (url.endsWith("/next-job")) return Response.json(queue.shift());
    if (url.endsWith("/result")) return new Response("ok");
    requests.push([url, options]);
    return new Response(url.endsWith(symbolId) ? symbolBytes : italicBytes);
  }) as typeof fetch;
  const deps = { fetchFn, disposeRenderer: async () => {} };
  expect(await runOneShotRenderJob("one-shot", deps)).toMatchObject({ kind: "document", warnings: [] });
  expect(await runRenderWorkerLoop("session", deps)).toEqual({ completedJobs: 1, failedJobs: 0, exitReason: "shutdown" });
  expect(requests).toEqual([
    [`/api/render-job/fonts/${italicId}`, {
      method: "GET", cache: "no-store", headers: { "x-pretty-lattice-render-token": "one-shot" },
    }],
    [`/api/render-worker/jobs/worker%2Fjob%3F/fonts/${symbolId}`, {
      method: "GET", cache: "no-store",
      headers: { "x-pretty-lattice-render-token": "worker/job?", "x-pretty-lattice-session-token": "session" },
    }],
  ]);
  expect(draws[0]!.font).toContain(italicId);
  expect(draws[1]!.font).toContain(symbolId);
});
