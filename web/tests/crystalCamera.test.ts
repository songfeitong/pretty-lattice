import { describe, expect, test } from "bun:test";
import { Vector3 } from "three";

import {
  applyCrystalCameraRoll,
  cameraQuaternionsEquivalent,
  computeCrystalBasisVectors,
  computeCrystalCameraPose,
  computeCrystalCameraVectors,
  createDefaultCrystalCameraState,
  normalizeCoefficients,
  resolveDirectionalCrystalCameraState,
  resolveStandardCrystalCameraState,
  serializeCrystalCameraToDirectViewUp,
  stateFromViewVectors,
  stateWithDirectAxis,
} from "../src/scene/crystalCamera";
import type { VectorTuple } from "../src/scene/viewMath";

const CUBIC_CELL: VectorTuple[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

describe("crystal camera math", () => {
  test("computes reciprocal vectors dual to the direct lattice", () => {
    const basis = computeCrystalBasisVectors([
      [4, 0, 0],
      [1, 3, 0],
      [0, 0, 2],
    ]);

    for (let directIndex = 0; directIndex < 3; directIndex += 1) {
      for (let reciprocalIndex = 0; reciprocalIndex < 3; reciprocalIndex += 1) {
        expect(
          basis.direct[directIndex]!.dot(basis.reciprocal[reciprocalIndex]!),
        ).toBeCloseTo(directIndex === reciprocalIndex ? 1 : 0);
      }
    }
  });

  test("uses cyclic direct-axis alignment for roll zero", () => {
    const aPrimary = computeCrystalCameraVectors(
      CUBIC_CELL,
      stateWithDirectAxis(CUBIC_CELL, createDefaultCrystalCameraState(), "a"),
    );
    const bPrimary = computeCrystalCameraVectors(
      CUBIC_CELL,
      stateWithDirectAxis(CUBIC_CELL, createDefaultCrystalCameraState(), "b"),
    );
    const cPrimary = computeCrystalCameraVectors(
      CUBIC_CELL,
      stateWithDirectAxis(CUBIC_CELL, createDefaultCrystalCameraState(), "c"),
    );

    expectVectorClose(aPrimary.outward, [1, 0, 0]);
    expectVectorClose(aPrimary.right, [0, 1, 0]);
    expectVectorClose(aPrimary.up, [0, 0, 1]);
    expectVectorClose(bPrimary.outward, [0, 1, 0]);
    expectVectorClose(bPrimary.right, [0, 0, 1]);
    expectVectorClose(bPrimary.up, [1, 0, 0]);
    expectVectorClose(cPrimary.outward, [0, 0, 1]);
    expectVectorClose(cPrimary.right, [1, 0, 0]);
    expectVectorClose(cPrimary.up, [0, 1, 0]);
  });

  test("uses cyclic direct-axis alignment for non-outward primary screen axes", () => {
    const aRight = computeCrystalCameraVectors(CUBIC_CELL, {
      ...createDefaultCrystalCameraState(),
      direct: [1, 0, 0],
      primary: "right",
      reciprocal: [0, 1, 0],
      secondary: "upward",
    });
    const aUpward = computeCrystalCameraVectors(CUBIC_CELL, {
      ...createDefaultCrystalCameraState(),
      direct: [1, 0, 0],
      primary: "upward",
      reciprocal: [0, 1, 0],
      secondary: "outward",
    });

    expectVectorClose(aRight.right, [1, 0, 0]);
    expectVectorClose(aRight.up, [0, 1, 0]);
    expectVectorClose(aRight.outward, [0, 0, 1]);
    expectVectorClose(aUpward.up, [1, 0, 0]);
    expectVectorClose(aUpward.outward, [0, 1, 0]);
    expectVectorClose(aUpward.right, [0, 0, 1]);
  });

  test("falls back to direct c then direct a when cyclic transport degenerates", () => {
    const symmetricDirection = computeCrystalCameraVectors(CUBIC_CELL, {
      ...createDefaultCrystalCameraState(),
      direct: [1, 1, 1],
      primary: "outward",
      reciprocal: [0, 0, 0],
      secondary: "right",
    });
    const cOutward = computeCrystalCameraVectors(CUBIC_CELL, {
      ...createDefaultCrystalCameraState(),
      direct: [0, 0, 1],
      primary: "outward",
      reciprocal: [0, 0, 0],
      secondary: "right",
    });

    expectVectorClose(
      symmetricDirection.right,
      new Vector3(-1, -1, 2).normalize().toArray() as VectorTuple,
    );
    expectVectorClose(cOutward.right, [1, 0, 0]);
  });

  test("default standard view matches the Naumann cubic orientation", () => {
    const state = createDefaultCrystalCameraState();
    const vectors = computeCrystalCameraVectors(
      CUBIC_CELL,
      state,
    );

    expectVectorClose(vectors.outward, standardCubicOutward());
    expectVectorClose(vectors.up, standardCubicUp());
    expect(Math.abs(vectors.up.dot(vectors.outward))).toBeLessThan(0.000001);
    expect(state.rollDegrees).toBeCloseTo(-15.896287849382702);
  });

  test("default standard view keeps the same orientation for rectangular orthogonal cells", () => {
    const vectors = computeCrystalCameraVectors(
      [
        [2, 0, 0],
        [0, 3, 0],
        [0, 0, 4],
      ],
      createDefaultCrystalCameraState([
        [2, 0, 0],
        [0, 3, 0],
        [0, 0, 4],
      ]),
    );

    expectVectorClose(vectors.outward, standardCubicOutward());
    expectVectorClose(vectors.up, standardCubicUp());
  });

  test("default standard view uses an orthonormal basal frame for hexagonal cells", () => {
    const hexagonalCell: VectorTuple[] = [
      [1, 0, 0],
      [-0.5, Math.sqrt(3) / 2, 0],
      [0, 0, 1],
    ];
    const vectors = computeCrystalCameraVectors(
      hexagonalCell,
      createDefaultCrystalCameraState(hexagonalCell),
    );

    expectVectorClose(vectors.outward, standardCubicOutward());
    expectVectorClose(vectors.up, standardCubicUp());
  });

  test("roll rotates around the primary direct direction", () => {
    const cOutwardState = stateWithDirectAxis(
      CUBIC_CELL,
      createDefaultCrystalCameraState(),
      "c",
    );
    const rolledState = applyCrystalCameraRoll(CUBIC_CELL, cOutwardState, 90);
    const rolledVectors = computeCrystalCameraVectors(CUBIC_CELL, rolledState);

    expectVectorClose(rolledVectors.outward, [0, 0, 1]);
    expectVectorClose(rolledVectors.up, [-1, 0, 0]);
    expect(rolledState.rollDegrees).toBe(90);
  });

  test("derives the missing screen axis from a right-handed frame", () => {
    const vectors = computeCrystalCameraVectors(CUBIC_CELL, {
      ...createDefaultCrystalCameraState(),
      direct: [1, 0, 0],
      primary: "right",
      reciprocal: [0, 1, 0],
      secondary: "upward",
    });

    expectVectorClose(vectors.right, [1, 0, 0]);
    expectVectorClose(vectors.up, [0, 1, 0]);
    expectVectorClose(vectors.outward, [0, 0, 1]);
  });

  test("manual secondary vectors recompute the nearest roll angle", () => {
    const state = stateFromViewVectors(
      CUBIC_CELL,
      "upward",
      "outward",
      new Vector3(0, 0, 1),
      new Vector3(-1, 0, 0),
    );

    expect(state.primary).toBe("upward");
    expect(state.secondary).toBe("outward");
    expect(Math.abs(state.rollDegrees)).toBeCloseTo(180);
    expect(state.direct).toEqual([0, 0, 1]);
    expect(state.reciprocal).toEqual([-1, 0, 0]);
  });

  test("secondary direction changes do not redefine roll zero", () => {
    const state = stateFromViewVectors(
      CUBIC_CELL,
      "outward",
      "right",
      new Vector3(0, 1, 0),
      new Vector3(0, 0, 1),
    );

    expect(state.secondary).toBe("right");
    expect(state.rollDegrees).toBeCloseTo(0);
    expect(state.direct).toEqual([0, 0, 1]);
    expect(state.reciprocal).toEqual([1, 0, 0]);

    const rolledState = applyCrystalCameraRoll(CUBIC_CELL, state, 90);
    const rolledVectors = computeCrystalCameraVectors(CUBIC_CELL, rolledState);

    expect(rolledState.secondary).toBe("right");
    expect(rolledState.rollDegrees).toBe(90);
    expectVectorClose(rolledVectors.outward, [0, 0, 1]);
    expectVectorClose(rolledVectors.up, [-1, 0, 0]);
    expectVectorClose(rolledVectors.right, [0, 1, 0]);
  });

  test("normalizes coefficients and silently falls back from degenerate vectors", () => {
    expect(normalizeCoefficients([2, -4, 0.0000000001])).toEqual([0.5, -1, 0]);

    const vectors = computeCrystalCameraVectors(CUBIC_CELL, {
      ...createDefaultCrystalCameraState(),
      direct: [0, 0, 0],
      reciprocal: [0, 0, 1],
    });

    expect(Number.isFinite(vectors.up.x)).toBe(true);
    expect(Number.isFinite(vectors.outward.y)).toBe(true);
    expect(Math.abs(vectors.up.dot(vectors.outward))).toBeLessThan(0.000001);
  });

  test("supports reciprocal (h k l) primary basis distinct from direct [u v w] on non-orthogonal cells", () => {
    const monoclinicCell: VectorTuple[] = [
      [4, 0, 0],
      [0, 3, 0],
      [2, 0, 4],
    ];
    const directC = computeCrystalCameraVectors(monoclinicCell, {
      direct: [0, 0, 1],
      primary: "outward",
      reciprocal: [1, 0, 0],
      secondary: "right",
      rollDegrees: 0,
    });
    const reciprocal001 = computeCrystalCameraVectors(monoclinicCell, {
      direct: [1, 0, 0],
      primary: "outward",
      primaryBasis: "reciprocal",
      reciprocal: [0, 0, 1],
      secondary: "right",
      rollDegrees: 0,
    });

    // Direct [0 0 1] leans along c = (2, 0, 4), while reciprocal (0 0 1) is perpendicular to the ab plane (0, 0, 1).
    expectVectorClose(directC.outward, [1 / Math.sqrt(5), 0, 2 / Math.sqrt(5)]);
    expectVectorClose(reciprocal001.outward, [0, 0, 1]);
    expectVectorClose(reciprocal001.right, [1, 0, 0]);
    expectVectorClose(reciprocal001.up, [0, 1, 0]);

    const rolled = applyCrystalCameraRoll(
      monoclinicCell,
      {
        direct: [1, 0, 0],
        primary: "outward",
        primaryBasis: "reciprocal",
        reciprocal: [0, 0, 1],
        secondary: "right",
        rollDegrees: 0,
      },
      90,
    );
    const rolledVectors = computeCrystalCameraVectors(monoclinicCell, rolled);
    expect(rolled.primaryBasis).toBe("reciprocal");
    expect(rolled.reciprocal).toEqual([0, 0, 1]);
    expectVectorClose(rolledVectors.outward, [0, 0, 1]);
    expectVectorClose(rolledVectors.right, [0, 1, 0]);
    expectVectorClose(rolledVectors.up, [-1, 0, 0]);

    const roundTripped = stateFromViewVectors(
      monoclinicCell,
      "outward",
      "right",
      reciprocal001.up,
      reciprocal001.outward,
      "reciprocal",
    );
    expect(roundTripped.primaryBasis).toBe("reciprocal");
    expect(roundTripped.reciprocal).toEqual([0, 0, 1]);
    expect(roundTripped.direct).toEqual([1, 0, 0]);
    expect(roundTripped.rollDegrees).toBeCloseTo(0);
  });

  test("preserves reciprocal primaryBasis and roll reference across triclinic round-trips", () => {
    const triclinicCell: VectorTuple[] = [
      [5, 0, 0],
      [1.5, 4.5, 0],
      [1, 1.2, 4],
    ];
    const baseState = applyCrystalCameraRoll(
      triclinicCell,
      {
        direct: [1, 0, 0],
        primary: "outward",
        primaryBasis: "reciprocal",
        reciprocal: [1, 1, 0],
        secondary: "upward",
        rollDegrees: 0,
      },
      35,
    );
    const vectors = computeCrystalCameraVectors(triclinicCell, baseState);
    const roundTripped = stateFromViewVectors(
      triclinicCell,
      baseState.primary,
      baseState.secondary,
      vectors.up,
      vectors.outward,
      baseState.primaryBasis,
    );
    const roundTrippedVectors = computeCrystalCameraVectors(
      triclinicCell,
      roundTripped,
    );

    expect(roundTripped.primaryBasis).toBe("reciprocal");
    expect(roundTripped.rollDegrees).toBeCloseTo(35, 2);

    // Dropping primaryBasis to "direct" would shift the roll reference on this triclinic cell.
    const directRoundTrip = stateFromViewVectors(
      triclinicCell,
      baseState.primary,
      baseState.secondary,
      vectors.up,
      vectors.outward,
      "direct",
    );
    expect(Math.abs(directRoundTrip.rollDegrees - 35)).toBeGreaterThan(1);
    expectVectorClose(roundTrippedVectors.outward, [
      vectors.outward.x,
      vectors.outward.y,
      vectors.outward.z,
    ]);
    expectVectorClose(roundTrippedVectors.up, [
      vectors.up.x,
      vectors.up.y,
      vectors.up.z,
    ]);
  });

  test("Bug #3: monoclinic and triclinic standard views preserve exact identity at roll 0 and full-precision view/up round-trip", () => {
    const monoclinicCell: VectorTuple[] = [
      [4, 0, 0],
      [0, 3, 0],
      [2, 0, 4],
    ];
    const triclinicCell: VectorTuple[] = [
      [5, 0, 0],
      [1.5, 4.5, 0],
      [1, 1.2, 4],
    ];

    for (const cell of [monoclinicCell, triclinicCell]) {
      const defaultState = createDefaultCrystalCameraState(cell);
      const rolledZeroState = resolveStandardCrystalCameraState(cell, 0);
      const defaultPose = computeCrystalCameraPose(cell, defaultState, 1);
      const rolledZeroPose = computeCrystalCameraPose(cell, rolledZeroState, 1);

      expect(
        cameraQuaternionsEquivalent(
          defaultPose.quaternion,
          rolledZeroPose.quaternion,
          1e-14,
        ),
      ).toBe(true);

      const serialized = serializeCrystalCameraToDirectViewUp(
        cell,
        resolveStandardCrystalCameraState(cell, 37.25),
      );
      const replayed = resolveDirectionalCrystalCameraState(cell, {
        basis: "direct",
        direction: serialized.view,
        up: serialized.up,
      });
      expect("state" in replayed).toBe(true);
      if (!("state" in replayed)) throw new Error("expected valid state");
      const expectedPose = computeCrystalCameraPose(
        cell,
        resolveStandardCrystalCameraState(cell, 37.25),
        1,
      );
      const actualPose = computeCrystalCameraPose(cell, replayed.state, 1);
      expect(
        cameraQuaternionsEquivalent(
          expectedPose.quaternion,
          actualPose.quaternion,
          1e-13,
        ),
      ).toBe(true);
    }
  });
});

function expectVectorClose(actual: Vector3, expected: VectorTuple) {
  expect(actual.x).toBeCloseTo(expected[0]);
  expect(actual.y).toBeCloseTo(expected[1]);
  expect(actual.z).toBeCloseTo(expected[2]);
}

function standardCubicOutward(): VectorTuple {
  const length = Math.sqrt(41);
  return [6 / length, 2 / length, 1 / length];
}

function standardCubicUp(): VectorTuple {
  const length = Math.sqrt(1640);
  return [-6 / length, -2 / length, 40 / length];
}
