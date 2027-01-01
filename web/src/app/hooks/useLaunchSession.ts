import {
  BACKEND_UNAVAILABLE_MESSAGE,
  StructurePreviewError,
  isAbortError,
  type BondAlgorithm,
  type BondCutoffRange,
  type SceneSpec,
} from "../../api/scene";
import {
  specNeedsConnectivity,
  type FigureSpecInput,
} from "../../model/figureSpecResolver";

export const LAUNCH_TOKEN_HEADER = "x-pretty-lattice-launch-token";
export const LAUNCH_PREVIEW_HEADER = "x-pretty-lattice-launch-preview";
const LAUNCH_HASH_PREFIX = "#launch=";

export interface LaunchSessionPayload {
  fileName: string;
  sourceSha256: string;
  spec: FigureSpecInput | null;
  strict?: boolean;
}

export interface LaunchUploadOptions {
  bondAlgorithm?: BondAlgorithm;
  cutoffOverrides?: Record<string, BondCutoffRange>;
  includeConnectivity?: boolean;
}

export interface FetchedLaunchSession {
  file: File | null;
  scene: SceneSpec | null;
  session: LaunchSessionPayload;
}

export function readLaunchTokenFromHash(
  hash: string = typeof window !== "undefined" ? window.location.hash : "",
): string | null {
  if (!hash.startsWith(LAUNCH_HASH_PREFIX)) {
    return null;
  }

  const rawToken = hash.slice(LAUNCH_HASH_PREFIX.length).split("&")[0] ?? "";
  if (!rawToken) {
    return null;
  }

  try {
    const decoded = decodeURIComponent(rawToken).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    const trimmed = rawToken.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
}

export function clearLaunchHash(): void {
  if (typeof window === "undefined") {
    return;
  }
  if (!readLaunchTokenFromHash(window.location.hash)) {
    return;
  }
  const nextUrl = `${window.location.pathname}${window.location.search}`;
  window.history.replaceState(window.history.state, "", nextUrl);
}

export function launchUploadOptionsForSpec(
  spec: FigureSpecInput | null | undefined,
): LaunchUploadOptions {
  if (!spec) {
    return {};
  }

  const options: LaunchUploadOptions = {};
  const needsConnectivity = specNeedsConnectivity(spec);

  if (spec.bonding?.algorithm !== undefined) {
    options.bondAlgorithm = spec.bonding.algorithm;
  }

  if (spec.bonding?.cutoffs && Object.keys(spec.bonding.cutoffs).length > 0) {
    const cutoffOverrides: Record<string, BondCutoffRange> = {};
    for (const [pair, range] of Object.entries(spec.bonding.cutoffs)) {
      cutoffOverrides[pair] = {
        max: range.maxAngstrom,
        min: range.minAngstrom,
      };
    }
    options.cutoffOverrides = cutoffOverrides;
  }

  if (needsConnectivity) {
    options.includeConnectivity = true;
  }

  return options;
}

async function fetchLaunchResource(
  url: string,
  label: string,
  token: string,
  signal?: AbortSignal,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        [LAUNCH_TOKEN_HEADER]: token,
      },
      method: "GET",
      signal,
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }
    throw new StructurePreviewError(
      BACKEND_UNAVAILABLE_MESSAGE,
      "backend-unavailable",
    );
  }

  if (!response.ok) {
    const detail = await readLaunchErrorDetail(response);
    throw new StructurePreviewError(
      detail ?? `${label} could not be loaded (HTTP ${response.status}).`,
      "preview-failed",
    );
  }
  return response;
}

export async function fetchLaunchSessionFile(
  token: string,
  fileName: string,
  signal?: AbortSignal,
): Promise<File> {
  const fileResponse = await fetchLaunchResource(
    "/api/launch-session/file",
    "Launch session file",
    token,
    signal,
  );
  const bytes = await fileResponse.arrayBuffer();
  const contentType =
    fileResponse.headers?.get("content-type") || "application/octet-stream";
  return new File([bytes], fileName, { type: contentType });
}

export async function fetchLaunchSession(
  token: string,
  signal?: AbortSignal,
  options?: {
    onSessionMetadata?: (session: LaunchSessionPayload) => void;
  },
): Promise<FetchedLaunchSession> {
  const sessionResponse = await fetchLaunchResource(
    "/api/launch-session",
    "Launch session",
    token,
    signal,
  );
  const hasPrecomputedPreview =
    sessionResponse.headers?.get(LAUNCH_PREVIEW_HEADER) === "1";
  const session = (await sessionResponse.json()) as LaunchSessionPayload;
  options?.onSessionMetadata?.(session);

  if (hasPrecomputedPreview) {
    // Render immediately from the server's prewarmed scene; fetch the raw file lazily on recalculation.
    const previewResponse = await fetchLaunchResource(
      "/api/launch-session/preview",
      "Launch session preview",
      token,
      signal,
    );
    const scene = (await previewResponse.json()) as SceneSpec;
    return { file: null, scene, session };
  }

  const file = await fetchLaunchSessionFile(token, session.fileName, signal);
  return { file, scene: null, session };
}

async function readLaunchErrorDetail(
  response: Response,
): Promise<string | null> {
  try {
    const payload = (await response.json()) as {
      detail?: string | { message?: string };
      message?: string;
    };
    if (typeof payload.detail === "string" && payload.detail.trim()) {
      return payload.detail;
    }
    if (
      typeof payload.detail === "object" &&
      payload.detail !== null &&
      typeof payload.detail.message === "string" &&
      payload.detail.message.trim()
    ) {
      return payload.detail.message;
    }
    if (typeof payload.message === "string" && payload.message.trim()) {
      return payload.message;
    }
  } catch {
    // Fall back to HTTP status message.
  }
  return null;
}
