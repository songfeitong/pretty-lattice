import { describe, expect, test } from "bun:test";
import { Quaternion, type Vector3 } from "three";

import type { SceneSpec } from "../src/api/scene";
import {
  baseColorSchemeForStyle,
  elementColorOverridesForStyle,
  resolveAtomAppearance,
  resolveBondOpacityForStyle,
  resolveBondRadiusForStyle,
  resolveBondVisibleForStyle,
} from "../src/model";
import {
  FigureSpecResolutionError,
  parseFigureSpec,
  resolveFigureSpec,
  serializeFigureDocumentToSpec,
  specNeedsConnectivity,
  type FigureSpecInput,
} from "../src/model/figureSpecResolver";
import {
  cameraQuaternionsEquivalent,
  computeCrystalCameraPose,
  computeCrystalCameraVectors,
  createDefaultCrystalCameraState,
  stateFromViewVectorsExact,
} from "../src/scene/crystalCamera";
import type { VectorTuple } from "../src/scene/viewMath";

const SHA_A = "a".repeat(64);
const SHA_A_UPPER = "A".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_DEADBEEF = "deadbeef".repeat(8);

const MONOCLINIC_CELL: VectorTuple[] = [
  [4, 0, 0],
  [0, 3, 0],
  [2, 0, 4],
];

const TRICLINIC_CELL: VectorTuple[] = [
  [5, 0, 0],
  [1.5, 4.5, 0],
  [1, 1.2, 4],
];

const CUBIC_CELL: VectorTuple[] = [
  [4, 0, 0],
  [0, 4, 0],
  [0, 0, 4],
];

function createTestScene(
  cellVectors: VectorTuple[] = MONOCLINIC_CELL,
  overrides: Partial<SceneSpec> = {},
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
    ...overrides,
  };
}

function createOVCNScene(): SceneSpec {
  const elements = ["O", "V", "C", "N"] as const;
  return createTestScene(CUBIC_CELL, {
    atoms: elements.map((element, index) => ({
      element,
      fractionalPosition: [index * 0.2, 0, 0],
      id: `${element}-${index}`,
      imageOffset: [0, 0, 0],
      imageReasons: [],
      isPeriodicImage: false,
      position: [index * 0.8, 0, 0],
      siteId: `${element}-${index}`,
      siteIndex: index,
      visibilityDependencies: [],
      visibilityDependencyGroups: [],
    })),
    bondFamilies: [],
    bonds: [],
    summary: {
      ...createTestScene().summary,
      atomCount: elements.length,
      formula: "OVCN",
    },
  });
}

function expectVectorClose(actual: Vector3, expected: VectorTuple, digits = 6) {
  expect(actual.x).toBeCloseTo(expected[0], digits);
  expect(actual.y).toBeCloseTo(expected[1], digits);
  expect(actual.z).toBeCloseTo(expected[2], digits);
}

function expectResolutionError(
  fn: () => unknown,
  expected: { code?: string; path?: string },
): FigureSpecResolutionError {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(FigureSpecResolutionError);
  const err = caught as FigureSpecResolutionError;
  if (expected.code !== undefined) {
    expect(err.code).toBe(expected.code);
  }
  if (expected.path !== undefined) {
    expect(err.path).toBe(expected.path);
  }
  return err;
}

describe("Clean FigureSpec v1 (parseFigureSpec & resolveFigureSpec)", () => {
  test("resolves null, undefined, and minimal partial specs preserving explicit false and 0", () => {
    const scene = createTestScene();
    const emptyResolved = resolveFigureSpec(scene, null);
    expect(emptyResolved.warnings).toEqual([]);
    expect(emptyResolved.exportSizing).toBe("fixed");
    expect(emptyResolved.figure.export.aspectRatioLocked).toBe(false);
    expect(emptyResolved.figure.camera).toEqual(
      createDefaultCrystalCameraState(scene.cell.vectors),
    );
    expect(emptyResolved.figure.display.visibility.atoms).toBe(true);
    expect(emptyResolved.figure.display.opacity.atoms).toBe(100);
    expect(emptyResolved.resolvedSpec.camera).toBeUndefined();

    const partial = resolveFigureSpec(scene, {
      atoms: {
        autoDistinguishColors: false,
        opacity: 0,
        radiusScale: 0,
        visible: false,
      },
      axes: {
        labels: false,
      },
      bonds: {
        opacity: 0,
        radiusAngstrom: 0,
        visible: false,
      },
      scene: {
        fog: {
          amount: 0,
          enabled: false,
          start: 0,
        },
        lighting: {
          intensityScale: 1.5,
        },
      },
      structure: {
        periodicImages: {
          boundary: false,
        },
      },
      unitCell: {
        lineStyle: "dashed",
        lineWidthScale: 2.5,
        visible: false,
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

  test("strictly validates schema, rejects unknown keys, explicit nulls, booleans, non-6-digit hex, and reports RFC 6901 JSON Pointer paths", () => {
    const scene = createTestScene();

    // parseFigureSpec requires version: 1 as strict integer
    expectResolutionError(() => parseFigureSpec({}), {
      code: "unsupported-version",
      path: "/version",
    });
    expectResolutionError(() => parseFigureSpec({ version: true }), {
      code: "unsupported-version",
      path: "/version",
    });
    expectResolutionError(() => parseFigureSpec({ version: 2 }), {
      code: "unsupported-version",
      path: "/version",
    });
    expectResolutionError(() => parseFigureSpec(null), {
      code: "invalid-type",
      path: "",
    });
    expect(parseFigureSpec({ version: 1 })).toEqual({ version: 1 });

    // Old top-level keys (style, display, lighting) are rejected as unknown fields
    expectResolutionError(
      () => resolveFigureSpec(scene, { style: {} } as unknown as FigureSpecInput),
      { code: "unknown-field", path: "/style" },
    );
    expectResolutionError(
      () => resolveFigureSpec(scene, { display: {} } as unknown as FigureSpecInput),
      { code: "unknown-field", path: "/display" },
    );
    expectResolutionError(
      () => resolveFigureSpec(scene, { lighting: {} } as unknown as FigureSpecInput),
      { code: "unknown-field", path: "/lighting" },
    );

    // Extra keys rejected on nested fixed objects (including old camera.standard/state, export.aspectRatioLocked, BondOverride.color)
    expectResolutionError(
      () =>
        resolveFigureSpec(scene, {
          camera: { standard: true } as unknown as FigureSpecInput["camera"],
        }),
      { code: "unknown-field", path: "/camera/standard" },
    );
    expectResolutionError(
      () =>
        resolveFigureSpec(scene, {
          export: { aspectRatioLocked: true } as unknown as FigureSpecInput["export"],
        }),
      { code: "unknown-field", path: "/export/aspectRatioLocked" },
    );
    expectResolutionError(
      () =>
        resolveFigureSpec(scene, {
          bonds: {
            families: {
              "O|Ti": { color: "#112233" } as unknown as Record<string, unknown>,
            },
          },
        } as unknown as FigureSpecInput),
      { code: "unknown-field", path: "/bonds/families/O|Ti/color" },
    );

    // Explicit null rejected
    expectResolutionError(
      () =>
        resolveFigureSpec(scene, {
          atoms: { opacity: null as unknown as number },
        }),
      { code: "invalid-type", path: "/atoms/opacity" },
    );
    expectResolutionError(
      () =>
        resolveFigureSpec(scene, {
          camera: null as unknown as FigureSpecInput["camera"],
        }),
      { code: "invalid-type", path: "/camera" },
    );

    // Booleans and NaN/Infinity rejected for numbers
    expectResolutionError(
      () =>
        resolveFigureSpec(scene, {
          atoms: { radiusScale: true as unknown as number },
        }),
      { code: "invalid-number", path: "/atoms/radiusScale" },
    );
    expectResolutionError(
      () =>
        resolveFigureSpec(scene, {
          scene: { lighting: { intensityScale: Number.NaN } },
        }),
      { code: "invalid-number", path: "/scene/lighting/intensityScale" },
    );
    expectResolutionError(
      () =>
        resolveFigureSpec(scene, {
          camera: { rollDegrees: Number.POSITIVE_INFINITY },
        }),
      { code: "invalid-number", path: "/camera/rollDegrees" },
    );

    // Strict 6-digit hex color (reject 8-digit #RRGGBBAA, 3-digit, whitespace)
    expectResolutionError(
      () =>
        resolveFigureSpec(scene, {
          atoms: { elements: { Ti: { color: "#11223344" } } },
        }),
      { code: "invalid-color", path: "/atoms/elements/Ti/color" },
    );
    expectResolutionError(
      () =>
        resolveFigureSpec(scene, {
          bonds: { color: "#11223344" },
        }),
      { code: "invalid-bond-color", path: "/bonds/color" },
    );
    expectResolutionError(
      () =>
        resolveFigureSpec(scene, {
          atoms: { elements: { Ti: { color: " #112233" } } },
        }),
      { code: "invalid-color", path: "/atoms/elements/Ti/color" },
    );

    // bonds.radiusAngstrom bounds: 0 or [0.01, 0.2]
    expectResolutionError(
      () => resolveFigureSpec(scene, { bonds: { radiusAngstrom: 0.005 } }),
      { code: "out-of-range", path: "/bonds/radiusAngstrom" },
    );
    expectResolutionError(
      () => resolveFigureSpec(scene, { bonds: { radiusAngstrom: -0.01 } }),
      { code: "out-of-range", path: "/bonds/radiusAngstrom" },
    );
    expectResolutionError(
      () => resolveFigureSpec(scene, { bonds: { radiusAngstrom: 0.25 } }),
      { code: "out-of-range", path: "/bonds/radiusAngstrom" },
    );
    expect(
      resolveFigureSpec(scene, { bonds: { radiusAngstrom: 0 } }).figure.style
        .bondThickness,
    ).toBe(0);
    expect(
      resolveFigureSpec(scene, { bonds: { radiusAngstrom: 0.01 } }).figure.style
        .bondThickness,
    ).toBe(10);
    expect(
      resolveFigureSpec(scene, { bonds: { radiusAngstrom: 0.2 } }).figure.style
        .bondThickness,
    ).toBe(200);

    // Non-empty trimmed keys & RFC 6901 escaping (~ -> ~0, / -> ~1)
    expectResolutionError(
      () =>
        resolveFigureSpec(scene, {
          atoms: { elements: { " Ti": { opacity: 0.5 } } },
        }),
      { code: "invalid-key", path: "/atoms/elements/ Ti" },
    );
    expectResolutionError(
      () =>
        resolveFigureSpec(
          scene,
          {
            atoms: { sites: { "site/0~a": { opacity: 0.5 } } },
          },
          { strict: true },
        ),
      { code: "unknown-atom-site", path: "/atoms/sites/site~10~0a" },
    );

    // Export validation: JPG + transparent, strict int, pixel budget, all 3 layers hidden
    expect(
      resolveFigureSpec(scene, { export: { format: "jpg" } }).figure.export
        .background,
    ).toBe("white");
    expectResolutionError(
      () =>
        resolveFigureSpec(scene, {
          export: { background: "transparent", format: "jpg" },
        }),
      { code: "jpg-needs-opaque-background", path: "/export/background" },
    );
    expectResolutionError(
      () => resolveFigureSpec(scene, { export: { widthPx: 1000.5 } }),
      { code: "invalid-integer", path: "/export/widthPx" },
    );
    expectResolutionError(
      () =>
        resolveFigureSpec(scene, {
          export: { heightPx: 2000, supersampling: 4, widthPx: 3000 },
        }),
      { code: "size-too-large", path: "/export" },
    );
    expectResolutionError(
      () =>
        resolveFigureSpec(scene, {
          axes: { visible: false },
          legend: { visible: false },
          structure: { visible: false },
        }),
      { code: "no-components", path: "" },
    );
  });

  test("Bug #3: monoclinic and triclinic standard view rollDegrees: 0 equals omitted, supports view/plane/up/rollDegrees, preserves intent, and round-trips exact quaternions", () => {
    for (const cell of [CUBIC_CELL, MONOCLINIC_CELL, TRICLINIC_CELL]) {
      const scene = createTestScene(cell);
      const omitted = resolveFigureSpec(scene, null);
      const emptyCamera = resolveFigureSpec(scene, { camera: {} });
      const zeroRoll = resolveFigureSpec(scene, { camera: { rollDegrees: 0 } });
      const fullTurn = resolveFigureSpec(scene, {
        camera: { rollDegrees: 360 },
      });

      const qOmitted = computeCrystalCameraPose(
        cell,
        omitted.figure.camera,
        1,
      ).quaternion;
      const qEmpty = computeCrystalCameraPose(
        cell,
        emptyCamera.figure.camera,
        1,
      ).quaternion;
      const qZero = computeCrystalCameraPose(
        cell,
        zeroRoll.figure.camera,
        1,
      ).quaternion;
      const qTurn = computeCrystalCameraPose(
        cell,
        fullTurn.figure.camera,
        1,
      ).quaternion;

      expect(cameraQuaternionsEquivalent(qOmitted, qEmpty, 1e-14)).toBe(true);
      expect(cameraQuaternionsEquivalent(qOmitted, qZero, 1e-14)).toBe(true);
      expect(cameraQuaternionsEquivalent(qOmitted, qTurn, 1e-14)).toBe(true);
      expect(omitted.resolvedSpec.camera).toBeUndefined();
      expect(zeroRoll.resolvedSpec.camera).toBeUndefined();
    }

    const monoScene = createTestScene(MONOCLINIC_CELL);

    // Non-orthogonal direct [0 0 1] vs reciprocal (0 0 1)
    const directView = resolveFigureSpec(monoScene, {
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
    expect(directView.resolvedSpec.camera).toEqual({ view: [0, 0, 1] });

    const planeView = resolveFigureSpec(monoScene, {
      camera: { plane: [0, 0, 1] },
    });
    const planeVectors = computeCrystalCameraVectors(
      MONOCLINIC_CELL,
      planeView.figure.camera,
    );
    expectVectorClose(planeVectors.outward, [0, 0, 1]);
    expectVectorClose(planeVectors.right, [1, 0, 0]);
    expectVectorClose(planeVectors.up, [0, 1, 0]);
    expect(planeView.resolvedSpec.camera).toEqual({ plane: [0, 0, 1] });

    // Roll 90 degrees right-handed around outward (0, 0, 1)
    const planeRolled = resolveFigureSpec(monoScene, {
      camera: { plane: [0, 0, 1], rollDegrees: 90 },
    });
    const planeRolledVectors = computeCrystalCameraVectors(
      MONOCLINIC_CELL,
      planeRolled.figure.camera,
    );
    expectVectorClose(planeRolledVectors.outward, [0, 0, 1]);
    expectVectorClose(planeRolledVectors.right, [0, 1, 0]);
    expectVectorClose(planeRolledVectors.up, [-1, 0, 0]);
    expect(planeRolled.resolvedSpec.camera).toEqual({
      plane: [0, 0, 1],
      rollDegrees: 90,
    });

    // view + up + rollDegrees
    const viewWithUp = resolveFigureSpec(monoScene, {
      camera: { rollDegrees: 180, up: [0, 0, 1], view: [1, 0, 0] },
    });
    const viewWithUpVectors = computeCrystalCameraVectors(
      MONOCLINIC_CELL,
      viewWithUp.figure.camera,
    );
    // c = (2, 0, 4) projected perp to a = (4, 0, 0) gives (0, 0, 1); roll 180 -> (0, 0, -1).
    expectVectorClose(viewWithUpVectors.outward, [1, 0, 0]);
    expectVectorClose(viewWithUpVectors.up, [0, 0, -1]);
    // 180 normalizes to -180 in [-180, 180)
    expect(viewWithUp.resolvedSpec.camera).toEqual({
      rollDegrees: -180,
      up: [0, 0, 1],
      view: [1, 0, 0],
    });

    // Mutually exclusive view/plane, up alone, zero vectors, and collinear up are rejected
    expectResolutionError(
      () =>
        resolveFigureSpec(monoScene, {
          camera: { plane: [0, 0, 1], view: [0, 0, 1] },
        }),
      { code: "ambiguous-camera", path: "/camera" },
    );
    expectResolutionError(
      () => resolveFigureSpec(monoScene, { camera: { up: [0, 1, 0] } }),
      { code: "invalid-camera", path: "/camera/up" },
    );
    expectResolutionError(
      () => resolveFigureSpec(monoScene, { camera: { view: [0, 0, 0] } }),
      { code: "zero-vector", path: "/camera/view" },
    );
    expectResolutionError(
      () =>
        resolveFigureSpec(monoScene, {
          camera: { up: [0, 0, 2], view: [0, 0, 1] },
        }),
      { code: "degenerate-camera-up", path: "/camera/up" },
    );
    // On cubic cell, reciprocal (0 0 1) is collinear with direct [0 0 1]
    expectResolutionError(
      () =>
        resolveFigureSpec(createTestScene(CUBIC_CELL), {
          camera: { plane: [0, 0, 1], up: [0, 0, 1] },
        }),
      { code: "degenerate-camera-up", path: "/camera/up" },
    );
    // On monoclinic cell, reciprocal (0 0 1) = (0,0,1) is NOT collinear with direct c = (2,0,4),
    // but IS collinear with direct [-0.5, 0, 1] = (0,0,4).
    expect(
      resolveFigureSpec(monoScene, {
        camera: { plane: [0, 0, 1], up: [0, 0, 1] },
      }).figure.camera,
    ).toBeDefined();
    expectResolutionError(
      () =>
        resolveFigureSpec(monoScene, {
          camera: { plane: [0, 0, 1], up: [-0.5, 0, 1] },
        }),
      { code: "degenerate-camera-up", path: "/camera/up" },
    );

    // Arbitrary freely rotated camera serializes exact float64 { view, up } and round-trips quaternion!
    const triclinicScene = createTestScene(TRICLINIC_CELL);
    const arbitraryQuat = new Quaternion()
      .setFromAxisAngle(
        computeCrystalCameraVectors(
          TRICLINIC_CELL,
          resolveFigureSpec(triclinicScene, { camera: { view: [1, 2, 3] } })
            .figure.camera,
        ).outward,
        0.7319,
      )
      .multiply(
        new Quaternion().setFromAxisAngle(
          computeCrystalCameraVectors(
            TRICLINIC_CELL,
            resolveFigureSpec(triclinicScene, { camera: { plane: [1, -1, 2] } })
              .figure.camera,
          ).up,
          1.1234,
        ),
      )
      .normalize();
    const arbitraryOutward = computeCrystalCameraVectors(
      TRICLINIC_CELL,
      createDefaultCrystalCameraState(TRICLINIC_CELL),
    )
      .outward.clone()
      .applyQuaternion(arbitraryQuat)
      .normalize();
    const arbitraryUp = computeCrystalCameraVectors(
      TRICLINIC_CELL,
      createDefaultCrystalCameraState(TRICLINIC_CELL),
    )
      .up.clone()
      .applyQuaternion(arbitraryQuat)
      .normalize();
    const rotatedState = stateFromViewVectorsExact(
      TRICLINIC_CELL,
      "outward",
      "upward",
      arbitraryUp,
      arbitraryOutward,
    );
    const originalPose = computeCrystalCameraPose(
      TRICLINIC_CELL,
      rotatedState,
      1,
    );

    const baseDoc = resolveFigureSpec(triclinicScene, {
      camera: { view: [1, 1, 0], rollDegrees: 15 },
    });
    // When camera matches cameraHint, intent is preserved
    const preservedSpec = serializeFigureDocumentToSpec(baseDoc.figure, {
      cameraHint: baseDoc.cameraHint,
      scene: triclinicScene,
    });
    expect(preservedSpec.camera).toEqual({ rollDegrees: 15, view: [1, 1, 0] });

    // When camera is freely rotated away from cameraHint, exact { view, up } is serialized
    const rotatedSpec = serializeFigureDocumentToSpec(
      { ...baseDoc.figure, camera: rotatedState },
      { cameraHint: baseDoc.cameraHint, scene: triclinicScene },
    );
    expect(rotatedSpec.camera?.view).toBeDefined();
    expect(rotatedSpec.camera?.up).toBeDefined();
    expect(rotatedSpec.camera?.plane).toBeUndefined();

    const replayed = resolveFigureSpec(triclinicScene, rotatedSpec);
    const replayedPose = computeCrystalCameraPose(
      TRICLINIC_CELL,
      replayed.figure.camera,
      1,
    );
    expect(
      cameraQuaternionsEquivalent(
        originalPose.quaternion,
        replayedPose.quaternion,
        1e-12,
      ),
    ).toBe(true);
  });

  test("matches unordered element pairs, rejects reversed duplicates and whitespace, and normalizes keys lexicographically", () => {
    const scene = createTestScene();

    const resolved = resolveFigureSpec(scene, {
      bonding: {
        algorithm: "minimum-distance",
        cutoffs: {
          "Ti|O": { maxAngstrom: 2.3, minAngstrom: 1.5 },
        },
      },
      bonds: {
        families: {
          "Ti|O": { opacity: 0.6, radiusAngstrom: 0.14, visible: true },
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
    expect(resolved.resolvedSpec.bonding?.cutoffs).toEqual({
      "O|Ti": { maxAngstrom: 2.3, minAngstrom: 1.5 },
    });
    expect(resolved.resolvedSpec.bonds?.families).toEqual({
      "O|Ti": { opacity: 0.6, radiusAngstrom: 0.14, visible: true },
    });

    // Reject whitespace inside ElementPair
    expectResolutionError(
      () =>
        resolveFigureSpec(scene, {
          bonding: {
            cutoffs: { "Ti | O": { maxAngstrom: 2.3, minAngstrom: 1.5 } },
          },
        }),
      { code: "invalid-bond-family-key", path: "/bonding/cutoffs/Ti | O" },
    );

    // Reject reversed duplicates
    expectResolutionError(
      () =>
        resolveFigureSpec(scene, {
          bonds: {
            families: {
              "O|Ti": { opacity: 0.5 },
              "Ti|O": { opacity: 0.8 },
            },
          },
        }),
      { code: "duplicate-bond-family-key", path: "/bonds/families" },
    );

    expectResolutionError(
      () =>
        resolveFigureSpec(scene, {
          bonding: {
            cutoffs: {
              "O|Ti": { maxAngstrom: 2.2, minAngstrom: 1.2 },
              "Ti|O": { maxAngstrom: 2.4, minAngstrom: 1.2 },
            },
          },
        }),
      { code: "duplicate-bond-family-key", path: "/bonding/cutoffs" },
    );

    // Reject > 1024 cutoff entries
    const tooManyCutoffs: Record<string, { maxAngstrom: number; minAngstrom: number }> = {};
    for (let i = 0; i < 1025; i += 1) {
      tooManyCutoffs[`El${i}|O`] = { maxAngstrom: 2.5, minAngstrom: 1.0 };
    }
    expectResolutionError(
      () => parseFigureSpec({ bonding: { cutoffs: tooManyCutoffs }, version: 1 }),
      { code: "too-many-cutoffs", path: "/bonding/cutoffs" },
    );
  });

  test("enforces sparse per-property inheritance for atoms (elements -> sites) and bonds (families -> relations)", () => {
    const scene = createTestScene();
    const resolved = resolveFigureSpec(
      scene,
      {
        atoms: {
          elements: {
            Ti: { color: "#112233", opacity: 0.7, radiusAngstrom: 0.8 },
          },
          sites: {
            "site-Ti-0": { opacity: 0.4 },
          },
        },
        bonds: {
          families: {
            "Ti|O": { opacity: 0.6, radiusAngstrom: 0.14 },
          },
          relations: {
            "rel-Ti-O-0": { visible: false },
          },
        },
        source: { sha256: SHA_A },
      },
      { sourceSha256: SHA_A },
    );

    const style = resolved.figure.style;
    const tiAppearance = resolveAtomAppearance({
      atom: scene.atoms[0]!,
      colorOverrides: elementColorOverridesForStyle(scene.atoms, style),
      colorScheme: baseColorSchemeForStyle(style),
      style: {
        atomOpacity: resolved.figure.display.opacity.atoms,
        atomRadius: style.atomRadius,
        atomRadiusModel: style.atomRadiusModel,
        globalAtomsVisible: resolved.figure.display.visibility.atoms,
        objectStyles: style.objectStyles,
      },
    });
    expect(tiAppearance).toEqual({
      color: "#112233",
      opacity: 40,
      radius: 0.8,
      visible: true,
    });

    const bond = scene.bonds[0]!;
    expect(
      resolveBondRadiusForStyle(bond, style.objectStyles, 0.1),
    ).toBeCloseTo(0.14, 6);
    expect(resolveBondOpacityForStyle(bond, style.objectStyles, 100)).toBe(60);
    expect(resolveBondVisibleForStyle(bond, style.objectStyles, true)).toBe(
      false,
    );
  });

  test("Bug #2: setting explicit atoms.elements.<El>.color preserves autoDistinguishColors for all other elements", () => {
    const scene = createOVCNScene();

    const base = resolveFigureSpec(scene, {
      atoms: {
        autoDistinguishColors: true,
        colorScheme: "vesta-soft",
      },
    });
    const baseOverrides = elementColorOverridesForStyle(
      scene.atoms,
      base.figure.style,
    );
    expect(baseOverrides?.V).toBeDefined();

    // Override C explicitly while leaving autoDistinguishColors = true (default)
    const edited = resolveFigureSpec(scene, {
      atoms: {
        colorScheme: "vesta-soft",
        elements: {
          C: { color: "#123456" },
        },
      },
    });
    const editedOverrides = elementColorOverridesForStyle(
      scene.atoms,
      edited.figure.style,
    );
    expect(editedOverrides?.C).toBe("#123456");
    // V must NOT snap back or shift!
    expect(editedOverrides?.V).toBe(baseOverrides?.V);

    // Serialized spec keeps elements sparse (only C, never auto-distinguished V)
    expect(edited.resolvedSpec.atoms?.elements).toEqual({
      C: { color: "#123456" },
    });
  });

  test("enforces cross-structure source.sha256 validation, mismatch warning/pruning, and strict mode", () => {
    const scene = createTestScene();
    const spec: FigureSpecInput = {
      atoms: {
        elements: {
          Fe: { visible: false },
          Ti: { opacity: 0.8 },
        },
        sites: {
          "site-Ti-0": { color: "#ff0000", radiusAngstrom: 0.5 },
        },
      },
      bonds: {
        relations: {
          "rel-Ti-O-0": { opacity: 0.4, visible: false },
        },
      },
      source: { sha256: SHA_A_UPPER },
    };

    // Invalid sha256 format is rejected
    expectResolutionError(
      () => resolveFigureSpec(scene, { source: { sha256: "short" } }),
      { code: "invalid-source-sha256", path: "/source/sha256" },
    );

    // Matching sha256 (case-insensitive) applies sites/relations and normalizes lowercase
    const matched = resolveFigureSpec(scene, spec, { sourceSha256: SHA_A });
    expect(matched.figure.style.objectStyles.atomOverrides).toEqual({
      "site-Ti-0": { color: "#ff0000", radius: 0.5 },
    });
    expect(matched.figure.style.objectStyles.bondOverrides).toEqual({
      "rel-Ti-O-0": { opacity: 40, visible: false },
    });
    expect(matched.figure.style.objectStyles.elementOverrides).toEqual({
      Ti: { opacity: 80 },
    });
    expect(matched.resolvedSpec.source).toEqual({ sha256: SHA_A });
    expect(matched.warnings).toEqual([
      expect.objectContaining({
        code: "unknown-element",
        path: "/atoms/elements/Fe",
      }),
    ]);

    // Mismatched sha256 warns at /source/sha256, skips atoms.sites & bonds.relations, still applies portable elements
    const mismatched = resolveFigureSpec(scene, spec, { sourceSha256: SHA_B });
    expect(mismatched.figure.style.objectStyles.atomOverrides).toEqual({});
    expect(mismatched.figure.style.objectStyles.bondOverrides).toEqual({});
    expect(mismatched.figure.style.objectStyles.elementOverrides).toEqual({
      Ti: { opacity: 80 },
    });
    expect(mismatched.warnings).toContainEqual(
      expect.objectContaining({
        code: "source-fingerprint-mismatch",
        path: "/source/sha256",
      }),
    );

    // Strict mode throws on mismatch and on unknown element / family / site / relation
    expectResolutionError(
      () => resolveFigureSpec(scene, spec, { sourceSha256: SHA_B, strict: true }),
      { code: "source-fingerprint-mismatch", path: "/source/sha256" },
    );
    expectResolutionError(
      () =>
        resolveFigureSpec(
          scene,
          { atoms: { elements: { Fe: { visible: false } } } },
          { strict: true },
        ),
      { code: "unknown-element", path: "/atoms/elements/Fe" },
    );
    expectResolutionError(
      () =>
        resolveFigureSpec(
          scene,
          { bonds: { families: { "Fe|O": { visible: false } } } },
          { strict: true },
        ),
      { code: "unknown-bond-family", path: "/bonds/families/Fe|O" },
    );
    expectResolutionError(
      () =>
        resolveFigureSpec(
          scene,
          { atoms: { sites: { "missing-site": { visible: false } } } },
          { strict: true },
        ),
      { code: "unknown-atom-site", path: "/atoms/sites/missing-site" },
    );
    expectResolutionError(
      () =>
        resolveFigureSpec(
          scene,
          { bonds: { relations: { "missing-bond": { visible: false } } } },
          { strict: true },
        ),
      { code: "unknown-bond-relation", path: "/bonds/relations/missing-bond" },
    );
  });

  test("warns when scene.fog.enabled is explicitly true on transparent background, and stays silent when omitted or opaque", () => {
    const scene = createTestScene();

    // Omitted fog.enabled on default transparent background -> NO warning
    expect(resolveFigureSpec(scene, null).warnings).toEqual([]);
    expect(
      resolveFigureSpec(scene, { scene: { fog: { start: 0.25 } } }).warnings,
    ).toEqual([]);

    // Explicit fog.enabled: true on transparent background -> warning
    const explicitFog = resolveFigureSpec(scene, {
      scene: { fog: { enabled: true } },
    });
    expect(explicitFog.warnings).toEqual([
      expect.objectContaining({
        code: "fog-disabled-for-transparent-background",
        path: "/scene/fog/enabled",
      }),
    ]);

    // Explicit fog.enabled: true on white or JPG (default white) background -> NO warning
    expect(
      resolveFigureSpec(scene, {
        export: { background: "white" },
        scene: { fog: { enabled: true } },
      }).warnings,
    ).toEqual([]);
    expect(
      resolveFigureSpec(scene, {
        export: { format: "jpg" },
        scene: { fog: { enabled: true } },
      }).warnings,
    ).toEqual([]);
  });

  test("Bug #4: deferred large-structure serialization omits bonding.algorithm so reload does not trigger connectivity", () => {
    const deferredScene = createTestScene(CUBIC_CELL, {
      bondAlgorithm: "minimum-distance",
      bondFamilies: [],
      bonds: [],
      connectivity: "deferred",
    });

    const resolved = resolveFigureSpec(deferredScene, null, {
      sourceSha256: SHA_A,
    });
    expect(resolved.connectivityDeferred).toBe(true);
    expect(resolved.figure.display.visibility.bonds).toBe(false);
    expect(resolved.resolvedSpec.bonding).toBeUndefined();
    expect(resolved.resolvedSpec.bonds?.visible).toBe(false);
    expect(specNeedsConnectivity(resolved.resolvedSpec)).toBe(false);

    // If user explicitly requests bonding.algorithm, it IS preserved
    const explicitAlg = resolveFigureSpec(deferredScene, {
      bonding: { algorithm: "minimum-distance" },
    });
    expect(explicitAlg.connectivityDeferred).toBe(false);
    expect(explicitAlg.resolvedSpec.bonding).toEqual({
      algorithm: "minimum-distance",
    });
    expect(specNeedsConnectivity(explicitAlg.resolvedSpec)).toBe(true);
  });

  test("round-trips every Clean FigureSpec v1 domain section cleanly via serializeFigureDocumentToSpec", () => {
    const scene = createTestScene();
    const input: FigureSpecInput = {
      atoms: {
        autoDistinguishColors: false,
        colorScheme: "vesta",
        elements: {
          O: { color: "#AA0000", opacity: 0.95 },
        },
        opacity: 0.9,
        radiusModel: "vdw",
        radiusScale: 0.55,
        sites: {
          "site-Ti-0": { color: "#112233", opacity: 0.85, radiusAngstrom: 0.7 },
        },
        visible: true,
      },
      axes: {
        labels: false,
        visible: true,
      },
      bonding: {
        algorithm: "cut-off-dict",
        cutoffs: {
          "Ti|O": { maxAngstrom: 2.5, minAngstrom: 1.0 },
        },
      },
      bonds: {
        color: "#445566",
        families: {
          "Ti|O": { opacity: 0.75, radiusAngstrom: 0.12 },
        },
        opacity: 0.8,
        radiusAngstrom: 0.12,
        relations: {
          "rel-Ti-O-0": { visible: false },
        },
        visible: true,
      },
      camera: {
        plane: [1, 0, 1],
        rollDegrees: 25,
      },
      export: {
        background: "black",
        composition: "separate",
        format: "pdf",
        heightPx: 1200,
        meshQuality: "xhigh",
        sizing: "fit",
        supersampling: 1,
        widthPx: 1600,
      },
      legend: {
        layout: "vertical",
        visible: true,
      },
      polyhedra: {
        edgeWidthScale: 1.5,
        opacity: 0.55,
        visible: true,
      },
      scene: {
        fog: {
          affectUnitCell: true,
          amount: 0.3,
          enabled: true,
          start: 0.2,
        },
        lighting: {
          intensityScale: 1.25,
        },
        material: "glossy",
      },
      source: { sha256: SHA_DEADBEEF },
      structure: {
        periodicImages: {
          bondedNeighbors: true,
          boundary: false,
        },
        visible: true,
      },
      unitCell: {
        lineStyle: "dashed",
        lineWidthScale: 2,
        opacity: 0.7,
        visible: true,
      },
      version: 1,
    };

    const first = resolveFigureSpec(scene, input, {
      sourceSha256: SHA_DEADBEEF,
    });
    expect(first.warnings).toEqual([]);
    expect(first.exportSizing).toBe("fit");
    expect(first.figure.export.aspectRatioLocked).toBe(false);
    expect(first.figure.style.colorSchemeMode).toBe("custom");
    expect(first.figure.style.customColormap).toEqual({
      baseColorScheme: "vesta",
      elements: { O: "#aa0000" },
    });

    const serialized = serializeFigureDocumentToSpec(first.figure, {
      cameraHint: first.cameraHint,
      exportSizing: first.exportSizing,
      scene,
      sourceSha256: SHA_DEADBEEF,
    });
    expect(serialized).toEqual(first.resolvedSpec);
    expect(serialized.version).toBe(1);
    expect(serialized.source).toEqual({ sha256: SHA_DEADBEEF });
    expect(serialized.camera).toEqual({ plane: [1, 0, 1], rollDegrees: 25 });
    expect(serialized.bonding?.cutoffs).toEqual({
      "O|Ti": { maxAngstrom: 2.5, minAngstrom: 1.0 },
    });
    expect(serialized.bonds?.families).toEqual({
      "O|Ti": { opacity: 0.75, radiusAngstrom: 0.12 },
    });
    expect(serialized.export?.sizing).toBe("fit");

    // Standalone parseFigureSpec accepts serialized output verbatim
    expect(parseFigureSpec(serialized)).toEqual(serialized);

    const second = resolveFigureSpec(scene, serialized, {
      sourceSha256: SHA_DEADBEEF,
    });
    expect(second.warnings).toEqual([]);
    expect(second.figure).toEqual(first.figure);
    expect(second.exportSizing).toBe("fit");
  });

  test("matches shared Python/TS cross-language conformance fixtures", async () => {
    const fixtureFile = Bun.file(
      new URL(
        "../../tests/fixtures/figure_spec_v1_conformance.json",
        import.meta.url,
      ),
    );
    const fixtures = (await fixtureFile.json()) as {
      valid: Array<{ name: string; spec: unknown }>;
      invalid: Array<{ name: string; spec: unknown; expectedPath: string }>;
    };

    for (const validCase of fixtures.valid) {
      const parsed = parseFigureSpec(validCase.spec);
      expect(parsed.version).toBe(1);
    }

    for (const invalidCase of fixtures.invalid) {
      let caught: unknown = null;
      try {
        parseFigureSpec(invalidCase.spec);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(FigureSpecResolutionError);
      expect((caught as FigureSpecResolutionError).path).toBe(
        invalidCase.expectedPath,
      );
    }
  });

  test("preserves float opacity, tiny rotations, extreme camera scales, __proto__ keys, and silent transparent replay", () => {
    const scene = createTestScene();

    // B4: fractional opacity values never quantize to 0 or lose precision
    const fractional = resolveFigureSpec(scene, {
      atoms: {
        elements: { Ti: { opacity: 0.333 } },
        opacity: 0.004,
      },
      bonds: { opacity: 0.145 },
      unitCell: { opacity: 0.999 },
      version: 1,
    });
    expect(fractional.figure.display.opacity.atoms).toBeCloseTo(0.4, 8);
    expect(fractional.figure.display.opacity.bonds).toBeCloseTo(14.5, 8);
    expect(fractional.figure.display.opacity.unitCell).toBeCloseTo(99.9, 8);
    expect(
      fractional.figure.style.objectStyles.elementOverrides.Ti?.opacity,
    ).toBeCloseTo(33.3, 8);
    expect(fractional.resolvedSpec.atoms?.opacity).toBeCloseTo(0.004, 8);
    expect(fractional.resolvedSpec.atoms?.elements?.Ti?.opacity).toBeCloseTo(
      0.333,
      8,
    );
    expect(fractional.resolvedSpec.bonds?.opacity).toBeCloseTo(0.145, 8);
    expect(fractional.resolvedSpec.unitCell?.opacity).toBeCloseTo(0.999, 8);

    // Transparent --write-spec replay emits zero spurious fog warnings
    const replayedTransparent = resolveFigureSpec(
      scene,
      fractional.resolvedSpec,
    );
    expect(replayedTransparent.warnings).toEqual([]);

    // Small camera rotation (0.005 deg) is NOT swallowed by cameraHint
    const baseCam = resolveFigureSpec(scene, {
      camera: { view: [1, 1, 0] },
      version: 1,
    });
    const nudgedCam = resolveFigureSpec(scene, {
      camera: { rollDegrees: 0.005, view: [1, 1, 0] },
      version: 1,
    });
    const serializedNudged = serializeFigureDocumentToSpec(nudgedCam.figure, {
      cameraHint: baseCam.cameraHint,
      scene,
    });
    expect(serializedNudged.camera?.up).toBeDefined();

    // Scale-stable extreme camera vectors (1e-10 and 1e200) and exact rollDegrees
    const tinyPlane = resolveFigureSpec(scene, {
      camera: { plane: [1e-10, 0, 0], rollDegrees: 1e-7 },
      version: 1,
    });
    expect(tinyPlane.resolvedSpec.camera?.rollDegrees).toBeCloseTo(1e-7, 12);
    const hugeView = resolveFigureSpec(scene, {
      camera: { view: [1e200, 0, 0] },
      version: 1,
    });
    const hugePose = computeCrystalCameraPose(
      scene.cell.vectors,
      hugeView.figure.camera,
      1,
    );
    expect(hugePose.outward[0]).toBeCloseTo(1, 10);

    // __proto__ site key is preserved as own property and caught in strict mode
    const protoPayload = JSON.parse(
      '{"version":1,"atoms":{"sites":{"__proto__":{"opacity":0.5}}}}',
    );
    expectResolutionError(
      () => resolveFigureSpec(scene, protoPayload, { strict: true }),
      { code: "unknown-atom-site", path: "/atoms/sites/__proto__" },
    );
  });
});
