import { describe, expect, test } from "bun:test";
import type { Vector3 } from "three";

import type { SceneSpec } from "../src/api/scene";
import {
  FigureSpecResolutionError,
  resolveFigureSpec,
  serializeFigureDocumentToSpec,
  type FigureSpecInput,
} from "../src/model/figureSpecResolver";
import {
  computeCrystalCameraVectors,
  createDefaultCrystalCameraState,
} from "../src/scene/crystalCamera";
import type { VectorTuple } from "../src/scene/viewMath";

const MONOCLINIC_CELL: VectorTuple[] = [
  [4, 0, 0],
  [0, 3, 0],
  [2, 0, 4],
];

function createTestScene(
  cellVectors: VectorTuple[] = MONOCLINIC_CELL,
): SceneSpec {
  return {
    atoms: [
      {
        element: "Ti",
        fractionalPosition: [0, 0, 0],
        id: "Ti-0",
        imageOffset: [0, 0, 0],
        imageReasons: [],
        isPeriodicImage: false,
        position: [0, 0, 0],
        siteId: "site-Ti-0",
        siteIndex: 0,
        visibilityDependencies: [],
        visibilityDependencyGroups: [],
      },
      {
        element: "O",
        fractionalPosition: [0.5, 0, 0],
        id: "O-1",
        imageOffset: [0, 0, 0],
        imageReasons: [],
        isPeriodicImage: false,
        position: [2, 0, 0],
        siteId: "site-O-1",
        siteIndex: 1,
        visibilityDependencies: [],
        visibilityDependencyGroups: [],
      },
    ],
    bondAlgorithm: "crystal-nn",
    bondFamilies: [
      {
        elements: ["O", "Ti"],
        key: "O|Ti",
        maxLength: 2.0,
        minLength: 2.0,
      },
    ],
    bonds: [
      {
        endAtomIndex: 1,
        endImageOffset: [0, 0, 0],
        endSiteId: "site-O-1",
        familyKey: "O|Ti",
        id: "bond-0",
        length: 2.0,
        relationId: "rel-Ti-O-0",
        relativeImageOffset: [0, 0, 0],
        startAtomIndex: 0,
        startImageOffset: [0, 0, 0],
        startSiteId: "site-Ti-0",
        visibilityDependencies: [],
        visibilityDependencyGroups: [],
      },
    ],
    cell: {
      vectors: cellVectors,
    },
    connectivity: "ready",
    polyhedra: [],
    summary: {
      atomCount: 2,
      cell: {
        a: "4.00",
        alpha: "90.00",
        b: "3.00",
        beta: "63.43",
        c: "4.47",
        gamma: "90.00",
      },
      formula: "TiO",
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

function expectVectorClose(actual: Vector3, expected: VectorTuple) {
  expect(actual.x).toBeCloseTo(expected[0], 5);
  expect(actual.y).toBeCloseTo(expected[1], 5);
  expect(actual.z).toBeCloseTo(expected[2], 5);
}

describe("figureSpecResolver", () => {
  test("resolves null, undefined, and minimal partial specs preserving explicit false and 0", () => {
    const scene = createTestScene();
    const emptyResolved = resolveFigureSpec(scene, null);
    expect(emptyResolved.warnings).toEqual([]);
    expect(emptyResolved.figure.camera).toEqual(
      createDefaultCrystalCameraState(scene.cell.vectors),
    );
    expect(emptyResolved.figure.display.visibility.atoms).toBe(true);
    expect(emptyResolved.figure.display.opacity.atoms).toBe(100);

    const partial = resolveFigureSpec(scene, {
      display: {
        opacity: {
          atoms: 0,
          bonds: 0,
        },
        showCrystalAxisLabels: false,
        structureLineWidth: {
          unitCell: 2.5,
        },
        unitCellLineStyle: "dashed",
        visibility: {
          atoms: false,
          bonds: false,
          boundaryAtoms: false,
          unitCell: false,
        },
      },
      lighting: {
        strength: 1.5,
      },
      style: {
        atomRadius: 0,
        bondThickness: 0,
        distinctSimilarColors: false,
        fogAmount: 0,
        fogEnabled: false,
        fogStart: 0,
      },
    });

    expect(partial.warnings).toEqual([]);
    expect(partial.figure.display.visibility.atoms).toBe(false);
    expect(partial.figure.display.visibility.bonds).toBe(false);
    expect(partial.figure.display.visibility.unitCell).toBe(false);
    expect(partial.figure.display.visibility.boundaryAtoms).toBe(false);
    expect(partial.figure.display.opacity.atoms).toBe(0);
    expect(partial.figure.display.opacity.bonds).toBe(0);
    expect(partial.figure.display.opacity.unitCell).toBe(100);
    expect(partial.figure.display.showCrystalAxisLabels).toBe(false);
    expect(partial.figure.display.unitCellLineStyle).toBe("dashed");
    expect(partial.figure.display.structureLineWidth).toEqual({
      polyhedra: 1,
      unitCell: 2.5,
    });
    expect(partial.figure.lighting.strength).toBe(1.5);
    expect(partial.figure.style.atomRadius).toBe(0);
    expect(partial.figure.style.bondThickness).toBe(0);
    expect(partial.figure.style.distinguishSimilarColors).toBe(false);
    expect(partial.figure.style.fogEnabled).toBe(false);
    expect(partial.figure.style.fogStart).toBe(0);
    expect(partial.figure.style.fogAmount).toBe(0);
  });

  test("resolves camera standard, view, plane, roll, and lossless state on non-orthogonal monoclinic cell", () => {
    const scene = createTestScene(MONOCLINIC_CELL);

    const standard = resolveFigureSpec(scene, { camera: { standard: true } });
    expect(standard.figure.camera).toEqual(
      createDefaultCrystalCameraState(MONOCLINIC_CELL),
    );

    const standardRolled = resolveFigureSpec(scene, {
      camera: { roll: 45, standard: true },
    });
    expect(standardRolled.figure.camera.rollDegrees).toBeCloseTo(45, 5);

    // Direct [0 0 1] points along c = (2, 0, 4).
    const directView = resolveFigureSpec(scene, {
      camera: { view: [0, 0, 1] },
    });
    const directVectors = computeCrystalCameraVectors(
      MONOCLINIC_CELL,
      directView.figure.camera,
    );
    expectVectorClose(directVectors.outward, [
      1 / Math.sqrt(5),
      0,
      2 / Math.sqrt(5),
    ]);
    expect(directView.figure.camera.rollDegrees).toBe(0);

    // Reciprocal (0 0 1) plane normal points perpendicular to ab plane = (0, 0, 1).
    const planeView = resolveFigureSpec(scene, {
      camera: { plane: [0, 0, 1] },
    });
    const planeVectors = computeCrystalCameraVectors(
      MONOCLINIC_CELL,
      planeView.figure.camera,
    );
    expect(planeView.figure.camera.primaryBasis).toBe("reciprocal");
    expectVectorClose(planeVectors.outward, [0, 0, 1]);
    expectVectorClose(planeVectors.right, [1, 0, 0]);
    expectVectorClose(planeVectors.up, [0, 1, 0]);
    expect(planeView.figure.camera.rollDegrees).toBe(0);

    // Roll 90 degrees around reciprocal (0 0 1).
    const planeRolled = resolveFigureSpec(scene, {
      camera: { plane: [0, 0, 1], roll: 90 },
    });
    const planeRolledVectors = computeCrystalCameraVectors(
      MONOCLINIC_CELL,
      planeRolled.figure.camera,
    );
    expectVectorClose(planeRolledVectors.outward, [0, 0, 1]);
    expectVectorClose(planeRolledVectors.right, [0, 1, 0]);
    expectVectorClose(planeRolledVectors.up, [-1, 0, 0]);
    expect(planeRolled.figure.camera.rollDegrees).toBe(90);

    // Lossless replay via exact CrystalCameraState.
    const replayed = resolveFigureSpec(scene, {
      camera: { state: planeRolled.figure.camera },
    });
    expect(replayed.figure.camera).toEqual(planeRolled.figure.camera);
  });

  test("matches unordered element pairs (Ti|O == O|Ti) for bondFamilies and bonding cutoffs and rejects reversed duplicates", () => {
    const scene = createTestScene();

    const resolved = resolveFigureSpec(scene, {
      bonding: {
        algorithm: "minimum-distance",
        cutoffs: {
          "Ti|O": { max: 2.3, min: 1.5 },
        },
      },
      style: {
        bondFamilies: {
          "Ti|O": { opacity: 60, radius: 0.14, visible: true },
        },
      },
    });

    expect(resolved.warnings).toEqual([]);
    expect(resolved.figure.bonding).toEqual({
      customProfile: {
        baseAlgorithm: "minimum-distance",
        cutoffOverrides: {
          "O|Ti": { max: 2.3, min: 1.5 },
        },
      },
      mode: "custom",
    });
    expect(resolved.figure.style.objectStyles.bondFamilyOverrides).toEqual({
      "O|Ti": { opacity: 60, radius: 0.14, visible: true },
    });

    expect(() =>
      resolveFigureSpec(scene, {
        style: {
          bondFamilies: {
            "O|Ti": { opacity: 50 },
            "Ti|O": { opacity: 80 },
          },
        },
      }),
    ).toThrow(FigureSpecResolutionError);

    expect(() =>
      resolveFigureSpec(scene, {
        bonding: {
          cutoffs: {
            "O|Ti": { max: 2.2, min: 1.2 },
            "Ti|O": { max: 2.4, min: 1.2 },
          },
        },
      }),
    ).toThrow(FigureSpecResolutionError);
  });

  test("enforces cross-structure safety for source.sha256 mismatch and handles strict mode", () => {
    const scene = createTestScene();
    const spec: FigureSpecInput = {
      source: { sha256: "aaaa1111" },
      style: {
        atoms: {
          "site-Ti-0": { color: "#ff0000", radius: 0.5 },
        },
        bonds: {
          "rel-Ti-O-0": { opacity: 40, visible: false },
        },
        elements: {
          Fe: { visible: false },
          Ti: { opacity: 80 },
        },
      },
    };

    // Matching fingerprint applies site-specific overrides and warns on unknown element Fe.
    const matched = resolveFigureSpec(scene, spec, {
      sourceSha256: "AAAA1111",
    });
    expect(matched.figure.style.objectStyles.atomOverrides).toEqual({
      "site-Ti-0": { color: "#ff0000", radius: 0.5 },
    });
    expect(matched.figure.style.objectStyles.bondOverrides).toEqual({
      "rel-Ti-O-0": { opacity: 40, visible: false },
    });
    expect(matched.figure.style.objectStyles.elementOverrides).toEqual({
      Ti: { opacity: 80 },
    });
    expect(matched.warnings.map((w) => w.code)).toEqual(["unknown-element"]);

    // Mismatched fingerprint prunes all style.atoms and style.bonds and emits warning.
    const mismatched = resolveFigureSpec(scene, spec, {
      sourceSha256: "bbbb2222",
    });
    expect(mismatched.figure.style.objectStyles.atomOverrides).toEqual({});
    expect(mismatched.figure.style.objectStyles.bondOverrides).toEqual({});
    expect(mismatched.figure.style.objectStyles.elementOverrides).toEqual({
      Ti: { opacity: 80 },
    });
    expect(mismatched.warnings.map((w) => w.code)).toContain(
      "source-fingerprint-mismatch",
    );

    // Strict mode throws on source fingerprint mismatch.
    expect(() =>
      resolveFigureSpec(
        scene,
        {
          source: { sha256: "aaaa1111" },
          style: { atoms: { "site-Ti-0": { opacity: 50 } } },
        },
        { sourceSha256: "bbbb2222", strict: true },
      ),
    ).toThrow(FigureSpecResolutionError);

    // Strict mode throws on missing element / bond family / atom site / bond relation.
    expect(() =>
      resolveFigureSpec(
        scene,
        { style: { elements: { Fe: { visible: false } } } },
        { strict: true },
      ),
    ).toThrow(FigureSpecResolutionError);
    expect(() =>
      resolveFigureSpec(
        scene,
        { style: { bondFamilies: { "Fe|O": { visible: false } } } },
        { strict: true },
      ),
    ).toThrow(FigureSpecResolutionError);
    expect(() =>
      resolveFigureSpec(
        scene,
        { style: { atoms: { "missing-site": { visible: false } } } },
        { strict: true },
      ),
    ).toThrow(FigureSpecResolutionError);
    expect(() =>
      resolveFigureSpec(
        scene,
        { style: { bonds: { "missing-bond": { visible: false } } } },
        { strict: true },
      ),
    ).toThrow(FigureSpecResolutionError);
  });

  test("enforces JPG white default, rejects JPG transparent, and validates catalogs", () => {
    const scene = createTestScene();

    const jpgDefault = resolveFigureSpec(scene, {
      export: { format: "jpg" },
    });
    expect(jpgDefault.figure.export.format).toBe("jpg");
    expect(jpgDefault.figure.export.background).toBe("white");

    const jpgBlack = resolveFigureSpec(scene, {
      export: { background: "black", format: "jpg" },
    });
    expect(jpgBlack.figure.export.background).toBe("black");

    expect(() =>
      resolveFigureSpec(scene, {
        export: { background: "transparent", format: "jpg" },
      }),
    ).toThrow(FigureSpecResolutionError);

    expect(() =>
      resolveFigureSpec(scene, {
        style: { materialPreset: "non-existent-preset" },
      }),
    ).toThrow(FigureSpecResolutionError);

    expect(() =>
      resolveFigureSpec(scene, {
        style: { colorScheme: "non-existent-scheme" },
      }),
    ).toThrow(FigureSpecResolutionError);

    expect(() =>
      resolveFigureSpec(scene, {
        camera: { plane: [0, 0, 1], view: [0, 0, 1] },
      }),
    ).toThrow(FigureSpecResolutionError);

    expect(() =>
      resolveFigureSpec(scene, {
        camera: { view: [0, 0, 0] },
      }),
    ).toThrow(FigureSpecResolutionError);
  });

  test("maps elementColors to sparse customColormap and round-trips cleanly via serializeFigureDocumentToSpec", () => {
    const scene = createTestScene();
    const input: FigureSpecInput = {
      version: 1,
      source: { sha256: "deadbeef" },
      bonding: {
        algorithm: "cut-off-dict",
        cutoffs: {
          "Ti|O": { max: 2.5, min: 1.0 },
        },
      },
      camera: {
        plane: [1, 0, 1],
        roll: 25,
      },
      display: {
        opacity: {
          atoms: 90,
          bonds: 80,
          polyhedra: 55,
          unitCell: 70,
        },
        showCrystalAxisLabels: false,
        structureLineWidth: {
          polyhedra: 1.5,
          unitCell: 2,
        },
        unitCellLineStyle: "dashed",
        visibility: {
          atoms: true,
          bonds: true,
          boundaryAtoms: false,
          oneHopBondedAtoms: true,
          polyhedra: true,
          unitCell: true,
        },
      },
      style: {
        atomRadius: 55,
        atomRadiusModel: "vdw",
        atoms: {
          "site-Ti-0": { color: "#112233", opacity: 85, radius: 0.7 },
        },
        bondColorMode: "unicolor",
        bondFamilies: {
          "Ti|O": { opacity: 75, radius: 0.12 },
        },
        bondThickness: 120,
        bondUniformColor: "#445566",
        bonds: {
          "rel-Ti-O-0": { visible: false },
        },
        colorScheme: "vesta",
        distinctSimilarColors: false,
        elementColors: {
          O: "#aa0000",
        },
        elements: {
          O: { opacity: 95 },
        },
        fogAffectsUnitCell: true,
        fogAmount: 30,
        fogEnabled: true,
        fogStart: 20,
        materialPreset: "glossy",
      },
      lighting: {
        strength: 1.25,
      },
      export: {
        aspectRatioLocked: true,
        background: "black",
        combineComponents: false,
        components: {
          crystalAxes: true,
          legend: true,
          structure: true,
        },
        format: "pdf",
        height: 1200,
        legendLayout: "vertical",
        meshQuality: "xhigh",
        supersampling: 1,
        width: 1600,
      },
    };

    const first = resolveFigureSpec(scene, input, { sourceSha256: "deadbeef" });
    expect(first.warnings).toEqual([]);
    expect(first.figure.style.colorSchemeMode).toBe("custom");
    expect(first.figure.style.customColormap).toEqual({
      baseColorScheme: "vesta",
      elements: { O: "#aa0000" },
    });

    const serialized = serializeFigureDocumentToSpec(first.figure, {
      sourceSha256: "deadbeef",
    });
    expect(serialized).toEqual(first.resolvedSpec);
    expect(serialized.version).toBe(1);
    expect(serialized.source).toEqual({ sha256: "deadbeef" });

    const second = resolveFigureSpec(scene, serialized, {
      sourceSha256: "deadbeef",
    });
    expect(second.warnings).toEqual([]);
    expect(second.figure).toEqual(first.figure);
  });
});
