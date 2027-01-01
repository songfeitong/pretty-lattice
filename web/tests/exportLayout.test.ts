import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { OrthographicCamera, Quaternion } from "three";

import type { SceneSpec } from "../src/api/scene";
import {
  combinedLayerBounds,
  offsetTextItems,
  renderCombinedExportRaster,
} from "../src/export/combinedExportRaster";
import {
  clearPdfFontCache,
  encodeRasterTextPdf,
} from "../src/export/pdfTextExport";
import {
  assertExportCanvasSize,
  downsampleCanvas,
  exportAccessoryReferenceSize,
} from "../src/export/rasterCanvas";
import {
  DEFAULT_STRUCTURE_LINE_WIDTH,
  EXPORT_RENDER_DIMENSION_MAX,
  baseColorSchemeForStyle,
  createCustomColormapFromStyle,
  createDefaultComponentOpacity,
  createDefaultComponentVisibility,
  createDefaultExportSettings,
  createDefaultStyle,
  elementColorOverridesForStyle,
  setElementOverrideProperty,
  visibleSceneForComponents,
} from "../src/model";
import {
  deriveExportLegendEntries,
  legendExportStyle,
} from "../src/export/legendExport";
import { createAtomRenderItems } from "../src/scene/AtomRenderItems";
import { crystalAxisExportSize } from "../src/export/crystalAxesExport";
import {
  ORIENTATION_GIZMO_LABEL_FONT_SIZE,
  ORIENTATION_GIZMO_LABEL_SCALE,
  ORIENTATION_GIZMO_LABEL_TEXTURE_SIZE,
  ORIENTATION_GIZMO_SCALE,
  ORIENTATION_GIZMO_ZOOM_PER_CANVAS_PIXEL,
  computeOrientationGizmoAxes,
} from "../src/scene/orientationGizmoMath";
import { createCameraPoseSnapshot } from "../src/scene/cameraPose";
import {
  computeCrystalAxesRenderCanvasSize,
  crystalAxisLabelFontSizePx,
  crystalAxisTextItems,
} from "../src/scene/exportRenderer";

// Minimal 1x1 transparent PNG bytes for PDF embedding tests.
const ONE_BY_ONE_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
  0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
  0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

afterEach(() => {
  clearPdfFontCache();
});

describe("combined export layout", () => {
  test("expands output bounds around accessory layers", () => {
    const bounds = combinedLayerBounds(
      [
        {
          height: 160,
          width: 200,
          x: 0,
          y: 0,
        },
        {
          height: 48,
          width: 48,
          x: -64,
          y: 120,
        },
        {
          height: 24,
          width: 100,
          x: 50,
          y: 180,
        },
      ],
      200,
      160,
    );

    expect(bounds).toEqual({
      height: 204,
      maxX: 200,
      maxY: 204,
      minX: -64,
      minY: 0,
      width: 264,
    });
  });

  test("offsets vector text items for PDF layer placement", () => {
    expect(
      offsetTextItems(
        [
          {
            fontStyle: "italic",
            fontWeight: 500,
            label: "a",
            size: 24,
            x: 10,
            y: 20,
          },
        ],
        32,
        -8,
      ),
    ).toEqual([
      {
        fontStyle: "italic",
        fontWeight: 500,
        label: "a",
        size: 24,
        x: 42,
        y: 12,
      },
    ]);
  });

  test("unifies standalone and combined accessory reference sizing via geometric mean", () => {
    const bounds = { height: 1200, width: 2400 };
    const referenceSize = exportAccessoryReferenceSize(bounds);

    expect(referenceSize).toBeCloseTo(Math.sqrt(1200 * 2400));
    expect(crystalAxisExportSize(referenceSize)).toBe(
      Math.round(referenceSize),
    );
    expect(legendExportStyle(referenceSize).fontSize).toBe(
      Math.round(referenceSize * 0.045),
    );
  });

  test("rejects oversized composite export canvases via assertExportCanvasSize", () => {
    expect(() =>
      assertExportCanvasSize(
        EXPORT_RENDER_DIMENSION_MAX + 1,
        1024,
        "combined",
      ),
    ).toThrow(/combined export is too large/i);
  });

  test("composites lossless intermediate canvases with single final JPG encode and excludes hidden elements from legend", async () => {
    const drawnTextLabels: string[] = [];
    const encodedMimeTypes: string[] = [];
    const drawnSources: unknown[] = [];

    const stubContext = {
      arc: () => {},
      beginPath: () => {},
      clearRect: () => {},
      closePath: () => {},
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
      drawImage: (source: unknown) => {
        drawnSources.push(source);
      },
      fill: () => {},
      fillRect: () => {},
      fillStyle: "",
      fillText: (text: string) => {
        drawnTextLabels.push(text);
      },
      font: "",
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "high",
      lineCap: "butt",
      lineWidth: 1,
      lineTo: () => {},
      measureText: (text: string) => ({ width: text.length * 12 }),
      moveTo: () => {},
      quadraticCurveTo: () => {},
      restore: () => {},
      save: () => {},
      scale: () => {},
      setLineDash: () => {},
      stroke: () => {},
      strokeStyle: "",
      textBaseline: "middle",
    } as unknown as CanvasRenderingContext2D;

    const getContextSpy = spyOn(
      HTMLCanvasElement.prototype,
      "getContext",
    ).mockReturnValue(stubContext);
    const toBlobSpy = spyOn(
      HTMLCanvasElement.prototype,
      "toBlob",
    ).mockImplementation((callback, type) => {
      encodedMimeTypes.push(type ?? "image/png");
      callback(new Blob(["encoded"], { type: type ?? "image/png" }));
    });
    const originalCreateImageBitmap = globalThis.createImageBitmap;
    const createImageBitmapCalls: unknown[] = [];
    globalThis.createImageBitmap = (async (source: unknown) => {
      createImageBitmapCalls.push(source);
      return { close: () => {} } as unknown as ImageBitmap;
    }) as typeof createImageBitmap;

    try {
      const fullScene = twoElementScene();
      const baseStyle = createDefaultStyle();
      const style = {
        ...baseStyle,
        objectStyles: setElementOverrideProperty(
          baseStyle.objectStyles,
          "Cl",
          "visible",
          false,
        ),
      };
      const visibility = createDefaultComponentVisibility(fullScene);
      const visibleScene = visibleSceneForComponents(
        fullScene,
        visibility,
        style.objectStyles,
      );
      const structureCanvas = document.createElement("canvas");
      structureCanvas.width = 400;
      structureCanvas.height = 300;
      const axesCanvas = document.createElement("canvas");
      axesCanvas.width = 80;
      axesCanvas.height = 80;

      const requestedAxesSizes: number[] = [];
      const result = await renderCombinedExportRaster({
        cameraPose: createCameraPoseSnapshot(new Quaternion()),
        componentOpacity: createDefaultComponentOpacity(),
        componentVisibility: visibility,
        lightStrength: 1,
        renderers: {
          renderCrystalAxesCanvas: async (options) => {
            requestedAxesSizes.push(options.size);
            return {
              canvas: axesCanvas,
              height: 80,
              width: 80,
            };
          },
          renderStructureCanvas: async () => ({
            canvas: structureCanvas,
            contentBounds: {
              height: 200,
              maxX: 300,
              maxY: 250,
              minX: 100,
              minY: 50,
              width: 200,
            },
            height: 300,
            width: 400,
          }),
        },
        scene: fullScene,
        settings: {
          ...createDefaultExportSettings(),
          background: "white",
          combineComponents: true,
          components: {
            crystalAxes: true,
            legend: true,
            structure: true,
          },
          format: "jpg",
          height: 300,
          supersampling: 1,
          width: 400,
        },
        showCrystalAxisLabels: true,
        style,
        structureLineWidth: DEFAULT_STRUCTURE_LINE_WIDTH,
        unitCellLineStyle: "solid",
        visibleScene,
      });

      // Zero ImageBitmap decode roundtrips and exactly one final JPEG encode.
      expect(createImageBitmapCalls).toHaveLength(0);
      expect(encodedMimeTypes).toEqual(["image/jpeg"]);
      expect(result.blob.type).toBe("image/jpeg");
      // Structure & axes canvases drawn directly onto the composite canvas.
      expect(drawnSources).toContain(structureCanvas);
      expect(drawnSources).toContain(axesCanvas);
      // Hidden Cl element is excluded from exported legend entries.
      expect(drawnTextLabels).toEqual(["Na"]);
      // Accessory sizing matches exportAccessoryReferenceSize(contentBounds).
      expect(requestedAxesSizes).toEqual([
        Math.round(exportAccessoryReferenceSize({ height: 200, width: 200 })),
      ]);
    } finally {
      globalThis.createImageBitmap = originalCreateImageBitmap;
      getContextSpy.mockRestore();
      toBlobSpy.mockRestore();
    }
  });

  test("matches exported legend swatch color to rendered structure color when hiding elements under autoDistinct schemes", async () => {
    const fullScene = liclScene();
    const baseStyle = {
      ...createDefaultStyle(),
      colorScheme: "vesta-soft" as const,
      distinguishSimilarColors: true,
    };
    const style = {
      ...baseStyle,
      objectStyles: setElementOverrideProperty(
        baseStyle.objectStyles,
        "Cl",
        "visible",
        false,
      ),
    };
    const visibility = createDefaultComponentVisibility(fullScene);
    const visibleScene = visibleSceneForComponents(
      fullScene,
      visibility,
      style.objectStyles,
    )!;

    // Both preview/export structure objects and export legend derive autoDistinct
    // overrides from full canonical scene.atoms so hiding an element never shifts
    // remaining element colors.
    const canonicalColorOverrides = elementColorOverridesForStyle(
      fullScene.atoms,
      style,
    );
    const [renderedLiAtom] = createAtomRenderItems({
      atomOpacity: 100,
      atoms: visibleScene.atoms,
      colorOverrides: canonicalColorOverrides,
      colorScheme: baseColorSchemeForStyle(style),
      style,
    });
    expect(renderedLiAtom).toBeDefined();

    // Filtering atoms before autoDistinct would have shifted Li to a different color.
    const filteredOverrides = elementColorOverridesForStyle(
      visibleScene.atoms,
      style,
    );
    expect(filteredOverrides?.Li).toBeUndefined();
    expect(canonicalColorOverrides?.Li).toBe(renderedLiAtom!.color);

    // Export legend helper includes only visible elements with canonical colors.
    const legendEntries = deriveExportLegendEntries(
      visibleScene,
      style,
      fullScene.atoms,
    );
    expect(legendEntries).toEqual([
      { color: renderedLiAtom!.color, element: "Li" },
    ]);

    // Verify combined export raster draws the matching swatch color onto the legend canvas.
    const gradientStops: string[] = [];
    const fillStyles: unknown[] = [];
    let currentFillStyle: unknown = "";
    const stubContext = {
      arc: () => {},
      beginPath: () => {},
      clearRect: () => {},
      closePath: () => {},
      createLinearGradient: () => ({
        addColorStop: (_offset: number, color: string) => {
          gradientStops.push(color);
        },
      }),
      createRadialGradient: () => ({
        addColorStop: (_offset: number, color: string) => {
          gradientStops.push(color);
        },
      }),
      drawImage: () => {},
      fill: () => {
        fillStyles.push(currentFillStyle);
      },
      fillRect: () => {},
      get fillStyle() {
        return currentFillStyle;
      },
      set fillStyle(value: unknown) {
        currentFillStyle = value;
      },
      fillText: () => {},
      font: "",
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "high",
      lineCap: "butt",
      lineWidth: 1,
      lineTo: () => {},
      measureText: (text: string) => ({ width: text.length * 12 }),
      moveTo: () => {},
      quadraticCurveTo: () => {},
      restore: () => {},
      save: () => {},
      scale: () => {},
      setLineDash: () => {},
      stroke: () => {},
      strokeStyle: "",
      textBaseline: "middle",
    } as unknown as CanvasRenderingContext2D;

    const getContextSpy = spyOn(
      HTMLCanvasElement.prototype,
      "getContext",
    ).mockReturnValue(stubContext);
    const toBlobSpy = spyOn(
      HTMLCanvasElement.prototype,
      "toBlob",
    ).mockImplementation((callback, type) => {
      callback(new Blob(["encoded"], { type: type ?? "image/png" }));
    });

    let capturedColorSourceAtoms: readonly SceneSpec["atoms"][number][] | undefined;
    try {
      await renderCombinedExportRaster({
        cameraPose: createCameraPoseSnapshot(new Quaternion()),
        componentOpacity: createDefaultComponentOpacity(),
        componentVisibility: visibility,
        lightStrength: 1,
        renderers: {
          renderCrystalAxesCanvas: async () => ({
            canvas: document.createElement("canvas"),
            height: 64,
            width: 64,
          }),
          renderStructureCanvas: async (options) => {
            capturedColorSourceAtoms = options.colorSourceAtoms;
            return {
              canvas: document.createElement("canvas"),
              height: 300,
              width: 400,
            };
          },
        },
        scene: fullScene,
        settings: {
          ...createDefaultExportSettings(),
          background: "transparent",
          combineComponents: true,
          components: {
            crystalAxes: false,
            legend: true,
            structure: true,
          },
          format: "png",
          height: 300,
          supersampling: 1,
          width: 400,
        },
        showCrystalAxisLabels: false,
        style,
        structureLineWidth: DEFAULT_STRUCTURE_LINE_WIDTH,
        unitCellLineStyle: "solid",
        visibleScene,
      });

      expect(capturedColorSourceAtoms).toBe(fullScene.atoms);
      const [r, g, b] = [
        Number.parseInt(renderedLiAtom!.color.slice(1, 3), 16),
        Number.parseInt(renderedLiAtom!.color.slice(3, 5), 16),
        Number.parseInt(renderedLiAtom!.color.slice(5, 7), 16),
      ];
      expect(gradientStops).toContain(`rgba(${r}, ${g}, ${b}, 1.0000)`);
    } finally {
      getContextSpy.mockRestore();
      toBlobSpy.mockRestore();
    }
  });

  test("S2: hiding O and then editing C in an O/V/C/N vesta-soft structure preserves V color identically across preview, export, and legend", () => {
    const fullScene = ovcnScene();
    const baseStyle = {
      ...createDefaultStyle(),
      colorScheme: "vesta-soft" as const,
      distinguishSimilarColors: true,
    };

    const initialOverrides = elementColorOverridesForStyle(fullScene.atoms, baseStyle);
    const initialVColor = createAtomRenderItems({
      atomOpacity: 100,
      atoms: fullScene.atoms,
      colorOverrides: initialOverrides,
      colorScheme: baseColorSchemeForStyle(baseStyle),
      style: baseStyle,
    }).find((item) => item.atom.element === "V")!.color;

    // Hide O: visibleScene omits O, but canonical colorSourceAtoms keeps V unchanged.
    const hiddenOStyle = {
      ...baseStyle,
      objectStyles: setElementOverrideProperty(
        baseStyle.objectStyles,
        "O",
        "visible",
        false,
      ),
    };
    const visibility = createDefaultComponentVisibility(fullScene);
    const visibleScene = visibleSceneForComponents(
      fullScene,
      visibility,
      hiddenOStyle.objectStyles,
    )!;
    const hiddenOOverrides = elementColorOverridesForStyle(
      fullScene.atoms,
      hiddenOStyle,
    );
    const previewVColorAfterHideO = createAtomRenderItems({
      atomOpacity: 100,
      atoms: visibleScene.atoms,
      colorOverrides: hiddenOOverrides,
      colorScheme: baseColorSchemeForStyle(hiddenOStyle),
      style: hiddenOStyle,
    }).find((item) => item.atom.element === "V")!.color;
    const exportLegendAfterHideO = deriveExportLegendEntries(
      visibleScene,
      hiddenOStyle,
      fullScene.atoms,
    );

    expect(previewVColorAfterHideO).toBe(initialVColor);
    expect(exportLegendAfterHideO.map((entry) => entry.element)).toEqual([
      "V",
      "C",
      "N",
    ]);
    expect(
      exportLegendAfterHideO.find((entry) => entry.element === "V")?.color,
    ).toBe(initialVColor);

    // First-edit Custom colormap on C keeps V at the exact same color (no snap-back).
    const customDraft = createCustomColormapFromStyle(fullScene.atoms, hiddenOStyle);
    const editedCStyle = {
      ...hiddenOStyle,
      colorSchemeMode: "custom" as const,
      colorScheme: customDraft.baseColorScheme,
      customColormap: {
        baseColorScheme: customDraft.baseColorScheme,
        elements: { ...customDraft.elements, C: "#123456" },
      },
    };
    const editedCOverrides = elementColorOverridesForStyle(
      fullScene.atoms,
      editedCStyle,
    );
    const previewVColorAfterEditC = createAtomRenderItems({
      atomOpacity: 100,
      atoms: visibleScene.atoms,
      colorOverrides: editedCOverrides,
      colorScheme: baseColorSchemeForStyle(editedCStyle),
      style: editedCStyle,
    }).find((item) => item.atom.element === "V")!.color;
    const exportLegendAfterEditC = deriveExportLegendEntries(
      visibleScene,
      editedCStyle,
      fullScene.atoms,
    );

    expect(previewVColorAfterEditC).toBe(initialVColor);
    expect(
      exportLegendAfterEditC.find((entry) => entry.element === "V")?.color,
    ).toBe(initialVColor);
    expect(
      exportLegendAfterEditC.find((entry) => entry.element === "C")?.color,
    ).toBe("#123456");
  });
});

function liclScene(): SceneSpec {
  const base = twoElementScene();
  return {
    ...base,
    atoms: [
      {
        ...base.atoms[0]!,
        element: "Li",
        id: "Li-0",
        siteId: "Li-0",
      },
      base.atoms[1]!,
    ],
    summary: {
      ...base.summary,
      formula: "LiCl",
    },
  };
}

function ovcnScene(): SceneSpec {
  const base = twoElementScene();
  const elements = ["O", "V", "C", "N"] as const;
  return {
    ...base,
    atoms: elements.map((element, index) => ({
      ...base.atoms[0]!,
      element,
      fractionalPosition: [index * 0.2, 0, 0] as [number, number, number],
      id: `${element}-${index}`,
      position: [index * 0.8, 0, 0] as [number, number, number],
      siteId: `${element}-${index}`,
      siteIndex: index,
    })),
    summary: {
      ...base.summary,
      atomCount: elements.length,
      formula: "OVCN",
    },
  };
}

function twoElementScene(): SceneSpec {
  return {
    atoms: [
      {
        element: "Na",
        fractionalPosition: [0, 0, 0],
        id: "Na-0",
        imageOffset: [0, 0, 0],
        imageReasons: [],
        isPeriodicImage: false,
        position: [0, 0, 0],
        siteId: "Na-0",
        siteIndex: 0,
        visibilityDependencies: [],
        visibilityDependencyGroups: [],
      },
      {
        element: "Cl",
        fractionalPosition: [0.5, 0.5, 0.5],
        id: "Cl-1",
        imageOffset: [0, 0, 0],
        imageReasons: [],
        isPeriodicImage: false,
        position: [2, 2, 2],
        siteId: "Cl-1",
        siteIndex: 1,
        visibilityDependencies: [],
        visibilityDependencyGroups: [],
      },
    ],
    bondAlgorithm: "crystal-nn",
    bondFamilies: [],
    bonds: [],
    connectivity: "ready",
    cell: {
      vectors: [
        [4, 0, 0],
        [0, 4, 0],
        [0, 0, 4],
      ],
    },
    polyhedra: [],
    summary: {
      atomCount: 2,
      cell: {
        a: "4.00",
        alpha: "90.00",
        b: "4.00",
        beta: "90.00",
        c: "4.00",
        gamma: "90.00",
      },
      formula: "NaCl",
      symmetry: {
        available: false,
        crystalSystem: null,
        latticeSystem: null,
        pointGroup: null,
        pointGroupSchoenflies: null,
        spaceGroup: null,
        spaceGroupNumber: null,
      },
    },
  };
}

describe("crystal axes PDF label sizing and canvas budgeting", () => {
  test("scales PDF axis label font size proportionally with export size and matches 3D sprite scale", () => {
    const size1000 = crystalAxisLabelFontSizePx(1000, 1);
    const size2000 = crystalAxisLabelFontSizePx(2000, 1);
    const size2000Ss2 = crystalAxisLabelFontSizePx(2000, 2);

    const expectedAt2000 =
      ORIENTATION_GIZMO_LABEL_SCALE *
      ORIENTATION_GIZMO_SCALE *
      (ORIENTATION_GIZMO_LABEL_FONT_SIZE / ORIENTATION_GIZMO_LABEL_TEXTURE_SIZE) *
      ORIENTATION_GIZMO_ZOOM_PER_CANVAS_PIXEL *
      2000;

    expect(size2000).toBeCloseTo(expectedAt2000);
    expect(size2000).toBeCloseTo(size1000 * 2);
    expect(size2000Ss2 / 2).toBeCloseTo(size2000);

    const axes = computeOrientationGizmoAxes([
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ]);
    const cameraPose = createCameraPoseSnapshot(new Quaternion());
    const renderCanvasSize = computeCrystalAxesRenderCanvasSize({
      axes,
      cameraPose,
      includeProjectedTextItems: true,
      showLabels: false,
      size: 1000,
      supersampling: 2,
    });
    const camera = new OrthographicCamera(
      -renderCanvasSize / 2,
      renderCanvasSize / 2,
      renderCanvasSize / 2,
      -renderCanvasSize / 2,
      0.1,
      20,
    );
    camera.position.set(0, 0, 5);
    camera.zoom = 1000 * 2 * ORIENTATION_GIZMO_ZOOM_PER_CANVAS_PIXEL;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);

    const items = crystalAxisTextItems({
      axes,
      cameraPose,
      crop: { sourceX: 0, sourceY: 0 },
      referenceSize: 1000,
      renderCanvasSize,
      rootState: { camera },
      supersampling: 2,
    });

    expect(items).toHaveLength(3);
    expect(items[0]!.size / 2).toBeCloseTo(size1000);
  });

  test("sizes the crystal axes offscreen canvas tightly around the analytical gizmo radius", () => {
    const axes = computeOrientationGizmoAxes([
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ]);
    const cameraPose = createCameraPoseSnapshot(new Quaternion());
    const naiveFullRenderSize = 2000 * 4;
    const tightRenderSize = computeCrystalAxesRenderCanvasSize({
      axes,
      cameraPose,
      includeProjectedTextItems: false,
      showLabels: true,
      size: 2000,
      supersampling: 4,
    });

    expect(tightRenderSize).toBeLessThan(naiveFullRenderSize * 0.6);
    expect(tightRenderSize).toBeGreaterThan(2000);
  });
});

describe("PDF text export", () => {
  test("encodes raster-only PDFs without fetching fonts and honors strictFonts when font loading fails", async () => {
    const pngBlob = new Blob([ONE_BY_ONE_PNG_BYTES], { type: "image/png" });
    const fetchSpy = spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("network blocked"),
    );

    try {
      const rasterOnlyPdf = await encodeRasterTextPdf({
        blob: pngBlob,
        height: 10,
        width: 10,
      });
      expect(rasterOnlyPdf.type).toBe("application/pdf");
      expect(rasterOnlyPdf.size).toBeGreaterThan(0);
      expect(fetchSpy).not.toHaveBeenCalled();

      // Default (strictFonts = false) falls back to Helvetica when Geist cannot be fetched.
      const fallbackPdf = await encodeRasterTextPdf(
        {
          blob: pngBlob,
          height: 100,
          textItems: [
            {
              fontStyle: "normal",
              fontWeight: 400,
              label: "Na",
              size: 16,
              x: 10,
              y: 20,
            },
          ],
          width: 100,
        },
        { background: "white", halo: false },
      );
      expect(fallbackPdf.type).toBe("application/pdf");
      expect(fallbackPdf.size).toBeGreaterThan(0);

      // strictFonts = true throws instead of silently falling back.
      await expect(
        encodeRasterTextPdf(
          {
            blob: pngBlob,
            height: 100,
            textItems: [
              {
                fontStyle: "normal",
                fontWeight: 400,
                label: "Na",
                size: 16,
                x: 10,
                y: 20,
              },
            ],
            width: 100,
          },
          { background: "white", halo: false, strictFonts: true },
        ),
      ).rejects.toThrow(/network blocked|Failed to/i);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("downsampleCanvas", () => {
  test("performs staged 2:1 halving for 4x while keeping 2x and 1x single-step", () => {
    const drawSteps: Array<{
      fromHeight: number;
      fromWidth: number;
      quality: string;
      smoothing: boolean;
      toHeight: number;
      toWidth: number;
    }> = [];
    const getContextSpy = spyOn(
      HTMLCanvasElement.prototype,
      "getContext",
    ).mockImplementation((() => {
      const ctx = {
        imageSmoothingEnabled: false,
        imageSmoothingQuality: "low",
        drawImage(
          source: HTMLCanvasElement,
          _dx: number,
          _dy: number,
          dWidth: number,
          dHeight: number,
        ) {
          drawSteps.push({
            fromHeight: source.height,
            fromWidth: source.width,
            quality: ctx.imageSmoothingQuality,
            smoothing: ctx.imageSmoothingEnabled,
            toHeight: dHeight,
            toWidth: dWidth,
          });
        },
      };
      return ctx;
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext);

    try {
      const makeCanvas = (width: number, height: number) => {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        return canvas;
      };

      // 1x: single-step copy, zero intermediate canvases.
      drawSteps.length = 0;
      const out1x = downsampleCanvas(makeCanvas(200, 100), 200, 100);
      expect(out1x.width).toBe(200);
      expect(out1x.height).toBe(100);
      expect(drawSteps).toEqual([
        {
          fromWidth: 200,
          fromHeight: 100,
          toWidth: 200,
          toHeight: 100,
          smoothing: true,
          quality: "high",
        },
      ]);

      // 2x: single-step downscale, zero intermediate canvases.
      drawSteps.length = 0;
      const out2x = downsampleCanvas(makeCanvas(400, 200), 200, 100);
      expect(out2x.width).toBe(200);
      expect(out2x.height).toBe(100);
      expect(drawSteps).toEqual([
        {
          fromWidth: 400,
          fromHeight: 200,
          toWidth: 200,
          toHeight: 100,
          smoothing: true,
          quality: "high",
        },
      ]);

      // 4x: staged 2:1 halving (800x400 -> 400x200 -> 200x100).
      drawSteps.length = 0;
      const out4x = downsampleCanvas(makeCanvas(800, 400), 200, 100);
      expect(out4x.width).toBe(200);
      expect(out4x.height).toBe(100);
      expect(drawSteps).toEqual([
        {
          fromWidth: 800,
          fromHeight: 400,
          toWidth: 400,
          toHeight: 200,
          smoothing: true,
          quality: "high",
        },
        {
          fromWidth: 400,
          fromHeight: 200,
          toWidth: 200,
          toHeight: 100,
          smoothing: true,
          quality: "high",
        },
      ]);

      // Non-uniform >2x clamps the already-at-target axis cleanly.
      drawSteps.length = 0;
      const outAniso = downsampleCanvas(makeCanvas(803, 100), 200, 100);
      expect(outAniso.width).toBe(200);
      expect(outAniso.height).toBe(100);
      expect(drawSteps).toEqual([
        {
          fromWidth: 803,
          fromHeight: 100,
          toWidth: 402,
          toHeight: 100,
          smoothing: true,
          quality: "high",
        },
        {
          fromWidth: 402,
          fromHeight: 100,
          toWidth: 201,
          toHeight: 100,
          smoothing: true,
          quality: "high",
        },
        {
          fromWidth: 201,
          fromHeight: 100,
          toWidth: 200,
          toHeight: 100,
          smoothing: true,
          quality: "high",
        },
      ]);
    } finally {
      getContextSpy.mockRestore();
    }
  });
});
