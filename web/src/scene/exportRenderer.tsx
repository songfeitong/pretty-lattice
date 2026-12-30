import {
  createRoot,
  extend,
  type Catalogue,
  type ReconcilerRoot,
  type RootState,
} from "@react-three/fiber";
import { Component, type ReactNode, useEffect } from "react";
import * as THREE from "three";
import { OrthographicCamera, Quaternion, Vector3 } from "three";

import type { AtomSpec, SceneSpec } from "../api/scene";
import {
  assertExportCanvasSize,
  awaitDocumentFontsReady,
  canvasToRasterBlob,
  copyCanvas,
  downsampleCanvas,
} from "../export/rasterCanvas";
import type {
  ComponentOpacityState,
  ExportMeshQuality,
  ExportSupersampling,
  StyleState,
  StructureLineWidthState,
  UnitCellLineStyle,
} from "../model";
import {
  applyCameraPoseSnapshot,
  type CameraPoseSnapshot,
} from "./cameraPose";
import { EXPORT_SCENE_MESH_DETAIL_PRESETS } from "./StructureSceneObjects";
import { ExportSceneContent } from "./ExportSceneContent";
import { CameraHeadlight } from "./CameraHeadlight";
import { MaterialPresetLights } from "./MaterialPresetLights";
import { computeSceneLayout } from "./sceneLayout";
import {
  applyOrthographicExportFrame,
  computeStructureExportFramePlan,
  type StructureExportFramePlan,
} from "./exportFrame";
import {
  resolveStructureMaterialFamiliesForStyle,
  resolveStructureMaterialFamilyForStyle,
} from "./materialPresetResolver";
import { PREVIEW_AMBIENT_LIGHT_INTENSITY } from "./renderAppearance";
import { EXPORT_RENDERER_PARAMETERS } from "./rendererParameters";
import { StaticOrientationGizmoScene } from "./OrientationGizmo";
import {
  ORIENTATION_GIZMO_CAMERA_POSITION,
  ORIENTATION_GIZMO_CONE_LENGTH,
  ORIENTATION_GIZMO_CONE_RADIUS,
  ORIENTATION_GIZMO_LABEL_DISTANCE,
  ORIENTATION_GIZMO_LABEL_FONT_SIZE,
  ORIENTATION_GIZMO_LABEL_SCALE,
  ORIENTATION_GIZMO_LABEL_TEXTURE_SIZE,
  ORIENTATION_GIZMO_ORIGIN_SPHERE_RADIUS,
  ORIENTATION_GIZMO_SCALE,
  ORIENTATION_GIZMO_SHAFT_LENGTH,
  ORIENTATION_GIZMO_ZOOM_PER_CANVAS_PIXEL,
  computeOrientationGizmoAxes,
  type OrientationGizmoAxisSpec,
} from "./orientationGizmoMath";

export const STRUCTURE_LINE_WIDTH_REFERENCE_RATIO = 0.001;
export const STRUCTURE_LINE_WIDTH_MIN_PIXELS = 1;

export interface RasterExportCanvas {
  canvas: HTMLCanvasElement;
  contentBounds?: RasterExportBounds;
  height: number;
  textItems?: RasterExportTextItem[];
  width: number;
}

export interface RasterExportImage {
  blob: Blob;
  contentBounds?: RasterExportBounds;
  height: number;
  textItems?: RasterExportTextItem[];
  width: number;
}

export type RasterExportImageFormat = "jpg" | "png";

export interface RasterExportBounds {
  height: number;
  maxX: number;
  maxY: number;
  minX: number;
  minY: number;
  width: number;
}

export interface RasterExportTextItem {
  fontStyle?: "italic" | "normal";
  fontWeight?: number;
  label: string;
  size: number;
  x: number;
  y: number;
}

export interface RenderStructureCanvasOptions {
  backgroundColor: string | null;
  cameraPose: CameraPoseSnapshot;
  colorSourceAtoms?: readonly AtomSpec[];
  componentOpacity: ComponentOpacityState;
  height: number;
  lightStrength: number;
  meshQuality: ExportMeshQuality;
  scene: SceneSpec;
  showAtoms: boolean;
  showUnitCell: boolean;
  style: StyleState;
  structureLineWidth: StructureLineWidthState;
  supersampling: ExportSupersampling;
  unitCellLineColor?: string;
  unitCellLineStyle: UnitCellLineStyle;
  width: number;
}

export interface RenderStructureRasterOptions extends RenderStructureCanvasOptions {
  imageFormat: RasterExportImageFormat;
}

export interface RenderCrystalAxesCanvasOptions {
  cameraPose: CameraPoseSnapshot;
  cellVectors: SceneSpec["cell"]["vectors"];
  cropPaddingRatio?: number;
  includeLabelTextItems?: boolean;
  labelColor?: string;
  labelHaloColor?: string;
  showLabelHalo?: boolean;
  showLabels?: boolean;
  size: number;
  supersampling: ExportSupersampling;
}

export interface RenderCrystalAxesRasterOptions extends RenderCrystalAxesCanvasOptions {
  backgroundColor: string | null;
  imageFormat: RasterExportImageFormat;
}

interface PooledOffscreenExportRenderer {
  canvas: HTMLCanvasElement;
  contextLost: boolean;
  disposed: boolean;
  onContextLost: () => void;
  precreatedGl: THREE.WebGLRenderer | null;
  root: ReconcilerRoot<HTMLCanvasElement>;
  rootState: RootState | null;
}

export interface OffscreenExportRendererRuntime {
  createRoot: (canvas: HTMLCanvasElement) => ReconcilerRoot<HTMLCanvasElement>;
  createWebGLRenderer?: (
    canvas: HTMLCanvasElement,
    parameters: typeof EXPORT_RENDERER_PARAMETERS,
  ) => THREE.WebGLRenderer;
  extend: typeof extend;
  renderTimeoutMs: number;
}

const DEFAULT_OFFSCREEN_RENDER_TIMEOUT_MS = 15_000;

let offscreenRendererRuntime: OffscreenExportRendererRuntime = {
  createRoot,
  extend,
  renderTimeoutMs: DEFAULT_OFFSCREEN_RENDER_TIMEOUT_MS,
};

let pooledOffscreenRenderer: PooledOffscreenExportRenderer | null = null;
const pendingDisposalRenderers = new Set<PooledOffscreenExportRenderer>();
let offscreenRenderQueue: Promise<void> = Promise.resolve();
let offscreenRenderNonce = 0;
let lastOffscreenWebGLRendererInfo: string | null = null;

export function getLastOffscreenWebGLRendererInfo(): string | null {
  return lastOffscreenWebGLRendererInfo;
}

export function resetLastOffscreenWebGLRendererInfo(): void {
  lastOffscreenWebGLRendererInfo = null;
}

function readWebGLRendererString(gl: THREE.WebGLRenderer | null | undefined): string | null {
  try {
    const context = gl?.getContext?.();
    if (!context || typeof context.getParameter !== "function") {
      return null;
    }
    const debugInfo =
      typeof context.getExtension === "function"
        ? context.getExtension("WEBGL_debug_renderer_info")
        : null;
    if (debugInfo) {
      const unmasked = context.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
      if (typeof unmasked === "string" && unmasked.trim().length > 0) {
        return unmasked.trim();
      }
    }
    const renderer = context.getParameter(context.RENDERER);
    return typeof renderer === "string" && renderer.trim().length > 0
      ? renderer.trim()
      : null;
  } catch {
    return null;
  }
}

export function setOffscreenExportRendererRuntimeForTesting(
  overrides: Partial<OffscreenExportRendererRuntime> | null,
): void {
  offscreenRendererRuntime = overrides
    ? {
        createRoot: overrides.createRoot ?? createRoot,
        createWebGLRenderer: overrides.createWebGLRenderer,
        extend: overrides.extend ?? extend,
        renderTimeoutMs:
          overrides.renderTimeoutMs ?? DEFAULT_OFFSCREEN_RENDER_TIMEOUT_MS,
      }
    : {
        createRoot,
        extend,
        renderTimeoutMs: DEFAULT_OFFSCREEN_RENDER_TIMEOUT_MS,
      };
}

function enqueueOffscreenRender<T>(task: () => Promise<T>): Promise<T> {
  const result = offscreenRenderQueue.then(task, task);
  offscreenRenderQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function ensureThreeCatalogueExtended(): void {
  // Standalone createRoot() never mounts <Canvas>, so register the THREE
  // namespace idempotently before rendering any offscreen scene.
  offscreenRendererRuntime.extend(THREE as unknown as Catalogue);
}

function isRendererContextLost(
  entry: PooledOffscreenExportRenderer,
  state: RootState | null = entry.rootState,
): boolean {
  if (entry.contextLost) {
    return true;
  }

  const glContext = state?.gl?.getContext?.();
  return Boolean(glContext?.isContextLost?.());
}

function assertRendererContextAlive(
  entry: PooledOffscreenExportRenderer,
  state: RootState | null = entry.rootState,
): void {
  if (isRendererContextLost(entry, state)) {
    entry.contextLost = true;
    throw new Error("Offscreen WebGL context was lost during export.");
  }
}

function assertDrawingBufferSize(
  gl: THREE.WebGLRenderer | null | undefined,
  expectedWidth: number,
  expectedHeight: number,
): void {
  const context = gl?.getContext?.();
  if (!context) {
    return;
  }

  const actualWidth = context.drawingBufferWidth;
  const actualHeight = context.drawingBufferHeight;
  if (
    typeof actualWidth === "number" &&
    Number.isFinite(actualWidth) &&
    typeof actualHeight === "number" &&
    Number.isFinite(actualHeight) &&
    (actualWidth !== expectedWidth || actualHeight !== expectedHeight)
  ) {
    throw new Error(
      `Offscreen WebGL drawing buffer was truncated from ${expectedWidth}x${expectedHeight} to ${actualWidth}x${actualHeight}. Reduce the export dimensions or supersampling (e.g. 2x).`,
    );
  }
}

function disposePooledRendererEntry(entry: PooledOffscreenExportRenderer): void {
  if (entry.disposed) {
    return;
  }

  entry.disposed = true;
  if (pooledOffscreenRenderer === entry) {
    pooledOffscreenRenderer = null;
  }
  pendingDisposalRenderers.delete(entry);
  entry.canvas.removeEventListener("webglcontextlost", entry.onContextLost);

  const gl = entry.rootState?.gl ?? entry.precreatedGl;
  try {
    entry.root.unmount();
  } finally {
    // R3F delays forceContextLoss via setTimeout(500) and skips gl.dispose(),
    // so explicitly release WebGL resources synchronously here.
    gl?.renderLists?.dispose?.();
    gl?.dispose?.();
    gl?.forceContextLoss?.();
  }
}

function disposePendingRenderers(): void {
  for (const entry of Array.from(pendingDisposalRenderers)) {
    disposePooledRendererEntry(entry);
  }
}

function getOrCreatePooledOffscreenRenderer(): PooledOffscreenExportRenderer {
  ensureThreeCatalogueExtended();
  disposePendingRenderers();

  if (pooledOffscreenRenderer) {
    if (isRendererContextLost(pooledOffscreenRenderer)) {
      disposePooledRendererEntry(pooledOffscreenRenderer);
    } else {
      return pooledOffscreenRenderer;
    }
  }

  const canvas = document.createElement("canvas");
  // Initialize WebGLRenderer before createRoot(canvas) when using real R3F so
  // WebGL creation failures never leave an uninitialized entry stuck in R3F _roots.
  let precreatedGl: THREE.WebGLRenderer | null = null;
  if (offscreenRendererRuntime.createWebGLRenderer) {
    precreatedGl = offscreenRendererRuntime.createWebGLRenderer(
      canvas,
      EXPORT_RENDERER_PARAMETERS,
    );
  } else if (offscreenRendererRuntime.createRoot === createRoot) {
    precreatedGl = new THREE.WebGLRenderer({
      canvas,
      ...EXPORT_RENDERER_PARAMETERS,
    });
  }

  let root: ReconcilerRoot<HTMLCanvasElement>;
  try {
    root = offscreenRendererRuntime.createRoot(canvas);
  } catch (error) {
    precreatedGl?.renderLists?.dispose?.();
    precreatedGl?.dispose?.();
    precreatedGl?.forceContextLoss?.();
    throw error;
  }

  const pooled: PooledOffscreenExportRenderer = {
    canvas,
    contextLost: false,
    disposed: false,
    onContextLost: () => {
      pooled.contextLost = true;
      if (pooledOffscreenRenderer === pooled) {
        pooledOffscreenRenderer = null;
      }
      if (!pooled.disposed) {
        pendingDisposalRenderers.add(pooled);
        void enqueueOffscreenRender(async () => {
          disposePooledRendererEntry(pooled);
        });
      }
    },
    precreatedGl,
    root,
    rootState: null,
  };
  canvas.addEventListener("webglcontextlost", pooled.onContextLost);
  pooledOffscreenRenderer = pooled;
  return pooled;
}

interface ExportRenderErrorBoundaryProps {
  children: ReactNode;
  onError: (error: unknown) => void;
}

interface ExportRenderErrorBoundaryState {
  hasError: boolean;
}

class ExportRenderErrorBoundary extends Component<
  ExportRenderErrorBoundaryProps,
  ExportRenderErrorBoundaryState
> {
  state: ExportRenderErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ExportRenderErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown) {
    this.props.onError(error);
  }

  render() {
    if (this.state.hasError) {
      return null;
    }

    return this.props.children;
  }
}

async function renderIntoPooledRoot(
  pooled: PooledOffscreenExportRenderer,
  element: ReactNode,
): Promise<RootState> {
  const nonce = ++offscreenRenderNonce;
  let settled = false;
  let capturedError: unknown = null;
  let hasCapturedError = false;
  let resolveReady: (() => void) | null = null;
  let rejectReady: ((error: unknown) => void) | null = null;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
  };

  const settleResolve = () => {
    if (hasCapturedError) {
      return;
    }
    if (settled) {
      return;
    }
    settled = true;
    clearTimer();
    resolveReady?.();
  };

  const settleReject = (error: unknown) => {
    if (!hasCapturedError) {
      hasCapturedError = true;
      capturedError = error;
    }
    if (settled) {
      return;
    }
    settled = true;
    clearTimer();
    rejectReady?.(error);
  };

  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
    timeoutId = setTimeout(() => {
      settleReject(
        new Error("Offscreen export render timed out before committing."),
      );
    }, offscreenRendererRuntime.renderTimeoutMs);
  });

  let store;
  try {
    store = pooled.root.render(
      <ExportRenderErrorBoundary key={nonce} onError={settleReject}>
        {element}
        <RenderReady key={nonce} onReady={settleResolve} />
      </ExportRenderErrorBoundary>,
    );
  } catch (error) {
    settleReject(error);
    throw error;
  }

  await ready;
  if (hasCapturedError) {
    throw capturedError;
  }
  return pooled.rootState ?? store.getState();
}

async function withPooledOffscreenRenderer<T>(
  configureOptions: Parameters<ReconcilerRoot<HTMLCanvasElement>["configure"]>[0],
  element: ReactNode,
  renderFrame: (pooled: PooledOffscreenExportRenderer, state: RootState) => T,
): Promise<T> {
  const pooled = getOrCreatePooledOffscreenRenderer();
  let state: RootState | null = null;
  let failed = false;

  try {
    await pooled.root.configure({
      ...configureOptions,
      gl: pooled.precreatedGl ?? configureOptions?.gl,
      onCreated: (createdState) => {
        pooled.rootState = createdState;
        lastOffscreenWebGLRendererInfo = readWebGLRendererString(createdState.gl);
        configureOptions?.onCreated?.(createdState);
      },
    });
    assertRendererContextAlive(pooled, pooled.rootState);
    if (pooled.rootState?.scene) {
      pooled.rootState.scene.fog = null;
      pooled.rootState.scene.background = null;
    }

    state = await renderIntoPooledRoot(pooled, element);
    assertRendererContextAlive(pooled, state);

    lastOffscreenWebGLRendererInfo = readWebGLRendererString(state.gl);

    const output = renderFrame(pooled, state);
    assertRendererContextAlive(pooled, state);
    return output;
  } catch (error) {
    failed = true;
    disposePooledRendererEntry(pooled);
    throw error;
  } finally {
    if (!failed && !pooled.disposed) {
      if (isRendererContextLost(pooled, state)) {
        disposePooledRendererEntry(pooled);
      } else {
        try {
          await renderIntoPooledRoot(pooled, null);
          const cleanupState = state ?? pooled.rootState;
          if (cleanupState?.scene) {
            cleanupState.scene.fog = null;
            cleanupState.scene.background = null;
            cleanupState.gl.setScissorTest?.(false);
            cleanupState.gl.setClearColor("#000000", 0);
            cleanupState.gl.resetState?.();
          }
          if (isRendererContextLost(pooled, state)) {
            disposePooledRendererEntry(pooled);
          }
        } catch {
          disposePooledRendererEntry(pooled);
        }
      }
    }
  }
}

export async function disposeOffscreenExportRenderer(): Promise<void> {
  await enqueueOffscreenRender(async () => {
    if (pooledOffscreenRenderer) {
      disposePooledRendererEntry(pooledOffscreenRenderer);
    }
    disposePendingRenderers();
    resetLastOffscreenWebGLRendererInfo();
  });
}

export async function renderStructureRasterCanvas({
  backgroundColor,
  cameraPose,
  colorSourceAtoms,
  componentOpacity,
  height,
  lightStrength,
  meshQuality,
  scene,
  showAtoms,
  showUnitCell,
  style,
  structureLineWidth,
  supersampling,
  unitCellLineColor,
  unitCellLineStyle,
  width,
}: RenderStructureCanvasOptions): Promise<RasterExportCanvas> {
  const renderWidth = width * supersampling;
  const renderHeight = height * supersampling;
  assertExportCanvasSize(renderWidth, renderHeight, "structure");

  const layout = computeSceneLayout(scene, style.atomRadiusModel);
  const materialFamily = resolveStructureMaterialFamilyForStyle(style);
  const materialFamilies = resolveStructureMaterialFamiliesForStyle(style);
  const exportFramePlan = computeStructureExportFramePlan({
    cameraPose,
    componentOpacity,
    height: renderHeight,
    groupPosition: layout.groupPosition,
    scene,
    showAtoms,
    showUnitCell,
    style,
    width: renderWidth,
  });
  const meshDetail = EXPORT_SCENE_MESH_DETAIL_PRESETS[meshQuality];
  const polyhedronEdgeLineWidthScale = structureLineWidthScale(
    exportFramePlan,
    supersampling,
    structureLineWidth.polyhedra,
  );
  const unitCellLineWidthScale = structureLineWidthScale(
    exportFramePlan,
    supersampling,
    structureLineWidth.unitCell,
  );

  const canvas = await renderOffscreenSceneCanvas({
    backgroundColor,
    width,
    height,
    supersampling,
    initialCamera: {
      far: Math.max(1000, layout.standardPose.distance + layout.span * 8),
      near: 0.01,
      position: layout.standardPose.cameraPosition,
      zoom: 1,
    },
    element: (
      <>
        <ExportSceneContent
          backgroundColor={backgroundColor}
          cameraPose={cameraPose}
          colorSourceAtoms={colorSourceAtoms}
          componentOpacity={componentOpacity}
          exportFramePlan={exportFramePlan}
          layout={layout}
          materialFamilies={materialFamilies}
          meshDetail={meshDetail}
          polyhedronEdgeLineWidthScale={polyhedronEdgeLineWidthScale}
          scene={scene}
          showAtoms={showAtoms}
          showUnitCell={showUnitCell}
          style={style}
          unitCellLineColor={unitCellLineColor}
          unitCellLineStyle={unitCellLineStyle}
          unitCellLineWidthScale={unitCellLineWidthScale}
        />
        <MaterialPresetLights
          headlightTarget={cameraPose.target}
          intensityScale={lightStrength}
          lighting={materialFamily.lighting}
        />
      </>
    ),
    configureFrame(state) {
      applyCameraPoseSnapshot(
        state.camera,
        cameraPose,
        layout.standardPose.distance,
        layout.span,
      );
      if (state.camera instanceof OrthographicCamera) {
        applyOrthographicExportFrame(state.camera, exportFramePlan);
      }
    },
  });
  return {
    canvas,
    contentBounds: structureFrameContentBounds(exportFramePlan, supersampling),
    height,
    width,
  };
}

export function renderOffscreenSceneCanvas({
  backgroundColor,
  configureFrame,
  element,
  height,
  initialCamera,
  supersampling,
  width,
}: {
  backgroundColor: string | null;
  configureFrame: (state: RootState) => void;
  element: ReactNode;
  height: number;
  initialCamera?: { position: [number, number, number]; near: number; far: number; zoom: number };
  supersampling: ExportSupersampling;
  width: number;
}): Promise<HTMLCanvasElement> {
  const renderWidth = width * supersampling;
  const renderHeight = height * supersampling;
  assertExportCanvasSize(renderWidth, renderHeight, "scene");

  return enqueueOffscreenRender(async () =>
    withPooledOffscreenRenderer(
      {
        camera: initialCamera,
        dpr: 1,
        frameloop: "never",
        gl: EXPORT_RENDERER_PARAMETERS,
        orthographic: true,
        size: { height: renderHeight, left: 0, top: 0, width: renderWidth },
      },
      element,
      (pooled, state) => {
        state.gl.setPixelRatio(1);
        state.gl.setSize(renderWidth, renderHeight, false);
        assertRendererContextAlive(pooled, state);
        assertDrawingBufferSize(state.gl, renderWidth, renderHeight);
        state.gl.setScissorTest?.(false);
        state.gl.setClearColor(backgroundColor ?? "#000000", backgroundColor ? 1 : 0);
        configureFrame(state);
        state.camera.updateMatrixWorld(true);
        state.scene.updateMatrixWorld(true);
        assertRendererContextAlive(pooled, state);
        state.advance(performance.now(), true);
        assertRendererContextAlive(pooled, state);
        return downsampleCanvas(pooled.canvas, width, height);
      },
    ),
  );
}

export async function renderStructureRasterImage(
  options: RenderStructureRasterOptions,
): Promise<RasterExportImage> {
  const rendered = await renderStructureRasterCanvas(options);
  const blob = await canvasToRasterBlob(
    rendered.canvas,
    options.imageFormat,
    options.backgroundColor,
  );
  return {
    blob,
    contentBounds: rendered.contentBounds,
    height: rendered.height,
    width: rendered.width,
  };
}

export function structureLineWidthScale(
  framePlan: StructureExportFramePlan,
  supersampling: number,
  baseLineWidth = 1,
): number {
  const referenceSize = structureFrameReferenceSize(framePlan, supersampling);
  const finalLineWidth = referenceSize
    ? Math.max(
        STRUCTURE_LINE_WIDTH_MIN_PIXELS,
        referenceSize * STRUCTURE_LINE_WIDTH_REFERENCE_RATIO,
      )
    : 2;

  return finalLineWidth * baseLineWidth * Math.max(1, supersampling);
}

export function structureFrameContentBounds(
  framePlan: StructureExportFramePlan,
  supersampling: number,
): RasterExportBounds | undefined {
  const bounds = framePlan.bounds;
  if (!bounds) {
    return undefined;
  }

  const minX =
    ((bounds.minX - framePlan.centerX) * framePlan.zoom + framePlan.width / 2) /
    supersampling;
  const maxX =
    ((bounds.maxX - framePlan.centerX) * framePlan.zoom + framePlan.width / 2) /
    supersampling;
  const minY =
    (framePlan.height / 2 - (bounds.maxY - framePlan.centerY) * framePlan.zoom) /
    supersampling;
  const maxY =
    (framePlan.height / 2 - (bounds.minY - framePlan.centerY) * framePlan.zoom) /
    supersampling;

  return {
    height: Math.max(0, maxY - minY),
    maxX,
    maxY,
    minX,
    minY,
    width: Math.max(0, maxX - minX),
  };
}

function structureFrameReferenceSize(
  framePlan: StructureExportFramePlan,
  supersampling: number,
): number | null {
  const bounds = structureFrameContentBounds(framePlan, supersampling);
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) {
    return null;
  }

  return Math.sqrt(bounds.width * bounds.height);
}

export function crystalAxisLabelFontSizePx(
  referenceSize: number,
  supersampling = 1,
): number {
  // Matches the exact 3D sprite glyph scale in OrientationGizmo.tsx:
  // sprite world height = LABEL_SCALE * ORIENTATION_GIZMO_SCALE,
  // rendered at zoom = referenceSize * supersampling * ORIENTATION_GIZMO_ZOOM_PER_CANVAS_PIXEL,
  // with glyph size = LABEL_FONT_SIZE / LABEL_TEXTURE_SIZE of the sprite quad.
  return (
    ORIENTATION_GIZMO_LABEL_SCALE *
    ORIENTATION_GIZMO_SCALE *
    (ORIENTATION_GIZMO_LABEL_FONT_SIZE / ORIENTATION_GIZMO_LABEL_TEXTURE_SIZE) *
    ORIENTATION_GIZMO_ZOOM_PER_CANVAS_PIXEL *
    referenceSize *
    supersampling
  );
}

export function computeCrystalAxesRenderCanvasSize({
  axes,
  cameraPose,
  cropPaddingRatio = 0.04,
  includeProjectedTextItems,
  showLabels,
  size,
  supersampling,
}: {
  axes: OrientationGizmoAxisSpec[];
  cameraPose: CameraPoseSnapshot;
  cropPaddingRatio?: number;
  includeProjectedTextItems: boolean;
  showLabels: boolean;
  size: number;
  supersampling: ExportSupersampling;
}): number {
  const inverseRotation = new Quaternion(...cameraPose.quaternion).normalize().invert();
  const arrowTipDistance =
    (ORIENTATION_GIZMO_SHAFT_LENGTH + ORIENTATION_GIZMO_CONE_LENGTH) *
    ORIENTATION_GIZMO_SCALE;
  const arrowTipPadding = ORIENTATION_GIZMO_CONE_RADIUS * ORIENTATION_GIZMO_SCALE;
  const labelDistance = ORIENTATION_GIZMO_LABEL_DISTANCE * ORIENTATION_GIZMO_SCALE;
  const labelPadding = ORIENTATION_GIZMO_LABEL_SCALE * 0.65 * ORIENTATION_GIZMO_SCALE;
  let maxWorldExtent = ORIENTATION_GIZMO_ORIGIN_SPHERE_RADIUS * ORIENTATION_GIZMO_SCALE;

  const rotatedDirection = new Vector3();
  for (const axis of axes) {
    rotatedDirection.set(...axis.direction).applyQuaternion(inverseRotation);
    const absX = Math.abs(rotatedDirection.x);
    const absY = Math.abs(rotatedDirection.y);

    maxWorldExtent = Math.max(
      maxWorldExtent,
      absX * arrowTipDistance + arrowTipPadding,
      absY * arrowTipDistance + arrowTipPadding,
    );

    if (showLabels || includeProjectedTextItems) {
      maxWorldExtent = Math.max(
        maxWorldExtent,
        absX * labelDistance + labelPadding,
        absY * labelDistance + labelPadding,
      );
    }
  }

  const zoom = size * supersampling * ORIENTATION_GIZMO_ZOOM_PER_CANVAS_PIXEL;
  const marginMultiplier = 1 + Math.max(0.1, cropPaddingRatio * 2);
  const halfCanvasPx = Math.ceil(maxWorldExtent * zoom * marginMultiplier) + 8 * supersampling;
  return Math.max(16, halfCanvasPx * 2);
}

export async function renderCrystalAxesRasterCanvas({
  cameraPose,
  cellVectors,
  cropPaddingRatio = 0.04,
  includeLabelTextItems,
  labelColor,
  labelHaloColor,
  showLabelHalo = true,
  showLabels = true,
  size,
  supersampling,
}: RenderCrystalAxesCanvasOptions): Promise<RasterExportCanvas> {
  const includeProjectedTextItems = includeLabelTextItems ?? !showLabels;
  const axes = computeOrientationGizmoAxes(cellVectors);
  const renderCanvasSize = computeCrystalAxesRenderCanvasSize({
    axes,
    cameraPose,
    cropPaddingRatio,
    includeProjectedTextItems,
    showLabels,
    size,
    supersampling,
  });
  assertExportCanvasSize(renderCanvasSize, renderCanvasSize, "crystal axes");

  const cameraZoom = size * supersampling * ORIENTATION_GIZMO_ZOOM_PER_CANVAS_PIXEL;

  return enqueueOffscreenRender(async () => {
    if (showLabels) {
      await awaitDocumentFontsReady();
    }

    return withPooledOffscreenRenderer(
      {
        camera: {
          far: 20,
          near: 0.1,
          position: ORIENTATION_GIZMO_CAMERA_POSITION,
          zoom: cameraZoom,
        },
        dpr: 1,
        frameloop: "never",
        gl: EXPORT_RENDERER_PARAMETERS,
        orthographic: true,
        size: {
          height: renderCanvasSize,
          left: 0,
          top: 0,
          width: renderCanvasSize,
        },
      },
      <>
        <ambientLight intensity={PREVIEW_AMBIENT_LIGHT_INTENSITY} />
        <StaticOrientationGizmoScene
          axes={axes}
          cameraPose={cameraPose}
          labelColor={labelColor}
          labelHaloColor={labelHaloColor}
          showLabelHalo={showLabelHalo}
          showLabels={showLabels}
        />
        <CameraHeadlight />
      </>,
      (pooled, state) => {
        state.scene.fog = null;
        state.gl.setPixelRatio(1);
        state.gl.setSize(renderCanvasSize, renderCanvasSize, false);
        assertRendererContextAlive(pooled, state);
        assertDrawingBufferSize(state.gl, renderCanvasSize, renderCanvasSize);
        state.gl.setScissorTest?.(false);
        state.gl.setClearColor("#000000", 0);
        state.camera.position.set(...ORIENTATION_GIZMO_CAMERA_POSITION);
        state.camera.up.set(0, 1, 0);
        state.camera.lookAt(0, 0, 0);
        if (state.camera instanceof OrthographicCamera) {
          state.camera.left = -renderCanvasSize / 2;
          state.camera.right = renderCanvasSize / 2;
          state.camera.top = renderCanvasSize / 2;
          state.camera.bottom = -renderCanvasSize / 2;
          state.camera.zoom = cameraZoom;
          state.camera.near = 0.1;
          state.camera.far = 20;
          state.camera.updateProjectionMatrix();
        }
        state.camera.updateMatrixWorld(true);
        state.scene.updateMatrixWorld(true);

        assertRendererContextAlive(pooled, state);
        state.advance(performance.now(), true);
        assertRendererContextAlive(pooled, state);

        const projectedTextItems = crystalAxisTextItems({
          axes,
          cameraPose,
          crop: {
            sourceX: 0,
            sourceY: 0,
          },
          referenceSize: size,
          renderCanvasSize,
          rootState: state,
          supersampling,
        });
        const cropped = cropTransparentCanvas(
          pooled.canvas,
          cropPaddingRatio,
          includeProjectedTextItems ? textBounds(projectedTextItems) : [],
        );
        const textItems = includeProjectedTextItems
          ? projectedTextItems.map((item) => ({
              ...item,
              size: item.size / supersampling,
              x: (item.x - cropped.crop.sourceX) / supersampling,
              y: (item.y - cropped.crop.sourceY) / supersampling,
            }))
          : undefined;
        const outputCanvas =
          supersampling === 1
            ? cropped.canvas === pooled.canvas
              ? copyCanvas(pooled.canvas)
              : cropped.canvas
            : downsampleCanvas(
                cropped.canvas,
                Math.max(1, Math.round(cropped.canvas.width / supersampling)),
                Math.max(1, Math.round(cropped.canvas.height / supersampling)),
              );

        return {
          canvas: outputCanvas,
          height: outputCanvas.height,
          textItems,
          width: outputCanvas.width,
        };
      },
    );
  });
}

export async function renderCrystalAxesRasterImage(
  options: RenderCrystalAxesRasterOptions,
): Promise<RasterExportImage> {
  const rendered = await renderCrystalAxesRasterCanvas(options);
  const blob = await canvasToRasterBlob(
    rendered.canvas,
    options.imageFormat,
    options.backgroundColor,
  );
  return {
    blob,
    height: rendered.height,
    textItems: rendered.textItems,
    width: rendered.width,
  };
}

function RenderReady({ onReady }: { onReady: () => void }) {
  // Run in passive useEffect so all sibling useLayoutEffect commits (and any
  // ErrorBoundary catches they trigger) settle before signaling readiness.
  useEffect(() => {
    onReady();
  }, [onReady]);

  return null;
}

function cropTransparentCanvas(
  sourceCanvas: HTMLCanvasElement,
  paddingRatio: number,
  extraBounds: Array<{ maxX: number; maxY: number; minX: number; minY: number }> = [],
) {
  const readableCanvas = document.createElement("canvas");
  readableCanvas.width = sourceCanvas.width;
  readableCanvas.height = sourceCanvas.height;
  const sourceContext = readableCanvas.getContext("2d", { willReadFrequently: true });
  if (!sourceContext) {
    throw new Error("Could not prepare the crystal axes crop canvas.");
  }

  sourceContext.drawImage(sourceCanvas, 0, 0);

  const image = sourceContext.getImageData(
    0,
    0,
    readableCanvas.width,
    readableCanvas.height,
  );
  const bounds = mergeBounds([
    alphaBounds(image.data, readableCanvas.width, readableCanvas.height),
    ...extraBounds,
  ]);
  if (!bounds) {
    return {
      canvas: sourceCanvas,
      crop: {
        sourceX: 0,
        sourceY: 0,
      },
    };
  }

  const contentWidth = bounds.maxX - bounds.minX + 1;
  const contentHeight = bounds.maxY - bounds.minY + 1;
  const padding = Math.max(
    1,
    Math.round(Math.max(contentWidth, contentHeight) * paddingRatio),
  );
  const sourceX = Math.max(0, Math.floor(bounds.minX - padding));
  const sourceY = Math.max(0, Math.floor(bounds.minY - padding));
  const sourceRight = Math.min(readableCanvas.width - 1, Math.ceil(bounds.maxX + padding));
  const sourceBottom = Math.min(readableCanvas.height - 1, Math.ceil(bounds.maxY + padding));
  const targetWidth = sourceRight - sourceX + 1;
  const targetHeight = sourceBottom - sourceY + 1;

  const outputCanvas = document.createElement("canvas");
  outputCanvas.width = targetWidth;
  outputCanvas.height = targetHeight;
  const outputContext = outputCanvas.getContext("2d");
  if (!outputContext) {
    throw new Error("Could not crop the crystal axes export canvas.");
  }

  outputContext.drawImage(
    readableCanvas,
    sourceX,
    sourceY,
    targetWidth,
    targetHeight,
    0,
    0,
    targetWidth,
    targetHeight,
  );
  return {
    canvas: outputCanvas,
    crop: {
      sourceX,
      sourceY,
    },
  };
}

function textBounds(textItems: RasterExportTextItem[]) {
  return textItems.map((item) => {
    const approximateWidth = item.label.length * item.size * 0.72;
    const approximateHeight = item.size;
    const minX = item.x - approximateWidth / 2;
    const maxX = item.x + approximateWidth / 2;
    const minY = item.y - approximateHeight / 2;
    const maxY = item.y + approximateHeight / 2;
    return {
      maxX,
      maxY,
      minX,
      minY,
    };
  });
}

function mergeBounds(
  bounds: Array<{ maxX: number; maxY: number; minX: number; minY: number } | null>,
) {
  const presentBounds = bounds.filter(
    (bound): bound is { maxX: number; maxY: number; minX: number; minY: number } =>
      bound !== null,
  );
  if (presentBounds.length === 0) {
    return null;
  }

  return presentBounds.reduce((merged, bound) => ({
    maxX: Math.max(merged.maxX, bound.maxX),
    maxY: Math.max(merged.maxY, bound.maxY),
    minX: Math.min(merged.minX, bound.minX),
    minY: Math.min(merged.minY, bound.minY),
  }));
}

export function crystalAxisTextItems({
  axes,
  cameraPose,
  crop,
  referenceSize,
  renderCanvasSize,
  rootState,
  supersampling,
}: {
  axes: OrientationGizmoAxisSpec[];
  cameraPose: CameraPoseSnapshot;
  crop: { sourceX: number; sourceY: number };
  referenceSize: number;
  renderCanvasSize: number;
  rootState: Pick<RootState, "camera">;
  supersampling: number;
}): RasterExportTextItem[] {
  const inverseRotation = new Quaternion(...cameraPose.quaternion).invert();
  const labelFontSize = crystalAxisLabelFontSizePx(referenceSize, supersampling);

  return axes.map((axis) => {
    const worldPosition = new Vector3(...axis.direction)
      .multiplyScalar(ORIENTATION_GIZMO_LABEL_DISTANCE * ORIENTATION_GIZMO_SCALE)
      .applyQuaternion(inverseRotation);
    const projected = worldPosition.project(rootState.camera);
    return {
      fontStyle: "italic",
      fontWeight: 500,
      label: axis.label,
      size: labelFontSize,
      x: ((projected.x + 1) / 2) * renderCanvasSize - crop.sourceX,
      y: ((1 - projected.y) / 2) * renderCanvasSize - crop.sourceY,
    };
  });
}

function alphaBounds(data: Uint8ClampedArray, width: number, height: number) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const alpha = data[(y * width + x) * 4 + 3] ?? 0;
      if (alpha === 0) {
        continue;
      }

      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }

  return maxX >= minX && maxY >= minY
    ? {
        maxX,
        maxY,
        minX,
        minY,
      }
    : null;
}
