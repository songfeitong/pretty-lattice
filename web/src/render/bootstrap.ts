import "@fontsource/geist/latin-400.css";
import "@fontsource/geist/latin-500-italic.css";

import type { SceneSpec } from "../api/scene";
import { createFigureExportFiles } from "../export/figureExport";
import { exportFileStem } from "../export/fileNames";
import { prepareFigureExport } from "../export/prepareFigureExport";
import type { CreateFigureExportOptions, FigureExportFile } from "../export/types";
import { createFigureExportZipBlob } from "../export/zipExport";
import type { ExportFormat, FigureDocumentState } from "../model";
import {
  FigureSpecResolutionError,
  resolveFigureSpec,
  serializeFigureDocumentToSpec,
  type FigureSpecInput,
  type FigureSpecV1,
  type FigureSpecWarning,
} from "../model/figureSpecResolver";
import { createCameraPoseSnapshot } from "../scene/cameraPose";
import { computeCrystalCameraPose } from "../scene/crystalCamera";
import {
  disposeOffscreenExportRenderer,
  getLastOffscreenWebGLRendererInfo,
} from "../scene/exportRenderer";

export const RENDER_TOKEN_HEADER = "x-pretty-lattice-render-token";

export interface RenderJobPayload {
  fileName: string;
  sourceSha256: string;
  scene: SceneSpec;
  spec: FigureSpecInput | null;
  strict?: boolean;
  outputKind?: "single" | "zip";
  fitToAspect?: boolean;
  includeResolvedSpec?: boolean;
}

export interface RenderJobResultMeta {
  fileName: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  warnings: FigureSpecWarning[];
  webglRenderer: string | null;
  resolvedSpec?: FigureSpecV1;
}

export interface RenderJobErrorPayload {
  stage: RenderJobStage;
  message: string;
  code?: string;
}

export type RenderJobStage =
  | "init"
  | "fetch"
  | "resolve"
  | "prepare"
  | "render"
  | "upload";

export interface RunRenderJobDependencies {
  createExportFiles?: (
    options: CreateFigureExportOptions,
  ) => Promise<FigureExportFile[]>;
  disposeRenderer?: () => Promise<void>;
  fetchFn?: typeof fetch;
  getWebGLRenderer?: () => string | null;
  hash?: string;
}

export function readRenderTokenFromHash(
  hash: string = typeof window !== "undefined" ? window.location.hash : "",
): string | null {
  const raw = hash.replace(/^#/, "").trim();
  if (!raw) {
    return null;
  }
  try {
    const decoded = decodeURIComponent(raw).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    return raw;
  }
}

export async function runRenderJob(
  deps: RunRenderJobDependencies = {},
): Promise<RenderJobResultMeta | null> {
  const fetchFn = deps.fetchFn ?? fetch;
  const createExportFiles = deps.createExportFiles ?? createFigureExportFiles;
  const disposeRenderer = deps.disposeRenderer ?? disposeOffscreenExportRenderer;
  const getWebGLRenderer =
    deps.getWebGLRenderer ?? getLastOffscreenWebGLRendererInfo;

  let stage: RenderJobStage = "init";
  const token = readRenderTokenFromHash(deps.hash);

  try {
    if (!token) {
      throw new RenderJobStageError(
        "Missing render job token in URL hash.",
        "missing-render-token",
      );
    }

    stage = "fetch";
    const jobResponse = await fetchFn("/api/render-job", {
      headers: {
        [RENDER_TOKEN_HEADER]: token,
      },
      method: "GET",
    });
    if (!jobResponse.ok) {
      const detail = await readErrorDetail(jobResponse);
      throw new RenderJobStageError(
        detail ?? `Failed to fetch render job (HTTP ${jobResponse.status}).`,
        "render-job-fetch-failed",
      );
    }
    const job = (await jobResponse.json()) as RenderJobPayload;

    stage = "resolve";
    const resolved = resolveFigureSpec(job.scene, job.spec, {
      sourceSha256: job.sourceSha256,
      strict: job.strict,
    });

    stage = "prepare";
    const pose = computeCrystalCameraPose(
      job.scene.cell.vectors,
      resolved.figure.camera,
      1,
    );
    const cameraPose = createCameraPoseSnapshot(pose.quaternion);
    const prepared = prepareFigureExport({
      cameraPose,
      fileName: job.fileName,
      figure: resolved.figure,
      fitToAspect: job.fitToAspect,
      projection: {
        pixelsPerProjectedUnit: null,
        projectedSize: null,
      },
      scene: job.scene,
      strictFonts: true,
    });

    stage = "render";
    const files = await createExportFiles(prepared.options);
    if (files.length === 0) {
      throw new RenderJobStageError(
        "No export files were generated for this render job.",
        "empty-export",
      );
    }

    const webglRenderer = getWebGLRenderer();
    const shouldPackZip = job.outputKind === "zip" || files.length > 1;
    let outputBlob: Blob;
    let outputFileName: string;
    let mimeType: string;
    let width: number | null;
    let height: number | null;

    if (shouldPackZip) {
      const stem = exportFileStem(job.fileName);
      outputBlob = await createFigureExportZipBlob(files, stem);
      outputFileName = `${stem}.zip`;
      mimeType = "application/zip";
      width = null;
      height = null;
    } else {
      const primaryFile = files[0]!;
      outputBlob = primaryFile.blob;
      outputFileName = primaryFile.fileName;
      mimeType = mimeTypeForExportFormat(primaryFile.format);
      width = primaryFile.width ?? prepared.settings.width;
      height = primaryFile.height ?? prepared.settings.height;
    }

    const finalFigure: FigureDocumentState =
      prepared.settings === resolved.figure.export
        ? resolved.figure
        : {
            ...resolved.figure,
            export: prepared.settings,
          };

    const meta: RenderJobResultMeta = {
      fileName: outputFileName,
      height,
      mimeType,
      ...(job.includeResolvedSpec
        ? {
            resolvedSpec: serializeFigureDocumentToSpec(finalFigure, {
              sourceSha256: job.sourceSha256,
            }),
          }
        : {}),
      warnings: resolved.warnings,
      webglRenderer,
      width,
    };

    stage = "upload";
    const formData = new FormData();
    formData.append("file", outputBlob, outputFileName);
    formData.append("meta", JSON.stringify(meta));

    const uploadResponse = await fetchFn("/api/render-job/result", {
      body: formData,
      headers: {
        [RENDER_TOKEN_HEADER]: token,
      },
      method: "POST",
    });
    if (!uploadResponse.ok) {
      const detail = await readErrorDetail(uploadResponse);
      throw new RenderJobStageError(
        detail ??
          `Failed to upload render result (HTTP ${uploadResponse.status}).`,
        "render-result-upload-failed",
      );
    }

    return meta;
  } catch (error) {
    const payload = buildErrorPayload(stage, error);
    await reportRenderJobError(fetchFn, token, payload);
    return null;
  } finally {
    try {
      await disposeRenderer();
    } catch {
      // Ignore renderer cleanup errors so they never mask job completion.
    }
  }
}

class RenderJobStageError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = "RenderJobStageError";
    this.code = code;
  }
}

function buildErrorPayload(
  stage: RenderJobStage,
  error: unknown,
): RenderJobErrorPayload {
  const message =
    error instanceof Error && error.message
      ? error.message
      : String(error || "Unknown render job error.");
  // Three.js r171 requests WebGL2 only. Context loss after creation is not retryable.
  if (
    stage === "render" &&
    (message === "Error creating WebGL context." ||
      message === "Error creating WebGL context with your selected attributes.")
  ) {
    return { code: "webgl2-context-creation-failed", message, stage };
  }
  const code =
    error instanceof FigureSpecResolutionError ||
    error instanceof RenderJobStageError
      ? error.code
      : undefined;

  return {
    ...(code ? { code } : {}),
    message,
    stage,
  };
}

async function reportRenderJobError(
  fetchFn: typeof fetch,
  token: string | null,
  payload: RenderJobErrorPayload,
): Promise<void> {
  try {
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (token) {
      headers[RENDER_TOKEN_HEADER] = token;
    }
    await fetchFn("/api/render-job/error", {
      body: JSON.stringify(payload),
      headers,
      method: "POST",
    });
  } catch {
    // Best-effort reporting; avoid unhandled rejection in bare render runner.
  }
}

function mimeTypeForExportFormat(format: ExportFormat): string {
  if (format === "jpg") {
    return "image/jpeg";
  }
  if (format === "pdf") {
    return "application/pdf";
  }
  return "image/png";
}

async function readErrorDetail(response: Response): Promise<string | null> {
  try {
    const body = (await response.json()) as {
      detail?: string | { message?: string };
      message?: string;
    };
    if (typeof body.detail === "string" && body.detail.trim()) {
      return body.detail;
    }
    if (
      typeof body.detail === "object" &&
      body.detail !== null &&
      typeof body.detail.message === "string" &&
      body.detail.message.trim()
    ) {
      return body.detail.message;
    }
    if (typeof body.message === "string" && body.message.trim()) {
      return body.message;
    }
  } catch {
    // Fall back to HTTP status text.
  }
  return null;
}
