import { act, renderHook } from "@testing-library/react";
import { describe, expect, test } from "bun:test";

import type { SceneSpec } from "../src/api/scene";
import { createCameraInteractionStore } from "../src/model/cameraInteractionStore";
import { createPreviewFpsStore } from "../src/model/previewFpsStore";
import { usePreviewCameraCommands } from "../src/app/hooks/usePreviewCameraCommands";
import {
  applyCrystalCameraRoll,
  computeCrystalCameraPose,
  computeCrystalCameraVectors,
} from "../src/scene/crystalCamera";
import type { VectorTuple } from "../src/scene/viewMath";

const TRICLINIC_CELL: VectorTuple[] = [
  [5, 0, 0],
  [1.5, 4.5, 0],
  [1, 1.2, 4],
];

function triclinicScene(): SceneSpec {
  return {
    atoms: [
      {
        element: "Si",
        fractionalPosition: [0, 0, 0],
        id: "Si-0",
        imageOffset: [0, 0, 0],
        imageReasons: [],
        isPeriodicImage: false,
        position: [0, 0, 0],
        siteId: "Si-0",
        siteIndex: 0,
        visibilityDependencies: [],
        visibilityDependencyGroups: [],
      },
    ],
    bondAlgorithm: "crystal-nn",
    bondFamilies: [],
    bonds: [],
    cell: {
      vectors: TRICLINIC_CELL,
    },
    connectivity: "ready",
    polyhedra: [],
    summary: {
      atomCount: 1,
      cell: {
        a: "5.00",
        alpha: "75.00",
        b: "4.74",
        beta: "76.00",
        c: "4.29",
        gamma: "71.57",
      },
      formula: "Si",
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

describe("usePreviewCameraCommands reciprocal basis preservation (S3)", () => {
  test("preserves primaryBasis 'reciprocal' and roll reference across orientation sync and axis reassignments, resetting only on direct axis presets", () => {
    const scene = triclinicScene();
    const cameraInteractionStore = createCameraInteractionStore();
    const previewFpsStore = createPreviewFpsStore();

    const { result } = renderHook(() =>
      usePreviewCameraCommands({
        cameraInteractionStore,
        previewFpsStore,
        scene,
      }),
    );

    const reciprocalState = applyCrystalCameraRoll(
      TRICLINIC_CELL,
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
    const pose = computeCrystalCameraPose(TRICLINIC_CELL, reciprocalState, 5);
    const expectedVectors = computeCrystalCameraVectors(
      TRICLINIC_CELL,
      reciprocalState,
    );

    act(() => {
      result.current.handleCameraStateChange(reciprocalState);
      result.current.cameraOrientationRef.current.copy(pose.quaternion);
    });
    expect(result.current.camera.primaryBasis).toBe("reciprocal");
    expect(result.current.cameraCommand.kind).toBe("animate");

    // Orientation sync from interactive camera must preserve primaryBasis and roll.
    act(() => {
      result.current.handleCameraOrientationChange();
    });
    expect(result.current.camera.primaryBasis).toBe("reciprocal");
    expect(result.current.camera.rollDegrees).toBeCloseTo(35, 2);
    const syncedVectors = computeCrystalCameraVectors(
      TRICLINIC_CELL,
      result.current.camera,
    );
    expect(syncedVectors.outward.x).toBeCloseTo(expectedVectors.outward.x, 4);
    expect(syncedVectors.outward.y).toBeCloseTo(expectedVectors.outward.y, 4);
    expect(syncedVectors.outward.z).toBeCloseTo(expectedVectors.outward.z, 4);

    // Changing secondary and primary screen axes must also preserve reciprocal basis.
    act(() => {
      result.current.handleCameraSecondaryChange("right");
    });
    expect(result.current.camera.primaryBasis).toBe("reciprocal");
    expect(result.current.camera.secondary).toBe("right");

    act(() => {
      result.current.handleCameraPrimaryChange("upward");
    });
    expect(result.current.camera.primaryBasis).toBe("reciprocal");
    expect(result.current.camera.primary).toBe("upward");

    // Explicitly clicking a direct axis preset switches back to direct basis.
    act(() => {
      result.current.handleGizmoAxisClick("a");
    });
    expect(result.current.camera.primaryBasis).toBeUndefined();
    expect(result.current.camera.direct).toEqual([1, 0, 0]);
    expect(result.current.cameraCommand.kind).toBe("animate");
  });

  test("B5: committing roll after interrupting a gizmo animation unfreezes cameraControlsPanelState", () => {
    const scene = triclinicScene();
    const cameraInteractionStore = createCameraInteractionStore();
    const previewFpsStore = createPreviewFpsStore();

    const { result } = renderHook(() =>
      usePreviewCameraCommands({
        cameraInteractionStore,
        previewFpsStore,
        scene,
      }),
    );

    // Put camera at an initial roll of -90 degrees.
    act(() => {
      result.current.handleCameraRollChange(-90);
    });
    expect(result.current.cameraControlsPanelState.rollDegrees).toBeCloseTo(-90, 2);

    // Start gizmo animation: panel freezes at the pre-animation snapshot (-90 deg).
    act(() => {
      result.current.handleGizmoAxisClick("a");
    });
    act(() => {
      result.current.handleCameraCommandAnimationActiveChange(true);
    });
    expect(result.current.cameraControlsPanelState.rollDegrees).toBeCloseTo(-90, 2);

    // Begin dragging Roll while animation is still active; preview cancels the animation.
    act(() => {
      result.current.handleCameraRollPreviewStart();
      result.current.handleCameraRollPreviewChange(50);
      result.current.handleCameraCommandAnimationActiveChange(false);
    });

    // Commit Roll at 50 degrees: panel must unfreeze and display 50 deg (not stuck at -90 deg).
    act(() => {
      result.current.handleCameraRollChange(50);
    });
    expect(result.current.isCameraRollInteractionActive).toBe(false);
    expect(result.current.isCameraCommandAnimationActive).toBe(false);
    expect(result.current.cameraControlsPanelState.rollDegrees).toBeCloseTo(50, 2);
  });
});
