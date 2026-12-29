import { describe, expect, mock, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { Quaternion } from "three";

import type { SceneSpec } from "../src/api/scene";
import { useFigureExportController } from "../src/app/hooks/useFigureExportController";
import {
  createFigureWorkspaceStore,
  FigureWorkspaceProvider,
} from "../src/app/state/figureWorkspaceStore";
import { prepareFigureExport } from "../src/export/prepareFigureExport";
import { ensureExportFontsLoaded } from "../src/export/rasterCanvas";
import {
  createDefaultFigureDocumentState,
  visibleSceneForComponents,
} from "../src/model";
import { createCameraPoseSnapshot } from "../src/scene/cameraPose";
import {
  computeCrystalCameraPose,
  createDefaultCrystalCameraState,
} from "../src/scene/crystalCamera";

function createRectangularScene(): SceneSpec {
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
        fractionalPosition: [1, 0, 0],
        id: "Cl-1",
        imageOffset: [0, 0, 0],
        imageReasons: [],
        isPeriodicImage: false,
        position: [8, 0, 0],
        siteId: "Cl-1",
        siteIndex: 1,
        visibilityDependencies: [],
        visibilityDependencyGroups: [],
      },
    ],
    bondAlgorithm: "crystal-nn",
    bondFamilies: [],
    bonds: [],
    cell: {
      vectors: [
        [8, 0, 0],
        [0, 2, 0],
        [0, 0, 2],
      ],
    },
    connectivity: "ready",
    polyhedra: [],
    summary: {
      atomCount: 2,
      cell: {
        a: "8.00",
        alpha: "90.00",
        b: "2.00",
        beta: "90.00",
        c: "2.00",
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

describe("prepareFigureExport and ensureExportFontsLoaded", () => {
  test("matches GUI useFigureExportController projected bounds and aspect-locked dimensions identically", () => {
    const scene = createRectangularScene();
    const store = createFigureWorkspaceStore(scene);
    const cameraState = createDefaultCrystalCameraState(scene.cell.vectors);
    const pose = computeCrystalCameraPose(scene.cell.vectors, cameraState, 1);
    const cameraPose = createCameraPoseSnapshot(pose.quaternion);

    store.update((current) => ({
      ...current,
      figure: {
        ...current.figure,
        export: {
          ...current.figure.export,
          aspectRatioLocked: true,
          height: 2000,
          width: 2000,
        },
      },
    }));

    const figureSnapshot = store.getState().figure;
    const directPrepared = prepareFigureExport({
      cameraPose,
      fileName: "NaCl.cif",
      figure: figureSnapshot,
      projection: store.getState().exportProjection,
      scene,
    });

    const visibleScene = visibleSceneForComponents(
      scene,
      figureSnapshot.display.visibility,
      figureSnapshot.style.objectStyles,
    );
    const cameraOrientationRef = { current: pose.quaternion.clone() };
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(FigureWorkspaceProvider, { children, store });

    const { result } = renderHook(
      () =>
        useFigureExportController({
          cameraOrientationRef,
          componentOpacity: figureSnapshot.display.opacity,
          componentVisibility: figureSnapshot.display.visibility,
          lightStrength: figureSnapshot.lighting.strength,
          scene,
          selectedFileName: "NaCl.cif",
          showCrystalAxisLabels: figureSnapshot.display.showCrystalAxisLabels,
          structureLineWidth: figureSnapshot.display.structureLineWidth,
          style: figureSnapshot.style,
          unitCellLineStyle: figureSnapshot.display.unitCellLineStyle,
          visibleScene,
        }),
      { wrapper },
    );

    act(() => {
      result.current.syncProjectedSizeForExportTab();
    });

    expect(result.current.exportProjectedSize).toEqual(
      directPrepared.projection.projectedSize,
    );
    expect(result.current.exportSettings).toEqual(directPrepared.settings);
    expect(store.getState().exportProjection).toEqual(directPrepared.projection);
    expect(directPrepared.settings.width).toBe(2000);
    expect(directPrepared.settings.height).toBeLessThan(2000);
  });

  test("fitToAspect fits unlocked dimensions to projected aspect ratio while preserving unlocked defaults when false", () => {
    const scene = createRectangularScene();
    const cameraState = {
      direct: [0, 0, 1] as [number, number, number],
      primary: "outward" as const,
      reciprocal: [1, 0, 0] as [number, number, number],
      rollDegrees: 0,
      secondary: "right" as const,
    };
    const pose = computeCrystalCameraPose(scene.cell.vectors, cameraState, 1);
    const cameraPose = createCameraPoseSnapshot(pose.quaternion);
    const figure = createDefaultFigureDocumentState(scene, cameraState);

    const unlocked = prepareFigureExport({
      cameraPose,
      fileName: "NaCl.cif",
      figure,
      fitToAspect: false,
      projection: null,
      scene,
      strictFonts: true,
    });
    expect(unlocked.settings.width).toBe(2000);
    expect(unlocked.settings.height).toBe(2000);
    expect(unlocked.options.strictFonts).toBe(true);

    const fitted = prepareFigureExport({
      cameraPose,
      fileName: "NaCl.cif",
      figure,
      fitToAspect: true,
      projection: null,
      scene,
      strictFonts: true,
    });
    expect(fitted.settings.width).toBe(2000);
    expect(fitted.settings.height).toBeLessThan(1000);
    // Single-pass fit must not mutate GUI's private aspectRatioLocked flag
    expect(fitted.settings.aspectRatioLocked).toBe(false);
    expect(fitted.options.settings).toEqual(fitted.settings);

    // Bug #4: replaying fitted dimensions in fixed mode (2001x880) has zero drift
    const fixedReplay = prepareFigureExport({
      cameraPose,
      fileName: "NaCl.cif",
      figure: {
        ...figure,
        export: {
          ...figure.export,
          aspectRatioLocked: false,
          height: 880,
          width: 2001,
        },
      },
      fitToAspect: false,
      projection: null,
      scene,
      strictFonts: true,
    });
    expect(fixedReplay.settings.width).toBe(2001);
    expect(fixedReplay.settings.height).toBe(880);
  });

  test("ensureExportFontsLoaded loads Geist regular and italic descriptors before document.fonts.ready and tolerates missing load()", async () => {
    const descriptorDescriptor = Object.getOwnPropertyDescriptor(
      document,
      "fonts",
    );
    const loadOrder: string[] = [];

    try {
      const loadMock = mock(async (font: string) => {
        loadOrder.push(`load:${font}`);
        return [];
      });
      const readyPromise = new Promise<void>((resolve) => {
        queueMicrotask(() => {
          loadOrder.push("ready");
          resolve();
        });
      });

      Object.defineProperty(document, "fonts", {
        configurable: true,
        value: {
          load: loadMock,
          ready: readyPromise,
        },
      });

      await ensureExportFontsLoaded();
      expect(loadMock).toHaveBeenCalledWith('400 16px "Geist"');
      expect(loadMock).toHaveBeenCalledWith('italic 500 16px "Geist"');
      expect(loadOrder.slice(0, 2)).toEqual([
        'load:400 16px "Geist"',
        'load:italic 500 16px "Geist"',
      ]);

      // Safely handles environments where document.fonts.load is absent.
      Object.defineProperty(document, "fonts", {
        configurable: true,
        value: {
          ready: Promise.resolve(),
        },
      });
      await expect(ensureExportFontsLoaded()).resolves.toBeUndefined();

      Object.defineProperty(document, "fonts", {
        configurable: true,
        value: undefined,
      });
      await expect(ensureExportFontsLoaded()).resolves.toBeUndefined();
    } finally {
      if (descriptorDescriptor) {
        Object.defineProperty(document, "fonts", descriptorDescriptor);
      } else {
        delete (document as { fonts?: unknown }).fonts;
      }
    }
  });
});
