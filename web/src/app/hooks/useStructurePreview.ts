import {
  type ChangeEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  BACKEND_UNAVAILABLE_MESSAGE,
  BACKEND_UNAVAILABLE_TITLE,
  DEFAULT_BOND_ALGORITHM,
  LARGE_STRUCTURE_BOND_ALGORITHM,
  PREVIEW_LIMIT_ERROR_CODES,
  STATIC_SCENE_PREVIEW_NAME,
  StructurePreviewError,
  defaultBondAlgorithmForScene,
  hasStaticScenePreview,
  isBackendUnavailablePreviewError,
  loadStaticScenePreview,
  uploadStructurePreview,
  type BondAlgorithm,
  type BondCutoffRange,
  type SceneSpec,
} from "../../api/scene";
import { prepareFigureExport } from "../../export/prepareFigureExport";
import {
  CUSTOM_BONDING_MODE,
  type BondingMode,
  type CustomBondingProfile,
  type FigureBondingState,
  type FigureDocumentState,
} from "../../model";
import { resolveFigureSpec } from "../../model/figureSpecResolver";
import {
  MAX_STRUCTURE_UPLOAD_BYTES,
  MEDIUM_STRUCTURE_ATOM_COUNT,
} from "../../model/structureLimits";
import { createCameraPoseSnapshot } from "../../scene/cameraPose";
import { computeCrystalCameraPose } from "../../scene/crystalCamera";
import type { PreviewStatus } from "../previewState";
import { LatestRequestRunner } from "./latestRequest";
import {
  clearLaunchHash,
  fetchLaunchSession,
  fetchLaunchSessionFile,
  launchUploadOptionsForSpec,
  readLaunchTokenFromHash,
} from "./useLaunchSession";

const STRUCTURE_FILE_TOO_LARGE_MESSAGE = "File is too large to preview.";
const STRUCTURE_PARSE_ERROR_MESSAGE = "pymatgen could not parse this file.";
export type StructurePreviewErrorKind =
  | "backend-unavailable"
  | "bonding-error"
  | "file-too-large"
  | "launch-error"
  | "parse-error"
  | "static-example";
export type ConnectivityIntent = "bonds" | "polyhedra" | "oneHopBondedAtoms" | "objects" | "preserve";
export type ConnectivityStatus = "deferred" | "loading" | "ready" | "error";

const DETERMINISTIC_CONNECTIVITY_ERROR_CODES = new Set<string>(
  Object.values(PREVIEW_LIMIT_ERROR_CODES),
);

interface UseStructurePreviewOptions {
  onBondAlgorithmSceneLoaded: (
    nextScene: SceneSpec,
    bonding: FigureBondingState,
  ) => void;
  onLaunchedSceneLoaded?: (
    nextScene: SceneSpec,
    figure: FigureDocumentState,
  ) => void;
  onPreviewCleared: () => void;
  onResetAll: (nextScene: SceneSpec) => void;
  onResetForNewScene: (nextScene: SceneSpec) => void;
}

interface LoadedPreviewSession {
  bondingMode: BondingMode;
  customBondingProfile: CustomBondingProfile | null;
  defaultBondAlgorithm: BondAlgorithm;
  file: File | null;
  fileName: string;
  launchToken: string | null;
  scene: SceneSpec;
  sessionId: number;
}

interface SceneUpdateFailurePolicy {
  allowRetry?: boolean;
  connectivityStatus?: ConnectivityStatus;
}

export function useStructurePreview({
  onBondAlgorithmSceneLoaded,
  onLaunchedSceneLoaded,
  onPreviewCleared,
  onResetAll,
  onResetForNewScene,
}: UseStructurePreviewOptions) {
  const isStaticScenePreview = hasStaticScenePreview();
  const [initialLaunchToken] = useState<string | null>(() =>
    isStaticScenePreview ? null : readLaunchTokenFromHash(),
  );
  const startsLoadingOnMount = isStaticScenePreview || initialLaunchToken !== null;
  const [session, setSession] = useState<LoadedPreviewSession | null>(null);
  const [pendingFileName, setPendingFileName] = useState<string | null>(null);
  const [previewStatus, setPreviewStatus] = useState<PreviewStatus>(() =>
    startsLoadingOnMount ? "loading" : "idle",
  );
  const [errorMessage, setRawErrorMessage] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<StructurePreviewErrorKind | null>(null);
  const [connectivityStatus, setConnectivityStatus] = useState<ConnectivityStatus>("ready");
  const [connectivityIntent, setConnectivityIntent] = useState<ConnectivityIntent | null>(null);
  const [connectivityRetryable, setConnectivityRetryable] = useState(false);
  const requestRunnerRef = useRef<LatestRequestRunner | null>(null);
  if (!requestRunnerRef.current) {
    requestRunnerRef.current = new LatestRequestRunner();
  }
  const requestRunner = requestRunnerRef.current;
  const structureSessionIdRef = useRef(0);
  const isLoadingStructureRef = useRef(startsLoadingOnMount);
  const sessionRef = useRef<LoadedPreviewSession | null>(session);
  sessionRef.current = session;
  const launchCallbacksRef = useRef({
    onLaunchedSceneLoaded,
    onPreviewCleared,
    onResetForNewScene,
  });
  launchCallbacksRef.current = {
    onLaunchedSceneLoaded,
    onPreviewCleared,
    onResetForNewScene,
  };
  const scene = session?.scene ?? null;
  const selectedFileName = session?.fileName ?? pendingFileName;
  const bondingMode = session?.bondingMode ?? DEFAULT_BOND_ALGORITHM;
  const customBondingProfile = session?.customBondingProfile ?? null;

  const setErrorMessage = useCallback((message: string | null) => {
    if (message === null) {
      setErrorKind(null);
    }
    setRawErrorMessage(message);
  }, []);

  const setPreviewError = useCallback((kind: StructurePreviewErrorKind, message: string) => {
    setErrorKind(kind);
    setRawErrorMessage(message);
  }, []);

  useEffect(() => () => requestRunner.cancel(), [requestRunner]);

  useEffect(() => {
    if (!isStaticScenePreview) {
      return;
    }

    async function loadExampleScene() {
      const loadSessionId = ++structureSessionIdRef.current;
      isLoadingStructureRef.current = true;
      const outcome = await requestRunner.run((signal) => loadStaticScenePreview(signal));
      if (loadSessionId !== structureSessionIdRef.current) {
        return;
      }
      isLoadingStructureRef.current = false;
      if (outcome.status === "success" && outcome.value) {
        const nextScene = outcome.value;
        const defaultBondAlgorithm = defaultBondAlgorithmForScene(nextScene);
        setSession({
          bondingMode: defaultBondAlgorithm,
          customBondingProfile: null,
          defaultBondAlgorithm,
          file: null,
          fileName: STATIC_SCENE_PREVIEW_NAME,
          launchToken: null,
          scene: nextScene,
          sessionId: loadSessionId,
        });
        setConnectivityStatus(nextScene.connectivity);
        onResetForNewScene(nextScene);
        setPreviewStatus("ready");
      } else if (outcome.status === "error") {
        setSession(null);
        onPreviewCleared();
        setPreviewStatus("error");
        setPreviewError("static-example", "Static example could not be loaded.");
      }
    }

    void loadExampleScene();

    return () => {
      requestRunner.cancel();
    };
  }, [isStaticScenePreview, onPreviewCleared, onResetForNewScene, requestRunner, setPreviewError]);

  useEffect(() => {
    if (!initialLaunchToken) {
      return;
    }

    const token = initialLaunchToken;

    async function loadLaunchSession() {
      const loadSessionId = ++structureSessionIdRef.current;
      isLoadingStructureRef.current = true;
      setPreviewStatus("loading");
      setErrorMessage(null);
      setConnectivityRetryable(false);

      const outcome = await requestRunner.run(async (signal) => {
        const {
          file,
          scene: precomputedScene,
          session: launchSession,
        } = await fetchLaunchSession(token, signal, {
          onSessionMetadata: (meta) => {
            if (loadSessionId === structureSessionIdRef.current) {
              setPendingFileName(meta.fileName);
            }
          },
        });
        if (file && file.size > MAX_STRUCTURE_UPLOAD_BYTES) {
          throw new StructurePreviewError(
            STRUCTURE_FILE_TOO_LARGE_MESSAGE,
            "preview-failed",
          );
        }
        const uploadOptions = launchUploadOptionsForSpec(launchSession.spec);
        let nextScene: SceneSpec;
        if (precomputedScene) {
          nextScene = precomputedScene;
        } else if (file) {
          nextScene = await uploadStructurePreview(file, {
            ...uploadOptions,
            signal,
          });
        } else {
          throw new StructurePreviewError(
            STRUCTURE_PARSE_ERROR_MESSAGE,
            "preview-failed",
          );
        }
        const resolved = resolveFigureSpec(nextScene, launchSession.spec, {
          sourceSha256: launchSession.sourceSha256,
          strict: launchSession.strict,
        });
        return {
          file,
          fileName: file?.name ?? launchSession.fileName,
          launchToken: file ? null : token,
          nextScene,
          resolved,
          uploadOptions,
        };
      });

      if (loadSessionId !== structureSessionIdRef.current) {
        return;
      }
      isLoadingStructureRef.current = false;
      setPendingFileName(null);

      if (outcome.status === "success") {
        const {
          file,
          fileName,
          launchToken: deferredLaunchToken,
          nextScene,
          resolved,
          uploadOptions,
        } = outcome.value;
        const defaultBondAlgorithm =
          uploadOptions.bondAlgorithm !== undefined
            ? nextScene.summary.atomCount >= MEDIUM_STRUCTURE_ATOM_COUNT
              ? LARGE_STRUCTURE_BOND_ALGORITHM
              : DEFAULT_BOND_ALGORITHM
            : defaultBondAlgorithmForScene(nextScene);

        let initialFigure = resolved.figure;
        if (resolved.exportSizing === "fit") {
          const pose = computeCrystalCameraPose(
            nextScene.cell.vectors,
            resolved.figure.camera,
            1,
          );
          const prepared = prepareFigureExport({
            cameraPose: createCameraPoseSnapshot(pose.quaternion),
            fileName,
            figure: resolved.figure,
            fitToAspect: true,
            projection: {
              pixelsPerProjectedUnit: null,
              projectedSize: null,
            },
            scene: nextScene,
          });
          initialFigure = {
            ...resolved.figure,
            export: {
              ...prepared.settings,
              aspectRatioLocked: false,
            },
          };
        }

        setSession({
          bondingMode: initialFigure.bonding.mode,
          customBondingProfile: initialFigure.bonding.customProfile,
          defaultBondAlgorithm,
          file,
          fileName,
          launchToken: deferredLaunchToken,
          scene: nextScene,
          sessionId: loadSessionId,
        });
        setConnectivityStatus(nextScene.connectivity);
        setConnectivityIntent(null);
        const {
          onLaunchedSceneLoaded: handleLaunched,
          onResetForNewScene: handleReset,
        } = launchCallbacksRef.current;
        if (handleLaunched) {
          handleLaunched(nextScene, initialFigure);
        } else {
          handleReset(nextScene);
        }
        setPreviewStatus("ready");
      } else if (outcome.status === "error") {
        const error = outcome.error;
        const activeSession = sessionRef.current;
        if (activeSession) {
          structureSessionIdRef.current = activeSession.sessionId;
        } else {
          setSession(null);
          launchCallbacksRef.current.onPreviewCleared();
        }
        setConnectivityStatus(activeSession?.scene.connectivity ?? "ready");
        setPreviewStatus(activeSession ? "ready" : "error");
        setPreviewError(
          isBackendUnavailablePreviewError(error)
            ? "backend-unavailable"
            : "launch-error",
          error instanceof Error
            ? error.message
            : STRUCTURE_PARSE_ERROR_MESSAGE,
        );
      }
    }

    void loadLaunchSession();

    return () => {
      requestRunner.cancel();
    };
  }, [
    initialLaunchToken,
    requestRunner,
    setErrorMessage,
    setPreviewError,
  ]);

  const handleOpenFile = useCallback(
    async (file: File) => {
      clearLaunchHash();

      if (isStaticScenePreview) {
        setPreviewError("backend-unavailable", BACKEND_UNAVAILABLE_MESSAGE);
        return;
      }

      if (file.size > MAX_STRUCTURE_UPLOAD_BYTES) {
        requestRunner.cancel();
        isLoadingStructureRef.current = false;
        setPendingFileName(null);
        const activeSession = sessionRef.current;
        if (activeSession) {
          structureSessionIdRef.current = activeSession.sessionId;
        }
        setPreviewStatus(activeSession ? "ready" : "error");
        setPreviewError("file-too-large", STRUCTURE_FILE_TOO_LARGE_MESSAGE);
        setConnectivityStatus(activeSession?.scene.connectivity ?? "ready");
        return;
      }

      const loadSessionId = ++structureSessionIdRef.current;
      isLoadingStructureRef.current = true;
      setPendingFileName(file.name);
      setPreviewStatus("loading");
      setErrorMessage(null);
      setConnectivityRetryable(false);

      const outcome = await requestRunner.run((signal) =>
        uploadStructurePreview(file, { signal }),
      );
      if (loadSessionId !== structureSessionIdRef.current) {
        return;
      }
      isLoadingStructureRef.current = false;
      setPendingFileName(null);
      if (outcome.status === "success") {
        const nextScene = outcome.value;
        const defaultBondAlgorithm = defaultBondAlgorithmForScene(nextScene);
        setSession({
          bondingMode: defaultBondAlgorithm,
          customBondingProfile: null,
          defaultBondAlgorithm,
          file,
          fileName: file.name,
          launchToken: null,
          scene: nextScene,
          sessionId: loadSessionId,
        });
        setConnectivityStatus(nextScene.connectivity);
        setConnectivityIntent(null);
        onResetForNewScene(nextScene);
        setPreviewStatus("ready");
      } else if (outcome.status === "error") {
        const error = outcome.error;
        const activeSession = sessionRef.current;
        if (activeSession) {
          structureSessionIdRef.current = activeSession.sessionId;
        }
        setConnectivityStatus(activeSession?.scene.connectivity ?? "ready");
        setPreviewStatus(activeSession ? "ready" : "error");
        setPreviewError(
          isBackendUnavailablePreviewError(error)
            ? "backend-unavailable"
            : "parse-error",
          isBackendUnavailablePreviewError(error)
            ? error.message
            : STRUCTURE_PARSE_ERROR_MESSAGE,
        );
      }
    },
    [isStaticScenePreview, onResetForNewScene, requestRunner, setErrorMessage, setPreviewError],
  );

  const handleFileChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) {
        return;
      }
      await handleOpenFile(file);
    },
    [handleOpenFile],
  );

  const handleConnectivityFailure = useCallback((
    error: unknown,
    { allowRetry = false, connectivityStatus = "error" }: SceneUpdateFailurePolicy,
  ) => {
    const code = error instanceof StructurePreviewError ? error.code : null;
    setConnectivityStatus(connectivityStatus);
    setConnectivityRetryable(
      allowRetry && (!code || !DETERMINISTIC_CONNECTIVITY_ERROR_CODES.has(code)),
    );
    setPreviewError(
      isBackendUnavailablePreviewError(error)
        ? "backend-unavailable"
        : "bonding-error",
      error instanceof Error ? error.message : STRUCTURE_PARSE_ERROR_MESSAGE,
    );
  }, [setPreviewError]);

  const runSceneUpdate = useCallback(async (
    expectedSessionId: number,
    request: (signal: AbortSignal) => Promise<SceneSpec>,
    commit: (current: LoadedPreviewSession, nextScene: SceneSpec) => LoadedPreviewSession,
    failurePolicy: SceneUpdateFailurePolicy = {},
  ): Promise<SceneSpec | null> => {
    if (
      isLoadingStructureRef.current ||
      expectedSessionId !== structureSessionIdRef.current
    ) {
      return null;
    }

    setConnectivityStatus("loading");
    setConnectivityRetryable(false);
    setErrorMessage(null);

    const outcome = await requestRunner.run(request);
    if (
      isLoadingStructureRef.current ||
      expectedSessionId !== structureSessionIdRef.current
    ) {
      return null;
    }
    if (outcome.status === "success") {
      const nextScene = outcome.value;
      setSession((current) =>
        current && current.sessionId === expectedSessionId
          ? commit(current, nextScene)
          : current,
      );
      setConnectivityStatus("ready");
      return nextScene;
    }
    if (outcome.status === "error") {
      handleConnectivityFailure(outcome.error, failurePolicy);
    }
    return null;
  }, [handleConnectivityFailure, requestRunner, setErrorMessage]);

  const resolveSessionFile = useCallback(
    async (
      activeSession: LoadedPreviewSession,
      signal: AbortSignal,
    ): Promise<File> => {
      if (activeSession.file) {
        return activeSession.file;
      }
      if (!activeSession.launchToken) {
        throw new StructurePreviewError(
          BACKEND_UNAVAILABLE_MESSAGE,
          "backend-unavailable",
        );
      }
      const fetched = await fetchLaunchSessionFile(
        activeSession.launchToken,
        activeSession.fileName,
        signal,
      );
      if (fetched.size > MAX_STRUCTURE_UPLOAD_BYTES) {
        throw new StructurePreviewError(
          STRUCTURE_FILE_TOO_LARGE_MESSAGE,
          "preview-failed",
        );
      }
      setSession((current) =>
        current && current.sessionId === activeSession.sessionId
          ? { ...current, file: fetched, launchToken: null }
          : current,
      );
      return fetched;
    },
    [],
  );

  const requestConnectivity = useCallback(async (intent: ConnectivityIntent = "preserve") => {
    if (
      isLoadingStructureRef.current ||
      previewStatus === "loading" ||
      (!session?.file && !session?.launchToken) ||
      session.sessionId !== structureSessionIdRef.current ||
      connectivityStatus === "loading"
    ) {
      return false;
    }
    if (session.scene.connectivity === "ready") return true;
    setConnectivityIntent(intent);

    const profile = session.bondingMode === CUSTOM_BONDING_MODE
      ? session.customBondingProfile
      : null;
    const nextScene = await runSceneUpdate(
      session.sessionId,
      async (signal) => {
        const file = await resolveSessionFile(session, signal);
        return uploadStructurePreview(file, {
          bondAlgorithm: profile?.baseAlgorithm ?? (session.bondingMode as BondAlgorithm),
          cutoffOverrides: profile?.cutoffOverrides,
          includeConnectivity: true,
          signal,
        });
      },
      (current, scene) => ({ ...current, scene }),
      { allowRetry: true },
    );
    if (nextScene) {
      onBondAlgorithmSceneLoaded(nextScene, {
        customProfile: profile,
        mode: session.bondingMode,
      });
      return true;
    }
    return false;
  }, [
    connectivityStatus,
    onBondAlgorithmSceneLoaded,
    previewStatus,
    resolveSessionFile,
    runSceneUpdate,
    session,
  ]);

  const handleBondAlgorithmChange = useCallback(
    async (nextBondingMode: BondingMode) => {
      if (isLoadingStructureRef.current || previewStatus === "loading") {
        return;
      }
      if (!session?.file && !session?.launchToken) {
        if (scene) {
          setPreviewError("backend-unavailable", BACKEND_UNAVAILABLE_MESSAGE);
        }
        return;
      }
      if (session.sessionId !== structureSessionIdRef.current) {
        return;
      }

      const nextProfile =
        nextBondingMode === CUSTOM_BONDING_MODE
          ? session.customBondingProfile
          : null;
      if (nextBondingMode === CUSTOM_BONDING_MODE && !nextProfile) return;

      setConnectivityIntent("preserve");
      const nextScene = await runSceneUpdate(
        session.sessionId,
        async (signal) => {
          const file = await resolveSessionFile(session, signal);
          return uploadStructurePreview(file, {
            bondAlgorithm:
              nextProfile?.baseAlgorithm ?? (nextBondingMode as BondAlgorithm),
            cutoffOverrides: nextProfile?.cutoffOverrides,
            includeConnectivity: true,
            signal,
          });
        },
        (current, nextScene) => ({
          ...current,
          bondingMode: nextBondingMode,
          customBondingProfile:
            nextBondingMode === CUSTOM_BONDING_MODE ? nextProfile : null,
          scene: nextScene,
        }),
        { connectivityStatus: session.scene.connectivity },
      );
      if (nextScene) {
        onBondAlgorithmSceneLoaded(nextScene, {
          customProfile:
            nextBondingMode === CUSTOM_BONDING_MODE ? nextProfile : null,
          mode: nextBondingMode,
        });
      }
    },
    [
      onBondAlgorithmSceneLoaded,
      previewStatus,
      resolveSessionFile,
      runSceneUpdate,
      scene,
      session,
      setPreviewError,
    ],
  );

  const handleBondCutoffOverridesChange = useCallback(
    async (cutoffOverrides: Record<string, BondCutoffRange>) => {
      if (isLoadingStructureRef.current || previewStatus === "loading") {
        return false;
      }
      if (!session?.file && !session?.launchToken) {
        if (scene) {
          setPreviewError("backend-unavailable", BACKEND_UNAVAILABLE_MESSAGE);
        }
        return false;
      }
      if (session.sessionId !== structureSessionIdRef.current) {
        return false;
      }

      const baseAlgorithm =
        session.bondingMode === CUSTOM_BONDING_MODE
          ? session.customBondingProfile?.baseAlgorithm ?? DEFAULT_BOND_ALGORITHM
          : session.bondingMode;
      const hasOverrides = Object.keys(cutoffOverrides).length > 0;
      const nextProfile = hasOverrides
        ? { baseAlgorithm, cutoffOverrides }
        : null;
      const nextMode: BondingMode = hasOverrides ? CUSTOM_BONDING_MODE : baseAlgorithm;

      setConnectivityIntent("preserve");
      const nextScene = await runSceneUpdate(
        session.sessionId,
        async (signal) => {
          const file = await resolveSessionFile(session, signal);
          return uploadStructurePreview(file, {
            bondAlgorithm: baseAlgorithm,
            cutoffOverrides: nextProfile?.cutoffOverrides,
            includeConnectivity: true,
            signal,
          });
        },
        (current, nextScene) => ({
          ...current,
          bondingMode: nextMode,
          customBondingProfile: nextProfile,
          scene: nextScene,
        }),
        { connectivityStatus: session.scene.connectivity },
      );
      if (nextScene) {
        onBondAlgorithmSceneLoaded(nextScene, {
          customProfile: nextProfile,
          mode: nextMode,
        });
        return true;
      }
      return false;
    },
    [
      onBondAlgorithmSceneLoaded,
      previewStatus,
      resolveSessionFile,
      runSceneUpdate,
      scene,
      session,
      setPreviewError,
    ],
  );

  const handleResetAllSettings = useCallback(async () => {
    if (
      !scene ||
      !session ||
      isLoadingStructureRef.current ||
      previewStatus === "loading" ||
      connectivityStatus === "loading" ||
      session.sessionId !== structureSessionIdRef.current
    ) {
      return;
    }

    const defaultBondAlgorithm = session.defaultBondAlgorithm;

    if (
      (bondingMode === defaultBondAlgorithm && customBondingProfile === null) ||
      (!session.file && !session.launchToken)
    ) {
      setSession((current) =>
        current && current.sessionId === session.sessionId
          ? {
              ...current,
              bondingMode: current.defaultBondAlgorithm,
              customBondingProfile: null,
            }
          : current,
      );
      setPreviewStatus("ready");
      onResetAll(scene);
      return;
    }

    setConnectivityIntent("preserve");

    const nextScene = await runSceneUpdate(
      session.sessionId,
      async (signal) => {
        const file = await resolveSessionFile(session, signal);
        return uploadStructurePreview(file, {
          bondAlgorithm: defaultBondAlgorithm,
          includeConnectivity: true,
          signal,
        });
      },
      (current, nextScene) => ({
        ...current,
        bondingMode: current.defaultBondAlgorithm,
        customBondingProfile: null,
        scene: nextScene,
      }),
      { connectivityStatus: session.scene.connectivity },
    );
    if (nextScene) {
      onResetAll(nextScene);
    }
  }, [
    bondingMode,
    connectivityStatus,
    customBondingProfile,
    onResetAll,
    previewStatus,
    resolveSessionFile,
    runSceneUpdate,
    scene,
    session,
  ]);

  const errorTitle = useMemo(
    () =>
      errorMessage === BACKEND_UNAVAILABLE_MESSAGE
        ? BACKEND_UNAVAILABLE_TITLE
        : "Unsupported file",
    [errorMessage],
  );

  return {
    bondAlgorithm: bondingMode,
    customBondingProfile,
    connectivityIntent,
    connectivityRetryable,
    connectivityStatus,
    errorKind,
    errorMessage,
    errorTitle,
    handleBondAlgorithmChange,
    handleBondCutoffOverridesChange,
    handleFileChange,
    handleOpenFile,
    handleResetAllSettings,
    requestConnectivity,
    previewStatus,
    scene,
    selectedFileName,
    setErrorMessage,
  };
}
