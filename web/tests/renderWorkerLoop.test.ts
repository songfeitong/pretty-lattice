import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { ReconcilerRoot, RootState } from "@react-three/fiber";
import { createElement, type ReactNode } from "react";
import { act } from "@testing-library/react";
import { createRoot as createDomRoot, type Root as DomRoot } from "react-dom/client";
import { OrthographicCamera, Scene } from "three";

import type { SceneSpec } from "../src/api/scene";
import type {
  CreateFigureExportOptions,
  FigureExportFile,
} from "../src/export/types";
import {
  RENDER_TOKEN_HEADER,
  SESSION_TOKEN_HEADER,
  type RenderJobErrorPayload,
  type RenderJobPayload,
  type RenderJobResultMeta,
} from "../src/render/executeRenderJob";
import { runRenderWorkerLoop } from "../src/render/workerLoop";
import {
  disposeOffscreenExportRenderer,
  getLastOffscreenWebGLRendererInfo,
  renderCrystalAxesRasterCanvas,
  resetLastOffscreenWebGLRendererInfo,
  setOffscreenExportRendererRuntimeForTesting,
} from "../src/scene/exportRenderer";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_C = "c".repeat(64);
const SHA_D = "d".repeat(64);

function createMinimalScene(element = "Na"): SceneSpec {
  return {
    atoms: [
      {
        element,
        fractionalPosition: [0, 0, 0],
        id: `${element}-0`,
        imageOffset: [0, 0, 0],
        imageReasons: [],
        isPeriodicImage: false,
        position: [0, 0, 0],
        siteId: `${element}-0`,
        siteIndex: 0,
        visibilityDependencies: [],
        visibilityDependencyGroups: [],
      },
    ],
    bondAlgorithm: "crystal-nn",
    bondFamilies: [],
    bonds: [],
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
      atomCount: 1,
      cell: {
        a: "4.00",
        alpha: "90.00",
        b: "4.00",
        beta: "90.00",
        c: "4.00",
        gamma: "90.00",
      },
      formula: element,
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

function createFakeR3fRootWithGpuInfo(gpuRendererString: string) {
  let createCount = 0;
  let unmountCount = 0;

  const createRoot = (
    canvas: HTMLCanvasElement,
  ): ReconcilerRoot<HTMLCanvasElement> => {
    createCount += 1;
    const mountContainer = document.createElement("div");
    let domRoot: DomRoot | null = null;
    const camera = new OrthographicCamera(-50, 50, 50, -50, 0.1, 20);
    const scene = new Scene();
    const gl = {
      dispose: () => {},
      domElement: canvas,
      forceContextLoss: () => {},
      getContext: () => ({
        RENDERER: 0x1f01,
        getExtension: (name: string) =>
          name === "WEBGL_debug_renderer_info"
            ? { UNMASKED_RENDERER_WEBGL: 0x9246 }
            : null,
        getParameter: (param: number) =>
          param === 0x9246 ? gpuRendererString : "WebGL",
        isContextLost: () => false,
      }),
      renderLists: { dispose: () => {} },
      setClearColor: () => {},
      setPixelRatio: () => {},
      setScissorTest: () => {},
      setSize: () => {},
    };
    const rootState = {
      advance: () => {},
      camera,
      gl,
      scene,
    } as unknown as RootState;
    const store = { getState: () => rootState };
    let onCreatedCallback: ((state: RootState) => void) | undefined;

    return {
      ready: Object.assign(Promise.resolve(), {
        status: "fulfilled" as const,
        value: undefined,
      }),
      configure: (config) => {
        onCreatedCallback = config?.onCreated;
        const root = {} as ReconcilerRoot<HTMLCanvasElement>;
        return Object.assign(Promise.resolve(root), {
          status: "fulfilled" as const,
          value: root,
        }) as ReturnType<ReconcilerRoot<HTMLCanvasElement>["configure"]>;
      },
      render: (element: ReactNode) => {
        onCreatedCallback?.(rootState);
        if (!domRoot) {
          domRoot = createDomRoot(mountContainer);
        }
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
              createElement(BoundaryType, { onError }, renderReadyNode),
            );
          });
        }
        return store as unknown as ReturnType<
          ReconcilerRoot<HTMLCanvasElement>["render"]
        >;
      },
      unmount: () => {
        unmountCount += 1;
        act(() => {
          domRoot?.unmount();
        });
        domRoot = null;
      },
    };
  };

  return {
    createRoot,
    extend: () => {},
    getCreateCount: () => createCount,
    getUnmountCount: () => unmountCount,
  };
}

afterEach(async () => {
  await disposeOffscreenExportRenderer();
  setOffscreenExportRendererRuntimeForTesting(null);
  resetLastOffscreenWebGLRendererInfo();
});

describe("persistent /render worker loop", () => {
  test("handles 204 heartbeats, runs consecutive A -> B -> A jobs without mid-loop disposal, sends both headers, and disposes once on { shutdown: true }", async () => {
    const sessionToken = "sess-persistent-1";
    const jobA: RenderJobPayload = {
      fileName: "Na.cif",
      includeResolvedSpec: false,
      outputKind: "single",
      scene: createMinimalScene("Na"),
      sourceSha256: SHA_A,
      spec: { export: { format: "png", heightPx: 400, widthPx: 600 } },
    };
    const jobB: RenderJobPayload = {
      fileName: "Fe.cif",
      includeResolvedSpec: true,
      outputKind: "single",
      scene: createMinimalScene("Fe"),
      sourceSha256: SHA_B,
      spec: { export: { format: "jpg", heightPx: 500, widthPx: 500 } },
    };

    const nextResponses: Array<() => Response> = [
      () => new Response(null, { status: 204 }),
      () =>
        new Response(JSON.stringify({ job: jobA, jobToken: "job/a+1" }), {
          headers: { "content-type": "application/json" },
          status: 200,
        }),
      () => new Response(null, { status: 204 }),
      () =>
        new Response(JSON.stringify({ job: jobB, jobToken: "job-b-2" }), {
          headers: { "content-type": "application/json" },
          status: 200,
        }),
      () =>
        new Response(JSON.stringify({ job: jobA, jobToken: "job-a-3" }), {
          headers: { "content-type": "application/json" },
          status: 200,
        }),
      () =>
        new Response(JSON.stringify({ shutdown: true }), {
          headers: { "content-type": "application/json" },
          status: 200,
        }),
    ];

    const pollRecords: Array<{ cache: RequestCache | undefined; session: string | null }> = [];
    const uploadedResults: Array<{
      fileText: string;
      meta: RenderJobResultMeta;
      renderToken: string | null;
      sessionToken: string | null;
      url: string;
    }> = [];
    const disposeCountAtEachRender: number[] = [];

    const disposeRenderer = mock(async () => {});

    const fetchMock = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url === "/api/render-worker/next-job") {
        pollRecords.push({
          cache: init?.cache,
          session: headers.get(SESSION_TOKEN_HEADER),
        });
        const factory = nextResponses.shift();
        if (!factory) {
          throw new Error("Unexpected extra next-job poll");
        }
        return factory();
      }
      if (url.startsWith("/api/render-worker/jobs/") && url.endsWith("/result")) {
        const formData = init?.body as FormData;
        const fileBlob = formData.get("file") as Blob;
        const meta = JSON.parse(String(formData.get("meta"))) as RenderJobResultMeta;
        uploadedResults.push({
          fileText: await fileBlob.text(),
          meta,
          renderToken: headers.get(RENDER_TOKEN_HEADER),
          sessionToken: headers.get(SESSION_TOKEN_HEADER),
          url,
        });
        return new Response(JSON.stringify({ ok: true }), {
          headers: { "content-type": "application/json" },
          status: 200,
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const createExportFiles = async (
      options: CreateFigureExportOptions,
    ): Promise<FigureExportFile[]> => {
      disposeCountAtEachRender.push(disposeRenderer.mock.calls.length);
      const fileName = options.fileName ?? "structure.cif";
      return [
        {
          blob: new Blob([`rendered:${fileName}`]),
          fileName: fileName.replace(/\.cif$/, `.${options.settings.format}`),
          format: options.settings.format,
          height: options.settings.height,
          width: options.settings.width,
        },
      ];
    };

    const summary = await runRenderWorkerLoop(sessionToken, {
      createExportFiles,
      disposeRenderer,
      eventTarget: null,
      fetchFn: fetchMock,
      getWebGLRenderer: () => "ANGLE (Pooled GPU)",
    });

    expect(summary).toEqual({
      completedJobs: 3,
      exitReason: "shutdown",
      failedJobs: 0,
    });
    expect(pollRecords).toHaveLength(6);
    expect(pollRecords.every((r) => r.cache === "no-store")).toBe(true);
    expect(pollRecords.every((r) => r.session === sessionToken)).toBe(true);

    // Renderer must NOT be disposed between jobs, and MUST be disposed once on loop exit.
    expect(disposeCountAtEachRender).toEqual([0, 0, 0]);
    expect(disposeRenderer).toHaveBeenCalledTimes(1);

    expect(uploadedResults).toHaveLength(3);
    expect(uploadedResults[0]).toMatchObject({
      fileText: "rendered:Na.cif",
      renderToken: "job/a+1",
      sessionToken,
      url: "/api/render-worker/jobs/job%2Fa%2B1/result",
    });
    expect(uploadedResults[1]).toMatchObject({
      fileText: "rendered:Fe.cif",
      renderToken: "job-b-2",
      sessionToken,
      url: "/api/render-worker/jobs/job-b-2/result",
    });
    expect(uploadedResults[1]!.meta.mimeType).toBe("image/jpeg");
    expect(uploadedResults[1]!.meta.resolvedSpec?.source).toEqual({ sha256: SHA_B });
    expect(uploadedResults[2]).toMatchObject({
      fileText: "rendered:Na.cif",
      renderToken: "job-a-3",
      sessionToken,
      url: "/api/render-worker/jobs/job-a-3/result",
    });
  });

  test("isolates real offscreen WebGL renderer metadata across structure -> legend-only -> structure jobs while reusing pooled root", async () => {
    const stubCanvas2d = {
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
    const getContextSpy = spyOn(
      HTMLCanvasElement.prototype,
      "getContext",
    ).mockReturnValue(stubCanvas2d);

    const fakeR3f = createFakeR3fRootWithGpuInfo("ANGLE (Apple M3 Metal)");
    setOffscreenExportRendererRuntimeForTesting({
      createRoot: fakeR3f.createRoot,
      extend: fakeR3f.extend as unknown as typeof import("@react-three/fiber").extend,
    });

    try {
      const structureJob: RenderJobPayload = {
        fileName: "Na.cif",
        scene: createMinimalScene("Na"),
        sourceSha256: SHA_A,
        spec: {
          axes: { visible: true },
          export: {
            composition: "separate",
          },
          legend: { visible: false },
          structure: { visible: false },
        },
      };
      const legendOnlyJob: RenderJobPayload = {
        fileName: "Na.cif",
        scene: createMinimalScene("Na"),
        sourceSha256: SHA_B,
        spec: {
          axes: { visible: false },
          export: {
            composition: "separate",
          },
          legend: { visible: true },
          structure: { visible: false },
        },
      };

      const queue = [
        { job: structureJob, jobToken: "job-1-webgl" },
        { job: legendOnlyJob, jobToken: "job-2-legend" },
        { job: structureJob, jobToken: "job-3-webgl" },
        { shutdown: true },
      ];
      const uploadedMetas: RenderJobResultMeta[] = [];

      const fetchMock = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/render-worker/next-job") {
          return new Response(JSON.stringify(queue.shift()), {
            headers: { "content-type": "application/json" },
            status: 200,
          });
        }
        if (url.endsWith("/result")) {
          const formData = init?.body as FormData;
          uploadedMetas.push(
            JSON.parse(String(formData.get("meta"))) as RenderJobResultMeta,
          );
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected URL: ${url}`);
      }) as unknown as typeof fetch;

      const summary = await runRenderWorkerLoop("sess-meta", {
        createExportFiles: async (options) => {
          if (options.settings.components.crystalAxes) {
            await renderCrystalAxesRasterCanvas({
              cameraPose: options.cameraPose,
              cellVectors: options.scene.cell.vectors,
              showLabels: false,
              size: 64,
              supersampling: 1,
            });
            return [
              {
                blob: new Blob(["webgl"]),
                fileName: "Na-crystal-axes.png",
                format: "png",
                height: 64,
                width: 64,
              },
            ];
          }
          // Legend-only export does NOT touch WebGL.
          return [
            {
              blob: new Blob(["legend-2d"]),
              fileName: "Na-legend.png",
              format: "png",
              height: 120,
              width: 300,
            },
          ];
        },
        eventTarget: null,
        fetchFn: fetchMock,
      });

      expect(summary).toEqual({
        completedJobs: 3,
        exitReason: "shutdown",
        failedJobs: 0,
      });
      // Pooled root created once, reused across job 1 and job 3, unmounted once on shutdown.
      expect(fakeR3f.getCreateCount()).toBe(1);
      expect(fakeR3f.getUnmountCount()).toBe(1);
      // Metadata isolated per job: WebGL -> null (legend-only) -> WebGL again!
      expect(uploadedMetas.map((m) => m.webglRenderer)).toEqual([
        "ANGLE (Apple M3 Metal)",
        null,
        "ANGLE (Apple M3 Metal)",
      ]);
      // Disposed on shutdown clears module state as well.
      expect(getLastOffscreenWebGLRendererInfo()).toBeNull();
    } finally {
      getContextSpy.mockRestore();
    }
  });

  test("reports per-job resolve, strict mismatch, and render errors with both headers and keeps polling", async () => {
    const sessionToken = "sess-recovery";
    const invalidPresetJob: RenderJobPayload = {
      fileName: "Na.cif",
      scene: createMinimalScene("Na"),
      sourceSha256: SHA_A,
      spec: { scene: { material: "unknown-preset" as unknown as "glossy" } },
    };
    const strictMismatchJob: RenderJobPayload = {
      fileName: "Na.cif",
      scene: createMinimalScene("Na"),
      sourceSha256: SHA_B,
      spec: {
        atoms: { sites: { "Na-0": { visible: false } } },
        source: { sha256: SHA_C },
        version: 1,
      },
      strict: true,
    };
    const renderCrashJob: RenderJobPayload = {
      fileName: "Na.cif",
      scene: createMinimalScene("Na"),
      sourceSha256: SHA_C,
      spec: null,
    };
    const validRecoveryJob: RenderJobPayload = {
      fileName: "Na.cif",
      scene: createMinimalScene("Na"),
      sourceSha256: SHA_D,
      spec: null,
    };

    const queue = [
      { job: invalidPresetJob, jobToken: "err-resolve" },
      { job: strictMismatchJob, jobToken: "err-strict" },
      { job: renderCrashJob, jobToken: "err-render" },
      { job: validRecoveryJob, jobToken: "ok-after-errors" },
      { shutdown: true },
    ];

    const reportedErrors: Array<{
      payload: RenderJobErrorPayload;
      renderToken: string | null;
      sessionToken: string | null;
      url: string;
    }> = [];
    const uploadedSuccessTokens: string[] = [];
    const disposeRenderer = mock(async () => {});

    const fetchMock = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url === "/api/render-worker/next-job") {
        return new Response(JSON.stringify(queue.shift()), {
          headers: { "content-type": "application/json" },
          status: 200,
        });
      }
      if (url.endsWith("/error")) {
        reportedErrors.push({
          payload: JSON.parse(String(init?.body)) as RenderJobErrorPayload,
          renderToken: headers.get(RENDER_TOKEN_HEADER),
          sessionToken: headers.get(SESSION_TOKEN_HEADER),
          url,
        });
        return new Response(null, { status: 204 });
      }
      if (url.endsWith("/result")) {
        uploadedSuccessTokens.push(headers.get(RENDER_TOKEN_HEADER) ?? "");
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    let renderAttempt = 0;
    const summary = await runRenderWorkerLoop(sessionToken, {
      createExportFiles: async () => {
        renderAttempt += 1;
        if (renderAttempt === 1) {
          throw new Error("Offscreen WebGL context was lost during export.");
        }
        return [
          {
            blob: new Blob(["ok"]),
            fileName: "Na.png",
            format: "png",
            height: 200,
            width: 200,
          },
        ];
      },
      disposeRenderer,
      eventTarget: null,
      fetchFn: fetchMock,
      getWebGLRenderer: () => "ANGLE (Recovered)",
    });

    expect(summary).toEqual({
      completedJobs: 1,
      exitReason: "shutdown",
      failedJobs: 3,
    });
    expect(reportedErrors).toHaveLength(3);
    expect(reportedErrors[0]).toMatchObject({
      payload: { code: "unknown-material-preset", stage: "resolve" },
      renderToken: "err-resolve",
      sessionToken,
      url: "/api/render-worker/jobs/err-resolve/error",
    });
    expect(reportedErrors[1]).toMatchObject({
      payload: { code: "source-fingerprint-mismatch", stage: "resolve" },
      renderToken: "err-strict",
      sessionToken,
      url: "/api/render-worker/jobs/err-strict/error",
    });
    expect(reportedErrors[2]).toMatchObject({
      payload: {
        message: "Offscreen WebGL context was lost during export.",
        stage: "render",
      },
      renderToken: "err-render",
      sessionToken,
      url: "/api/render-worker/jobs/err-render/error",
    });
    expect(uploadedSuccessTokens).toEqual(["ok-after-errors"]);
    expect(disposeRenderer).toHaveBeenCalledTimes(1);
  });

  test("exits cleanly and disposes renderer on 410 Gone, 401/403/404, and network disconnect", async () => {
    for (const [status, expectedReason] of [
      [410, "gone"],
      [401, "http-error"],
      [403, "http-error"],
      [404, "http-error"],
    ] as const) {
      const disposeRenderer = mock(async () => {});
      const fetchMock = mock(async () => new Response(null, { status })) as unknown as typeof fetch;

      const summary = await runRenderWorkerLoop("sess-exit", {
        disposeRenderer,
        eventTarget: null,
        fetchFn: fetchMock,
      });

      expect(summary).toEqual({
        completedJobs: 0,
        exitReason: expectedReason,
        failedJobs: 0,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(disposeRenderer).toHaveBeenCalledTimes(1);
    }

    // Network disconnect (e.g. server stopped -> TypeError)
    const disposeOnDisconnect = mock(async () => {});
    const disconnectFetch = mock(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;

    const disconnectSummary = await runRenderWorkerLoop("sess-disconnect", {
      disposeRenderer: disposeOnDisconnect,
      eventTarget: null,
      fetchFn: disconnectFetch,
    });

    expect(disconnectSummary).toEqual({
      completedJobs: 0,
      exitReason: "network-error",
      failedJobs: 0,
    });
    expect(disconnectFetch).toHaveBeenCalledTimes(1);
    expect(disposeOnDisconnect).toHaveBeenCalledTimes(1);
  });

  test("registers and cleans up pagehide/beforeunload listeners and disposes on unload", async () => {
    const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
    const fakeWindow = {
      addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => {
        if (!listeners.has(type)) {
          listeners.set(type, new Set());
        }
        listeners.get(type)!.add(listener);
      },
      removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) => {
        listeners.get(type)?.delete(listener);
      },
    };

    const disposeRenderer = mock(async () => {});
    const fetchMock = mock(
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    ) as unknown as typeof fetch;

    const loopPromise = runRenderWorkerLoop("sess-unload", {
      disposeRenderer,
      eventTarget: fakeWindow as unknown as Window,
      fetchFn: fetchMock,
    });

    expect(listeners.get("pagehide")?.size).toBe(1);
    expect(listeners.get("beforeunload")?.size).toBe(1);

    // Fire pagehide while next-job poll is in flight.
    for (const listener of listeners.get("pagehide") ?? []) {
      if (typeof listener === "function") {
        listener(new Event("pagehide"));
      }
    }

    const summary = await loopPromise;
    expect(summary).toEqual({
      completedJobs: 0,
      exitReason: "unloaded",
      failedJobs: 0,
    });
    expect(disposeRenderer).toHaveBeenCalledTimes(1);
    expect(listeners.get("pagehide")?.size).toBe(0);
    expect(listeners.get("beforeunload")?.size).toBe(0);
  });
});
