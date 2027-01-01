import { describe, expect, test } from "bun:test";

import {
  validateDocumentLegend,
  validateLegendDocument,
} from "../src/renderDocument/legendSchema";
import { validateRenderDocument } from "../src/renderDocument/schema";
import { fixture } from "./renderDocumentFixture";

describe("legendDocument schema", () => {
  test("validates standalone LegendDocument with all swatch kinds", () => {
    const doc = validateLegendDocument({
      version: 1,
      layout: "horizontal",
      background: "transparent",
      fontSizePx: 28,
      entries: [
        { label: "Li", kind: "sphere", color: "#08bc85", material: "modern-matte", scale: 1.15 },
        {
          label: "Shared face",
          kind: "face",
          color: "#7352cc",
          opacity: 0.16,
          edgeColor: "#7352cc",
          edgeWidthPx: 5,
        },
        {
          label: "Isosurface 0.65 e/Å³",
          kind: "isosurface",
          color: "#4e9dd1",
          opacity: 0.45,
          material: "glossy",
        },
        {
          label: "H-bond",
          kind: "line",
          color: "#058079",
          dash: { length: 0.09, gap: 0.055 },
          shading: "unlit",
        },
        { label: "Spin", kind: "arrow", color: "#192e41" },
      ],
      export: { format: "png", supersampling: 2 },
    });
    expect(doc.entries).toHaveLength(5);
    expect(doc.entries[0]!.color).toBe("#08bc85");
  });

  test("accepts empty label for single-swatch rendering and rejects invalid fields", () => {
    const swatchOnly = validateLegendDocument({
      version: 1,
      layout: "horizontal",
      background: "transparent",
      fontSizePx: 24,
      swatchSizePx: 48,
      paddingPx: 4,
      entries: [{ label: "", kind: "sphere", color: "#ed5849" }],
      export: { format: "png", supersampling: 2 },
    });
    expect(swatchOnly.entries[0]!.label).toBe("");

    expect(() =>
      validateLegendDocument({
        version: 1,
        layout: "horizontal",
        background: "transparent",
        fontSizePx: 24,
        entries: [],
        export: { format: "png", supersampling: 2 },
      }),
    ).toThrow(/expected 1 to 128 entries/);

    expect(() =>
      validateDocumentLegend({
        entries: [{ label: "O", kind: "sphere", color: "#ed5849", scale: 2.0 }],
      }),
    ).toThrow(/scale/);
  });

  test("accepts optional legend on RenderDocument and counts its custom font in the 16-font budget", () => {
    const base = fixture();
    const withLegend = validateRenderDocument({
      ...base,
      legend: {
        layout: "vertical",
        position: "right",
        entries: [{ label: "Li", kind: "sphere", color: "#08bc85" }],
      },
    });
    expect(withLegend.legend?.position).toBe("right");

    const sixteenFonts = Array.from({ length: 16 }, (_, i) => i.toString(16).padStart(64, "0"));
    expect(() =>
      validateRenderDocument({
        ...base,
        labels: sixteenFonts.map((font, i) => ({
          anchor: [i, 0, 0],
          offsetPx: [0, 0],
          text: "x",
          fontSizePx: 16,
          font,
          color: "#202020",
          opacity: 1,
          align: "left",
        })),
        legend: {
          font: "f".repeat(64),
          entries: [{ label: "O", kind: "sphere", color: "#ed5849" }],
        },
      }),
    ).toThrow(/maximum number of distinct custom fonts is 16/);
  });

  test("applies matching defaults for omitted standalone fields and counts Unicode code points", () => {
    const minimal = validateLegendDocument({
      entries: [{ label: "😀".repeat(256), kind: "sphere", color: "#08bc85" }],
    });
    expect(minimal.version).toBe(1);
    expect(minimal.layout).toBe("horizontal");
    expect(minimal.background).toBe("transparent");
    expect(minimal.fontSizePx).toBe(28);
    expect(minimal.export).toEqual({ format: "png", supersampling: 2 });

    expect(() =>
      validateLegendDocument({
        entries: [{ label: "😀".repeat(257), kind: "sphere", color: "#08bc85" }],
      }),
    ).toThrow(/256 characters/);
  });
});
