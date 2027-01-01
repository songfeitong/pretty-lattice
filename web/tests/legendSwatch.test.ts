import { describe, expect, test } from "bun:test";

import {
  RELATIVE_SWATCH_SCALE_MAX,
  RELATIVE_SWATCH_SCALE_MIN,
  computeRelativeSwatchScales,
  drawLegendSwatch,
  swatchSlotWidth,
  type LegendSwatchSpec,
} from "../src/export/legendSwatch";
import { lambertLegendSwatchBackground } from "../src/scene/renderAppearance";

function makeRecordingContext() {
  const ops: string[] = [];
  const stops: string[] = [];
  const dashes: number[][] = [];
  const strokes: string[] = [];
  let currentStroke = "";
  const ctx = {
    arc: () => ops.push("arc"),
    beginPath: () => ops.push("beginPath"),
    closePath: () => ops.push("closePath"),
    createLinearGradient: () => {
      ops.push("linearGradient");
      return { addColorStop: (_o: number, c: string) => stops.push(c) };
    },
    createRadialGradient: () => {
      ops.push("radialGradient");
      return { addColorStop: (_o: number, c: string) => stops.push(c) };
    },
    fill: () => ops.push("fill"),
    fillStyle: "",
    lineCap: "butt",
    lineTo: () => ops.push("lineTo"),
    lineWidth: 1,
    moveTo: () => ops.push("moveTo"),
    quadraticCurveTo: () => ops.push("quadraticCurveTo"),
    restore: () => ops.push("restore"),
    save: () => ops.push("save"),
    setLineDash: (pattern: number[]) => dashes.push([...pattern]),
    stroke: () => {
      ops.push("stroke");
      strokes.push(currentStroke);
    },
    get strokeStyle() {
      return currentStroke;
    },
    set strokeStyle(v: string) {
      currentStroke = v;
    },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, dashes, ops, stops, strokes };
}

describe("legendSwatch", () => {
  test("computes damped, clamped relative swatch scales", () => {
    expect(computeRelativeSwatchScales([0.4, 0.4])).toEqual([1, 1]);
    expect(computeRelativeSwatchScales([0.4])).toEqual([1]);

    const liO = computeRelativeSwatchScales([0.4, 0.235]);
    expect(liO[0]!).toBeGreaterThan(1.08);
    expect(liO[1]!).toBeLessThan(0.92);
    expect(liO[0]! * liO[1]!).toBeCloseTo(1, 3);

    const extreme = computeRelativeSwatchScales([2.6, 0.25]);
    expect(extreme[0]).toBe(RELATIVE_SWATCH_SCALE_MAX);
    expect(extreme[1]).toBe(RELATIVE_SWATCH_SCALE_MIN);
  });

  test("allocates wider slots for line, arrow, and bipolar isosurface swatches", () => {
    expect(swatchSlotWidth({ color: "#08bc85", kind: "sphere" }, 24)).toBe(24);
    expect(swatchSlotWidth({ color: "#058079", kind: "line" }, 24)).toBeGreaterThan(24);
    expect(swatchSlotWidth({ color: "#202020", kind: "arrow" }, 24)).toBeGreaterThan(24);
    expect(
      swatchSlotWidth(
        { color: "#ba9240", kind: "isosurface", secondaryColor: "#247184" },
        24,
      ),
    ).toBeGreaterThan(24);
  });

  test("draws subtle-3D sphere vs flat 2d sphere and adapts rim contrast for near-white colors", () => {
    const matte = makeRecordingContext();
    drawLegendSwatch(
      matte.ctx,
      { color: "#edf3f9", kind: "sphere", material: "modern-matte" },
      0,
      0,
      24,
      24,
      24,
      "#ffffff",
    );
    expect(matte.ops).toContain("radialGradient");
    expect(matte.strokes.length).toBe(1);
    const whiteAlpha = Number(matte.strokes[0]!.match(/rgba\(15, 23, 42, ([0-9.]+)\)/)?.[1]);
    expect(whiteAlpha).toBeGreaterThan(0.18);

    const dark = makeRecordingContext();
    drawLegendSwatch(
      dark.ctx,
      { color: "#35485f", kind: "sphere", material: "modern-matte" },
      0,
      0,
      24,
      24,
      24,
      "#ffffff",
    );
    const darkAlpha = Number(dark.strokes[0]!.match(/rgba\(15, 23, 42, ([0-9.]+)\)/)?.[1]);
    expect(darkAlpha).toBeLessThan(whiteAlpha);

    const flat = makeRecordingContext();
    drawLegendSwatch(
      flat.ctx,
      { color: "#08bc85", kind: "sphere", material: "2d" },
      0,
      0,
      24,
      24,
      24,
      "#ffffff",
    );
    expect(flat.ops).not.toContain("radialGradient");
  });

  test("draws face, isosurface, dashed line, and arrow swatches cleanly", () => {
    const specs: LegendSwatchSpec[] = [
      {
        color: "#7352cc",
        edgeColor: "#7352cc",
        edgeWidthPx: 5,
        kind: "face",
        opacity: 0.16,
      },
      {
        color: "#4e9dd1",
        kind: "isosurface",
        material: "glossy",
        opacity: 0.45,
      },
      {
        color: "#ba9240",
        kind: "isosurface",
        opacity: 0.55,
        secondaryColor: "#247184",
      },
      {
        color: "#058079",
        dash: { gap: 0.055, length: 0.09 },
        kind: "line",
        shading: "unlit",
      },
      {
        color: "#192e41",
        kind: "arrow",
      },
    ];

    for (const spec of specs) {
      const rec = makeRecordingContext();
      drawLegendSwatch(rec.ctx, spec, 0, 0, swatchSlotWidth(spec, 28), 28, 28, "#ffffff");
      expect(rec.ops.length).toBeGreaterThan(2);
      if (spec.kind === "line" && spec.dash) {
        expect(rec.dashes.some((d) => d.length === 2)).toBe(true);
      }
    }
  });

  test("renders material-aware GUI swatch backgrounds", () => {
    expect(lambertLegendSwatchBackground("#08bc85", "2d")).toBe("#08bc85");
    expect(lambertLegendSwatchBackground("#08bc85", "modern-matte")).toContain("radial-gradient");
    expect(lambertLegendSwatchBackground("#08bc85", "glossy")).toContain("0.56");
    expect(lambertLegendSwatchBackground("#08bc85", "metallic")).toContain("0.62");
  });
});
