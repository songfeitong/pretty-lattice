import {
  DEFAULT_BOND_ALGORITHM,
  defaultBondAlgorithmForScene,
  type SceneSpec,
} from "../api/scene";
import { createDefaultStyle, type StyleState } from "./appearance";
import type { BondingMode, CustomBondingProfile } from "./bondObjects";
import type { CrystalCameraState } from "./crystalCameraState";
import {
  createDefaultComponentOpacity,
  createDefaultComponentVisibility,
  type ComponentOpacityState,
  type ComponentVisibilityState,
} from "./displayState";
import {
  createDefaultExportSettings,
  type ExportSettingsState,
  type MeshQuality,
} from "./exportSettings";
import {
  DEFAULT_SHOW_CRYSTAL_AXIS_LABELS,
  DEFAULT_STRUCTURE_LINE_WIDTH,
  DEFAULT_UNIT_CELL_LINE_STYLE,
  defaultPreviewMeshQualityForScene,
  type StructureLineWidthState,
  type UnitCellLineStyle,
} from "./rendering";
import {
  DEFAULT_DRAG_SENSITIVITY,
  DEFAULT_LIGHT_STRENGTH,
  DEFAULT_MOUSE_INERTIA,
  clampDragSensitivity,
  clampLightStrength,
  type InteractionMode,
} from "./viewState";

export interface FigureBondingState {
  mode: BondingMode;
  customProfile: CustomBondingProfile | null;
}

export interface FigureDisplayState {
  opacity: ComponentOpacityState;
  showCrystalAxisLabels: boolean;
  structureLineWidth: StructureLineWidthState;
  unitCellLineStyle: UnitCellLineStyle;
  visibility: ComponentVisibilityState;
}

export interface FigureLightingState {
  strength: number;
}

/**
 * Canonical, 100% JSON-serializable figure specification state.
 * Contains only user-authored figure state (no runtime caches, Sets, Maps, or refs).
 */
export interface FigureDocumentState {
  bonding: FigureBondingState;
  camera: CrystalCameraState;
  display: FigureDisplayState;
  export: ExportSettingsState;
  lighting: FigureLightingState;
  style: StyleState;
}

/**
 * Viewport interaction & preview-only settings that do not affect exported figure content.
 */
export interface PreviewSettingsState {
  dragSensitivity: number;
  interactionLocked: boolean;
  interactionMode: InteractionMode;
  mouseInertia: boolean;
  previewMeshQuality: MeshQuality;
  showFpsOverlay: boolean;
}

const FALLBACK_CRYSTAL_CAMERA_STATE: CrystalCameraState = {
  direct: [0, 0, 1],
  primary: "outward",
  reciprocal: [0, 1, 0],
  rollDegrees: 0,
  secondary: "upward",
};

export function createDefaultFigureBondingState(
  scene: SceneSpec | null = null,
): FigureBondingState {
  return {
    customProfile: null,
    mode: scene ? defaultBondAlgorithmForScene(scene) : DEFAULT_BOND_ALGORITHM,
  };
}

export function createDefaultFigureDisplayState(
  scene: SceneSpec | null = null,
): FigureDisplayState {
  return {
    opacity: createDefaultComponentOpacity(),
    showCrystalAxisLabels: DEFAULT_SHOW_CRYSTAL_AXIS_LABELS,
    structureLineWidth: { ...DEFAULT_STRUCTURE_LINE_WIDTH },
    unitCellLineStyle: DEFAULT_UNIT_CELL_LINE_STYLE,
    visibility: createDefaultComponentVisibility(scene),
  };
}

export function createDefaultFigureLightingState(): FigureLightingState {
  return {
    strength: DEFAULT_LIGHT_STRENGTH,
  };
}

export function createDefaultFigureDocumentState(
  scene: SceneSpec | null = null,
  camera: CrystalCameraState = FALLBACK_CRYSTAL_CAMERA_STATE,
): FigureDocumentState {
  return {
    bonding: createDefaultFigureBondingState(scene),
    camera: {
      ...camera,
      direct: [...camera.direct],
      reciprocal: [...camera.reciprocal],
    },
    display: createDefaultFigureDisplayState(scene),
    export: createDefaultExportSettings(),
    lighting: createDefaultFigureLightingState(),
    style: createDefaultStyle(),
  };
}

export function createDefaultPreviewSettingsState(
  scene: Pick<SceneSpec, "summary"> | null = null,
): PreviewSettingsState {
  return {
    dragSensitivity: DEFAULT_DRAG_SENSITIVITY,
    interactionLocked: false,
    interactionMode: "trackball",
    mouseInertia: DEFAULT_MOUSE_INERTIA,
    previewMeshQuality: defaultPreviewMeshQualityForScene(scene),
    showFpsOverlay: false,
  };
}

export function setFigureLightStrength(
  lighting: FigureLightingState,
  strength: number,
): FigureLightingState {
  return {
    ...lighting,
    strength: clampLightStrength(strength),
  };
}

export function setPreviewDragSensitivity(
  settings: PreviewSettingsState,
  dragSensitivity: number,
): PreviewSettingsState {
  return {
    ...settings,
    dragSensitivity: clampDragSensitivity(dragSensitivity),
  };
}

export function setPreviewInteractionLocked(
  settings: PreviewSettingsState,
  interactionLocked: boolean,
): PreviewSettingsState {
  return {
    ...settings,
    interactionLocked,
  };
}

export function setPreviewInteractionMode(
  settings: PreviewSettingsState,
  interactionMode: InteractionMode,
): PreviewSettingsState {
  return {
    ...settings,
    interactionMode,
  };
}

export function setPreviewMouseInertia(
  settings: PreviewSettingsState,
  mouseInertia: boolean,
): PreviewSettingsState {
  return {
    ...settings,
    mouseInertia,
  };
}

export function setPreviewMeshQuality(
  settings: PreviewSettingsState,
  previewMeshQuality: MeshQuality,
): PreviewSettingsState {
  return {
    ...settings,
    previewMeshQuality,
  };
}

export function setPreviewShowFpsOverlay(
  settings: PreviewSettingsState,
  showFpsOverlay: boolean,
): PreviewSettingsState {
  return {
    ...settings,
    showFpsOverlay,
  };
}
