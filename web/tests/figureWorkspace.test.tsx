import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { Quaternion } from "three";

import type { SceneSpec } from "../src/api/scene";
import { useFigureAppearanceController } from "../src/app/hooks/useFigureAppearanceController";
import { useFigureExportController } from "../src/app/hooks/useFigureExportController";
import { useStructurePreview } from "../src/app/hooks/useStructurePreview";
import {
  FigureWorkspaceProvider,
  createFigureWorkspaceStore,
} from "../src/app/state/figureWorkspaceStore";
import {
  DEFAULT_STRUCTURE_LINE_WIDTH,
  createDefaultComponentOpacity,
  createDefaultComponentVisibility,
  createDefaultStyle,
  setAtomOverrideProperty,
  setBondOverrideProperty,
  setElementOverrideProperty,
  setExportAspectRatioLocked,
  setExportDimension,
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

  test("B4: connectivity request from previous deferred file never cancels an in-flight upload of a new file", async () => {
    const originalFetch = globalThis.fetch;
    const deferredSceneA: SceneSpec = {
      ...sampleScene(),
      bonds: [],
      bondFamilies: [],
      connectivity: "deferred",
      summary: { ...sampleScene().summary, formula: "FileA" },
    };
    const sceneB: SceneSpec = {
      ...sampleScene(),
      summary: { ...sampleScene().summary, formula: "FileB" },
    };

    let resolveFileB!: (response: Response) => void;
    let fileBSignal: AbortSignal | null | undefined;
    const fetchUrls: string[] = [];
    let callIndex = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      fetchUrls.push(String(input));
      callIndex += 1;
      if (callIndex === 1) {
        return new Response(JSON.stringify(deferredSceneA), {
          headers: { "content-type": "application/json" },
          status: 200,
        });
      }
      if (callIndex === 2) {
        fileBSignal = init?.signal;
        return await new Promise<Response>((resolve) => {
          resolveFileB = resolve;
        });
      }
      throw new Error(`Unexpected extra fetch #${callIndex}: ${String(input)}`);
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

      const fileA = new File(["data_A"], "fileA.cif", { type: "chemical/x-cif" });
      await act(async () => {
        await result.current.handleFileChange({
          target: { files: [fileA], value: "fileA.cif" },
        } as unknown as React.ChangeEvent<HTMLInputElement>);
      });
      expect(result.current.selectedFileName).toBe("fileA.cif");
      expect(result.current.connectivityStatus).toBe("deferred");

      const fileB = new File(["data_B"], "fileB.cif", { type: "chemical/x-cif" });
      let uploadBPromise!: Promise<void>;
      act(() => {
        uploadBPromise = result.current.handleFileChange({
          target: { files: [fileB], value: "fileB.cif" },
        } as unknown as React.ChangeEvent<HTMLInputElement>);
      });
      expect(result.current.previewStatus).toBe("loading");

      // Attempt connectivity & bonding actions from old file A while file B is in flight.
      let connectivityResult = true;
      await act(async () => {
        connectivityResult = await result.current.requestConnectivity("bonds");
        await result.current.handleBondAlgorithmChange("minimum-distance");
      });
      expect(connectivityResult).toBe(false);
      expect(fileBSignal?.aborted).toBe(false);
      expect(fetchUrls).toHaveLength(2);

      // File B completes cleanly without being aborted or stuck loading.
      await act(async () => {
        resolveFileB(
          new Response(JSON.stringify(sceneB), {
            headers: { "content-type": "application/json" },
            status: 200,
          }),
        );
        await uploadBPromise;
      });
      expect(result.current.previewStatus).toBe("ready");
      expect(result.current.selectedFileName).toBe("fileB.cif");
      expect(result.current.scene?.summary.formula).toBe("FileB");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("B1: locked export dimensions stay exact for 10:1 (1004x100) and 2:1 (64x64) across repeated syncs", () => {
    function runLockedDimensionCheck(
      cellX: number,
      cellY: number,
      editedWidth: number,
      expectedHeight: number,
    ) {
      const boxScene: SceneSpec = {
        ...sampleScene(),
        atoms: [],
        bonds: [],
        bondFamilies: [],
        cell: {
          vectors: [
            [cellX, 0, 0],
            [0, cellY, 0],
            [0, 0, 1],
          ],
        },
      };
      const store = createFigureWorkspaceStore(boxScene);
      const wrapper = ({ children }: { children: ReactNode }) => (
        <FigureWorkspaceProvider store={store}>{children}</FigureWorkspaceProvider>
      );
      const cameraOrientationRef = { current: new Quaternion() };
      const visibility = {
        ...createDefaultComponentVisibility(boxScene),
        atoms: false,
        bonds: false,
        unitCell: true,
      };
      const { result } = renderHook(
        () =>
          useFigureExportController({
            cameraOrientationRef,
            componentOpacity: createDefaultComponentOpacity(),
            componentVisibility: visibility,
            lightStrength: 1,
            scene: boxScene,
            selectedFileName: "box.cif",
            showCrystalAxisLabels: false,
            structureLineWidth: DEFAULT_STRUCTURE_LINE_WIDTH,
            style: createDefaultStyle(),
            unitCellLineStyle: "solid",
            visibleScene: boxScene,
          }),
        { wrapper },
      );

      act(() => {
        result.current.syncProjectedSizeForExportTab();
      });
      const projectedSize = result.current.exportProjectedSize;
      expect(projectedSize).not.toBeNull();
      expect(projectedSize!.width / projectedSize!.height).toBeCloseTo(
        cellX / cellY,
        6,
      );

      act(() => {
        const locked = setExportAspectRatioLocked(
          result.current.exportSettings,
          true,
          projectedSize!,
        );
        result.current.handleExportSettingsChange(locked);
      });
      act(() => {
        const edited = setExportDimension(
          result.current.exportSettings,
          "width",
          editedWidth,
          projectedSize!,
        );
        result.current.handleExportSettingsChange(edited, {
          editedDimension: "width",
        });
      });
      expect(result.current.exportSettings.width).toBe(editedWidth);
      expect(result.current.exportSettings.height).toBe(expectedHeight);

      // Repeated tab syncs without camera movement must not drift dimensions.
      act(() => {
        result.current.syncProjectedSizeForExportTab();
        result.current.syncProjectedSizeForExportTab();
      });
      expect(result.current.exportSettings.width).toBe(editedWidth);
      expect(result.current.exportSettings.height).toBe(expectedHeight);

      // Blurring an unmodified height input must not overwrite the width-derived scale.
      act(() => {
        const unchangedHeightCommit = setExportDimension(
          result.current.exportSettings,
          "height",
          expectedHeight,
          projectedSize!,
        );
        result.current.handleExportSettingsChange(unchangedHeightCommit, {
          editedDimension: "height",
        });
        result.current.syncProjectedSizeForExportTab();
      });
      expect(result.current.exportSettings.width).toBe(editedWidth);
      expect(result.current.exportSettings.height).toBe(expectedHeight);
    }

    runLockedDimensionCheck(10, 1, 1004, 100);
    runLockedDimensionCheck(2, 1, 64, 64);
  });

  test("S1: clears stale projectedSize when all visible objects are hidden and initializes locked scale when geometry returns", () => {
    const scene = sampleScene();
    const store = createFigureWorkspaceStore(scene);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <FigureWorkspaceProvider store={store}>{children}</FigureWorkspaceProvider>
    );
    const cameraOrientationRef = { current: new Quaternion() };
    const defaultVisibility = createDefaultComponentVisibility(scene);

    const { result, rerender } = renderHook(
      ({
        showAtoms,
        showUnitCell,
      }: {
        showAtoms: boolean;
        showUnitCell: boolean;
      }) =>
        useFigureExportController({
          cameraOrientationRef,
          componentOpacity: createDefaultComponentOpacity(),
          componentVisibility: {
            ...defaultVisibility,
            atoms: showAtoms,
            bonds: false,
            unitCell: showUnitCell,
          },
          lightStrength: 1,
          scene,
          selectedFileName: "NaCl.cif",
          showCrystalAxisLabels: false,
          structureLineWidth: DEFAULT_STRUCTURE_LINE_WIDTH,
          style: createDefaultStyle(),
          unitCellLineStyle: "solid",
          visibleScene: { ...scene, bonds: [] },
        }),
      {
        initialProps: { showAtoms: true, showUnitCell: true },
        wrapper,
      },
    );

    act(() => {
      result.current.syncProjectedSizeForExportTab();
    });
    expect(result.current.exportProjectedSize).not.toBeNull();

    // Hide every visible object so projected bounds compute to null.
    rerender({ showAtoms: false, showUnitCell: false });
    act(() => {
      result.current.syncProjectedSizeForExportTab();
    });
    expect(result.current.exportProjectedSize).toBeNull();
    expect(store.getState().exportProjection.projectedSize).toBeNull();

    // Lock aspect ratio while hidden (scale stays null until geometry returns).
    act(() => {
      result.current.handleExportSettingsChange(
        setExportAspectRatioLocked(result.current.exportSettings, true),
      );
    });
    expect(store.getState().exportProjection.pixelsPerProjectedUnit).toBeNull();

    // Show geometry again -> projectedSize and pixelsPerProjectedUnit initialize cleanly.
    rerender({ showAtoms: true, showUnitCell: true });
    act(() => {
      result.current.syncProjectedSizeForExportTab();
    });
    expect(result.current.exportProjectedSize).not.toBeNull();
    expect(store.getState().exportProjection.pixelsPerProjectedUnit).toBeGreaterThan(0);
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
