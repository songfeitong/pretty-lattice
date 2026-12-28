import {
  BACKEND_UNAVAILABLE_MESSAGE,
  StructurePreviewError,
  isAbortError,
  type BondAlgorithm,
  type BondCutoffRange,
} from "../../api/scene";
import type { FigureSpecInput } from "../../model/figureSpecResolver";

export const LAUNCH_TOKEN_HEADER = "x-pretty-lattice-launch-token";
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
  file: File;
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
  let needsConnectivity = false;

  if (spec.bonding?.algorithm !== undefined) {
    options.bondAlgorithm = spec.bonding.algorithm;
    needsConnectivity = true;
  }

  if (
    spec.bonding?.cutoffs &&
    Object.keys(spec.bonding.cutoffs).length > 0
  ) {
    options.cutoffOverrides = spec.bonding.cutoffs;
    needsConnectivity = true;
  }

  if (
    spec.display?.visibility?.bonds === true ||
    spec.display?.visibility?.polyhedra === true ||
    spec.display?.visibility?.oneHopBondedAtoms === true
  ) {
    needsConnectivity = true;
  }

  if (
    (spec.style?.bondFamilies &&
      Object.keys(spec.style.bondFamilies).length > 0) ||
    (spec.style?.bonds && Object.keys(spec.style.bonds).length > 0)
  ) {
    needsConnectivity = true;
  }

  if (needsConnectivity) {
    options.includeConnectivity = true;
  }

  return options;
}

export async function fetchLaunchSession(
  token: string,
  signal?: AbortSignal,
): Promise<FetchedLaunchSession> {
  const headers = {
    [LAUNCH_TOKEN_HEADER]: token,
  };

  let sessionResponse: Response;
  try {
    sessionResponse = await fetch("/api/launch-session", {
      headers,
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

  if (!sessionResponse.ok) {
    const detail = await readLaunchErrorDetail(sessionResponse);
    throw new StructurePreviewError(
      detail ??
        `Launch session could not be loaded (HTTP ${sessionResponse.status}).`,
      "preview-failed",
    );
  }

  const session = (await sessionResponse.json()) as LaunchSessionPayload;

  let fileResponse: Response;
  try {
    fileResponse = await fetch("/api/launch-session/file", {
      headers,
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

  if (!fileResponse.ok) {
    const detail = await readLaunchErrorDetail(fileResponse);
    throw new StructurePreviewError(
      detail ??
        `Launch session file could not be loaded (HTTP ${fileResponse.status}).`,
      "preview-failed",
    );
  }

  const bytes = await fileResponse.arrayBuffer();
  const contentType =
    fileResponse.headers?.get("content-type") || "application/octet-stream";
  const file = new File([bytes], session.fileName, { type: contentType });

  return { file, session };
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
