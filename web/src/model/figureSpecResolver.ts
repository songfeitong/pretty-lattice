import {
  BOND_ALGORITHM_OPTIONS,
  DEFAULT_BOND_ALGORITHM,
  defaultBondAlgorithmForScene,
  type AtomRadiusModel,
  type BondAlgorithm,
  type BondCutoffRange,
  type SceneSpec,
} from "../api/scene";
import {
  applyCrystalCameraRoll,
  createDefaultCrystalCameraState,
  defaultSecondaryDirectionForPrimary,
  normalizeCoefficients,
  normalizeRollDegrees,
} from "../scene/crystalCamera";
import {
  baseColorSchemeForStyle,
  STYLE_FOG_AMOUNT_MAX,
  STYLE_FOG_AMOUNT_MIN,
  STYLE_FOG_START_MAX,
  STYLE_FOG_START_MIN,
  STYLE_SCALE_MAX,
  STYLE_SCALE_MIN,
  type BondColorMode,
  type CustomColormap,
  type StyleState,
} from "./appearance";
import { CUSTOM_BONDING_MODE } from "./bondObjects";
import { COLOR_SCHEMES, type ColorScheme } from "./colorSchemes";
import type {
  CrystalCameraBasis,
  CrystalCameraScreenDirection,
  CrystalCameraState,
} from "./crystalCameraState";
import type {
  ComponentOpacityState,
  ComponentVisibilityState,
} from "./displayState";
import {
  EXPORT_BACKGROUND_OPTIONS,
  EXPORT_FORMAT_OPTIONS,
  EXPORT_LEGEND_LAYOUT_OPTIONS,
  EXPORT_MESH_QUALITY_OPTIONS,
  EXPORT_SUPERSAMPLING_OPTIONS,
  validateExportSettings,
  type ExportBackground,
  type ExportComponentSelection,
  type ExportFormat,
  type ExportLegendLayout,
  type ExportMeshQuality,
  type ExportSettingsState,
  type ExportSupersampling,
} from "./exportSettings";
import {
  createDefaultFigureDocumentState,
  type FigureBondingState,
  type FigureDisplayState,
  type FigureDocumentState,
} from "./figureSpec";
import { MATERIAL_PRESETS, type MaterialPresetId } from "./materialPresets";
import {
  atomObjectStyleKey,
  clampAtomOpacity,
  clampAtomRadius,
  clampBondRadius,
  createDefaultObjectStyleState,
  CUSTOM_ATOM_RADIUS_MODEL,
  type AtomObjectStyleOverride,
  type BondFamilyStyleOverride,
  type BondStyleOverride,
  type ElementObjectStyleOverride,
  type ObjectStyleState,
} from "./objectStyles";
import {
  STRUCTURE_LINE_WIDTH_MAX,
  STRUCTURE_LINE_WIDTH_MIN,
  type StructureLineWidthState,
  type UnitCellLineStyle,
} from "./rendering";
import type { VectorTuple } from "./vector";
import { MAX_LIGHT_STRENGTH, MIN_LIGHT_STRENGTH } from "./viewState";

export type ElementStyleOverride = ElementObjectStyleOverride;
export type AtomStyleOverride = AtomObjectStyleOverride;

export interface FigureSpecSource {
  sha256: string;
}

export interface FigureSpecBonding {
  algorithm?: BondAlgorithm;
  cutoffs?: Record<string, BondCutoffRange>;
}

export interface FigureSpecCamera {
  standard?: true;
  view?: VectorTuple;
  plane?: VectorTuple;
  roll?: number;
  state?: CrystalCameraState;
}

export interface FigureSpecDisplay {
  visibility?: Partial<ComponentVisibilityState>;
  opacity?: Partial<ComponentOpacityState>;
  showCrystalAxisLabels?: boolean;
  unitCellLineStyle?: UnitCellLineStyle;
  structureLineWidth?: Partial<StructureLineWidthState>;
}

export interface FigureSpecStyle {
  materialPreset?: MaterialPresetId;
  colorScheme?: ColorScheme;
  distinctSimilarColors?: boolean;
  elementColors?: Record<string, string>;
  atomRadiusModel?: AtomRadiusModel;
  atomRadius?: number;
  bondThickness?: number;
  bondColorMode?: BondColorMode;
  bondUniformColor?: string;
  fogEnabled?: boolean;
  fogAffectsUnitCell?: boolean;
  fogStart?: number;
  fogAmount?: number;
  elements?: Record<string, Partial<ElementStyleOverride>>;
  atoms?: Record<string, Partial<AtomStyleOverride>>;
  bondFamilies?: Record<string, Partial<BondFamilyStyleOverride>>;
  bonds?: Record<string, Partial<BondStyleOverride>>;
}

export interface FigureSpecLighting {
  strength?: number;
}

export interface FigureSpecExport {
  width?: number;
  height?: number;
  aspectRatioLocked?: boolean;
  format?: ExportFormat;
  background?: ExportBackground;
  supersampling?: ExportSupersampling;
  meshQuality?: ExportMeshQuality;
  combineComponents?: boolean;
  components?: Partial<ExportComponentSelection>;
  legendLayout?: ExportLegendLayout;
}

export interface FigureSpecInput {
  version?: 1;
  source?: FigureSpecSource;
  bonding?: FigureSpecBonding;
  camera?: FigureSpecCamera;
  display?: FigureSpecDisplay;
  style?: FigureSpecStyle;
  lighting?: FigureSpecLighting;
  export?: FigureSpecExport;
}

export interface FigureSpecV1 extends FigureSpecInput {
  version: 1;
}

export interface FigureSpecWarning {
  code: string;
  path: string;
  message: string;
}

export interface ResolveFigureSpecOptions {
  sourceSha256?: string;
  strict?: boolean;
}

export interface ResolveFigureSpecResult {
  figure: FigureDocumentState;
  warnings: FigureSpecWarning[];
  resolvedSpec: FigureSpecV1;
}

export class FigureSpecResolutionError extends Error {
  readonly code: string;
  readonly path: string;

  constructor(message: string, code = "invalid-figure-spec", path = "") {
    super(message);
    this.name = "FigureSpecResolutionError";
    this.code = code;
    this.path = path;
  }
}

const VALID_BOND_ALGORITHMS = new Set<string>(
  BOND_ALGORITHM_OPTIONS.map((option) => option.value),
);
const VALID_ATOM_RADIUS_MODELS = new Set<AtomRadiusModel>([
  "uniform",
  "atomic",
  "vdw",
  "ionic",
]);
const VALID_BOND_COLOR_MODES = new Set<BondColorMode>(["unicolor", "bicolor"]);
const VALID_UNIT_CELL_LINE_STYLES = new Set<UnitCellLineStyle>([
  "solid",
  "dashed",
]);
const VALID_SCREEN_DIRECTIONS = new Set<CrystalCameraScreenDirection>([
  "right",
  "upward",
  "outward",
]);
const VALID_CAMERA_BASES = new Set<CrystalCameraBasis>(["direct", "reciprocal"]);
const VALID_MATERIAL_PRESET_IDS = new Set<string>(
  MATERIAL_PRESETS.map((preset) => preset.id),
);
const VALID_COLOR_SCHEME_IDS = new Set<string>(
  COLOR_SCHEMES.map((scheme) => scheme.id),
);
const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;
const ZERO_VECTOR_EPSILON = 1e-10;

export function resolveFigureSpec(
  scene: SceneSpec,
  spec: FigureSpecInput | null | undefined,
  options: ResolveFigureSpecOptions = {},
): ResolveFigureSpecResult {
  const strict = options.strict === true;
  const warnings: FigureSpecWarning[] = [];

  if (spec !== null && spec !== undefined) {
    assertObjectValue(spec, "spec");
    if (spec.version !== undefined && spec.version !== 1) {
      throw new FigureSpecResolutionError(
        `Unsupported FigureSpec version "${String(spec.version)}". Expected 1.`,
        "unsupported-version",
        "version",
      );
    }
  }

  const defaultCamera = createDefaultCrystalCameraState(scene.cell.vectors);
  const baseFigure = createDefaultFigureDocumentState(scene, defaultCamera);

  const familyKeyByCanonicalPair = buildSceneFamilyLookup(scene);
  const presentElements = new Set(scene.atoms.map((atom) => atom.element));

  const bonding = resolveBonding(
    scene,
    baseFigure.bonding,
    spec?.bonding,
    familyKeyByCanonicalPair,
    presentElements,
    warnings,
    strict,
  );
  const camera = resolveCamera(scene.cell.vectors, defaultCamera, spec?.camera);
  const display = resolveDisplay(baseFigure.display, spec?.display);
  const style = resolveStyle(
    scene,
    baseFigure.style,
    spec?.style,
    spec?.source,
    options.sourceSha256,
    familyKeyByCanonicalPair,
    presentElements,
    warnings,
    strict,
  );
  const lighting = resolveLighting(baseFigure.lighting, spec?.lighting);
  const exportSettings = resolveExport(baseFigure.export, spec?.export);

  const figure: FigureDocumentState = {
    bonding,
    camera,
    display,
    export: exportSettings,
    lighting,
    style,
  };

  const resolvedSpec = serializeFigureDocumentToSpec(figure, {
    sourceSha256: options.sourceSha256 ?? spec?.source?.sha256,
  });

  return {
    figure,
    resolvedSpec,
    warnings,
  };
}

export function serializeFigureDocumentToSpec(
  figure: FigureDocumentState,
  options: { sourceSha256?: string } = {},
): FigureSpecV1 {
  const bonding: FigureSpecBonding =
    figure.bonding.mode === CUSTOM_BONDING_MODE && figure.bonding.customProfile
      ? {
          algorithm: figure.bonding.customProfile.baseAlgorithm,
          ...(Object.keys(figure.bonding.customProfile.cutoffOverrides).length > 0
            ? {
                cutoffs: cloneCutoffMap(
                  figure.bonding.customProfile.cutoffOverrides,
                ),
              }
            : {}),
        }
      : {
          algorithm:
            figure.bonding.mode === CUSTOM_BONDING_MODE
              ? DEFAULT_BOND_ALGORITHM
              : figure.bonding.mode,
        };

  const cameraState: CrystalCameraState = {
    direct: [...figure.camera.direct] as VectorTuple,
    primary: figure.camera.primary,
    ...(figure.camera.primaryBasis
      ? { primaryBasis: figure.camera.primaryBasis }
      : {}),
    reciprocal: [...figure.camera.reciprocal] as VectorTuple,
    rollDegrees: figure.camera.rollDegrees,
    secondary: figure.camera.secondary,
  };

  const serializedAtomOverrides = collectSerializedAtomOverrides(figure.style);
  const serializedElementOverrides = cloneOverrideRecord(
    figure.style.objectStyles.elementOverrides,
  );
  const serializedBondFamilyOverrides = cloneOverrideRecord(
    figure.style.objectStyles.bondFamilyOverrides,
  );
  const serializedBondOverrides = cloneOverrideRecord(
    figure.style.objectStyles.bondOverrides,
  );
  const customElementColors =
    figure.style.colorSchemeMode === "custom" &&
    figure.style.customColormap &&
    Object.keys(figure.style.customColormap.elements).length > 0
      ? { ...figure.style.customColormap.elements }
      : undefined;

  const atomRadiusModel: AtomRadiusModel =
    figure.style.atomRadiusModel === CUSTOM_ATOM_RADIUS_MODEL
      ? figure.style.objectStyles.customRadiusBaseModel ?? "uniform"
      : figure.style.atomRadiusModel;

  const style: FigureSpecStyle = {
    materialPreset: figure.style.materialPreset,
    colorScheme: baseColorSchemeForStyle(figure.style),
    distinctSimilarColors: figure.style.distinguishSimilarColors,
    ...(customElementColors ? { elementColors: customElementColors } : {}),
    atomRadiusModel,
    atomRadius: figure.style.atomRadius,
    bondThickness: figure.style.bondThickness,
    bondColorMode: figure.style.bondColorMode,
    bondUniformColor: figure.style.bondColor,
    fogEnabled: figure.style.fogEnabled,
    fogAffectsUnitCell: figure.style.fogAffectsUnitCell,
    fogStart: figure.style.fogStart,
    fogAmount: figure.style.fogAmount,
    ...(serializedElementOverrides
      ? { elements: serializedElementOverrides }
      : {}),
    ...(serializedAtomOverrides ? { atoms: serializedAtomOverrides } : {}),
    ...(serializedBondFamilyOverrides
      ? { bondFamilies: serializedBondFamilyOverrides }
      : {}),
    ...(serializedBondOverrides ? { bonds: serializedBondOverrides } : {}),
  };

  return {
    version: 1,
    ...(options.sourceSha256
      ? { source: { sha256: options.sourceSha256 } }
      : {}),
    bonding,
    camera: {
      state: cameraState,
    },
    display: {
      visibility: { ...figure.display.visibility },
      opacity: { ...figure.display.opacity },
      showCrystalAxisLabels: figure.display.showCrystalAxisLabels,
      unitCellLineStyle: figure.display.unitCellLineStyle,
      structureLineWidth: { ...figure.display.structureLineWidth },
    },
    style,
    lighting: {
      strength: figure.lighting.strength,
    },
    export: {
      width: figure.export.width,
      height: figure.export.height,
      aspectRatioLocked: figure.export.aspectRatioLocked,
      format: figure.export.format,
      background: figure.export.background,
      supersampling: figure.export.supersampling,
      legendLayout: figure.export.legendLayout,
      meshQuality: figure.export.meshQuality,
      combineComponents: figure.export.combineComponents,
      components: { ...figure.export.components },
    },
  };
}

function resolveBonding(
  scene: SceneSpec,
  base: FigureBondingState,
  input: FigureSpecBonding | undefined,
  familyKeyByCanonicalPair: Map<string, string>,
  presentElements: ReadonlySet<string>,
  warnings: FigureSpecWarning[],
  strict: boolean,
): FigureBondingState {
  if (input === undefined) {
    return base;
  }
  assertObjectValue(input, "bonding");

  let baseAlgorithm: BondAlgorithm = defaultBondAlgorithmForScene(scene);
  if (input.algorithm !== undefined) {
    if (
      typeof input.algorithm !== "string" ||
      !VALID_BOND_ALGORITHMS.has(input.algorithm)
    ) {
      throw new FigureSpecResolutionError(
        `Invalid bonding algorithm "${String(input.algorithm)}".`,
        "invalid-bond-algorithm",
        "bonding.algorithm",
      );
    }
    baseAlgorithm = input.algorithm;
  }

  if (input.cutoffs === undefined) {
    return {
      customProfile: null,
      mode: baseAlgorithm,
    };
  }

  assertObjectValue(input.cutoffs, "bonding.cutoffs");
  const seenCanonicalPairs = new Map<string, string>();
  const resolvedCutoffs: Record<string, BondCutoffRange> = {};

  for (const [rawKey, rawRange] of Object.entries(input.cutoffs)) {
    const pair = parseElementPairKey(rawKey);
    if (!pair) {
      throw new FigureSpecResolutionError(
        `Invalid bonding cutoff pair "${rawKey}". Expected "El1|El2".`,
        "invalid-bond-family-key",
        `bonding.cutoffs.${rawKey}`,
      );
    }
    const canonicalId = canonicalElementPairId(pair[0], pair[1]);
    const previousKey = seenCanonicalPairs.get(canonicalId);
    if (previousKey !== undefined) {
      throw new FigureSpecResolutionError(
        `Duplicate unordered element pair "${rawKey}" conflicts with "${previousKey}" in bonding.cutoffs.`,
        "duplicate-bond-family-key",
        `bonding.cutoffs.${rawKey}`,
      );
    }
    seenCanonicalPairs.set(canonicalId, rawKey);

    assertObjectValue(rawRange, `bonding.cutoffs.${rawKey}`);
    const min = expectFiniteNumber(rawRange.min, `bonding.cutoffs.${rawKey}.min`);
    const max = expectFiniteNumber(rawRange.max, `bonding.cutoffs.${rawKey}.max`);
    if (min < 0 || max <= min) {
      throw new FigureSpecResolutionError(
        `Bonding cutoff for "${rawKey}" requires 0 <= min < max, got [${min}, ${max}].`,
        "invalid-bond-cutoff-range",
        `bonding.cutoffs.${rawKey}`,
      );
    }

    const targetFamilyKey = familyKeyByCanonicalPair.get(canonicalId);
    if (targetFamilyKey !== undefined) {
      resolvedCutoffs[targetFamilyKey] = { min, max };
    } else if (presentElements.has(pair[0]) && presentElements.has(pair[1])) {
      resolvedCutoffs[canonicalId] = { min, max };
    } else {
      emitWarningOrThrow(
        warnings,
        strict,
        {
          code: "unknown-bond-family",
          message: `Bonding cutoff pair "${rawKey}" does not match any element pair in the target structure.`,
          path: `bonding.cutoffs.${rawKey}`,
        },
      );
    }
  }

  if (Object.keys(resolvedCutoffs).length === 0) {
    return {
      customProfile: null,
      mode: baseAlgorithm,
    };
  }

  return {
    customProfile: {
      baseAlgorithm,
      cutoffOverrides: resolvedCutoffs,
    },
    mode: CUSTOM_BONDING_MODE,
  };
}

function resolveCamera(
  cellVectors: VectorTuple[],
  defaultCamera: CrystalCameraState,
  input: FigureSpecCamera | undefined,
): CrystalCameraState {
  if (input === undefined) {
    return defaultCamera;
  }
  assertObjectValue(input, "camera");

  if (input.standard !== undefined && input.standard !== true) {
    throw new FigureSpecResolutionError(
      'camera.standard must be true when specified.',
      "invalid-camera",
      "camera.standard",
    );
  }

  const specifiedModes = [
    input.standard ? "standard" : null,
    input.view !== undefined ? "view" : null,
    input.plane !== undefined ? "plane" : null,
    input.state !== undefined ? "state" : null,
  ].filter((mode): mode is string => mode !== null);

  if (specifiedModes.length > 1) {
    throw new FigureSpecResolutionError(
      `camera must specify at most one of standard, view, plane, or state (got ${specifiedModes.join(", ")}).`,
      "ambiguous-camera",
      "camera",
    );
  }

  const roll =
    input.roll !== undefined
      ? expectFiniteNumber(input.roll, "camera.roll")
      : undefined;

  if (input.state !== undefined) {
    const validatedState = validateCrystalCameraState(input.state, "camera.state");
    return roll !== undefined
      ? applyCrystalCameraRoll(cellVectors, validatedState, roll)
      : validatedState;
  }

  if (input.view !== undefined) {
    const directVector = expectNonZeroVectorTuple(input.view, "camera.view");
    const zeroRollBase = applyCrystalCameraRoll(
      cellVectors,
      {
        direct: normalizeCoefficients(directVector),
        primary: "outward",
        reciprocal: [0, 0, 0],
        rollDegrees: 0,
        secondary: defaultSecondaryDirectionForPrimary("outward"),
      },
      0,
    );
    return roll !== undefined
      ? applyCrystalCameraRoll(cellVectors, zeroRollBase, roll)
      : zeroRollBase;
  }

  if (input.plane !== undefined) {
    const reciprocalVector = expectNonZeroVectorTuple(input.plane, "camera.plane");
    const zeroRollBase = applyCrystalCameraRoll(
      cellVectors,
      {
        direct: [0, 0, 0],
        primary: "outward",
        primaryBasis: "reciprocal",
        reciprocal: normalizeCoefficients(reciprocalVector),
        rollDegrees: 0,
        secondary: defaultSecondaryDirectionForPrimary("outward"),
      },
      0,
    );
    return roll !== undefined
      ? applyCrystalCameraRoll(cellVectors, zeroRollBase, roll)
      : zeroRollBase;
  }

  return roll !== undefined
    ? applyCrystalCameraRoll(cellVectors, defaultCamera, roll)
    : defaultCamera;
}

function resolveDisplay(
  base: FigureDisplayState,
  input: FigureSpecDisplay | undefined,
): FigureDisplayState {
  if (input === undefined) {
    return base;
  }
  assertObjectValue(input, "display");

  const visibility: ComponentVisibilityState = { ...base.visibility };
  if (input.visibility !== undefined) {
    assertObjectValue(input.visibility, "display.visibility");
    for (const key of [
      "atoms",
      "unitCell",
      "bonds",
      "polyhedra",
      "boundaryAtoms",
      "oneHopBondedAtoms",
    ] as const) {
      const value = input.visibility[key];
      if (value !== undefined) {
        visibility[key] = expectBoolean(value, `display.visibility.${key}`);
      }
    }
  }

  const opacity: ComponentOpacityState = { ...base.opacity };
  if (input.opacity !== undefined) {
    assertObjectValue(input.opacity, "display.opacity");
    for (const key of ["atoms", "unitCell", "bonds", "polyhedra"] as const) {
      const value = input.opacity[key];
      if (value !== undefined) {
        opacity[key] = expectOpacity(value, `display.opacity.${key}`);
      }
    }
  }

  const showCrystalAxisLabels =
    input.showCrystalAxisLabels !== undefined
      ? expectBoolean(
          input.showCrystalAxisLabels,
          "display.showCrystalAxisLabels",
        )
      : base.showCrystalAxisLabels;

  let unitCellLineStyle = base.unitCellLineStyle;
  if (input.unitCellLineStyle !== undefined) {
    if (
      typeof input.unitCellLineStyle !== "string" ||
      !VALID_UNIT_CELL_LINE_STYLES.has(input.unitCellLineStyle)
    ) {
      throw new FigureSpecResolutionError(
        `Invalid display.unitCellLineStyle "${String(input.unitCellLineStyle)}".`,
        "invalid-unit-cell-line-style",
        "display.unitCellLineStyle",
      );
    }
    unitCellLineStyle = input.unitCellLineStyle;
  }

  const structureLineWidth: StructureLineWidthState = {
    ...base.structureLineWidth,
  };
  if (input.structureLineWidth !== undefined) {
    assertObjectValue(input.structureLineWidth, "display.structureLineWidth");
    for (const key of ["polyhedra", "unitCell"] as const) {
      const value = input.structureLineWidth[key];
      if (value !== undefined) {
        structureLineWidth[key] = expectNumberInRange(
          value,
          STRUCTURE_LINE_WIDTH_MIN,
          STRUCTURE_LINE_WIDTH_MAX,
          `display.structureLineWidth.${key}`,
        );
      }
    }
  }

  return {
    opacity,
    showCrystalAxisLabels,
    structureLineWidth,
    unitCellLineStyle,
    visibility,
  };
}

function resolveStyle(
  scene: SceneSpec,
  base: StyleState,
  input: FigureSpecStyle | undefined,
  source: FigureSpecSource | undefined,
  targetSourceSha256: string | undefined,
  familyKeyByCanonicalPair: Map<string, string>,
  presentElements: ReadonlySet<string>,
  warnings: FigureSpecWarning[],
  strict: boolean,
): StyleState {
  if (input === undefined) {
    return base;
  }
  assertObjectValue(input, "style");

  let materialPreset = base.materialPreset;
  if (input.materialPreset !== undefined) {
    if (
      typeof input.materialPreset !== "string" ||
      !VALID_MATERIAL_PRESET_IDS.has(input.materialPreset)
    ) {
      throw new FigureSpecResolutionError(
        `Unknown material preset "${String(input.materialPreset)}".`,
        "unknown-material-preset",
        "style.materialPreset",
      );
    }
    materialPreset = input.materialPreset;
  }

  let colorScheme = base.colorScheme;
  if (input.colorScheme !== undefined) {
    if (
      typeof input.colorScheme !== "string" ||
      !VALID_COLOR_SCHEME_IDS.has(input.colorScheme)
    ) {
      throw new FigureSpecResolutionError(
        `Unknown color scheme "${String(input.colorScheme)}".`,
        "unknown-color-scheme",
        "style.colorScheme",
      );
    }
    colorScheme = input.colorScheme;
  }

  const distinguishSimilarColors =
    input.distinctSimilarColors !== undefined
      ? expectBoolean(
          input.distinctSimilarColors,
          "style.distinctSimilarColors",
        )
      : base.distinguishSimilarColors;

  let colorSchemeMode = base.colorSchemeMode;
  let customColormap: CustomColormap | null = base.customColormap;
  if (input.elementColors !== undefined) {
    assertObjectValue(input.elementColors, "style.elementColors");
    const normalizedColors: Record<string, string> = {};
    for (const [element, color] of Object.entries(input.elementColors)) {
      normalizedColors[element] = expectHexColor(
        color,
        `style.elementColors.${element}`,
      );
    }
    if (Object.keys(normalizedColors).length > 0) {
      colorSchemeMode = "custom";
      customColormap = {
        baseColorScheme: colorScheme,
        elements: normalizedColors,
      };
    }
  }

  let atomRadiusModel = base.atomRadiusModel;
  if (input.atomRadiusModel !== undefined) {
    if (
      typeof input.atomRadiusModel !== "string" ||
      !VALID_ATOM_RADIUS_MODELS.has(input.atomRadiusModel)
    ) {
      throw new FigureSpecResolutionError(
        `Invalid style.atomRadiusModel "${String(input.atomRadiusModel)}".`,
        "invalid-atom-radius-model",
        "style.atomRadiusModel",
      );
    }
    atomRadiusModel = input.atomRadiusModel;
  }

  const atomRadius =
    input.atomRadius !== undefined
      ? expectNumberInRange(
          input.atomRadius,
          STYLE_SCALE_MIN.atomRadius,
          STYLE_SCALE_MAX.atomRadius,
          "style.atomRadius",
        )
      : base.atomRadius;

  const bondThickness =
    input.bondThickness !== undefined
      ? expectNumberInRange(
          input.bondThickness,
          STYLE_SCALE_MIN.bondThickness,
          STYLE_SCALE_MAX.bondThickness,
          "style.bondThickness",
        )
      : base.bondThickness;

  let bondColorMode = base.bondColorMode;
  if (input.bondColorMode !== undefined) {
    if (
      typeof input.bondColorMode !== "string" ||
      !VALID_BOND_COLOR_MODES.has(input.bondColorMode)
    ) {
      throw new FigureSpecResolutionError(
        `Invalid style.bondColorMode "${String(input.bondColorMode)}".`,
        "invalid-bond-color-mode",
        "style.bondColorMode",
      );
    }
    bondColorMode = input.bondColorMode;
  }

  const bondColor =
    input.bondUniformColor !== undefined
      ? expectHexColor(input.bondUniformColor, "style.bondUniformColor")
      : base.bondColor;

  const fogEnabled =
    input.fogEnabled !== undefined
      ? expectBoolean(input.fogEnabled, "style.fogEnabled")
      : base.fogEnabled;

  const fogAffectsUnitCell =
    input.fogAffectsUnitCell !== undefined
      ? expectBoolean(input.fogAffectsUnitCell, "style.fogAffectsUnitCell")
      : base.fogAffectsUnitCell;

  const fogStart =
    input.fogStart !== undefined
      ? expectNumberInRange(
          input.fogStart,
          STYLE_FOG_START_MIN,
          STYLE_FOG_START_MAX,
          "style.fogStart",
        )
      : base.fogStart;

  const fogAmount =
    input.fogAmount !== undefined
      ? expectNumberInRange(
          input.fogAmount,
          STYLE_FOG_AMOUNT_MIN,
          STYLE_FOG_AMOUNT_MAX,
          "style.fogAmount",
        )
      : base.fogAmount;

  const objectStyles = resolveObjectStyles(
    scene,
    input,
    source,
    targetSourceSha256,
    familyKeyByCanonicalPair,
    presentElements,
    warnings,
    strict,
  );

  return {
    atomRadius,
    atomRadiusModel,
    bondColor,
    bondColorMode,
    bondThickness,
    colorScheme,
    colorSchemeMode,
    customColormap,
    distinguishSimilarColors,
    fogAffectsUnitCell,
    fogAmount,
    fogEnabled,
    fogStart,
    materialPreset,
    objectStyles,
  };
}

function resolveObjectStyles(
  scene: SceneSpec,
  input: FigureSpecStyle,
  source: FigureSpecSource | undefined,
  targetSourceSha256: string | undefined,
  familyKeyByCanonicalPair: Map<string, string>,
  presentElements: ReadonlySet<string>,
  warnings: FigureSpecWarning[],
  strict: boolean,
): ObjectStyleState {
  const objectStyles = createDefaultObjectStyleState();

  if (input.elements !== undefined) {
    assertObjectValue(input.elements, "style.elements");
    for (const [element, rawOverride] of Object.entries(input.elements)) {
      if (!presentElements.has(element)) {
        emitWarningOrThrow(warnings, strict, {
          code: "unknown-element",
          message: `Element "${element}" is not present in the target structure.`,
          path: `style.elements.${element}`,
        });
        continue;
      }
      const override = parseElementStyleOverride(
        rawOverride,
        `style.elements.${element}`,
      );
      if (hasAnyDefinedKey(override)) {
        objectStyles.elementOverrides[element] = override;
      }
    }
  }

  if (input.bondFamilies !== undefined) {
    assertObjectValue(input.bondFamilies, "style.bondFamilies");
    const seenCanonicalPairs = new Map<string, string>();
    for (const [rawKey, rawOverride] of Object.entries(input.bondFamilies)) {
      const pair = parseElementPairKey(rawKey);
      if (!pair) {
        throw new FigureSpecResolutionError(
          `Invalid bond family key "${rawKey}". Expected "El1|El2".`,
          "invalid-bond-family-key",
          `style.bondFamilies.${rawKey}`,
        );
      }
      const canonicalId = canonicalElementPairId(pair[0], pair[1]);
      const previousKey = seenCanonicalPairs.get(canonicalId);
      if (previousKey !== undefined) {
        throw new FigureSpecResolutionError(
          `Duplicate unordered bond family "${rawKey}" conflicts with "${previousKey}" in style.bondFamilies.`,
          "duplicate-bond-family-key",
          `style.bondFamilies.${rawKey}`,
        );
      }
      seenCanonicalPairs.set(canonicalId, rawKey);

      const targetFamilyKey = familyKeyByCanonicalPair.get(canonicalId);
      if (targetFamilyKey === undefined) {
        emitWarningOrThrow(warnings, strict, {
          code: "unknown-bond-family",
          message: `Bond family "${rawKey}" is not present in the target structure.`,
          path: `style.bondFamilies.${rawKey}`,
        });
        continue;
      }
      const override = parseBondStyleOverride(
        rawOverride,
        `style.bondFamilies.${rawKey}`,
      );
      if (hasAnyDefinedKey(override)) {
        objectStyles.bondFamilyOverrides[targetFamilyKey] = override;
      }
    }
  }

  const hasAtomOverrides =
    input.atoms !== undefined && Object.keys(input.atoms).length > 0;
  const hasBondOverrides =
    input.bonds !== undefined && Object.keys(input.bonds).length > 0;

  if (input.atoms !== undefined) {
    assertObjectValue(input.atoms, "style.atoms");
  }
  if (input.bonds !== undefined) {
    assertObjectValue(input.bonds, "style.bonds");
  }

  const specSha = source?.sha256?.trim().toLowerCase();
  const targetSha = targetSourceSha256?.trim().toLowerCase();
  const fingerprintMismatch =
    Boolean(specSha) && Boolean(targetSha) && specSha !== targetSha;

  if (fingerprintMismatch && (hasAtomOverrides || hasBondOverrides)) {
    emitWarningOrThrow(warnings, strict, {
      code: "source-fingerprint-mismatch",
      message:
        "FigureSpec source.sha256 does not match the target structure; skipping site-specific style.atoms and style.bonds overrides.",
      path: "source.sha256",
    });
    return objectStyles;
  }

  if (input.atoms !== undefined) {
    const validSiteIds = new Set(scene.atoms.map((atom) => atomObjectStyleKey(atom)));
    for (const [siteId, rawOverride] of Object.entries(input.atoms)) {
      if (!validSiteIds.has(siteId)) {
        emitWarningOrThrow(warnings, strict, {
          code: "unknown-atom-site",
          message: `Atom site "${siteId}" is not present in the target structure.`,
          path: `style.atoms.${siteId}`,
        });
        continue;
      }
      const override = parseAtomStyleOverride(
        rawOverride,
        `style.atoms.${siteId}`,
      );
      if (hasAnyDefinedKey(override)) {
        objectStyles.atomOverrides[siteId] = override;
      }
    }
  }

  if (input.bonds !== undefined) {
    const validRelationIds = new Set(scene.bonds.map((bond) => bond.relationId));
    for (const [relationId, rawOverride] of Object.entries(input.bonds)) {
      if (!validRelationIds.has(relationId)) {
        emitWarningOrThrow(warnings, strict, {
          code: "unknown-bond-relation",
          message: `Bond relation "${relationId}" is not present in the target structure.`,
          path: `style.bonds.${relationId}`,
        });
        continue;
      }
      const override = parseBondStyleOverride(
        rawOverride,
        `style.bonds.${relationId}`,
      );
      if (hasAnyDefinedKey(override)) {
        objectStyles.bondOverrides[relationId] = override;
      }
    }
  }

  return objectStyles;
}

function resolveLighting(
  base: FigureDocumentState["lighting"],
  input: FigureSpecLighting | undefined,
): FigureDocumentState["lighting"] {
  if (input === undefined) {
    return base;
  }
  assertObjectValue(input, "lighting");
  if (input.strength === undefined) {
    return base;
  }
  return {
    strength: expectNumberInRange(
      input.strength,
      MIN_LIGHT_STRENGTH,
      MAX_LIGHT_STRENGTH,
      "lighting.strength",
    ),
  };
}

function resolveExport(
  base: ExportSettingsState,
  input: FigureSpecExport | undefined,
): ExportSettingsState {
  if (input === undefined) {
    return base;
  }
  assertObjectValue(input, "export");

  let format = base.format;
  if (input.format !== undefined) {
    if (
      typeof input.format !== "string" ||
      !EXPORT_FORMAT_OPTIONS.includes(input.format)
    ) {
      throw new FigureSpecResolutionError(
        `Invalid export.format "${String(input.format)}".`,
        "invalid-export-format",
        "export.format",
      );
    }
    format = input.format;
  }

  let background: ExportBackground;
  if (input.background !== undefined) {
    if (
      typeof input.background !== "string" ||
      !EXPORT_BACKGROUND_OPTIONS.includes(input.background)
    ) {
      throw new FigureSpecResolutionError(
        `Invalid export.background "${String(input.background)}".`,
        "invalid-export-background",
        "export.background",
      );
    }
    if (format === "jpg" && input.background === "transparent") {
      throw new FigureSpecResolutionError(
        'JPG export does not support "transparent" background; use "white" or "black".',
        "jpg-needs-opaque-background",
        "export.background",
      );
    }
    background = input.background;
  } else {
    background = format === "jpg" ? "white" : base.background;
  }

  const width =
    input.width !== undefined
      ? expectFiniteNumber(input.width, "export.width")
      : base.width;
  const height =
    input.height !== undefined
      ? expectFiniteNumber(input.height, "export.height")
      : base.height;
  const aspectRatioLocked =
    input.aspectRatioLocked !== undefined
      ? expectBoolean(input.aspectRatioLocked, "export.aspectRatioLocked")
      : base.aspectRatioLocked;
  const combineComponents =
    input.combineComponents !== undefined
      ? expectBoolean(input.combineComponents, "export.combineComponents")
      : base.combineComponents;

  let supersampling = base.supersampling;
  if (input.supersampling !== undefined) {
    if (
      typeof input.supersampling !== "number" ||
      !EXPORT_SUPERSAMPLING_OPTIONS.includes(input.supersampling)
    ) {
      throw new FigureSpecResolutionError(
        `Invalid export.supersampling "${String(input.supersampling)}".`,
        "supersampling-invalid",
        "export.supersampling",
      );
    }
    supersampling = input.supersampling;
  }

  let meshQuality = base.meshQuality;
  if (input.meshQuality !== undefined) {
    if (
      typeof input.meshQuality !== "string" ||
      !EXPORT_MESH_QUALITY_OPTIONS.includes(input.meshQuality)
    ) {
      throw new FigureSpecResolutionError(
        `Invalid export.meshQuality "${String(input.meshQuality)}".`,
        "invalid-export-mesh-quality",
        "export.meshQuality",
      );
    }
    meshQuality = input.meshQuality;
  }

  let legendLayout = base.legendLayout;
  if (input.legendLayout !== undefined) {
    if (
      typeof input.legendLayout !== "string" ||
      !EXPORT_LEGEND_LAYOUT_OPTIONS.includes(input.legendLayout)
    ) {
      throw new FigureSpecResolutionError(
        `Invalid export.legendLayout "${String(input.legendLayout)}".`,
        "invalid-export-legend-layout",
        "export.legendLayout",
      );
    }
    legendLayout = input.legendLayout;
  }

  const components: ExportComponentSelection = { ...base.components };
  if (input.components !== undefined) {
    assertObjectValue(input.components, "export.components");
    for (const key of ["structure", "crystalAxes", "legend"] as const) {
      const value = input.components[key];
      if (value !== undefined) {
        components[key] = expectBoolean(value, `export.components.${key}`);
      }
    }
  }

  const resolved: ExportSettingsState = {
    aspectRatioLocked,
    background,
    combineComponents,
    components,
    format,
    height,
    legendLayout,
    meshQuality,
    supersampling,
    width,
  };

  const validation = validateExportSettings(resolved);
  if (!validation.valid) {
    throw new FigureSpecResolutionError(
      `Invalid export settings (${validation.code}).`,
      validation.code,
      "export",
    );
  }

  return resolved;
}

function buildSceneFamilyLookup(scene: SceneSpec): Map<string, string> {
  const map = new Map<string, string>();
  for (const family of scene.bondFamilies) {
    const canonicalId = canonicalElementPairId(
      family.elements[0],
      family.elements[1],
    );
    map.set(canonicalId, family.key);
  }
  return map;
}

export function parseElementPairKey(key: string): [string, string] | null {
  const parts = key.split("|");
  if (parts.length !== 2) {
    return null;
  }
  const left = parts[0]!.trim();
  const right = parts[1]!.trim();
  if (!left || !right) {
    return null;
  }
  return [left, right];
}

export function canonicalElementPairId(left: string, right: string): string {
  return left <= right ? `${left}|${right}` : `${right}|${left}`;
}

function emitWarningOrThrow(
  warnings: FigureSpecWarning[],
  strict: boolean,
  warning: FigureSpecWarning,
) {
  if (strict) {
    throw new FigureSpecResolutionError(
      warning.message,
      warning.code,
      warning.path,
    );
  }
  warnings.push(warning);
}

function validateCrystalCameraState(
  raw: unknown,
  path: string,
): CrystalCameraState {
  assertPlainObject(raw, path);
  const direct = expectVectorTuple(raw.direct, `${path}.direct`);
  const reciprocal = expectVectorTuple(raw.reciprocal, `${path}.reciprocal`);
  const primary = expectScreenDirection(raw.primary, `${path}.primary`);
  const secondary = expectScreenDirection(raw.secondary, `${path}.secondary`);
  if (primary === secondary) {
    throw new FigureSpecResolutionError(
      `${path}.secondary ("${secondary}") must differ from ${path}.primary.`,
      "invalid-camera-state",
      `${path}.secondary`,
    );
  }
  let primaryBasis: CrystalCameraBasis | undefined;
  if (raw.primaryBasis !== undefined) {
    if (
      typeof raw.primaryBasis !== "string" ||
      !VALID_CAMERA_BASES.has(raw.primaryBasis as CrystalCameraBasis)
    ) {
      throw new FigureSpecResolutionError(
        `Invalid ${path}.primaryBasis "${String(raw.primaryBasis)}".`,
        "invalid-camera-state",
        `${path}.primaryBasis`,
      );
    }
    primaryBasis = raw.primaryBasis as CrystalCameraBasis;
  }
  const rollDegrees = normalizeRollDegrees(
    expectFiniteNumber(raw.rollDegrees, `${path}.rollDegrees`),
  );

  return {
    direct,
    primary,
    ...(primaryBasis ? { primaryBasis } : {}),
    reciprocal,
    rollDegrees,
    secondary,
  };
}

function parseElementStyleOverride(
  raw: unknown,
  path: string,
): ElementStyleOverride {
  assertPlainObject(raw, path);
  const override: ElementStyleOverride = {};
  if (raw.visible !== undefined) {
    override.visible = expectBoolean(raw.visible, `${path}.visible`);
  }
  if (raw.opacity !== undefined) {
    override.opacity = expectOpacity(raw.opacity, `${path}.opacity`);
  }
  if (raw.radius !== undefined) {
    override.radius = clampAtomRadius(
      expectPositiveNumber(raw.radius, `${path}.radius`),
    );
  }
  return override;
}

function parseAtomStyleOverride(raw: unknown, path: string): AtomStyleOverride {
  assertPlainObject(raw, path);
  const override: AtomStyleOverride = {};
  if (raw.color !== undefined) {
    override.color = expectHexColor(raw.color, `${path}.color`);
  }
  if (raw.visible !== undefined) {
    override.visible = expectBoolean(raw.visible, `${path}.visible`);
  }
  if (raw.opacity !== undefined) {
    override.opacity = expectOpacity(raw.opacity, `${path}.opacity`);
  }
  if (raw.radius !== undefined) {
    override.radius = clampAtomRadius(
      expectPositiveNumber(raw.radius, `${path}.radius`),
    );
  }
  return override;
}

function parseBondStyleOverride(
  raw: unknown,
  path: string,
): BondStyleOverride {
  assertPlainObject(raw, path);
  const override: BondStyleOverride = {};
  if (raw.visible !== undefined) {
    override.visible = expectBoolean(raw.visible, `${path}.visible`);
  }
  if (raw.opacity !== undefined) {
    override.opacity = expectOpacity(raw.opacity, `${path}.opacity`);
  }
  if (raw.radius !== undefined) {
    override.radius = clampBondRadius(
      expectPositiveNumber(raw.radius, `${path}.radius`),
    );
  }
  return override;
}

function collectSerializedAtomOverrides(
  style: StyleState,
): Record<string, AtomStyleOverride> | undefined {
  const result: Record<string, AtomStyleOverride> = {};
  for (const [siteId, override] of Object.entries(
    style.objectStyles.atomOverrides,
  )) {
    if (hasAnyDefinedKey(override)) {
      result[siteId] = { ...override };
    }
  }
  if (style.atomRadiusModel === CUSTOM_ATOM_RADIUS_MODEL) {
    for (const [siteId, radius] of Object.entries(
      style.objectStyles.customAtomRadii,
    )) {
      if (result[siteId]?.radius === undefined) {
        result[siteId] = {
          ...result[siteId],
          radius,
        };
      }
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function cloneOverrideRecord<T extends object>(
  record: Record<string, T>,
): Record<string, T> | undefined {
  const entries = Object.entries(record).filter(([, value]) =>
    hasAnyDefinedKey(value),
  );
  if (entries.length === 0) {
    return undefined;
  }
  return Object.fromEntries(entries.map(([key, value]) => [key, { ...value }]));
}

function cloneCutoffMap(
  cutoffs: Record<string, BondCutoffRange>,
): Record<string, BondCutoffRange> {
  return Object.fromEntries(
    Object.entries(cutoffs).map(([key, range]) => [
      key,
      { max: range.max, min: range.min },
    ]),
  );
}

function hasAnyDefinedKey(value: object): boolean {
  return Object.values(value).some((entry) => entry !== undefined);
}

function assertObjectValue(value: unknown, path: string): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new FigureSpecResolutionError(
      `${path} must be an object.`,
      "invalid-type",
      path,
    );
  }
}

function assertPlainObject(
  value: unknown,
  path: string,
): asserts value is Record<string, unknown> {
  assertObjectValue(value, path);
}

function expectBoolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") {
    throw new FigureSpecResolutionError(
      `${path} must be a boolean.`,
      "invalid-type",
      path,
    );
  }
  return value;
}

function expectFiniteNumber(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new FigureSpecResolutionError(
      `${path} must be a finite number.`,
      "invalid-number",
      path,
    );
  }
  return value;
}

function expectPositiveNumber(value: unknown, path: string): number {
  const parsed = expectFiniteNumber(value, path);
  if (parsed <= 0) {
    throw new FigureSpecResolutionError(
      `${path} must be greater than 0.`,
      "out-of-range",
      path,
    );
  }
  return parsed;
}

function expectNumberInRange(
  value: unknown,
  min: number,
  max: number,
  path: string,
): number {
  const parsed = expectFiniteNumber(value, path);
  if (parsed < min || parsed > max) {
    throw new FigureSpecResolutionError(
      `${path} must be between ${min} and ${max}, got ${parsed}.`,
      "out-of-range",
      path,
    );
  }
  return parsed;
}

function expectOpacity(value: unknown, path: string): number {
  const parsed = expectNumberInRange(value, 0, 100, path);
  return clampAtomOpacity(parsed);
}

function expectHexColor(value: unknown, path: string): string {
  if (typeof value !== "string" || !HEX_COLOR_PATTERN.test(value.trim())) {
    throw new FigureSpecResolutionError(
      `${path} must be a #RRGGBB or #RRGGBBAA hex color.`,
      "invalid-color",
      path,
    );
  }
  return value.trim().toLowerCase();
}

function expectVectorTuple(value: unknown, path: string): VectorTuple {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new FigureSpecResolutionError(
      `${path} must be a 3-element numeric tuple.`,
      "invalid-vector",
      path,
    );
  }
  const tuple = value.map((entry, index) =>
    expectFiniteNumber(entry, `${path}[${index}]`),
  ) as VectorTuple;
  return tuple;
}

function expectNonZeroVectorTuple(value: unknown, path: string): VectorTuple {
  const tuple = expectVectorTuple(value, path);
  if (
    Math.abs(tuple[0]) < ZERO_VECTOR_EPSILON &&
    Math.abs(tuple[1]) < ZERO_VECTOR_EPSILON &&
    Math.abs(tuple[2]) < ZERO_VECTOR_EPSILON
  ) {
    throw new FigureSpecResolutionError(
      `${path} must be a non-zero vector.`,
      "zero-vector",
      path,
    );
  }
  return tuple;
}

function expectScreenDirection(
  value: unknown,
  path: string,
): CrystalCameraScreenDirection {
  if (
    typeof value !== "string" ||
    !VALID_SCREEN_DIRECTIONS.has(value as CrystalCameraScreenDirection)
  ) {
    throw new FigureSpecResolutionError(
      `${path} must be one of "right", "upward", or "outward".`,
      "invalid-camera-state",
      path,
    );
  }
  return value as CrystalCameraScreenDirection;
}
