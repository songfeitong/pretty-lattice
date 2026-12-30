import { act } from "@testing-library/react";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { ReconcilerRoot, RootState } from "@react-three/fiber";
import type { ReactNode } from "react";
import { createRoot as createDomRoot, type Root as DomRoot } from "react-dom/client";
import { Color, Fog, OrthographicCamera, Quaternion, Scene } from "three";

import { createCameraPoseSnapshot } from "../src/scene/cameraPose";
import {
  disposeOffscreenExportRenderer,
  getLastOffscreenWebGLRendererInfo,
  renderCrystalAxesRasterCanvas,
  renderOffscreenSceneCanvas,
  resetLastOffscreenWebGLRendererInfo,
  setOffscreenExportRendererRuntimeForTesting,
} from "../src/scene/exportRenderer";

interface FakePooledRootRecord {
  advanceCalls: number;
  canvas: HTMLCanvasElement;
  configureCalls: number;
  contextLost: boolean;
  disposeCalls: number;
  forceContextLossCalls: number;
  renderListsDisposeCalls: number;
  unmountCalls: number;
}

function stubCanvas2D() {
  const stubContext = {
    drawImage: () => {},
    fillRect: () => {},
    fillText: () => {},
    getImageData: (_x: number, _y: number, width: number, height: number) => {
      const data = new Uint8ClampedArray(width * height * 4);
      data[3] = 255;
      return { data, height, width };
    },
    imageSmoothingEnabled: true,
    imageSmoothingQuality: "high",
    strokeText: () => {},
  } as unknown as CanvasRenderingContext2D;

  return spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    stubContext,
  );
}

function createFakeR3fRootFactory(options?: {
  drawingBufferSize?: (
    requestedWidth: number,
    requestedHeight: number,
  ) => { height: number; width: number } | undefined;
  failRenderOnRootIndex?: number;
  neverCommitOnRootIndex?: number;
  onAdvance?: (record: FakePooledRootRecord) => void;
  onBeforeAdvance?: (record: FakePooledRootRecord) => void;
}) {
  const records: FakePooledRootRecord[] = [];
  const extendedCatalogues: unknown[] = [];

  const extend = (catalogue: unknown) => {
    extendedCatalogues.push(catalogue);
  };

  const createRoot = (
    canvas: HTMLCanvasElement,
  ): ReconcilerRoot<HTMLCanvasElement> => {
    const rootIndex = records.length;
    const record: FakePooledRootRecord = {
      advanceCalls: 0,
      canvas,
      configureCalls: 0,
      contextLost: false,
      disposeCalls: 0,
      forceContextLossCalls: 0,
      renderListsDisposeCalls: 0,
      unmountCalls: 0,
    };
    records.push(record);

    const mountContainer = document.createElement("div");
    let domRoot: DomRoot | null = null;
    const camera = new OrthographicCamera(-50, 50, 50, -50, 0.1, 20);
    const scene = new Scene();
    let requestedWidth = 0;
    let requestedHeight = 0;
    const gl = {
      dispose: () => {
        record.disposeCalls += 1;
      },
      domElement: canvas,
      forceContextLoss: () => {
        record.forceContextLossCalls += 1;
      },
      getContext: () => {
        const allocated = options?.drawingBufferSize?.(
          requestedWidth,
          requestedHeight,
        );
        return {
          ...(allocated
            ? {
                drawingBufferHeight: allocated.height,
                drawingBufferWidth: allocated.width,
              }
            : {}),
          isContextLost: () => record.contextLost,
        };
      },
      renderLists: {
        dispose: () => {
          record.renderListsDisposeCalls += 1;
        },
      },
      setClearColor: () => {},
      setPixelRatio: () => {},
      setSize: (width: number, height: number) => {
        requestedWidth = width;
        requestedHeight = height;
      },
    };
    const rootState = {
      advance: () => {
        options?.onBeforeAdvance?.(record);
        record.advanceCalls += 1;
        options?.onAdvance?.(record);
      },
      camera,
      gl,
      scene,
    } as unknown as RootState;

    const store = {
      getState: () => rootState,
    };

    let onCreatedCallback: ((state: RootState) => void) | undefined;

    return {
      ready: Object.assign(Promise.resolve(), {
        status: "fulfilled" as const,
        value: undefined,
      }),
      configure: (config) => {
        record.configureCalls += 1;
        onCreatedCallback = config?.onCreated;
        const root = {} as ReconcilerRoot<HTMLCanvasElement>;
        return Object.assign(Promise.resolve(root), {
          status: "fulfilled" as const,
          value: root,
        }) as ReturnType<ReconcilerRoot<HTMLCanvasElement>["configure"]>;
      },
      render: (element: ReactNode) => {
        onCreatedCallback?.(rootState);
        if (options?.neverCommitOnRootIndex === rootIndex) {
          return store as unknown as ReturnType<
            ReconcilerRoot<HTMLCanvasElement>["render"]
          >;
        }

        if (!domRoot) {
          domRoot = createDomRoot(mountContainer);
        }

        const shouldThrow =
          options?.failRenderOnRootIndex === rootIndex &&
          record.configureCalls === 1;

        function ThrowingChild(): ReactNode {
          throw new Error("Simulated offscreen subtree render failure");
        }

        // Render only the ErrorBoundary + RenderReady (or a throwing child inside the boundary)
        // in React DOM so we exercise the real ExportRenderErrorBoundary lifecycle.
        const boundaryElement = element as {
          props?: { children?: ReactNode[]; onError?: (error: unknown) => void };
          type?: React.ComponentType<{
            children?: ReactNode;
            onError: (error: unknown) => void;
          }>;
        };
        const BoundaryType = boundaryElement?.type;
        const onError = boundaryElement?.props?.onError;
        const childrenArray = Array.isArray(boundaryElement?.props?.children)
          ? boundaryElement.props.children
          : [];
        const renderReadyNode = childrenArray[childrenArray.length - 1];

        if (BoundaryType && onError) {
          act(() => {
            domRoot!.render(
              <BoundaryType onError={onError}>
                {shouldThrow ? <ThrowingChild /> : null}
                {renderReadyNode}
              </BoundaryType>,
            );
          });
        }

        return store as unknown as ReturnType<
          ReconcilerRoot<HTMLCanvasElement>["render"]
        >;
      },
      unmount: () => {
        record.unmountCalls += 1;
        act(() => {
          domRoot?.unmount();
        });
        domRoot = null;
      },
    };
  };

  return { createRoot, extend, extendedCatalogues, records };
}

const CUBIC_CELL: [number, number, number][] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

afterEach(async () => {
  await disposeOffscreenExportRenderer();
  setOffscreenExportRendererRuntimeForTesting(null);
});

describe("offscreen export renderer pool (B1, B2, S1)", () => {
  test("B1: renders standalone offscreen export in a fresh R3F namespace without prior <Canvas> and cleans up _roots", () => {
    // Runs in a fresh Bun process with real @react-three/fiber and no <Canvas> mounted.
    const script = `
      import { GlobalRegistrator } from "@happy-dom/global-registrator";
      GlobalRegistrator.register({ url: "http://127.0.0.1:5173" });
      import { _roots, createRoot } from "@react-three/fiber";
      import { Quaternion } from "three";
      import { createCameraPoseSnapshot } from "./src/scene/cameraPose";
      import {
        disposeOffscreenExportRenderer,
        renderCrystalAxesRasterCanvas,
        setOffscreenExportRendererRuntimeForTesting,
      } from "./src/scene/exportRenderer";

      const canvas2dStub = {
        drawImage() {},
        fillRect() {},
        fillText() {},
        strokeText() {},
        getImageData(_x, _y, w, h) {
          const data = new Uint8ClampedArray(w * h * 4);
          data[3] = 255;
          return { data, width: w, height: h };
        },
      };
      HTMLCanvasElement.prototype.getContext = () => canvas2dStub;

      let glContextLost = false;
      const canvases = [];
      setOffscreenExportRendererRuntimeForTesting({
        createRoot: (canvas) => {
          canvases.push(canvas);
          const realRoot = createRoot(canvas);
          return {
            configure: (opts) =>
              realRoot.configure({
                ...opts,
                gl: {
                  domElement: canvas,
                  render() {},
                  setPixelRatio() {},
                  setSize() {},
                  setClearColor() {},
                  getContext: () => ({ isContextLost: () => glContextLost }),
                  renderLists: { dispose() {} },
                  dispose() {},
                  forceContextLoss() {},
                },
              }),
            render: (el) => realRoot.render(el),
            unmount: () => realRoot.unmount(),
          };
        },
      });

      const first = await renderCrystalAxesRasterCanvas({
        cameraPose: createCameraPoseSnapshot(new Quaternion()),
        cellVectors: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
        showLabels: false,
        size: 64,
        supersampling: 1,
      });

      // Simulate WebGL context loss while idle: entry must unmount so R3F _roots does not leak.
      glContextLost = true;
      canvases[0].dispatchEvent(new Event("webglcontextlost"));
      glContextLost = false;

      const second = await renderCrystalAxesRasterCanvas({
        cameraPose: createCameraPoseSnapshot(new Quaternion()),
        cellVectors: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
        showLabels: false,
        size: 64,
        supersampling: 1,
      });

      await disposeOffscreenExportRenderer();
      // R3F removes entries from _roots inside a 500ms timeout after unmount.
      await new Promise((resolve) => setTimeout(resolve, 600));

      console.log(JSON.stringify({
        firstWidth: first.width,
        secondWidth: second.width,
        canvasCount: canvases.length,
        remainingRoots: _roots.size,
      }));
    `;

    const proc = Bun.spawnSync(["bun", "-e", script], {
      cwd: `${import.meta.dir}/..`,
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(proc.exitCode).toBe(0);
    const result = JSON.parse(proc.stdout.toString().trim()) as {
      canvasCount: number;
      firstWidth: number;
      remainingRoots: number;
      secondWidth: number;
    };
    expect(result.firstWidth).toBeGreaterThan(0);
    expect(result.secondWidth).toBeGreaterThan(0);
    expect(result.canvasCount).toBe(2);
    expect(result.remainingRoots).toBe(0);
  });

  test("B1: recovers export queue cleanly when React subtree throws or render commit times out", async () => {
    const getContextSpy = stubCanvas2D();
    const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
    const factory = createFakeR3fRootFactory({
      failRenderOnRootIndex: 0,
      neverCommitOnRootIndex: 1,
    });
    setOffscreenExportRendererRuntimeForTesting({
      createRoot: factory.createRoot,
      extend: factory.extend as typeof import("@react-three/fiber").extend,
      renderTimeoutMs: 40,
    });

    try {
      const options = {
        cameraPose: createCameraPoseSnapshot(new Quaternion()),
        cellVectors: CUBIC_CELL,
        showLabels: false,
        size: 64,
        supersampling: 1 as const,
      };

      // 1st export throws inside React subtree -> caught by ErrorBoundary, disposes root 0.
      await expect(renderCrystalAxesRasterCanvas(options)).rejects.toThrow(
        /Simulated offscreen subtree render failure/,
      );
      expect(factory.extendedCatalogues.length).toBeGreaterThan(0);
      expect(factory.records[0]?.unmountCalls).toBe(1);
      expect(factory.records[0]?.disposeCalls).toBe(1);

      // 2nd export never commits -> safety timeout rejects and disposes root 1.
      await expect(renderCrystalAxesRasterCanvas(options)).rejects.toThrow(
        /timed out/i,
      );
      expect(factory.records[1]?.unmountCalls).toBe(1);
      expect(factory.records[1]?.disposeCalls).toBe(1);

      // 3rd export succeeds cleanly on a fresh pooled root (queue is not deadlocked).
      const recovered = await renderCrystalAxesRasterCanvas(options);
      expect(recovered.width).toBeGreaterThan(0);
      expect(recovered.height).toBeGreaterThan(0);
      expect(factory.records).toHaveLength(3);
      expect(factory.records[2]?.unmountCalls).toBe(0);
    } finally {
      consoleErrorSpy.mockRestore();
      getContextSpy.mockRestore();
    }
  });

  test("B2: disposes pooled root on idle context loss and rejects instead of returning a blank image on mid-render context loss", async () => {
    const getContextSpy = stubCanvas2D();
    let loseDuringAdvance = false;
    const factory = createFakeR3fRootFactory({
      onAdvance: (record) => {
        if (loseDuringAdvance) {
          loseDuringAdvance = false;
          record.contextLost = true;
        }
      },
    });
    setOffscreenExportRendererRuntimeForTesting({
      createRoot: factory.createRoot,
      extend: factory.extend as typeof import("@react-three/fiber").extend,
    });

    try {
      const options = {
        cameraPose: createCameraPoseSnapshot(new Quaternion()),
        cellVectors: CUBIC_CELL,
        showLabels: false,
        size: 64,
        supersampling: 1 as const,
      };

      // Initial render creates root 0.
      const first = await renderCrystalAxesRasterCanvas(options);
      expect(first.width).toBeGreaterThan(0);
      expect(factory.records).toHaveLength(1);

      // Idle webglcontextlost must unmount & dispose root 0 (no leaked _roots entry).
      factory.records[0]!.contextLost = true;
      factory.records[0]!.canvas.dispatchEvent(new Event("webglcontextlost"));
      // Wait for queued disposal task via disposeOffscreenExportRenderer barrier or next render.
      await disposeOffscreenExportRenderer();
      expect(factory.records[0]!.unmountCalls).toBe(1);
      expect(factory.records[0]!.disposeCalls).toBe(1);
      expect(factory.records[0]!.renderListsDisposeCalls).toBe(1);

      // Next render creates fresh root 1, then loses context during state.advance().
      loseDuringAdvance = true;
      await expect(renderCrystalAxesRasterCanvas(options)).rejects.toThrow(
        /context was lost/i,
      );
      expect(factory.records).toHaveLength(2);
      expect(factory.records[1]!.unmountCalls).toBe(1);
      expect(factory.records[1]!.disposeCalls).toBe(1);

      // Subsequent render recovers cleanly on fresh root 2.
      const recovered = await renderCrystalAxesRasterCanvas(options);
      expect(recovered.width).toBeGreaterThan(0);
      expect(factory.records).toHaveLength(3);
      expect(factory.records[2]!.unmountCalls).toBe(0);
    } finally {
      getContextSpy.mockRestore();
    }
  });

  test("S1: disposeOffscreenExportRenderer strictly waits for an in-flight font-waiting export", async () => {
    const getContextSpy = stubCanvas2D();
    const factory = createFakeR3fRootFactory();
    setOffscreenExportRendererRuntimeForTesting({
      createRoot: factory.createRoot,
      extend: factory.extend as typeof import("@react-three/fiber").extend,
    });

    let resolveFonts: (() => void) | null = null;
    const fontsReadyPromise = new Promise<void>((resolve) => {
      resolveFonts = resolve;
    });
    const originalFontsDescriptor = Object.getOwnPropertyDescriptor(
      document,
      "fonts",
    );
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: {
        ready: fontsReadyPromise,
        status: "loading",
      },
    });

    try {
      const events: string[] = [];
      let disposeFinished = false;

      const renderPromise = renderCrystalAxesRasterCanvas({
        cameraPose: createCameraPoseSnapshot(new Quaternion()),
        cellVectors: CUBIC_CELL,
        showLabels: true,
        size: 64,
        supersampling: 1,
      }).then((canvas) => {
        events.push("render-complete");
        return canvas;
      });

      const disposePromise = disposeOffscreenExportRenderer().then(() => {
        disposeFinished = true;
        events.push("disposed");
      });

      // Allow microtasks and timers to flush while fonts are still pending.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(disposeFinished).toBe(false);
      expect(factory.records).toHaveLength(0);

      // Resolving fonts lets the export run and then disposal runs strictly after it.
      resolveFonts!();
      const rendered = await renderPromise;
      await disposePromise;

      expect(rendered.width).toBeGreaterThan(0);
      expect(events).toEqual(["render-complete", "disposed"]);
      expect(factory.records).toHaveLength(1);
      expect(factory.records[0]!.unmountCalls).toBe(1);
    } finally {
      if (originalFontsDescriptor) {
        Object.defineProperty(document, "fonts", originalFontsDescriptor);
      } else {
        delete (document as { fonts?: unknown }).fonts;
      }
      getContextSpy.mockRestore();
    }
  });

  test("B1/B2 residual: WebGL init failures never leak R3F _roots and commit-phase errors reject instead of returning blank canvas", () => {
    const script = `
      import { GlobalRegistrator } from "@happy-dom/global-registrator";
      GlobalRegistrator.register({ url: "http://127.0.0.1:5173" });
      globalThis.reportError = () => {};
      window.addEventListener("error", (event) => event.preventDefault());
      import { _roots, createRoot } from "@react-three/fiber";
      import { BatchedMesh, Quaternion } from "three";
      import { createCameraPoseSnapshot } from "./src/scene/cameraPose.ts";
      import {
        disposeOffscreenExportRenderer,
        renderCrystalAxesRasterCanvas,
        renderStructureRasterCanvas,
        setOffscreenExportRendererRuntimeForTesting,
      } from "./src/scene/exportRenderer.tsx";
      import { DEFAULT_COMPONENT_OPACITY, DEFAULT_STRUCTURE_LINE_WIDTH, createDefaultStyle } from "./src/model/index.ts";
      import al2o3Scene from "./public/examples/Al2O3.scene.json";

      HTMLCanvasElement.prototype.getContext = () => ({
        drawImage() {},
        fillRect() {},
        fillText() {},
        getImageData: (_x, _y, width, height) => {
          const data = new Uint8ClampedArray(width * height * 4);
          data[3] = 255;
          return { data, height, width };
        },
        imageSmoothingEnabled: true,
        imageSmoothingQuality: "high",
        strokeText() {},
      });

      // Part 1: 3 consecutive WebGL init failures leave _roots at 0.
      setOffscreenExportRendererRuntimeForTesting({
        createWebGLRenderer: () => {
          throw new Error("WebGL context creation failed");
        },
      });
      let initFailures = 0;
      for (let i = 0; i < 3; i += 1) {
        try {
          await renderCrystalAxesRasterCanvas({
            cameraPose: createCameraPoseSnapshot(new Quaternion()),
            cellVectors: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
            showLabels: false,
            size: 64,
            supersampling: 1,
          });
        } catch {
          initFailures += 1;
        }
      }
      await disposeOffscreenExportRenderer();
      const rootsAfterInitFailures = _roots.size;

      // Part 2: Commit-phase useLayoutEffect throw (BatchedMesh.addGeometry) rejects instead of resolving RenderReady.
      const originalAddGeometry = BatchedMesh.prototype.addGeometry;
      let throwOnce = true;
      BatchedMesh.prototype.addGeometry = function (...args) {
        if (throwOnce) {
          throwOnce = false;
          throw new Error("Simulated BatchedMesh.addGeometry failure");
        }
        return originalAddGeometry.apply(this, args);
      };
      setOffscreenExportRendererRuntimeForTesting({
        createWebGLRenderer: (canvas) => ({
          domElement: canvas,
          render() {},
          setPixelRatio() {},
          setSize() {},
          setClearColor() {},
          getContext: () => ({ isContextLost: () => false }),
          renderLists: { dispose() {} },
          dispose() {},
          forceContextLoss() {},
        }),
      });
      let commitRejectedMessage = "";
      try {
        await renderStructureRasterCanvas({
          cameraPose: createCameraPoseSnapshot(new Quaternion()),
          componentOpacity: DEFAULT_COMPONENT_OPACITY,
          height: 128,
          lightStrength: 1,
          meshQuality: "low",
          scene: al2o3Scene,
          showAtoms: true,
          showUnitCell: true,
          structureLineWidth: DEFAULT_STRUCTURE_LINE_WIDTH,
          style: createDefaultStyle(),
          supersampling: 1,
          unitCellLineStyle: "solid",
          width: 128,
        });
      } catch (error) {
        commitRejectedMessage = error instanceof Error ? error.message : String(error);
      } finally {
        BatchedMesh.prototype.addGeometry = originalAddGeometry;
      }

      await disposeOffscreenExportRenderer();
      await new Promise((resolve) => setTimeout(resolve, 600));
      console.log(JSON.stringify({
        initFailures,
        rootsAfterInitFailures,
        commitRejectedMessage,
        rootsAfterDispose: _roots.size,
      }));
    `;

    const proc = Bun.spawnSync(["bun", "-e", script], {
      cwd: `${import.meta.dir}/..`,
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(proc.exitCode).toBe(0);
    const result = JSON.parse(proc.stdout.toString().trim()) as {
      commitRejectedMessage: string;
      initFailures: number;
      rootsAfterDispose: number;
      rootsAfterInitFailures: number;
    };
    expect(result.initFailures).toBe(3);
    expect(result.rootsAfterInitFailures).toBe(0);
    expect(result.commitRejectedMessage).toContain(
      "Simulated BatchedMesh.addGeometry failure",
    );
    expect(result.rootsAfterDispose).toBe(0);
  });

  test("resets WebGL renderer metadata and clears scene fog/background between pooled renders", async () => {
    const getContextSpy = stubCanvas2D();
    let activeScene: Scene | null = null;
    const observedFogBeforeAdvance: Array<Fog | null> = [];
    const observedBackgroundBeforeAdvance: Array<Color | null> = [];
    const factory = createFakeR3fRootFactory({
      onBeforeAdvance: () => {
        observedFogBeforeAdvance.push((activeScene?.fog as Fog | null) ?? null);
        observedBackgroundBeforeAdvance.push(
          (activeScene?.background as Color | null) ?? null,
        );
      },
    });
    const wrappedCreateRoot: typeof factory.createRoot = (canvas) => {
      const root = factory.createRoot(canvas);
      const originalRender = root.render.bind(root);
      return {
        ...root,
        render: (element) => {
          const store = originalRender(element);
          const state = store.getState();
          activeScene = state.scene;
          // Provide debug renderer info on the fake WebGL context.
          state.gl.getContext = (() => ({
            RENDERER: 0x1f01,
            getExtension: (name: string) =>
              name === "WEBGL_debug_renderer_info"
                ? { UNMASKED_RENDERER_WEBGL: 0x9246 }
                : null,
            getParameter: (param: number) =>
              param === 0x9246 ? "ANGLE (Pooled Test GPU)" : "WebGL",
            isContextLost: () => factory.records[0]?.contextLost ?? false,
          })) as unknown as typeof state.gl.getContext;
          return store;
        },
      };
    };

    setOffscreenExportRendererRuntimeForTesting({
      createRoot: wrappedCreateRoot,
      extend: factory.extend as typeof import("@react-three/fiber").extend,
    });

    try {
      const options = {
        cameraPose: createCameraPoseSnapshot(new Quaternion()),
        cellVectors: CUBIC_CELL,
        showLabels: false,
        size: 64,
        supersampling: 1 as const,
      };

      await renderCrystalAxesRasterCanvas(options);
      expect(getLastOffscreenWebGLRendererInfo()).toBe("ANGLE (Pooled Test GPU)");

      // Simulate a 2D-only job resetting metadata before running without WebGL.
      resetLastOffscreenWebGLRendererInfo();
      expect(getLastOffscreenWebGLRendererInfo()).toBeNull();

      // Simulate lingering scene fog/background left on the pooled Scene.
      activeScene!.fog = new Fog("#ffffff", 1, 10);
      activeScene!.background = new Color("#112233");

      await renderCrystalAxesRasterCanvas({ ...options, size: 96 });
      // Pooled root was reused, fog/background were cleared, and renderer info refreshed.
      expect(factory.records).toHaveLength(1);
      expect(observedFogBeforeAdvance).toEqual([null, null]);
      expect(observedBackgroundBeforeAdvance).toEqual([null, null]);
      expect(getLastOffscreenWebGLRendererInfo()).toBe("ANGLE (Pooled Test GPU)");
    } finally {
      getContextSpy.mockRestore();
    }
  });

  test("throws loudly and disposes pooled renderer when WebGL drawingBuffer is truncated", async () => {
    const getContextSpy = stubCanvas2D();
    let mode: "scene-truncated" | "axes-truncated" | "exact" = "scene-truncated";
    const factory = createFakeR3fRootFactory({
      drawingBufferSize: (requestedWidth, requestedHeight) => {
        if (mode === "scene-truncated") {
          return { width: 6439, height: 5151 };
        }
        if (mode === "axes-truncated") {
          return { width: requestedWidth - 16, height: requestedHeight };
        }
        return { width: requestedWidth, height: requestedHeight };
      },
    });
    setOffscreenExportRendererRuntimeForTesting({
      createRoot: factory.createRoot,
      extend: factory.extend as typeof import("@react-three/fiber").extend,
    });

    try {
      // Structure / RenderDocument offscreen scene path (e.g. 2000x1600 @ 4x = 8000x6400).
      await expect(
        renderOffscreenSceneCanvas({
          backgroundColor: null,
          configureFrame: () => {},
          element: null,
          height: 1600,
          supersampling: 4,
          width: 2000,
        }),
      ).rejects.toThrow(/8000x6400.*6439x5151.*supersampling/i);
      expect(factory.records).toHaveLength(1);
      expect(factory.records[0]!.advanceCalls).toBe(0);
      expect(factory.records[0]!.unmountCalls).toBe(1);
      expect(factory.records[0]!.disposeCalls).toBe(1);
      expect(factory.records[0]!.renderListsDisposeCalls).toBe(1);

      // Crystal axes path.
      mode = "axes-truncated";
      await expect(
        renderCrystalAxesRasterCanvas({
          cameraPose: createCameraPoseSnapshot(new Quaternion()),
          cellVectors: CUBIC_CELL,
          showLabels: false,
          size: 64,
          supersampling: 1,
        }),
      ).rejects.toThrow(/drawing buffer was truncated/i);
      expect(factory.records).toHaveLength(2);
      expect(factory.records[1]!.advanceCalls).toBe(0);
      expect(factory.records[1]!.unmountCalls).toBe(1);
      expect(factory.records[1]!.disposeCalls).toBe(1);
      expect(factory.records[1]!.renderListsDisposeCalls).toBe(1);

      // Pool recovers cleanly once allocation matches requested size.
      mode = "exact";
      const recovered = await renderOffscreenSceneCanvas({
        backgroundColor: null,
        configureFrame: () => {},
        element: null,
        height: 400,
        supersampling: 2,
        width: 500,
      });
      expect(recovered.width).toBe(500);
      expect(recovered.height).toBe(400);
      expect(factory.records).toHaveLength(3);
      expect(factory.records[2]!.advanceCalls).toBe(1);
      expect(factory.records[2]!.unmountCalls).toBe(0);
    } finally {
      getContextSpy.mockRestore();
    }
  });
});
