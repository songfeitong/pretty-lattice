import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ChangeEvent, ReactNode } from "react";

import type { BondAlgorithm, SceneSpec } from "../src/api/scene";
import {
  LAUNCH_PREVIEW_HEADER,
  LAUNCH_TOKEN_HEADER,
  clearLaunchHash,
  launchUploadOptionsForSpec,
  readLaunchTokenFromHash,
  type LaunchSessionPayload,
} from "../src/app/hooks/useLaunchSession";
import { usePreviewCameraCommands } from "../src/app/hooks/usePreviewCameraCommands";
import { useStructurePreview } from "../src/app/hooks/useStructurePreview";
import {
  createFigureWorkspaceStore,
  FigureWorkspaceProvider,
} from "../src/app/state/figureWorkspaceStore";
import { createCameraInteractionStore } from "../src/model/cameraInteractionStore";
import { DEFAULT_MATERIAL_PRESET_ID } from "../src/model/materialPresets";
import { createPreviewFpsStore } from "../src/model/previewFpsStore";
import { computeCrystalCameraPose } from "../src/scene/crystalCamera";

const SHA_TIO2 = "a".repeat(64);
const SHA_STALE = "b".repeat(64);

function createTestScene(bondAlgorithm: BondAlgorithm = "crystal-nn"): SceneSpec {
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
    bondAlgorithm,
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
      vectors: [
        [4, 0, 0],
        [0, 3, 0],
        [2, 0, 4],
      ],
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

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("GUI launch session (#launch=<token>)", () => {
  test("parses and clears #launch=<token> hash cleanly", () => {
    expect(readLaunchTokenFromHash("")).toBeNull();
    expect(readLaunchTokenFromHash("#other=123")).toBeNull();
    expect(readLaunchTokenFromHash("#launch=tok-42")).toBe("tok-42");
    expect(readLaunchTokenFromHash("#launch=tok%2F42&foo=bar")).toBe("tok/42");

    window.history.replaceState(null, "", "/#launch=tok-42");
    expect(window.location.hash).toBe("#launch=tok-42");
    clearLaunchHash();
    expect(window.location.hash).toBe("");
  });

  test("derives bonding upload options from Clean FigureSpec v1 including minAngstrom/maxAngstrom conversion and connectivity triggers", () => {
    expect(launchUploadOptionsForSpec(null)).toEqual({});
    expect(
      launchUploadOptionsForSpec({
        atoms: { colorScheme: "jmol" },
        bonds: { opacity: 0.8, visible: false },
        polyhedra: { visible: false },
        structure: { periodicImages: { bondedNeighbors: false } },
      }),
    ).toEqual({});
    expect(
      launchUploadOptionsForSpec({
        bonding: {
          algorithm: "minimum-distance",
          cutoffs: { "Ti|O": { maxAngstrom: 2.4, minAngstrom: 1.4 } },
        },
      }),
    ).toEqual({
      bondAlgorithm: "minimum-distance",
      cutoffOverrides: { "Ti|O": { max: 2.4, min: 1.4 } },
      includeConnectivity: true,
    });
    expect(
      launchUploadOptionsForSpec({ bonds: { visible: true } }),
    ).toEqual({ includeConnectivity: true });
    expect(
      launchUploadOptionsForSpec({ polyhedra: { visible: true } }),
    ).toEqual({ includeConnectivity: true });
    expect(
      launchUploadOptionsForSpec({
        structure: { periodicImages: { bondedNeighbors: true } },
      }),
    ).toEqual({ includeConnectivity: true });
    expect(
      launchUploadOptionsForSpec({
        bonds: { families: { "Ti|O": { opacity: 0.5 } } },
      }),
    ).toEqual({ includeConnectivity: true });
    expect(
      launchUploadOptionsForSpec({
        bonds: { relations: { "rel-Ti-O-0": { visible: false } } },
      }),
    ).toEqual({ includeConnectivity: true });
  });

  test("loads #launch=<token> file + FigureSpec atomically, supports Reset All natively, and clears #launch on manual file open", async () => {
    window.history.replaceState(null, "", "/#launch=gui-launch-token");

    const launchPayload: LaunchSessionPayload = {
      fileName: "TiO2.cif",
      sourceSha256: SHA_TIO2,
      spec: {
        axes: {
          labels: false,
        },
        bonding: {
          algorithm: "minimum-distance",
          cutoffs: {
            "Ti|O": { maxAngstrom: 2.4, minAngstrom: 1.2 },
          },
        },
        camera: {
          plane: [0, 0, 1],
          rollDegrees: 30,
        },
        scene: {
          lighting: {
            intensityScale: 1.4,
          },
          material: "glossy",
        },
        unitCell: {
          lineStyle: "dashed",
        },
      },
    };

    const previewCalls: Array<{
      bondAlgorithm: string | null;
      cutoffHeader: string | null;
      fileName: string | null;
      includeConnectivity: string | null;
    }> = [];
    const launchTokensSeen: string[] = [];

    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), "http://127.0.0.1:5173");
        const headers = new Headers(init?.headers);

        if (url.pathname === "/api/launch-session") {
          launchTokensSeen.push(headers.get(LAUNCH_TOKEN_HEADER) ?? "");
          return new Response(JSON.stringify(launchPayload), {
            headers: { "content-type": "application/json" },
            status: 200,
          });
        }
        if (url.pathname === "/api/launch-session/file") {
          launchTokensSeen.push(headers.get(LAUNCH_TOKEN_HEADER) ?? "");
          return new Response("data_TiO2\n_cell_length_a 4.0\n", {
            headers: { "content-type": "text/plain" },
            status: 200,
          });
        }
        if (url.pathname === "/api/structure-preview") {
          const bondAlgorithm = url.searchParams.get("bondAlgorithm");
          previewCalls.push({
            bondAlgorithm,
            cutoffHeader: headers.get("x-pretty-lattice-bond-cutoff-overrides"),
            fileName: headers.get("x-pretty-lattice-filename"),
            includeConnectivity: url.searchParams.get("includeConnectivity"),
          });
          return new Response(
            JSON.stringify(
              createTestScene(
                (bondAlgorithm as BondAlgorithm | null) ?? "crystal-nn",
              ),
            ),
            {
              headers: { "content-type": "application/json" },
              status: 200,
            },
          );
        }

        throw new Error(`Unexpected fetch URL: ${url.toString()}`);
      }) as typeof fetch,
    );

    try {
      const store = createFigureWorkspaceStore();
      const cameraInteractionStore = createCameraInteractionStore();
      const previewFpsStore = createPreviewFpsStore();
      const wrapper = ({ children }: { children: ReactNode }) => (
        <FigureWorkspaceProvider store={store}>{children}</FigureWorkspaceProvider>
      );

      const { result } = renderHook(
        () => {
          const cameraCommands = usePreviewCameraCommands({
            cameraInteractionStore,
            previewFpsStore,
            scene: null,
          });
          const preview = useStructurePreview({
            onBondAlgorithmSceneLoaded: (nextScene, bonding) => {
              store.setBondingState(bonding);
              store.pruneObjectStylesForScene(nextScene);
            },
            onLaunchedSceneLoaded: (nextScene, figure) => {
              store.initializeForLaunchedScene(nextScene, figure);
              cameraCommands.syncCameraAfterWorkspaceReset(nextScene);
            },
            onPreviewCleared: () => {
              store.resetForNewScene(null);
            },
            onResetAll: (nextScene) => {
              store.resetAll(nextScene);
              cameraCommands.syncCameraAfterWorkspaceReset(nextScene);
            },
            onResetForNewScene: (nextScene) => {
              store.resetForNewScene(nextScene);
              cameraCommands.syncCameraAfterWorkspaceReset(nextScene);
            },
          });
          return { cameraCommands, preview };
        },
        { wrapper },
      );

      await waitFor(() => {
        expect(result.current.preview.previewStatus).toBe("ready");
      });

      expect(launchTokensSeen).toEqual([
        "gui-launch-token",
        "gui-launch-token",
      ]);
      expect(previewCalls).toHaveLength(1);
      expect(previewCalls[0]).toEqual({
        bondAlgorithm: "minimum-distance",
        cutoffHeader: JSON.stringify({ "Ti|O": { max: 2.4, min: 1.2 } }),
        fileName: "TiO2.cif",
        includeConnectivity: "true",
      });

      expect(result.current.preview.selectedFileName).toBe("TiO2.cif");
      expect(result.current.preview.bondAlgorithm).toBe("custom");
      expect(result.current.preview.customBondingProfile).toEqual({
        baseAlgorithm: "minimum-distance",
        cutoffOverrides: { "O|Ti": { max: 2.4, min: 1.2 } },
      });

      const workspace = store.getState();
      expect(workspace.figure.style.materialPreset).toBe("glossy");
      expect(workspace.figure.display.showCrystalAxisLabels).toBe(false);
      expect(workspace.figure.display.unitCellLineStyle).toBe("dashed");
      expect(workspace.figure.lighting.strength).toBe(1.4);
      expect(workspace.figure.camera.primaryBasis).toBe("reciprocal");
      expect(workspace.figure.camera.rollDegrees).toBeCloseTo(30, 5);
      expect(workspace.cameraCommand.kind).toBe("reset");
      expect(workspace.cameraCommand.camera).toEqual(workspace.figure.camera);

      // Verify cameraOrientationRef synced to resolved camera quaternion.
      const expectedPose = computeCrystalCameraPose(
        result.current.preview.scene!.cell.vectors,
        workspace.figure.camera,
        1,
      );
      expect(
        result.current.cameraCommands.cameraOrientationRef.current.angleTo(
          expectedPose.quaternion,
        ),
      ).toBeLessThan(1e-6);

      // Reset All should re-upload the reconstructed File with default bondAlgorithm ("crystal-nn").
      await act(async () => {
        await result.current.preview.handleResetAllSettings();
      });

      expect(previewCalls).toHaveLength(2);
      expect(previewCalls[1]!.bondAlgorithm).toBe("crystal-nn");
      expect(previewCalls[1]!.cutoffHeader).toBeNull();
      expect(result.current.preview.bondAlgorithm).toBe("crystal-nn");
      expect(result.current.preview.customBondingProfile).toBeNull();
      expect(store.getState().figure.style.materialPreset).toBe(
        DEFAULT_MATERIAL_PRESET_ID,
      );

      // Opening another file manually clears #launch=... from URL hash.
      const manualFile = new File(["data_NaCl\n"], "NaCl.cif", {
        type: "text/plain",
      });
      await act(async () => {
        await result.current.preview.handleFileChange({
          target: {
            files: [manualFile],
            value: "NaCl.cif",
          },
        } as unknown as ChangeEvent<HTMLInputElement>);
      });

      expect(window.location.hash).toBe("");
      expect(result.current.preview.selectedFileName).toBe("NaCl.cif");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("manual file open clears #launch hash and supersedes a slow in-flight launch fetch", async () => {
    window.history.replaceState(null, "", "/#launch=slow-token");

    let resolveSlowLaunch!: (response: Response) => void;
    const slowLaunchPromise = new Promise<Response>((resolve) => {
      resolveSlowLaunch = resolve;
    });

    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async (input: RequestInfo | URL) => {
        const url = new URL(String(input), "http://127.0.0.1:5173");
        if (url.pathname === "/api/launch-session") {
          return slowLaunchPromise;
        }
        if (url.pathname === "/api/structure-preview") {
          return new Response(JSON.stringify(createTestScene("crystal-nn")), {
            headers: { "content-type": "application/json" },
            status: 200,
          });
        }
        throw new Error(`Unexpected fetch URL: ${url.toString()}`);
      }) as typeof fetch,
    );

    try {
      const store = createFigureWorkspaceStore();
      const wrapper = ({ children }: { children: ReactNode }) => (
        <FigureWorkspaceProvider store={store}>{children}</FigureWorkspaceProvider>
      );

      const { result } = renderHook(
        () =>
          useStructurePreview({
            onBondAlgorithmSceneLoaded: (nextScene, bonding) => {
              store.setBondingState(bonding);
              store.pruneObjectStylesForScene(nextScene);
            },
            onLaunchedSceneLoaded: (nextScene, figure) => {
              store.initializeForLaunchedScene(nextScene, figure);
            },
            onPreviewCleared: () => {
              store.resetForNewScene(null);
            },
            onResetAll: (nextScene) => {
              store.resetAll(nextScene);
            },
            onResetForNewScene: (nextScene) => {
              store.resetForNewScene(nextScene);
            },
          }),
        { wrapper },
      );

      expect(result.current.previewStatus).toBe("loading");

      const manualFile = new File(["data_manual\n"], "Manual.cif", {
        type: "text/plain",
      });
      await act(async () => {
        await result.current.handleFileChange({
          target: {
            files: [manualFile],
            value: "Manual.cif",
          },
        } as unknown as ChangeEvent<HTMLInputElement>);
      });

      expect(window.location.hash).toBe("");
      expect(result.current.previewStatus).toBe("ready");
      expect(result.current.selectedFileName).toBe("Manual.cif");

      // Now let the superseded slow launch response resolve; it must not clobber Manual.cif.
      await act(async () => {
        resolveSlowLaunch(
          new Response(
            JSON.stringify({
              fileName: "StaleLaunch.cif",
              sourceSha256: SHA_STALE,
              spec: { scene: { material: "glossy" } },
            } satisfies LaunchSessionPayload),
            {
              headers: { "content-type": "application/json" },
              status: 200,
            },
          ),
        );
        await Promise.resolve();
      });

      expect(result.current.selectedFileName).toBe("Manual.cif");
      expect(store.getState().figure.style.materialPreset).toBe(
        DEFAULT_MATERIAL_PRESET_ID,
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("applies export.sizing: 'fit' during GUI launch initialization while keeping aspectRatioLocked false", async () => {
    window.history.replaceState(null, "", "/#launch=fit-launch-token");

    const rectangularScene = createTestScene();
    rectangularScene.cell.vectors = [
      [12, 0, 0],
      [0, 4, 0],
      [0, 0, 4],
    ];
    rectangularScene.atoms[1] = {
      ...rectangularScene.atoms[1]!,
      position: [11, 2, 2],
    };

    const launchPayload: LaunchSessionPayload = {
      fileName: "Rect.cif",
      sourceSha256: SHA_TIO2,
      spec: {
        camera: { view: [0, 0, 1] },
        export: {
          heightPx: 2000,
          sizing: "fit",
          widthPx: 2001,
        },
        version: 1,
      },
    };

    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async (input: RequestInfo | URL) => {
        const url = new URL(String(input), "http://127.0.0.1:5173");
        if (url.pathname === "/api/launch-session") {
          return new Response(JSON.stringify(launchPayload), {
            headers: { "content-type": "application/json" },
            status: 200,
          });
        }
        if (url.pathname === "/api/launch-session/file") {
          return new Response("data_Rect\n", {
            headers: { "content-type": "text/plain" },
            status: 200,
          });
        }
        if (url.pathname === "/api/structure-preview") {
          return new Response(JSON.stringify(rectangularScene), {
            headers: { "content-type": "application/json" },
            status: 200,
          });
        }
        throw new Error(`Unexpected fetch URL: ${url.toString()}`);
      }) as typeof fetch,
    );

    try {
      const store = createFigureWorkspaceStore();
      const wrapper = ({ children }: { children: ReactNode }) => (
        <FigureWorkspaceProvider store={store}>{children}</FigureWorkspaceProvider>
      );
      const { result } = renderHook(
        () =>
          useStructurePreview({
            onBondAlgorithmSceneLoaded: () => {},
            onLaunchedSceneLoaded: (nextScene, figure) => {
              store.initializeForLaunchedScene(nextScene, figure);
            },
            onPreviewCleared: () => {},
            onResetAll: () => {},
            onResetForNewScene: () => {},
          }),
        { wrapper },
      );

      await waitFor(() => {
        expect(result.current.previewStatus).toBe("ready");
      });

      const exportState = store.getState().figure.export;
      expect(exportState.aspectRatioLocked).toBe(false);
      expect(exportState.width).toBe(2001);
      expect(exportState.height).toBeLessThan(1500);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("uses precomputed /api/launch-session/preview immediately and fetches raw file lazily on recalculation", async () => {
    window.history.replaceState(null, "", "/#launch=fast-token");

    const launchPayload: LaunchSessionPayload = {
      fileName: "SrTiO3.cif",
      sourceSha256: SHA_TIO2,
      spec: {
        bonding: { algorithm: "minimum-distance" },
        scene: { material: "glossy" },
      },
    };
    const requestedPaths: string[] = [];

    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async (input: RequestInfo | URL) => {
        const url = new URL(String(input), "http://127.0.0.1:5173");
        requestedPaths.push(url.pathname);
        if (url.pathname === "/api/launch-session") {
          return new Response(JSON.stringify(launchPayload), {
            headers: {
              "content-type": "application/json",
              [LAUNCH_PREVIEW_HEADER]: "1",
            },
            status: 200,
          });
        }
        if (url.pathname === "/api/launch-session/file") {
          return new Response("data_SrTiO3\n", {
            headers: { "content-type": "application/octet-stream" },
            status: 200,
          });
        }
        if (url.pathname === "/api/launch-session/preview") {
          return new Response(JSON.stringify(createTestScene("minimum-distance")), {
            headers: { "content-type": "application/json" },
            status: 200,
          });
        }
        if (url.pathname === "/api/structure-preview") {
          const bondAlgorithm =
            (url.searchParams.get("bondAlgorithm") as BondAlgorithm | null) ?? "crystal-nn";
          return new Response(JSON.stringify(createTestScene(bondAlgorithm)), {
            headers: { "content-type": "application/json" },
            status: 200,
          });
        }
        throw new Error(`Unexpected fetch URL: ${url.toString()}`);
      }) as typeof fetch,
    );

    try {
      const store = createFigureWorkspaceStore();
      const wrapper = ({ children }: { children: ReactNode }) => (
        <FigureWorkspaceProvider store={store}>{children}</FigureWorkspaceProvider>
      );
      const { result } = renderHook(
        () =>
          useStructurePreview({
            onBondAlgorithmSceneLoaded: () => {},
            onLaunchedSceneLoaded: (nextScene, figure) => {
              store.initializeForLaunchedScene(nextScene, figure);
            },
            onPreviewCleared: () => {},
            onResetAll: (nextScene) => {
              store.resetAll(nextScene);
            },
            onResetForNewScene: () => {},
          }),
        { wrapper },
      );

      await waitFor(() => {
        expect(result.current.previewStatus).toBe("ready");
      });

      expect(requestedPaths).toEqual([
        "/api/launch-session",
        "/api/launch-session/preview",
      ]);
      expect(result.current.selectedFileName).toBe("SrTiO3.cif");
      expect(store.getState().figure.style.materialPreset).toBe("glossy");

      // Recalculating (e.g. Reset All) lazily fetches the raw file once and re-uploads.
      await act(async () => {
        await result.current.handleResetAllSettings();
      });

      expect(requestedPaths).toEqual([
        "/api/launch-session",
        "/api/launch-session/preview",
        "/api/launch-session/file",
        "/api/structure-preview",
      ]);
      expect(result.current.bondAlgorithm).toBe("crystal-nn");

      // Subsequent bond recalculations reuse the cached File without re-fetching /file.
      await act(async () => {
        await result.current.handleBondAlgorithmChange("minimum-distance");
      });
      expect(
        requestedPaths.filter((path) => path === "/api/launch-session/file"),
      ).toHaveLength(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
