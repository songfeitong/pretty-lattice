import { describe, expect, test } from "bun:test";

import {
  MAX_HEADER_CUTOFF_OVERRIDES_BYTES,
  PREVIEW_LIMIT_ERROR_CODES,
  type BondCutoffRange,
  uploadStructurePreview,
} from "../src/api/scene";

function mockSceneJsonResponse() {
  return new Response(
    JSON.stringify({
      cell: { vectors: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] },
      atoms: [],
      bonds: [],
      bondFamilies: [],
      polyhedra: [],
      summary: {
        formula: "NaCl",
        atomCount: 0,
        cell: { a: "1.00", b: "1.00", c: "1.00", alpha: "90.0", beta: "90.0", gamma: "90.0" },
        symmetry: {
          available: false,
          spaceGroup: null,
          spaceGroupNumber: null,
          pointGroup: null,
          pointGroupSchoenflies: null,
          crystalSystem: null,
          latticeSystem: null,
        },
      },
      connectivity: "ready",
      bondAlgorithm: "crystal-nn",
    }),
    {
      status: 200,
      headers: { "content-type": "application/json" },
    },
  );
}

describe("scene API", () => {
  test("preserves the native AbortError from fetch", async () => {
    const originalFetch = globalThis.fetch;
    const abortError = new DOMException("The operation was aborted.", "AbortError");
    globalThis.fetch = Object.assign(
      async (_input: RequestInfo | URL, _init?: RequestInit) => {
        throw abortError;
      },
      { preconnect: originalFetch.preconnect },
    );

    try {
      const request = uploadStructurePreview(new File(["structure"], "NaCl.cif"));
      await expect(request).rejects.toBe(abortError);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("sends small cutoff overrides in headers and switches large overrides to multipart FormData", async () => {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ input, init });
        return mockSceneJsonResponse();
      },
      { preconnect: originalFetch.preconnect },
    );

    try {
      const file = new File(["data_NaCl"], "NaCl.cif", { type: "chemical/x-cif" });
      await uploadStructurePreview(file, {
        bondAlgorithm: "crystal-nn",
        cutoffOverrides: { "Na|Cl": { min: 0, max: 3.1 } },
      });

      const smallCall = calls[0]!;
      expect(smallCall.init?.body).toBe(file);
      const smallHeaders = new Headers(smallCall.init?.headers);
      expect(smallHeaders.get("x-pretty-lattice-bond-cutoff-overrides")).toBe(
        '{"Na|Cl":{"min":0,"max":3.1}}',
      );

      const largeOverrides: Record<string, BondCutoffRange> = {};
      for (let i = 0; i < 200; i += 1) {
        largeOverrides[`El${i}|Ox${i}`] = { min: 0.1, max: 3.5 };
      }
      expect(JSON.stringify(largeOverrides).length).toBeGreaterThan(
        MAX_HEADER_CUTOFF_OVERRIDES_BYTES,
      );

      await uploadStructurePreview(file, {
        bondAlgorithm: "crystal-nn",
        cutoffOverrides: largeOverrides,
      });

      const largeCall = calls[1]!;
      expect(largeCall.init?.body).toBeInstanceOf(FormData);
      expect(largeCall.init?.headers).toBeUndefined();
      const formData = largeCall.init?.body as FormData;
      expect(formData.get("filename")).toBe("NaCl.cif");
      expect(formData.get("bondCutoffOverrides")).toBe(JSON.stringify(largeOverrides));
      expect(formData.get("file")).toBeInstanceOf(File);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("forwards includeConnectivity for true, false, and omitted values", async () => {
    const originalFetch = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, _init?: RequestInit) => {
        urls.push(String(input));
        return mockSceneJsonResponse();
      },
      { preconnect: originalFetch.preconnect },
    );

    try {
      const file = new File(["data_NaCl"], "NaCl.cif", { type: "chemical/x-cif" });
      await uploadStructurePreview(file, { includeConnectivity: true });
      await uploadStructurePreview(file, { includeConnectivity: false });
      await uploadStructurePreview(file, { includeConnectivity: undefined });

      expect(urls).toEqual([
        "/api/structure-preview?includeConnectivity=true",
        "/api/structure-preview?includeConnectivity=false",
        "/api/structure-preview",
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("syncs built-in and custom bond search error codes from scene_contract.json", () => {
    expect(PREVIEW_LIMIT_ERROR_CODES.bondSearchTooExpensive).toBe("bond-search-too-expensive");
    expect(PREVIEW_LIMIT_ERROR_CODES.bondCutoffSearchTooExpensive).toBe(
      "bond-cutoff-search-too-expensive",
    );
  });
});
