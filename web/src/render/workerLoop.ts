import { disposeOffscreenExportRenderer } from "../scene/exportRenderer";
import {
  buildRenderJobErrorPayload,
  buildRenderResultFormData,
  executeRenderJob,
  readErrorDetail,
  renderBufferLoader,
  renderFontLoader,
  RENDER_TOKEN_HEADER,
  RenderJobStageError,
  SESSION_TOKEN_HEADER,
  type ExecuteRenderJobDependencies,
  type RenderJobErrorPayload,
  type RenderJobPayload,
  type RenderJobStage,
} from "./executeRenderJob";

export interface RunRenderWorkerLoopDependencies
  extends Omit<ExecuteRenderJobDependencies, "onStageChange" | "loadFont" | "loadBuffer"> {
  disposeRenderer?: () => Promise<void>;
  eventTarget?: Pick<Window, "addEventListener" | "removeEventListener"> | null;
  fetchFn?: typeof fetch;
}

export type RenderWorkerLoopExitReason =
  | "gone"
  | "http-error"
  | "malformed-response"
  | "network-error"
  | "shutdown"
  | "unloaded";

export interface RenderWorkerLoopResult {
  completedJobs: number;
  exitReason: RenderWorkerLoopExitReason;
  failedJobs: number;
}

type NextJobEnvelope =
  | { shutdown: true }
  | { job: RenderJobPayload; jobToken: string; shutdown?: false };

const TERMINAL_SESSION_STATUSES = new Set([401, 403, 404, 410]);

export async function runRenderWorkerLoop(
  sessionToken: string,
  deps: RunRenderWorkerLoopDependencies = {},
): Promise<RenderWorkerLoopResult> {
  const fetchFn = deps.fetchFn ?? fetch;
  const disposeRenderer = deps.disposeRenderer ?? disposeOffscreenExportRenderer;
  const eventTarget =
    deps.eventTarget === undefined
      ? typeof window !== "undefined"
        ? window
        : null
      : deps.eventTarget;

  let completedJobs = 0;
  let failedJobs = 0;
  let exitReason: RenderWorkerLoopExitReason = "shutdown";
  let stopping = false;
  let disposePromise: Promise<void> | null = null;
  let activePollAbortController: AbortController | null = null;

  const disposeOnce = (): Promise<void> => {
    if (!disposePromise) {
      disposePromise = Promise.resolve()
        .then(() => disposeRenderer())
        .catch(() => {
          // Ignore renderer cleanup errors so shutdown always settles cleanly.
        });
    }
    return disposePromise;
  };

  const handleUnload = () => {
    stopping = true;
    exitReason = "unloaded";
    activePollAbortController?.abort();
    void disposeOnce();
  };

  eventTarget?.addEventListener("pagehide", handleUnload);
  eventTarget?.addEventListener("beforeunload", handleUnload);

  try {
    while (!stopping) {
      const pollAbortController =
        typeof AbortController !== "undefined" ? new AbortController() : null;
      activePollAbortController = pollAbortController;

      let nextResponse: Response;
      try {
        nextResponse = await fetchFn("/api/render-worker/next-job", {
          cache: "no-store",
          headers: {
            [SESSION_TOKEN_HEADER]: sessionToken,
          },
          method: "GET",
          ...(pollAbortController ? { signal: pollAbortController.signal } : {}),
        });
      } catch {
        exitReason = stopping ? "unloaded" : "network-error";
        break;
      } finally {
        if (activePollAbortController === pollAbortController) {
          activePollAbortController = null;
        }
      }

      if (stopping) {
        exitReason = "unloaded";
        break;
      }

      if (nextResponse.status === 204) {
        continue;
      }

      if (nextResponse.status === 410) {
        exitReason = "gone";
        break;
      }

      if (!nextResponse.ok) {
        exitReason = "http-error";
        break;
      }

      let envelope: NextJobEnvelope;
      try {
        envelope = (await nextResponse.json()) as NextJobEnvelope;
      } catch {
        exitReason = "malformed-response";
        break;
      }

      if (
        typeof envelope === "object" &&
        envelope !== null &&
        "shutdown" in envelope &&
        envelope.shutdown === true
      ) {
        exitReason = "shutdown";
        break;
      }

      if (
        typeof envelope !== "object" ||
        envelope === null ||
        !("jobToken" in envelope) ||
        typeof envelope.jobToken !== "string" ||
        envelope.jobToken.length === 0 ||
        !("job" in envelope) ||
        !envelope.job ||
        typeof envelope.job !== "object" ||
        Array.isArray(envelope.job)
      ) {
        exitReason = "malformed-response";
        break;
      }

      const { job, jobToken } = envelope;
      const jobUrl = `/api/render-worker/jobs/${encodeURIComponent(jobToken)}`;
      const jobHeaders = { [RENDER_TOKEN_HEADER]: jobToken, [SESSION_TOKEN_HEADER]: sessionToken };
      let stage: RenderJobStage = "resolve";

      try {
        const { blob, meta } = await executeRenderJob(job, {
          loadBuffer: renderBufferLoader(fetchFn, jobUrl, jobHeaders),
          loadFont: renderFontLoader(fetchFn, jobUrl, jobHeaders),
          createExportFiles: deps.createExportFiles,
          getWebGLRenderer: deps.getWebGLRenderer,
          onStageChange: (nextStage) => {
            stage = nextStage;
          },
          resetWebGLRenderer: deps.resetWebGLRenderer,
        });

        stage = "upload";
        const formData = buildRenderResultFormData(blob, meta);
        const uploadResponse = await fetchFn(
          `${jobUrl}/result`,
          {
            body: formData,
            cache: "no-store",
            headers: jobHeaders,
            method: "POST",
          },
        );
        if (!uploadResponse.ok) {
          if (TERMINAL_SESSION_STATUSES.has(uploadResponse.status)) {
            exitReason = uploadResponse.status === 410 ? "gone" : "http-error";
            break;
          }
          const detail = await readErrorDetail(uploadResponse);
          throw new RenderJobStageError(
            detail ??
              `Failed to upload render result (HTTP ${uploadResponse.status}).`,
            "render-result-upload-failed",
          );
        }

        completedJobs += 1;
      } catch (error) {
        failedJobs += 1;
        const payload = buildRenderJobErrorPayload(stage, error);
        const errorStatus = await reportWorkerJobError(
          fetchFn,
          sessionToken,
          jobToken,
          payload,
        );
        if (errorStatus !== null && TERMINAL_SESSION_STATUSES.has(errorStatus)) {
          exitReason = errorStatus === 410 ? "gone" : "http-error";
          break;
        }
      }
    }
  } finally {
    eventTarget?.removeEventListener("pagehide", handleUnload);
    eventTarget?.removeEventListener("beforeunload", handleUnload);
    await disposeOnce();
  }

  return {
    completedJobs,
    exitReason,
    failedJobs,
  };
}

async function reportWorkerJobError(
  fetchFn: typeof fetch,
  sessionToken: string,
  jobToken: string,
  payload: RenderJobErrorPayload,
): Promise<number | null> {
  try {
    const response = await fetchFn(
      `/api/render-worker/jobs/${encodeURIComponent(jobToken)}/error`,
      {
        body: JSON.stringify(payload),
        cache: "no-store",
        headers: {
          "content-type": "application/json",
          [RENDER_TOKEN_HEADER]: jobToken,
          [SESSION_TOKEN_HEADER]: sessionToken,
        },
        method: "POST",
      },
    );
    return response.status;
  } catch {
    // Best-effort reporting; next-job poll determines whether the server is gone.
    return null;
  }
}
