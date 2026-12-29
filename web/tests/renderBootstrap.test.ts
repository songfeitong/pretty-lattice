import { describe, expect, mock, test } from "bun:test";

import type { SceneSpec } from "../src/api/scene";
import type {
  CreateFigureExportOptions,
  FigureExportFile,
} from "../src/export/types";
import {
  executeRenderJob,
  parseRenderHash,
  RENDER_TOKEN_HEADER,
  runRenderJob,
  SESSION_TOKEN_HEADER,
  type RenderJobErrorPayload,
  type RenderJobPayload,
  type RenderJobResultMeta,
} from "../src/render/bootstrap";

const SHA_ABC = "a".repeat(64);

function createMinimalScene(overrides: Partial<SceneSpec> = {}): SceneSpec {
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
      formula: "Na",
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

describe("render bootstrap (/render)", () => {
  test("fetches job, resolves spec, exports with strictFonts, posts multipart result, and disposes renderer", async () => {
    const job: RenderJobPayload = {
      fileName: "NaCl.cif",
      includeResolvedSpec: true,
      outputKind: "single",
      scene: createMinimalScene(),
      sourceSha256: SHA_ABC,
      spec: {
        atoms: {
          elements: {
            Fe: { visible: false },
          },
        },
        camera: { view: [0, 0, 1] },
        export: {
          format: "png",
          heightPx: 800,
          sizing: "fixed",
          supersampling: 1,
          widthPx: 1000,
        },
        scene: {
          material: "glossy",
        },
      },
      strict: false,
    };

    const captured: {
      exportOptions: CreateFigureExportOptions | null;
      fetchedToken: string | null;
      uploadedFormData: FormData | null;
      uploadedToken: string | null;
    } = {
      exportOptions: null,
      fetchedToken: null,
      uploadedFormData: null,
      uploadedToken: null,
    };

    const disposeRenderer = mock(async () => {});
    const fetchMock = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url === "/api/render-job") {
        captured.fetchedToken = headers.get(RENDER_TOKEN_HEADER);
        return new Response(JSON.stringify(job), {
          headers: { "content-type": "application/json" },
          status: 200,
        });
      }
      if (url === "/api/render-job/result") {
        captured.uploadedToken = headers.get(RENDER_TOKEN_HEADER);
        captured.uploadedFormData = init?.body as FormData;
        return new Response(JSON.stringify({ ok: true }), {
          headers: { "content-type": "application/json" },
          status: 200,
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const meta = await runRenderJob({
      createExportFiles: async (options) => {
        captured.exportOptions = options;
        const file: FigureExportFile = {
          blob: new Blob(["png-bytes"], { type: "image/png" }),
          fileName: "NaCl.png",
          format: "png",
          height: 800,
          width: 1000,
        };
        return [file];
      },
      disposeRenderer,
      fetchFn: fetchMock,
      getWebGLRenderer: () => "ANGLE (Test GPU)",
      hash: "#secret-render-token",
    });

    expect(captured.fetchedToken).toBe("secret-render-token");
    expect(captured.uploadedToken).toBe("secret-render-token");
    expect(disposeRenderer).toHaveBeenCalledTimes(1);
    expect(captured.exportOptions).not.toBeNull();
    expect(captured.exportOptions!.strictFonts).toBe(true);
    expect(captured.exportOptions!.style.materialPreset).toBe("glossy");

    expect(captured.uploadedFormData).not.toBeNull();
    const uploadedFile = captured.uploadedFormData!.get("file") as Blob;
    expect(await uploadedFile.text()).toBe("png-bytes");

    const parsedMeta = JSON.parse(
      String(captured.uploadedFormData!.get("meta")),
    ) as RenderJobResultMeta;
    expect(parsedMeta).toEqual(meta!);
    expect(parsedMeta.fileName).toBe("NaCl.png");
    expect(parsedMeta.mimeType).toBe("image/png");
    expect(parsedMeta.width).toBe(1000);
    expect(parsedMeta.height).toBe(800);
    expect(parsedMeta.webglRenderer).toBe("ANGLE (Test GPU)");
    expect(parsedMeta.warnings.map((w) => w.code)).toEqual(["unknown-element"]);
    expect(parsedMeta.resolvedSpec?.version).toBe(1);
    expect(parsedMeta.resolvedSpec?.source).toEqual({ sha256: SHA_ABC });
    expect(parsedMeta.resolvedSpec?.scene?.material).toBe("glossy");
    expect(parsedMeta.resolvedSpec?.camera).toEqual({ view: [0, 0, 1] });
    expect(parsedMeta.resolvedSpec?.export?.sizing).toBe("fixed");
  });

  test("packs multiple export files or zip outputKind into a ZIP upload", async () => {
    const job: RenderJobPayload = {
      fileName: "NaCl.cif",
      outputKind: "zip",
      scene: createMinimalScene(),
      sourceSha256: SHA_ABC,
      spec: {
        axes: { visible: true },
        export: {
          composition: "separate",
        },
        legend: { visible: false },
        structure: { visible: true },
      },
    };

    const uploaded: {
      blob: Blob | null;
      meta: RenderJobResultMeta | null;
    } = {
      blob: null,
      meta: null,
    };

    const fetchMock = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/render-job") {
        return new Response(JSON.stringify(job), {
          headers: { "content-type": "application/json" },
          status: 200,
        });
      }
      if (url === "/api/render-job/result") {
        const formData = init?.body as FormData;
        uploaded.blob = formData.get("file") as Blob;
        uploaded.meta = JSON.parse(
          String(formData.get("meta")),
        ) as RenderJobResultMeta;
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    await runRenderJob({
      createExportFiles: async () => [
        {
          blob: new Blob(["structure"]),
          fileName: "NaCl.png",
          format: "png",
          height: 600,
          width: 600,
        },
        {
          blob: new Blob(["axes"]),
          fileName: "NaCl-crystal-axes.png",
          format: "png",
          height: 200,
          width: 200,
        },
      ],
      disposeRenderer: async () => {},
      fetchFn: fetchMock,
      getWebGLRenderer: () => null,
      hash: "#zip-token",
    });

    expect(uploaded.meta?.fileName).toBe("NaCl.zip");
    expect(uploaded.meta?.mimeType).toBe("application/zip");
    expect(uploaded.meta?.width).toBeNull();
    expect(uploaded.meta?.height).toBeNull();
    expect(uploaded.blob?.type).toBe("application/zip");
  });

  test("reports resolve and render errors to /api/render-job/error and still disposes renderer", async () => {
    const reportedErrors: RenderJobErrorPayload[] = [];
    const disposeRenderer = mock(async () => {});

    const fetchResolveError = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/render-job") {
          const invalidJob: RenderJobPayload = {
            fileName: "NaCl.cif",
            scene: createMinimalScene(),
            sourceSha256: SHA_ABC,
            spec: {
              scene: {
                material: "invalid-preset" as unknown as "glossy",
              },
            },
          };
          return new Response(JSON.stringify(invalidJob), {
            headers: { "content-type": "application/json" },
            status: 200,
          });
        }
        if (url === "/api/render-job/error") {
          reportedErrors.push(
            JSON.parse(String(init?.body)) as RenderJobErrorPayload,
          );
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    ) as unknown as typeof fetch;

    const resolveResult = await runRenderJob({
      disposeRenderer,
      fetchFn: fetchResolveError,
      hash: "#err-token",
    });

    expect(resolveResult).toBeNull();
    expect(disposeRenderer).toHaveBeenCalledTimes(1);
    expect(reportedErrors).toHaveLength(1);
    expect(reportedErrors[0]!.stage).toBe("resolve");
    expect(reportedErrors[0]!.code).toBe("unknown-material-preset");

    // Render stage error
    const fetchRenderError = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/render-job") {
          const validJob: RenderJobPayload = {
            fileName: "NaCl.cif",
            scene: createMinimalScene(),
            sourceSha256: SHA_ABC,
            spec: null,
          };
          return new Response(JSON.stringify(validJob), {
            headers: { "content-type": "application/json" },
            status: 200,
          });
        }
        if (url === "/api/render-job/error") {
          reportedErrors.push(
            JSON.parse(String(init?.body)) as RenderJobErrorPayload,
          );
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    ) as unknown as typeof fetch;

    await runRenderJob({
      createExportFiles: async () => {
        throw new Error("WebGL context lost");
      },
      disposeRenderer,
      fetchFn: fetchRenderError,
      hash: "#err-token-2",
    });

    expect(disposeRenderer).toHaveBeenCalledTimes(2);
    expect(reportedErrors).toHaveLength(2);
    expect(reportedErrors[1]!.stage).toBe("render");
    expect(reportedErrors[1]!.message).toContain("WebGL context lost");
    expect(reportedErrors[1]!.code).toBeUndefined();

    await runRenderJob({
      createExportFiles: async () => {
        throw new Error("Error creating WebGL context.");
      },
      disposeRenderer,
      fetchFn: fetchRenderError,
      hash: "#err-token-3",
    });
    expect(reportedErrors[2]!.code).toBe("webgl2-context-creation-failed");
  });

  test("parseRenderHash distinguishes one-shot tokens from #session=<token> worker mode", () => {
    expect(parseRenderHash("")).toBeNull();
    expect(parseRenderHash("#")).toBeNull();
    expect(parseRenderHash("#session=")).toBeNull();
    expect(parseRenderHash("#job-token-123")).toEqual({
      mode: "one-shot",
      token: "job-token-123",
    });
    expect(parseRenderHash("#session=sess-token-456")).toEqual({
      mode: "worker",
      sessionToken: "sess-token-456",
    });
    expect(parseRenderHash("#session=sess%2Ftoken%2B1")).toEqual({
      mode: "worker",
      sessionToken: "sess/token+1",
    });
  });

  test("runRenderJob dispatches #session=<token> to persistent worker loop without calling one-shot endpoints", async () => {
    const requestedUrls: string[] = [];
    const sessionHeaders: Array<string | null> = [];
    const disposeRenderer = mock(async () => {});

    const fetchMock = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requestedUrls.push(url);
      sessionHeaders.push(new Headers(init?.headers).get(SESSION_TOKEN_HEADER));
      if (url === "/api/render-worker/next-job") {
        return new Response(JSON.stringify({ shutdown: true }), {
          headers: { "content-type": "application/json" },
          status: 200,
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const result = await runRenderJob({
      disposeRenderer,
      eventTarget: null,
      fetchFn: fetchMock,
      hash: "#session=worker-session-xyz",
    });

    expect(result).toBeNull();
    expect(requestedUrls).toEqual(["/api/render-worker/next-job"]);
    expect(sessionHeaders).toEqual(["worker-session-xyz"]);
    expect(disposeRenderer).toHaveBeenCalledTimes(1);
  });

  test("executeRenderJob resets WebGL renderer metadata at the start of every job", async () => {
    let activeWebGLRenderer: string | null = "ANGLE (Previous GPU)";
    const resetWebGLRenderer = mock(() => {
      activeWebGLRenderer = null;
    });

    const { meta } = await executeRenderJob(
      {
        fileName: "NaCl.cif",
        scene: createMinimalScene(),
        sourceSha256: SHA_ABC,
        spec: {
          axes: { visible: false },
          export: {
            composition: "separate",
          },
          legend: { visible: true },
          structure: { visible: false },
        },
      },
      {
        createExportFiles: async () => [
          {
            blob: new Blob(["legend-2d"]),
            fileName: "NaCl-legend.png",
            format: "png",
            height: 200,
            width: 400,
          },
        ],
        getWebGLRenderer: () => activeWebGLRenderer,
        resetWebGLRenderer,
      },
    );

    expect(resetWebGLRenderer).toHaveBeenCalledTimes(1);
    expect(meta.webglRenderer).toBeNull();
  });

  test("Bug #4: fitted --write-spec writes realized dimensions with sizing: fixed for pixel-idempotent replay, and omits bonding.algorithm on deferred scenes", async () => {
    const rectangularScene = createMinimalScene({
      cell: {
        vectors: [
          [10, 0, 0],
          [0, 4.4, 0],
          [0, 0, 2],
        ],
      },
      connectivity: "deferred",
    });

    const firstPass = await executeRenderJob(
      {
        fileName: "Slab.cif",
        includeResolvedSpec: true,
        scene: rectangularScene,
        sourceSha256: SHA_ABC,
        spec: {
          camera: { view: [0, 0, 1] },
          export: {
            heightPx: 2000,
            sizing: "fit",
            widthPx: 2001,
          },
        },
      },
      {
        createExportFiles: async (options) => [
          {
            blob: new Blob(["png"]),
            fileName: "Slab.png",
            format: "png",
            height: options.settings.height,
            width: options.settings.width,
          },
        ],
      },
    );

    expect(firstPass.meta.width).toBe(2001);
    expect(firstPass.meta.height).toBeLessThan(2000);
    expect(firstPass.meta.resolvedSpec?.export?.widthPx).toBe(
      firstPass.meta.width ?? undefined,
    );
    expect(firstPass.meta.resolvedSpec?.export?.heightPx).toBe(
      firstPass.meta.height ?? undefined,
    );
    expect(firstPass.meta.resolvedSpec?.export?.sizing).toBe("fixed");
    expect(firstPass.meta.resolvedSpec?.camera).toEqual({ view: [0, 0, 1] });
    // Deferred connectivity without explicit request must omit bonding.algorithm
    expect(firstPass.meta.resolvedSpec?.bonding).toBeUndefined();

    // Replay the written spec -> zero dimension drift!
    const secondPass = await executeRenderJob(
      {
        fileName: "Slab.cif",
        includeResolvedSpec: true,
        scene: rectangularScene,
        sourceSha256: SHA_ABC,
        spec: firstPass.meta.resolvedSpec!,
      },
      {
        createExportFiles: async (options) => [
          {
            blob: new Blob(["png"]),
            fileName: "Slab.png",
            format: "png",
            height: options.settings.height,
            width: options.settings.width,
          },
        ],
      },
    );

    expect(secondPass.meta.width).toBe(firstPass.meta.width);
    expect(secondPass.meta.height).toBe(firstPass.meta.height);
    expect(secondPass.meta.resolvedSpec).toEqual(firstPass.meta.resolvedSpec);
  });
});
