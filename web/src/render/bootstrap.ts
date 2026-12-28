import "@fontsource/geist/latin-400.css";
import "@fontsource/geist/latin-500-italic.css";

import { disposeOffscreenExportRenderer } from "../scene/exportRenderer";
import {
  buildRenderJobErrorPayload,
  buildRenderResultFormData,
  executeRenderJob,
  readErrorDetail,
  RENDER_TOKEN_HEADER,
  RenderJobStageError,
  SESSION_TOKEN_HEADER,
  type ExecuteRenderJobDependencies,
  type ExecutedRenderJob,
  type RenderJobErrorPayload,
  type RenderJobPayload,
  type RenderJobResultMeta,
  type RenderJobStage,
} from "./executeRenderJob";
import {
  runRenderWorkerLoop,
  type RenderWorkerLoopExitReason,
  type RenderWorkerLoopResult,
  type RunRenderWorkerLoopDependencies,
} from "./workerLoop";

export {
  executeRenderJob,
  RENDER_TOKEN_HEADER,
  runRenderWorkerLoop,
  SESSION_TOKEN_HEADER,
  type ExecuteRenderJobDependencies,
  type ExecutedRenderJob,
  type RenderJobErrorPayload,
  type RenderJobPayload,
  type RenderJobResultMeta,
  type RenderJobStage,
  type RenderWorkerLoopExitReason,
  type RenderWorkerLoopResult,
  type RunRenderWorkerLoopDependencies,
};

export interface RunRenderJobDependencies
  extends RunRenderWorkerLoopDependencies {
  hash?: string;
}

export type RenderRouteTarget =
  | { mode: "one-shot"; token: string }
  | { mode: "worker"; sessionToken: string };

const SESSION_HASH_PREFIX = "session=";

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

export function parseRenderHash(
  hash: string = typeof window !== "undefined" ? window.location.hash : "",
): RenderRouteTarget | null {
  const raw = hash.replace(/^#/, "").trim();
  if (!raw) {
    return null;
  }
  if (raw.startsWith(SESSION_HASH_PREFIX)) {
    const rawSessionToken = raw.slice(SESSION_HASH_PREFIX.length).trim();
    if (!rawSessionToken) {
      return null;
    }
    try {
      const decoded = decodeURIComponent(rawSessionToken).trim();
      return decoded.length > 0
        ? { mode: "worker", sessionToken: decoded }
        : null;
    } catch {
      return { mode: "worker", sessionToken: rawSessionToken };
    }
  }
  const token = readRenderTokenFromHash(hash);
  return token ? { mode: "one-shot", token } : null;
}

export async function runOneShotRenderJob(
  token: string | null,
  deps: Omit<RunRenderJobDependencies, "hash"> = {},
): Promise<RenderJobResultMeta | null> {
  const fetchFn = deps.fetchFn ?? fetch;
  const disposeRenderer = deps.disposeRenderer ?? disposeOffscreenExportRenderer;

  let stage: RenderJobStage = "init";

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

    const { blob, meta } = await executeRenderJob(job, {
      createExportFiles: deps.createExportFiles,
      getWebGLRenderer: deps.getWebGLRenderer,
      onStageChange: (nextStage) => {
        stage = nextStage;
      },
      resetWebGLRenderer: deps.resetWebGLRenderer,
    });

    stage = "upload";
    const formData = buildRenderResultFormData(blob, meta);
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
    const payload = buildRenderJobErrorPayload(stage, error);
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

export async function runRenderJob(
  deps: RunRenderJobDependencies = {},
): Promise<RenderJobResultMeta | null> {
  const target = parseRenderHash(deps.hash);
  if (target?.mode === "worker") {
    await runRenderWorkerLoop(target.sessionToken, {
      createExportFiles: deps.createExportFiles,
      disposeRenderer: deps.disposeRenderer,
      eventTarget: deps.eventTarget,
      fetchFn: deps.fetchFn,
      getWebGLRenderer: deps.getWebGLRenderer,
      resetWebGLRenderer: deps.resetWebGLRenderer,
    });
    return null;
  }

  return runOneShotRenderJob(target?.token ?? null, deps);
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
