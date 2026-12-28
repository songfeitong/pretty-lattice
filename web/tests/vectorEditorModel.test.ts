import { describe, expect, test } from "bun:test";

import {
  cameraStateFromVectorEditorDraft,
  resetVectorEditorDraft,
  updateVectorEditorDraft,
  vectorEditorRows,
} from "../src/app/controls/commonPanel/orientation/vectorEditorModel";
import {
  applyCrystalCameraRoll,
  computeCrystalCameraVectors,
  createDefaultCrystalCameraState,
} from "../src/scene/crystalCamera";
import type { VectorTuple } from "../src/model";

const CUBIC_CELL: VectorTuple[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

describe("vector editor model", () => {
  test("updates one draft field without mutating the rest of the draft", () => {
    const draft = {
      direct: ["1.00", "0.00", "0.00"] as [string, string, string],
      reciprocal: ["0.00", "1.00", "0.00"] as [string, string, string],
    };

    expect(updateVectorEditorDraft(draft, "direct", 1, "2.50")).toEqual({
      direct: ["1.00", "2.50", "0.00"],
      reciprocal: ["0.00", "1.00", "0.00"],
    });
    expect(updateVectorEditorDraft(draft, "reciprocal", 9, "3")).toBe(draft);
  });

  test("resets a draft from the current camera state", () => {
    const state = {
      ...createDefaultCrystalCameraState(CUBIC_CELL),
      direct: [0, 1, -0.25] as VectorTuple,
      reciprocal: [1, 0.5, 0] as VectorTuple,
    };

    expect(resetVectorEditorDraft(state)).toEqual({
      direct: ["0.00", "1.00", "-0.25"],
      reciprocal: ["1.00", "0.50", "0.00"],
    });
  });

  test("applies a valid vector draft through the crystal camera model", () => {
    const cameraState = createDefaultCrystalCameraState(CUBIC_CELL);
    const nextState = cameraStateFromVectorEditorDraft({
      cameraState,
      cellVectors: CUBIC_CELL,
      draft: {
        direct: ["1", "0", "0"],
        reciprocal: ["0", "1", "0"],
      },
    });

    expect(nextState).not.toBeNull();
    expect(nextState?.primary).toBe(cameraState.primary);
    expect(nextState?.secondary).toBe(cameraState.secondary);
    expect(nextState?.direct).toEqual([1, 0, 0]);
    expect(nextState?.reciprocal).toEqual([0, 1, 0]);
  });

  test("rejects invalid vector drafts before applying camera changes", () => {
    const cameraState = createDefaultCrystalCameraState(CUBIC_CELL);

    expect(
      cameraStateFromVectorEditorDraft({
        cameraState,
        cellVectors: CUBIC_CELL,
        draft: {
          direct: ["1", "bad", "0"],
          reciprocal: ["0", "1", "0"],
        },
      }),
    ).toBeNull();
  });

  test("builds primary and secondary row metadata from the camera state", () => {
    const cameraState = {
      ...createDefaultCrystalCameraState(CUBIC_CELL),
      primary: "right" as const,
      secondary: "upward" as const,
    };
    const draft = resetVectorEditorDraft(cameraState);

    expect(vectorEditorRows(cameraState, draft)).toMatchObject([
      { isPrimaryAxis: true, label: "X", row: "direct" },
      {
        isPrimaryAxis: false,
        label: "Y",
        row: "reciprocal",
        secondaryOptions: [
          { direction: "upward", letter: "Y", label: "Up" },
          { direction: "outward", letter: "Z", label: "Out" },
        ],
      },
    ]);
  });

  test("preserves reciprocal primaryBasis and roll reference through triclinic vector editor round-trips", () => {
    const triclinicCell: VectorTuple[] = [
      [5, 0, 0],
      [1.5, 4.5, 0],
      [1, 1.2, 4],
    ];
    const reciprocalState = applyCrystalCameraRoll(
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
    const draft = resetVectorEditorDraft(reciprocalState);

    expect(vectorEditorRows(reciprocalState, draft)).toMatchObject([
      {
        isPrimaryAxis: false,
        label: "Y",
        row: "direct",
        secondaryOptions: [
          { direction: "right", letter: "X", label: "Right" },
          { direction: "upward", letter: "Y", label: "Up" },
        ],
      },
      {
        isPrimaryAxis: true,
        label: "Z",
        row: "reciprocal",
      },
    ]);

    const exactDraft = {
      direct: reciprocalState.direct.map(String) as [string, string, string],
      reciprocal: reciprocalState.reciprocal.map(String) as [string, string, string],
    };
    const exactNextState = cameraStateFromVectorEditorDraft({
      cameraState: reciprocalState,
      cellVectors: triclinicCell,
      draft: exactDraft,
    });
    expect(exactNextState).not.toBeNull();
    expect(exactNextState?.primaryBasis).toBe("reciprocal");
    expect(exactNextState?.rollDegrees).toBeCloseTo(35, 2);

    const nextState = cameraStateFromVectorEditorDraft({
      cameraState: reciprocalState,
      cellVectors: triclinicCell,
      draft,
    });
    expect(nextState).not.toBeNull();
    expect(nextState?.primaryBasis).toBe("reciprocal");
    // Draft values are formatted to 2 decimal places, preserving the reciprocal roll reference within ~0.2 deg.
    expect(Math.abs((nextState?.rollDegrees ?? 0) - 35)).toBeLessThan(0.25);

    const expectedVectors = computeCrystalCameraVectors(triclinicCell, reciprocalState);
    const actualVectors = computeCrystalCameraVectors(triclinicCell, exactNextState!);
    expect(actualVectors.outward.x).toBeCloseTo(expectedVectors.outward.x, 4);
    expect(actualVectors.outward.y).toBeCloseTo(expectedVectors.outward.y, 4);
    expect(actualVectors.outward.z).toBeCloseTo(expectedVectors.outward.z, 4);
    expect(actualVectors.up.x).toBeCloseTo(expectedVectors.up.x, 4);
    expect(actualVectors.up.y).toBeCloseTo(expectedVectors.up.y, 4);
    expect(actualVectors.up.z).toBeCloseTo(expectedVectors.up.z, 4);
  });
});
