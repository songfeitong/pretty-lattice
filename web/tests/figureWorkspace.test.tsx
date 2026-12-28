import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, test } from "bun:test";
import type { ReactNode } from "react";

import type { SceneSpec } from "../src/api/scene";
import { useFigureAppearanceController } from "../src/app/hooks/useFigureAppearanceController";
import { useStructurePreview } from "../src/app/hooks/useStructurePreview";
import {
  FigureWorkspaceProvider,
  createFigureWorkspaceStore,
} from "../src/app/state/figureWorkspaceStore";
import {
  setAtomOverrideProperty,
  setBondOverrideProperty,
  setElementOverrideProperty,
} from "../src/model";
import {
  SELECTION_ACTIVATION_STORAGE_KEY,
  writeSelectionActivation,
} from "../src/selection/selectionActivationPreference";

describe("FigureWorkspaceStore and appearance stability", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  test("preserves visibleScene referential stability across non-visibility style edits", () => {
    const scene = sampleScene();
    const store = createFigureWorkspaceStore(scene);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <FigureWorkspaceProvider store={store}>{children}</FigureWorkspaceProvider>
    );

    const { result } = renderHook(
      () =>
        useFigureAppearanceController({
          closeActiveColorPicker: () => {},
          connectivityStatus: "ready",
          requestConnectivity: async () => true,
          scene,
        }),
      { wrapper },
    );

    const initialVisibleScene = result.current.visibleScene;
    expect(initialVisibleScene).not.toBeNull();

    // Atom color edit via legend (also verifies customColormap.elements stays sparse).
    act(() => {
      result.current.handleLegendElementColorChange("Na", "#123456");
    });
    expect(result.current.visibleScene).toBe(initialVisibleScene);
    expect(Object.keys(result.current.style.customColormap?.elements ?? {})).toEqual([
      "Na",
    ]);

    // Atom radius, opacity, color overrides.
    act(() => {
      result.current.setStyle((current) => ({
        ...current,
        objectStyles: setElementOverrideProperty(
          setAtomOverrideProperty(
            setAtomOverrideProperty(
              current.objectStyles,
              "Na-0",
              "color",
              "#654321",
            ),
            "Na-0",
            "opacity",
            55,
          ),
          "Na",
          "radius",
          0.95,
        ),
      }));
    });
    expect(result.current.visibleScene).toBe(initialVisibleScene);

    // Bond radius & opacity overrides keyed by relationId.
    act(() => {
      result.current.setStyle((current) => ({
        ...current,
        objectStyles: setBondOverrideProperty(
          setBondOverrideProperty(
            current.objectStyles,
            "relation:one",
            "radius",
            0.25,
          ),
          "relation:one",
          "opacity",
          60,
        ),
      }));
    });
    expect(result.current.visibleScene).toBe(initialVisibleScene);

    // Hiding a bond relation DOES update visibleScene.
    act(() => {
      result.current.setBondVisible(scene.bonds[0]!, false);
    });
    expect(result.current.visibleScene).not.toBe(initialVisibleScene);
    expect(result.current.visibleScene?.bonds).toHaveLength(0);

    // Hiding an atom DOES update visibleScene.
    const afterBondHide = result.current.visibleScene;
    act(() => {
      result.current.hideAtom("Na-0");
    });
    expect(result.current.visibleScene).not.toBe(afterBondHide);
    expect(result.current.visibleScene?.atoms.map((a) => a.id)).toEqual(["Cl-1"]);
  });

  test("resetForNewScene preserves selectionActivation while resetAll resets it to double", () => {
    writeSelectionActivation("single");
    const store = createFigureWorkspaceStore();
    expect(store.getState().selectionActivation).toBe("single");

    store.update((current) => ({
      ...current,
      activeCommonPanelTab: "style",
      isInspectorOpen: true,
    }));

    const scene = sampleScene();
    store.resetForNewScene(scene);
    expect(store.getState().selectionActivation).toBe("single");
    expect(window.localStorage.getItem(SELECTION_ACTIVATION_STORAGE_KEY)).toBe(
      "single",
    );
    expect(store.getState().activeCommonPanelTab).toBe("display");
    expect(store.getState().isInspectorOpen).toBe(false);
    expect(store.getState().cameraCommand.kind).toBe("reset");

    store.update((current) => ({
      ...current,
      activeCommonPanelTab: "style",
      isInspectorOpen: true,
    }));

    store.resetAll(scene);
    expect(store.getState().selectionActivation).toBe("double");
    expect(window.localStorage.getItem(SELECTION_ACTIVATION_STORAGE_KEY)).toBe(
      "double",
    );
    expect(store.getState().activeCommonPanelTab).toBe("style");
    expect(store.getState().isInspectorOpen).toBe(true);
    expect(store.getState().cameraCommand.kind).toBe("reset");
  });

  test("treats bond-search-too-expensive as a deterministic non-retryable connectivity error", async () => {
    const originalFetch = globalThis.fetch;
    const deferredScene: SceneSpec = {
      ...sampleScene(),
      bonds: [],
      bondFamilies: [],
      connectivity: "deferred",
    };
    const responses: Response[] = [
      new Response(JSON.stringify(deferredScene), {
        headers: { "content-type": "application/json" },
        status: 200,
      }),
      new Response(
        JSON.stringify({
          detail: {
            code: "bond-search-too-expensive",
            message: "Bond search exceeded the interactive limit.",
          },
        }),
        {
          headers: { "content-type": "application/json" },
          status: 422,
        },
      ),
    ];

    globalThis.fetch = (async () => {
      const next = responses.shift();
      if (!next) {
        throw new Error("Unexpected fetch");
      }
      return next;
    }) as unknown as typeof fetch;

    try {
      const { result } = renderHook(() =>
        useStructurePreview({
          onBondAlgorithmSceneLoaded: () => {},
          onPreviewCleared: () => {},
          onResetAll: () => {},
          onResetForNewScene: () => {},
        }),
      );

      const file = new File(["data_NaCl"], "NaCl.cif", {
        type: "chemical/x-cif",
      });
      await act(async () => {
        await result.current.handleFileChange({
          target: { files: [file], value: "NaCl.cif" },
        } as unknown as React.ChangeEvent<HTMLInputElement>);
      });
      expect(result.current.connectivityStatus).toBe("deferred");

      let succeeded = true;
      await act(async () => {
        succeeded = await result.current.requestConnectivity("bonds");
      });
      expect(succeeded).toBe(false);
      expect(result.current.errorKind).toBe("bonding-error");
      expect(result.current.connectivityRetryable).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

function sampleScene(): SceneSpec {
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
        fractionalPosition: [0.5, 0, 0],
        id: "Cl-1",
        imageOffset: [0, 0, 0],
        imageReasons: [],
        isPeriodicImage: false,
        position: [2, 0, 0],
        siteId: "Cl-1",
        siteIndex: 1,
        visibilityDependencies: [],
        visibilityDependencyGroups: [],
      },
    ],
    bondAlgorithm: "crystal-nn",
    bondFamilies: [
      {
        elements: ["Na", "Cl"],
        key: "Na|Cl",
        maxLength: 2,
        minLength: 2,
      },
    ],
    bonds: [
      {
        endAtomIndex: 1,
        endImageOffset: [0, 0, 0],
        endSiteId: "Cl-1",
        familyKey: "Na|Cl",
        id: "bond:one",
        length: 2,
        relationId: "relation:one",
        relativeImageOffset: [0, 0, 0],
        startAtomIndex: 0,
        startImageOffset: [0, 0, 0],
        startSiteId: "Na-0",
        visibilityDependencies: [],
        visibilityDependencyGroups: [],
      },
    ],
    cell: {
      vectors: [
        [4, 0, 0],
        [0, 4, 0],
        [0, 0, 4],
      ],
    },
    connectivity: "ready",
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
