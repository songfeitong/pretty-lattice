import { describe, expect, test } from "bun:test";

import {
  createFigureExportZipBlob,
  createZipBlob,
  type FigureExportFile,
} from "../src/app/exportFigure";

describe("exportFigure", () => {
  test("creates an uncompressed ZIP with foldered export files", async () => {
    const files: FigureExportFile[] = [
      {
        blob: new Blob(["structure"]),
        fileName: "NaCl.png",
        format: "png",
      },
      {
        blob: new Blob(["legend"]),
        fileName: "NaCl-legend.png",
        format: "png",
      },
    ];

    const zip = await createFigureExportZipBlob(files, "NaCl");
    const bytes = new Uint8Array(await zip.arrayBuffer());

    expect(zip.type).toBe("application/zip");
    expect(zipFileNames(bytes)).toEqual(["NaCl/NaCl.png", "NaCl/NaCl-legend.png"]);
  });

  test("creates a valid empty ZIP envelope", async () => {
    const zip = await createZipBlob([]);
    const bytes = new Uint8Array(await zip.arrayBuffer());
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    expect(view.getUint32(0, true)).toBe(0x06054b50);
    expect(view.getUint16(8, true)).toBe(0);
    expect(view.getUint16(10, true)).toBe(0);
  });

  test("standalone legend export matches rendered structure color on LiCl vesta-soft when Cl is hidden", async () => {
    // Import with a distinct query so App.test.tsx's module mock of exportFigure does not shadow createFigureExportFiles.
    const exportFigureModulePath = "../src/app/exportFigure.ts?real-b5";
    const { createFigureExportFiles } = (await import(
      exportFigureModulePath
    )) as typeof import("../src/app/exportFigure");
    const { Quaternion } = await import("three");
    const {
      DEFAULT_STRUCTURE_LINE_WIDTH,
      baseColorSchemeForStyle,
      createDefaultComponentOpacity,
      createDefaultComponentVisibility,
      createDefaultExportSettings,
      createDefaultStyle,
      elementColorOverridesForStyle,
      setElementOverrideProperty,
      visibleSceneForComponents,
    } = await import("../src/model");
    const { createAtomRenderItems } = await import("../src/scene/AtomRenderItems");
    const { createCameraPoseSnapshot } = await import("../src/scene/cameraPose");
    const { spyOn } = await import("bun:test");

    const scene = {
      atoms: [
        {
          element: "Li",
          fractionalPosition: [0, 0, 0] as [number, number, number],
          id: "Li-0",
          imageOffset: [0, 0, 0] as [number, number, number],
          imageReasons: [],
          isPeriodicImage: false,
          position: [0, 0, 0] as [number, number, number],
          siteId: "Li-0",
          siteIndex: 0,
          visibilityDependencies: [],
          visibilityDependencyGroups: [],
        },
        {
          element: "Cl",
          fractionalPosition: [0.5, 0.5, 0.5] as [number, number, number],
          id: "Cl-1",
          imageOffset: [0, 0, 0] as [number, number, number],
          imageReasons: [],
          isPeriodicImage: false,
          position: [2, 2, 2] as [number, number, number],
          siteId: "Cl-1",
          siteIndex: 1,
          visibilityDependencies: [],
          visibilityDependencyGroups: [],
        },
      ],
      bondAlgorithm: "crystal-nn" as const,
      bondFamilies: [],
      bonds: [],
      connectivity: "ready" as const,
      cell: {
        vectors: [
          [4, 0, 0] as [number, number, number],
          [0, 4, 0] as [number, number, number],
          [0, 0, 4] as [number, number, number],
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
        formula: "LiCl",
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
    const visibility = createDefaultComponentVisibility(scene);
    const visibleScene = visibleSceneForComponents(
      scene,
      visibility,
      style.objectStyles,
    )!;
    const [structureLi] = createAtomRenderItems({
      atomOpacity: 100,
      atoms: visibleScene.atoms,
      colorOverrides: elementColorOverridesForStyle(scene.atoms, style),
      colorScheme: baseColorSchemeForStyle(style),
      style,
    });

    const gradientStops: string[] = [];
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
      fill: () => {},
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

    try {
      const files = await createFigureExportFiles({
        cameraPose: createCameraPoseSnapshot(new Quaternion()),
        componentOpacity: createDefaultComponentOpacity(),
        componentVisibility: visibility,
        fileName: "LiCl.cif",
        lightStrength: 1,
        scene,
        settings: {
          ...createDefaultExportSettings(),
          combineComponents: false,
          components: {
            crystalAxes: false,
            legend: true,
            structure: false,
          },
          format: "png",
          supersampling: 1,
        },
        showCrystalAxisLabels: false,
        structureLineWidth: DEFAULT_STRUCTURE_LINE_WIDTH,
        style,
        unitCellLineStyle: "solid",
      });

      expect(files.map((file: FigureExportFile) => file.fileName)).toEqual([
        "LiCl-legend.png",
      ]);
      const [r, g, b] = [
        Number.parseInt(structureLi!.color.slice(1, 3), 16),
        Number.parseInt(structureLi!.color.slice(3, 5), 16),
        Number.parseInt(structureLi!.color.slice(5, 7), 16),
      ];
      expect(gradientStops).toContain(`rgba(${r}, ${g}, ${b}, 1.0000)`);
    } finally {
      getContextSpy.mockRestore();
      toBlobSpy.mockRestore();
    }
  });
});

function zipFileNames(bytes: Uint8Array): string[] {
  const names: string[] = [];
  const decoder = new TextDecoder();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;

  while (offset + 4 <= bytes.byteLength && view.getUint32(offset, true) === 0x04034b50) {
    const compressedSize = view.getUint32(offset + 18, true);
    const fileNameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const fileNameStart = offset + 30;
    names.push(decoder.decode(bytes.subarray(fileNameStart, fileNameStart + fileNameLength)));
    offset = fileNameStart + fileNameLength + extraLength + compressedSize;
  }

  return names;
}
