import type { SceneSpec } from "../api/scene";
import { createFigureExportFiles } from "../export/figureExport";
import { exportFileStem } from "../export/fileNames";
import { prepareFigureExport } from "../export/prepareFigureExport";
import type {
  CreateFigureExportOptions,
  FigureExportFile,
} from "../export/types";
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
import { resolveDocumentBuffers, type BufferLoader } from "../renderDocument/documentBuffers";
import type { FontLoader } from "../renderDocument/documentFonts";
import { encodeDocumentCanvas } from "../renderDocument/labelRenderer";
import { encodeDocumentWithLegend, encodeLegendDocument } from "../renderDocument/legendRenderer";
import { validateLegendDocument } from "../renderDocument/legendSchema";
import { prepareRenderDocument, type ProjectionMetadata } from "../renderDocument/projection";
import { renderDocumentCanvas } from "../renderDocument/RenderDocumentScene";
import { validateRenderDocument } from "../renderDocument/schema";
import { createCameraPoseSnapshot } from "../scene/cameraPose";
import { computeCrystalCameraPose } from "../scene/crystalCamera";
import {
  getLastOffscreenWebGLRendererInfo,
  resetLastOffscreenWebGLRendererInfo,
} from "../scene/exportRenderer";

export const RENDER_TOKEN_HEADER = "x-pretty-lattice-render-token";
export const SESSION_TOKEN_HEADER = "x-pretty-lattice-session-token";

export type RenderJobPayload =
  | CrystalRenderJobPayload
  | { kind: "document"; fileName: string; document: unknown }
  | { kind: "legend"; fileName: string; document: unknown };

export interface CrystalRenderJobPayload {
  kind?: "crystal";
  fileName: string;
  sourceSha256: string;
  scene: SceneSpec;
  spec: FigureSpecInput | null;
  strict?: boolean;
  outputKind?: "single" | "zip";
  includeResolvedSpec?: boolean;
}

export interface RenderJobResultMeta {
  kind?: "crystal" | "document" | "legend";
  projection?: ProjectionMetadata;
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

export interface ExecuteRenderJobDependencies {
  loadBuffer?: BufferLoader;
  loadFont?: FontLoader;
  createExportFiles?: (
    options: CreateFigureExportOptions,
  ) => Promise<FigureExportFile[]>;
  getWebGLRenderer?: () => string | null;
  onStageChange?: (stage: RenderJobStage) => void;
  resetWebGLRenderer?: () => void;
}

function renderAssetLoader(
  fetchFn: typeof fetch,
  jobUrl: string,
  headers: Record<string, string>,
  kind: "font" | "buffer",
): FontLoader | BufferLoader {
  return async sha256 => {
    const response = await fetchFn(`${jobUrl}/${kind}s/${sha256}`, { method: "GET", headers, cache: "no-store" });
    if (!response.ok) {
      throw new RenderJobStageError(
        `Failed to fetch document ${kind} ${sha256} (HTTP ${response.status}).`,
        `render-${kind}-fetch-failed`,
      );
    }
    return new Uint8Array(await response.arrayBuffer());
  };
}

export function renderFontLoader(
  fetchFn: typeof fetch,
  jobUrl: string,
  headers: Record<string, string>,
): FontLoader {
  return renderAssetLoader(fetchFn, jobUrl, headers, "font");
}

export function renderBufferLoader(
  fetchFn: typeof fetch,
  jobUrl: string,
  headers: Record<string, string>,
): BufferLoader {
  return renderAssetLoader(fetchFn, jobUrl, headers, "buffer");
}

export interface ExecutedRenderJob {
  blob: Blob;
  meta: RenderJobResultMeta;
}

export class RenderJobStageError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = "RenderJobStageError";
    this.code = code;
  }
}

export async function executeRenderJob(
  job: RenderJobPayload,
  deps: ExecuteRenderJobDependencies = {},
): Promise<ExecutedRenderJob> {
  const createExportFiles = deps.createExportFiles ?? createFigureExportFiles;
  const getWebGLRenderer =
    deps.getWebGLRenderer ?? getLastOffscreenWebGLRendererInfo;
  const resetWebGLRenderer =
    deps.resetWebGLRenderer ?? resetLastOffscreenWebGLRendererInfo;

  // Clear per-job WebGL renderer metadata up front so 2D-only exports
  // (e.g. legend-only) never inherit a previous job's GPU string.
  resetWebGLRenderer();

  deps.onStageChange?.("resolve");
  if (job.kind === "document") {
    const doc = validateRenderDocument(job.document);
    const buffers = await resolveDocumentBuffers(doc, deps.loadBuffer);
    deps.onStageChange?.("prepare");
    const prepared = prepareRenderDocument(doc, buffers);
    const warnings: FigureSpecWarning[] = [];
    if (doc.fog && doc.background === "transparent") {
      warnings.push({
        code: "fog-disabled-for-transparent-background",
        path: "/fog",
        message: "Depth fog requires an opaque background and was disabled.",
      });
    }
    deps.onStageChange?.("render");
    const canvas = await renderDocumentCanvas(prepared, warnings);
    if (doc.legend) {
      const composed = await encodeDocumentWithLegend(
        prepared,
        canvas,
        doc.legend,
        warnings,
        deps.loadFont,
      );
      return {
        blob: composed.blob,
        meta: {
          kind: "document",
          fileName: `${exportFileStem(job.fileName)}.${doc.export.format}`,
          mimeType: composed.blob.type,
          width: composed.width,
          height: composed.height,
          projection: composed.projection,
          warnings,
          webglRenderer: getWebGLRenderer(),
        },
      };
    }
    const blob = await encodeDocumentCanvas(prepared, canvas, warnings, deps.loadFont);
    return {
      blob,
      meta: {
        kind: "document",
        fileName: `${exportFileStem(job.fileName)}.${doc.export.format}`,
        mimeType: blob.type,
        width: doc.frame.widthPx,
        height: doc.frame.heightPx,
        projection: prepared.projection,
        warnings,
        webglRenderer: getWebGLRenderer(),
      },
    };
  }
  if (job.kind === "legend") {
    const doc = validateLegendDocument(job.document);
    const warnings: FigureSpecWarning[] = [];
    deps.onStageChange?.("prepare");
    deps.onStageChange?.("render");
    const encoded = await encodeLegendDocument(doc, warnings, deps.loadFont);
    return {
      blob: encoded.blob,
      meta: {
        kind: "legend",
        fileName: `${exportFileStem(job.fileName)}.${doc.export.format}`,
        mimeType: encoded.blob.type,
        width: encoded.width,
        height: encoded.height,
        warnings,
        webglRenderer: null,
      },
    };
  }
  if (job.kind !== undefined && job.kind !== "crystal") {
    throw new RenderJobStageError("Unknown render job kind.", "invalid-render-kind");
  }

  const resolved = resolveFigureSpec(job.scene, job.spec, {
    sourceSha256: job.sourceSha256,
    strict: job.strict,
  });

  deps.onStageChange?.("prepare");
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
    fitToAspect: resolved.exportSizing === "fit",
    projection: {
      pixelsPerProjectedUnit: null,
      projectedSize: null,
    },
    scene: job.scene,
    strictFonts: true,
  });

  deps.onStageChange?.("render");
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
            cameraHint: resolved.cameraHint,
            exportSizing: "fixed",
            omitBondingAlgorithm: resolved.connectivityDeferred,
            scene: job.scene,
            sourceSha256: job.sourceSha256,
          }),
        }
      : {}),
    warnings: resolved.warnings,
    webglRenderer,
    width,
  };

  return {
    blob: outputBlob,
    meta,
  };
}

export function buildRenderResultFormData(
  blob: Blob,
  meta: RenderJobResultMeta,
): FormData {
  const formData = new FormData();
  formData.append("file", blob, meta.fileName);
  formData.append("meta", JSON.stringify(meta));
  return formData;
}

export function buildRenderJobErrorPayload(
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

export async function readErrorDetail(
  response: Response,
): Promise<string | null> {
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

function mimeTypeForExportFormat(format: ExportFormat): string {
  if (format === "jpg") {
    return "image/jpeg";
  }
  if (format === "pdf") {
    return "application/pdf";
  }
  return "image/png";
}
