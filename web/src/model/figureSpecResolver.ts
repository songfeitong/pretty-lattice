import { Quaternion } from "three";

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
  cameraQuaternionsEquivalent,
  computeCrystalCameraPose,
  normalizeRollDegreesExact,
  resolveDirectionalCrystalCameraState,
  resolveStandardCrystalCameraState,
  serializeCrystalCameraToDirectViewUp,
} from "../scene/crystalCamera";
import { withDefaultCellVectors } from "../scene/viewMath";
import {
  baseColorSchemeForStyle,
  DEFAULT_BOND_COLOR,
  type BondColorMode,
  type CustomColormap,
  type StyleState,
} from "./appearance";
import { CUSTOM_BONDING_MODE } from "./bondObjects";
import { COLOR_SCHEMES, type ColorScheme } from "./colorSchemes";
import type { CrystalCameraState } from "./crystalCameraState";
import type {
  ComponentOpacityState,
  ComponentVisibilityState,
} from "./displayState";
import {
  EXPORT_BACKGROUND_OPTIONS,
  EXPORT_DIMENSION_MAX,
  EXPORT_DIMENSION_MIN,
  EXPORT_FORMAT_OPTIONS,
  EXPORT_LEGEND_LAYOUT_OPTIONS,
  EXPORT_MESH_QUALITY_OPTIONS,
  EXPORT_RENDER_DIMENSION_MAX,
  EXPORT_RENDER_PIXEL_MAX,
  EXPORT_SUPERSAMPLING_OPTIONS,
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
} from "./figureDocument";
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

export type ExportSizing = "fixed" | "fit";
export type ExportComposition = "combined" | "separate";

export interface FigureSpecSource {
  sha256: string;
}

export interface FigureSpecPeriodicImages {
  boundary?: boolean;
  bondedNeighbors?: boolean;
}

export interface FigureSpecStructure {
  visible?: boolean;
  periodicImages?: FigureSpecPeriodicImages;
}

export interface FigureSpecBondCutoff {
  minAngstrom: number;
  maxAngstrom: number;
}

export interface FigureSpecBonding {
  algorithm?: BondAlgorithm;
  cutoffs?: Record<string, FigureSpecBondCutoff>;
}

export interface FigureSpecCamera {
  view?: VectorTuple;
  plane?: VectorTuple;
  up?: VectorTuple;
  rollDegrees?: number;
}

export interface FigureSpecAtomOverride {
  visible?: boolean;
  color?: string;
  opacity?: number;
  radiusAngstrom?: number;
}

export interface FigureSpecAtoms {
  visible?: boolean;
  opacity?: number;
  colorScheme?: ColorScheme;
  autoDistinguishColors?: boolean;
  radiusModel?: AtomRadiusModel;
  radiusScale?: number;
  elements?: Record<string, FigureSpecAtomOverride>;
  sites?: Record<string, FigureSpecAtomOverride>;
}

export interface FigureSpecBondOverride {
  visible?: boolean;
  opacity?: number;
  radiusAngstrom?: number;
}

export interface FigureSpecBonds {
  visible?: boolean;
  opacity?: number;
  radiusAngstrom?: number;
  color?: "byAtom" | string;
  families?: Record<string, FigureSpecBondOverride>;
  relations?: Record<string, FigureSpecBondOverride>;
}

export interface FigureSpecPolyhedra {
  visible?: boolean;
  opacity?: number;
  edgeWidthScale?: number;
}

export interface FigureSpecUnitCell {
  visible?: boolean;
  opacity?: number;
  lineStyle?: UnitCellLineStyle;
  lineWidthScale?: number;
}

export interface FigureSpecSceneLighting {
  intensityScale?: number;
}

export interface FigureSpecSceneFog {
  enabled?: boolean;
  start?: number;
  amount?: number;
  affectUnitCell?: boolean;
}

export interface FigureSpecScene {
  material?: MaterialPresetId;
  lighting?: FigureSpecSceneLighting;
  fog?: FigureSpecSceneFog;
}

export interface FigureSpecLegend {
  visible?: boolean;
  layout?: ExportLegendLayout;
}

export interface FigureSpecAxes {
  visible?: boolean;
  labels?: boolean;
}

export interface FigureSpecExport {
  widthPx?: number;
  heightPx?: number;
  sizing?: ExportSizing;
  format?: ExportFormat;
  background?: ExportBackground;
  supersampling?: ExportSupersampling;
  meshQuality?: ExportMeshQuality;
  composition?: ExportComposition;
}

export interface FigureSpecInput {
  version?: 1;
  source?: FigureSpecSource;
  structure?: FigureSpecStructure;
  bonding?: FigureSpecBonding;
  camera?: FigureSpecCamera;
  atoms?: FigureSpecAtoms;
  bonds?: FigureSpecBonds;
  polyhedra?: FigureSpecPolyhedra;
  unitCell?: FigureSpecUnitCell;
  scene?: FigureSpecScene;
  legend?: FigureSpecLegend;
  axes?: FigureSpecAxes;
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

export interface FigureSpecCameraHint {
  camera: FigureSpecCamera | undefined;
  quaternion: [number, number, number, number];
}

export interface ResolveFigureSpecOptions {
  sourceSha256?: string;
  strict?: boolean;
}

export interface ResolveFigureSpecResult {
  figure: FigureDocumentState;
  exportSizing: ExportSizing;
  cameraHint: FigureSpecCameraHint;
  connectivityDeferred: boolean;
  warnings: FigureSpecWarning[];
  resolvedSpec: FigureSpecV1;
}

export interface SerializeFigureDocumentOptions {
  scene?: Pick<SceneSpec, "cell" | "connectivity">;
  cellVectors?: VectorTuple[];
  sourceSha256?: string;
  cameraHint?: FigureSpecCameraHint;
  exportSizing?: ExportSizing;
  omitBondingAlgorithm?: boolean;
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
const VALID_UNIT_CELL_LINE_STYLES = new Set<UnitCellLineStyle>([
  "solid",
  "dashed",
]);
const VALID_MATERIAL_PRESET_IDS = new Set<string>(
  MATERIAL_PRESETS.map((preset) => preset.id),
);
const VALID_COLOR_SCHEME_IDS = new Set<string>(
  COLOR_SCHEMES.map((scheme) => scheme.id),
);
const VALID_EXPORT_SIZINGS = new Set<ExportSizing>(["fixed", "fit"]);
const VALID_EXPORT_COMPOSITIONS = new Set<ExportComposition>([
  "combined",
  "separate",
]);

const TOP_LEVEL_KEYS = new Set([
  "version",
  "source",
  "structure",
  "bonding",
  "camera",
  "atoms",
  "bonds",
  "polyhedra",
  "unitCell",
  "scene",
  "legend",
  "axes",
  "export",
]);
const SOURCE_KEYS = new Set(["sha256"]);
const STRUCTURE_KEYS = new Set(["visible", "periodicImages"]);
const PERIODIC_IMAGES_KEYS = new Set(["boundary", "bondedNeighbors"]);
const BONDING_KEYS = new Set(["algorithm", "cutoffs"]);
const BOND_CUTOFF_KEYS = new Set(["minAngstrom", "maxAngstrom"]);
const CAMERA_KEYS = new Set(["view", "plane", "up", "rollDegrees"]);
const ATOMS_KEYS = new Set([
  "visible",
  "opacity",
  "colorScheme",
  "autoDistinguishColors",
  "radiusModel",
  "radiusScale",
  "elements",
  "sites",
]);
const ATOM_OVERRIDE_KEYS = new Set([
  "visible",
  "color",
  "opacity",
  "radiusAngstrom",
]);
const BONDS_KEYS = new Set([
  "visible",
  "opacity",
  "radiusAngstrom",
  "color",
  "families",
  "relations",
]);
const BOND_OVERRIDE_KEYS = new Set(["visible", "opacity", "radiusAngstrom"]);
const POLYHEDRA_KEYS = new Set(["visible", "opacity", "edgeWidthScale"]);
const UNIT_CELL_KEYS = new Set([
  "visible",
  "opacity",
  "lineStyle",
  "lineWidthScale",
]);
const SCENE_KEYS = new Set(["material", "lighting", "fog"]);
const SCENE_LIGHTING_KEYS = new Set(["intensityScale"]);
const SCENE_FOG_KEYS = new Set([
  "enabled",
  "start",
  "amount",
  "affectUnitCell",
]);
const LEGEND_KEYS = new Set(["visible", "layout"]);
const AXES_KEYS = new Set(["visible", "labels"]);
const EXPORT_KEYS = new Set([
  "widthPx",
  "heightPx",
  "sizing",
  "format",
  "background",
  "supersampling",
  "meshQuality",
  "composition",
]);

const SHA256_HEX_PATTERN = /^[0-9a-fA-F]{64}$/;
const HEX_COLOR_6_PATTERN = /^#[0-9a-fA-F]{6}$/;
const ZERO_VECTOR_EPSILON = 1e-10;
const MAX_BOND_CUTOFF_ENTRIES = 1024;
const MIN_OVERRIDE_RADIUS_ANGSTROM = 0.01;
const MIN_BOND_RADIUS_ANGSTROM = 0.01;
const MAX_BOND_RADIUS_ANGSTROM = 0.2;
const BOND_RADIUS_UNIT_ANGSTROM = 0.1;

export function escapeJsonPointerSegment(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

export function joinJsonPointer(
  basePath: string,
  ...segments: Array<string | number>
): string {
  let result = basePath;
  for (const segment of segments) {
    result += `/${escapeJsonPointerSegment(String(segment))}`;
  }
  return result;
}

/**
 * Keep in sync with Python's `needs_connectivity_for_spec`.
 */
export function specNeedsConnectivity(
  spec: FigureSpecInput | null | undefined,
): boolean {
  if (!spec || typeof spec !== "object") {
    return false;
  }

  return Boolean(
    spec.bonding?.algorithm !== undefined ||
      (spec.bonding?.cutoffs !== undefined &&
        Object.keys(spec.bonding.cutoffs).length > 0) ||
      spec.bonds?.visible === true ||
      spec.polyhedra?.visible === true ||
      spec.structure?.periodicImages?.bondedNeighbors === true ||
      (spec.bonds?.families !== undefined &&
        Object.keys(spec.bonds.families).length > 0) ||
      (spec.bonds?.relations !== undefined &&
        Object.keys(spec.bonds.relations).length > 0),
  );
}

/**
 * Validates and normalizes a standalone Clean FigureSpec v1 JSON object without a scene.
 * Requires `version: 1` as a strict integer and forbids extra keys and explicit nulls.
 */
export function parseFigureSpec(raw: unknown): FigureSpecV1 {
  const parsed = validateFigureSpecObject(raw, {
    canonicalizePairKeys: true,
    requireVersion: true,
  });
  return parsed as FigureSpecV1;
}

export function resolveFigureSpec(
  scene: SceneSpec,
  spec: FigureSpecInput | null | undefined,
  options: ResolveFigureSpecOptions = {},
): ResolveFigureSpecResult {
  const strict = options.strict === true;
  const warnings: FigureSpecWarning[] = [];

  const validated =
    spec === null || spec === undefined
      ? null
      : validateFigureSpecObject(spec, {
          canonicalizePairKeys: false,
          requireVersion: false,
        });

  const normalizedTargetSha =
    options.sourceSha256 !== undefined
      ? validateSourceSha256(options.sourceSha256, "/source/sha256")
      : undefined;

  const baseFigure = createDefaultFigureDocumentState(
    scene,
    resolveStandardCrystalCameraState(scene.cell.vectors, 0),
  );

  const familyKeyByCanonicalPair = buildSceneFamilyLookup(scene);
  const presentElements = new Set(scene.atoms.map((atom) => atom.element));

  const specSha = validated?.source?.sha256;
  const fingerprintMismatch =
    specSha !== undefined &&
    normalizedTargetSha !== undefined &&
    specSha !== normalizedTargetSha;

  if (fingerprintMismatch) {
    emitWarningOrThrow(warnings, strict, {
      code: "source-fingerprint-mismatch",
      message:
        "FigureSpec source.sha256 does not match the target structure; skipping site-specific atoms.sites and bonds.relations overrides.",
      path: "/source/sha256",
    });
  }

  const bonding = resolveBonding(
    scene,
    baseFigure.bonding,
    validated?.bonding,
    familyKeyByCanonicalPair,
    presentElements,
    warnings,
    strict,
  );

  const { camera, cameraHint } = resolveCamera(
    scene.cell.vectors,
    validated?.camera,
  );

  const { display, style, lighting, exportSettings, exportSizing } =
    resolveAppearanceDisplayAndExport(
      scene,
      baseFigure,
      validated,
      fingerprintMismatch,
      familyKeyByCanonicalPair,
      presentElements,
      warnings,
      strict,
    );

  // Advisory warning when fog.enabled is explicitly true against transparent export background.
  if (
    validated?.scene?.fog?.enabled === true &&
    exportSettings.background === "transparent"
  ) {
    warnings.push({
      code: "fog-disabled-for-transparent-background",
      message:
        "Depth fog is disabled when exporting with a transparent background.",
      path: "/scene/fog/enabled",
    });
  }

  const figure: FigureDocumentState = {
    bonding,
    camera,
    display,
    export: exportSettings,
    lighting,
    style,
  };

  const connectivityDeferred =
    scene.connectivity === "deferred" && !specNeedsConnectivity(validated);

  const resolvedSpec = serializeFigureDocumentToSpec(figure, {
    cameraHint,
    exportSizing,
    omitBondingAlgorithm: connectivityDeferred,
    scene,
    sourceSha256: normalizedTargetSha ?? specSha,
  });

  return {
    cameraHint,
    connectivityDeferred,
    exportSizing,
    figure,
    resolvedSpec,
    warnings,
  };
}

export function serializeFigureDocumentToSpec(
  figure: FigureDocumentState,
  options: SerializeFigureDocumentOptions = {},
): FigureSpecV1 {
  const cellVectors =
    options.cellVectors ??
    options.scene?.cell.vectors ??
    withDefaultCellVectors([]);

  const sourceSha256 =
    options.sourceSha256 !== undefined
      ? validateSourceSha256(options.sourceSha256, "/source/sha256")
      : undefined;

  const bonding = serializeBonding(
    figure.bonding,
    options.omitBondingAlgorithm ?? options.scene?.connectivity === "deferred",
  );
  const camera = serializeCamera(figure.camera, cellVectors, options.cameraHint);

  const atomRadiusModel: AtomRadiusModel =
    figure.style.atomRadiusModel === CUSTOM_ATOM_RADIUS_MODEL
      ? figure.style.objectStyles.customRadiusBaseModel ?? "uniform"
      : figure.style.atomRadiusModel;
  const atomRadiusPercent =
    figure.style.atomRadiusModel === CUSTOM_ATOM_RADIUS_MODEL
      ? figure.style.objectStyles.customRadiusPreviousScale ??
        figure.style.atomRadius
      : figure.style.atomRadius;

  const serializedElements = serializeAtomElementOverrides(figure.style);
  const serializedSites = serializeAtomSiteOverrides(figure.style);
  const serializedFamilies = serializeBondFamilyOverrides(
    figure.style.objectStyles.bondFamilyOverrides,
  );
  const serializedRelations = serializeBondRelationOverrides(
    figure.style.objectStyles.bondOverrides,
  );

  const rawBondRadiusAngstrom = cleanDecimal(
    figure.style.bondThickness / (100 / BOND_RADIUS_UNIT_ANGSTROM),
  );
  const bondRadiusAngstrom =
    rawBondRadiusAngstrom <= 0
      ? 0
      : Math.min(
          MAX_BOND_RADIUS_ANGSTROM,
          Math.max(MIN_BOND_RADIUS_ANGSTROM, rawBondRadiusAngstrom),
        );

  const exportSizing: ExportSizing = options.exportSizing ?? "fixed";

  return {
    version: 1,
    ...(sourceSha256 ? { source: { sha256: sourceSha256 } } : {}),
    structure: {
      periodicImages: {
        bondedNeighbors: figure.display.visibility.oneHopBondedAtoms,
        boundary: figure.display.visibility.boundaryAtoms,
      },
      visible: figure.export.components.structure,
    },
    ...(bonding ? { bonding } : {}),
    ...(camera ? { camera } : {}),
    atoms: {
      autoDistinguishColors: figure.style.distinguishSimilarColors,
      colorScheme: baseColorSchemeForStyle(figure.style),
      ...(serializedElements ? { elements: serializedElements } : {}),
      opacity: opacityPercentToFraction(figure.display.opacity.atoms),
      radiusModel: atomRadiusModel,
      radiusScale: cleanDecimal(atomRadiusPercent / 100),
      ...(serializedSites ? { sites: serializedSites } : {}),
      visible: figure.display.visibility.atoms,
    },
    bonds: {
      color:
        figure.style.bondColorMode === "bicolor"
          ? "byAtom"
          : figure.style.bondColor.toLowerCase(),
      ...(serializedFamilies ? { families: serializedFamilies } : {}),
      opacity: opacityPercentToFraction(figure.display.opacity.bonds),
      radiusAngstrom: bondRadiusAngstrom,
      ...(serializedRelations ? { relations: serializedRelations } : {}),
      visible: figure.display.visibility.bonds,
    },
    polyhedra: {
      edgeWidthScale: figure.display.structureLineWidth.polyhedra,
      opacity: opacityPercentToFraction(figure.display.opacity.polyhedra),
      visible: figure.display.visibility.polyhedra,
    },
    unitCell: {
      lineStyle: figure.display.unitCellLineStyle,
      lineWidthScale: figure.display.structureLineWidth.unitCell,
      opacity: opacityPercentToFraction(figure.display.opacity.unitCell),
      visible: figure.display.visibility.unitCell,
    },
    scene: {
      fog: {
        affectUnitCell: figure.style.fogAffectsUnitCell,
        amount: cleanDecimal(figure.style.fogAmount / 100),
        // Omit default enabled: true on transparent background so replaying a
        // --write-spec snapshot does not trigger the explicit-fog advisory warning.
        ...(figure.export.background === "transparent" &&
        figure.style.fogEnabled
          ? {}
          : { enabled: figure.style.fogEnabled }),
        start: cleanDecimal(figure.style.fogStart / 100),
      },
      lighting: {
        intensityScale: figure.lighting.strength,
      },
      material: figure.style.materialPreset,
    },
    legend: {
      layout: figure.export.legendLayout,
      visible: figure.export.components.legend,
    },
    axes: {
      labels: figure.display.showCrystalAxisLabels,
      visible: figure.export.components.crystalAxes,
    },
    export: {
      background: figure.export.background,
      composition: figure.export.combineComponents ? "combined" : "separate",
      format: figure.export.format,
      heightPx: figure.export.height,
      meshQuality: figure.export.meshQuality,
      sizing: exportSizing,
      supersampling: figure.export.supersampling,
      widthPx: figure.export.width,
    },
  };
}

function validateFigureSpecObject(
  raw: unknown,
  options: { canonicalizePairKeys: boolean; requireVersion: boolean },
): FigureSpecInput {
  const root = expectPlainObject(raw, "");
  assertAllowedKeys(root, TOP_LEVEL_KEYS, "");

  const result: FigureSpecInput = {};

  if (options.requireVersion || root.version !== undefined) {
    assertNotNull(root.version, "/version");
    if (typeof root.version !== "number" || root.version !== 1) {
      throw new FigureSpecResolutionError(
        `Unsupported FigureSpec version "${String(root.version)}". Expected integer 1.`,
        "unsupported-version",
        "/version",
      );
    }
    result.version = 1;
  }

  if (root.source !== undefined) {
    result.source = validateSource(root.source, "/source");
  }
  if (root.structure !== undefined) {
    result.structure = validateStructure(root.structure, "/structure");
  }
  if (root.bonding !== undefined) {
    result.bonding = validateBonding(
      root.bonding,
      "/bonding",
      options.canonicalizePairKeys,
    );
  }
  if (root.camera !== undefined) {
    result.camera = validateCamera(root.camera, "/camera");
  }
  if (root.atoms !== undefined) {
    result.atoms = validateAtoms(root.atoms, "/atoms");
  }
  if (root.bonds !== undefined) {
    result.bonds = validateBonds(
      root.bonds,
      "/bonds",
      options.canonicalizePairKeys,
    );
  }
  if (root.polyhedra !== undefined) {
    result.polyhedra = validatePolyhedra(root.polyhedra, "/polyhedra");
  }
  if (root.unitCell !== undefined) {
    result.unitCell = validateUnitCell(root.unitCell, "/unitCell");
  }
  if (root.scene !== undefined) {
    result.scene = validateScene(root.scene, "/scene");
  }
  if (root.legend !== undefined) {
    result.legend = validateLegend(root.legend, "/legend");
  }
  if (root.axes !== undefined) {
    result.axes = validateAxes(root.axes, "/axes");
  }
  if (root.export !== undefined) {
    result.export = validateExport(root.export, "/export");
  }

  // Cross-section invariant: at least one of structure, legend, or axes must be visible.
  const effectiveStructureVisible = result.structure?.visible ?? true;
  const effectiveLegendVisible = result.legend?.visible ?? false;
  const effectiveAxesVisible = result.axes?.visible ?? false;
  if (
    !effectiveStructureVisible &&
    !effectiveLegendVisible &&
    !effectiveAxesVisible
  ) {
    throw new FigureSpecResolutionError(
      "At least one of structure.visible, legend.visible, or axes.visible must be true.",
      "no-components",
      "",
    );
  }

  return result;
}

function validateSource(raw: unknown, path: string): FigureSpecSource {
  const obj = expectPlainObject(raw, path);
  assertAllowedKeys(obj, SOURCE_KEYS, path);
  if (obj.sha256 === undefined) {
    throw new FigureSpecResolutionError(
      "source.sha256 is required when source is specified.",
      "missing-field",
      joinJsonPointer(path, "sha256"),
    );
  }
  return {
    sha256: validateSourceSha256(obj.sha256, joinJsonPointer(path, "sha256")),
  };
}

function validateSourceSha256(value: unknown, path: string): string {
  assertNotNull(value, path);
  if (typeof value !== "string" || !SHA256_HEX_PATTERN.test(value)) {
    throw new FigureSpecResolutionError(
      `${path} must be a 64-character hexadecimal SHA-256 string.`,
      "invalid-source-sha256",
      path,
    );
  }
  return value.toLowerCase();
}

function validateStructure(raw: unknown, path: string): FigureSpecStructure {
  const obj = expectPlainObject(raw, path);
  assertAllowedKeys(obj, STRUCTURE_KEYS, path);

  const result: FigureSpecStructure = {};
  if (obj.visible !== undefined) {
    result.visible = expectBoolean(obj.visible, joinJsonPointer(path, "visible"));
  }
  if (obj.periodicImages !== undefined) {
    const piPath = joinJsonPointer(path, "periodicImages");
    const piObj = expectPlainObject(obj.periodicImages, piPath);
    assertAllowedKeys(piObj, PERIODIC_IMAGES_KEYS, piPath);
    const periodicImages: FigureSpecPeriodicImages = {};
    if (piObj.boundary !== undefined) {
      periodicImages.boundary = expectBoolean(
        piObj.boundary,
        joinJsonPointer(piPath, "boundary"),
      );
    }
    if (piObj.bondedNeighbors !== undefined) {
      periodicImages.bondedNeighbors = expectBoolean(
        piObj.bondedNeighbors,
        joinJsonPointer(piPath, "bondedNeighbors"),
      );
    }
    result.periodicImages = periodicImages;
  }
  return result;
}

function validateBonding(
  raw: unknown,
  path: string,
  canonicalizePairKeys: boolean,
): FigureSpecBonding {
  const obj = expectPlainObject(raw, path);
  assertAllowedKeys(obj, BONDING_KEYS, path);

  const result: FigureSpecBonding = {};
  if (obj.algorithm !== undefined) {
    const algPath = joinJsonPointer(path, "algorithm");
    assertNotNull(obj.algorithm, algPath);
    if (
      typeof obj.algorithm !== "string" ||
      !VALID_BOND_ALGORITHMS.has(obj.algorithm)
    ) {
      throw new FigureSpecResolutionError(
        `Invalid bonding algorithm "${String(obj.algorithm)}".`,
        "invalid-bond-algorithm",
        algPath,
      );
    }
    result.algorithm = obj.algorithm as BondAlgorithm;
  }

  if (obj.cutoffs !== undefined) {
    const cutoffsPath = joinJsonPointer(path, "cutoffs");
    const cutoffsObj = expectPlainObject(obj.cutoffs, cutoffsPath);
    const entries = Object.entries(cutoffsObj);
    if (entries.length > MAX_BOND_CUTOFF_ENTRIES) {
      throw new FigureSpecResolutionError(
        `bonding.cutoffs exceeds maximum of ${MAX_BOND_CUTOFF_ENTRIES} entries (got ${entries.length}).`,
        "too-many-cutoffs",
        cutoffsPath,
      );
    }
    const seenCanonical = new Map<string, string>();
    const normalizedEntries: Array<[string, FigureSpecBondCutoff]> = [];

    for (const [rawKey, rawRange] of entries) {
      const entryPath = joinJsonPointer(cutoffsPath, rawKey);
      const pair = parseElementPairKey(rawKey);
      if (!pair) {
        throw new FigureSpecResolutionError(
          `Invalid bonding cutoff pair "${rawKey}". Expected "ElementA|ElementB" with non-empty trimmed symbols.`,
          "invalid-bond-family-key",
          entryPath,
        );
      }
      const canonicalKey = canonicalElementPairId(pair[0], pair[1]);
      const previousKey = seenCanonical.get(canonicalKey);
      if (previousKey !== undefined) {
        throw new FigureSpecResolutionError(
          `Duplicate unordered element pair "${rawKey}" conflicts with "${previousKey}" in bonding.cutoffs.`,
          "duplicate-bond-family-key",
          cutoffsPath,
        );
      }
      seenCanonical.set(canonicalKey, rawKey);

      const rangeObj = expectPlainObject(rawRange, entryPath);
      assertAllowedKeys(rangeObj, BOND_CUTOFF_KEYS, entryPath);
      const minPath = joinJsonPointer(entryPath, "minAngstrom");
      const maxPath = joinJsonPointer(entryPath, "maxAngstrom");
      if (rangeObj.minAngstrom === undefined) {
        throw new FigureSpecResolutionError(
          `${minPath} is required.`,
          "missing-field",
          minPath,
        );
      }
      if (rangeObj.maxAngstrom === undefined) {
        throw new FigureSpecResolutionError(
          `${maxPath} is required.`,
          "missing-field",
          maxPath,
        );
      }
      const minAngstrom = expectFiniteNumber(rangeObj.minAngstrom, minPath);
      const maxAngstrom = expectFiniteNumber(rangeObj.maxAngstrom, maxPath);
      if (minAngstrom < 0) {
        throw new FigureSpecResolutionError(
          `${minPath} must be >= 0, got ${minAngstrom}.`,
          "invalid-bond-cutoff-range",
          minPath,
        );
      }
      if (maxAngstrom <= minAngstrom) {
        throw new FigureSpecResolutionError(
          `${maxPath} must be > minAngstrom (${minAngstrom}), got ${maxAngstrom}.`,
          "invalid-bond-cutoff-range",
          maxPath,
        );
      }
      normalizedEntries.push([
        canonicalizePairKeys ? canonicalKey : rawKey,
        { maxAngstrom, minAngstrom },
      ]);
    }

    if (canonicalizePairKeys) {
      normalizedEntries.sort(([left], [right]) => left.localeCompare(right));
    }
    result.cutoffs = Object.fromEntries(normalizedEntries);
  }

  return result;
}

function validateCamera(raw: unknown, path: string): FigureSpecCamera {
  const obj = expectPlainObject(raw, path);
  assertAllowedKeys(obj, CAMERA_KEYS, path);

  const result: FigureSpecCamera = {};
  if (obj.view !== undefined) {
    result.view = expectNonZeroVectorTuple(
      obj.view,
      joinJsonPointer(path, "view"),
    );
  }
  if (obj.plane !== undefined) {
    result.plane = expectNonZeroVectorTuple(
      obj.plane,
      joinJsonPointer(path, "plane"),
    );
  }
  if (result.view !== undefined && result.plane !== undefined) {
    throw new FigureSpecResolutionError(
      "camera.view and camera.plane are mutually exclusive.",
      "ambiguous-camera",
      path,
    );
  }
  if (obj.up !== undefined) {
    const upPath = joinJsonPointer(path, "up");
    result.up = expectNonZeroVectorTuple(obj.up, upPath);
    if (result.view === undefined && result.plane === undefined) {
      throw new FigureSpecResolutionError(
        "camera.up must be paired with camera.view or camera.plane.",
        "invalid-camera",
        upPath,
      );
    }
    if (result.view !== undefined && areVectorsCollinear(result.view, result.up)) {
      throw new FigureSpecResolutionError(
        "camera.up must not be collinear with camera.view.",
        "degenerate-camera-up",
        upPath,
      );
    }
  }
  if (obj.rollDegrees !== undefined) {
    result.rollDegrees = normalizeRollDegreesExact(
      expectFiniteNumber(obj.rollDegrees, joinJsonPointer(path, "rollDegrees")),
    );
  }

  return result;
}

function validateAtoms(raw: unknown, path: string): FigureSpecAtoms {
  const obj = expectPlainObject(raw, path);
  assertAllowedKeys(obj, ATOMS_KEYS, path);

  const result: FigureSpecAtoms = {};
  if (obj.visible !== undefined) {
    result.visible = expectBoolean(obj.visible, joinJsonPointer(path, "visible"));
  }
  if (obj.opacity !== undefined) {
    result.opacity = expectNumberInRange(
      obj.opacity,
      0,
      1,
      joinJsonPointer(path, "opacity"),
    );
  }
  if (obj.colorScheme !== undefined) {
    const schemePath = joinJsonPointer(path, "colorScheme");
    assertNotNull(obj.colorScheme, schemePath);
    if (
      typeof obj.colorScheme !== "string" ||
      !VALID_COLOR_SCHEME_IDS.has(obj.colorScheme)
    ) {
      throw new FigureSpecResolutionError(
        `Unknown color scheme "${String(obj.colorScheme)}".`,
        "unknown-color-scheme",
        schemePath,
      );
    }
    result.colorScheme = obj.colorScheme;
  }
  if (obj.autoDistinguishColors !== undefined) {
    result.autoDistinguishColors = expectBoolean(
      obj.autoDistinguishColors,
      joinJsonPointer(path, "autoDistinguishColors"),
    );
  }
  if (obj.radiusModel !== undefined) {
    const modelPath = joinJsonPointer(path, "radiusModel");
    assertNotNull(obj.radiusModel, modelPath);
    if (
      typeof obj.radiusModel !== "string" ||
      !VALID_ATOM_RADIUS_MODELS.has(obj.radiusModel as AtomRadiusModel)
    ) {
      throw new FigureSpecResolutionError(
        `Invalid atoms.radiusModel "${String(obj.radiusModel)}".`,
        "invalid-atom-radius-model",
        modelPath,
      );
    }
    result.radiusModel = obj.radiusModel as AtomRadiusModel;
  }
  if (obj.radiusScale !== undefined) {
    result.radiusScale = expectNumberInRange(
      obj.radiusScale,
      0,
      1,
      joinJsonPointer(path, "radiusScale"),
    );
  }
  if (obj.elements !== undefined) {
    const elementsPath = joinJsonPointer(path, "elements");
    const elementsObj = expectPlainObject(obj.elements, elementsPath);
    const elementEntries: Array<[string, FigureSpecAtomOverride]> = [];
    for (const [key, rawOverride] of Object.entries(elementsObj)) {
      const entryPath = joinJsonPointer(elementsPath, key);
      assertNonEmptyTrimmedKey(key, entryPath, "element key");
      elementEntries.push([key, validateAtomOverride(rawOverride, entryPath)]);
    }
    result.elements = Object.fromEntries(elementEntries);
  }
  if (obj.sites !== undefined) {
    const sitesPath = joinJsonPointer(path, "sites");
    const sitesObj = expectPlainObject(obj.sites, sitesPath);
    const siteEntries: Array<[string, FigureSpecAtomOverride]> = [];
    for (const [key, rawOverride] of Object.entries(sitesObj)) {
      const entryPath = joinJsonPointer(sitesPath, key);
      assertNonEmptyTrimmedKey(key, entryPath, "site ID");
      siteEntries.push([key, validateAtomOverride(rawOverride, entryPath)]);
    }
    result.sites = Object.fromEntries(siteEntries);
  }

  return result;
}

function validateAtomOverride(
  raw: unknown,
  path: string,
): FigureSpecAtomOverride {
  const obj = expectPlainObject(raw, path);
  assertAllowedKeys(obj, ATOM_OVERRIDE_KEYS, path);

  const override: FigureSpecAtomOverride = {};
  if (obj.visible !== undefined) {
    override.visible = expectBoolean(
      obj.visible,
      joinJsonPointer(path, "visible"),
    );
  }
  if (obj.color !== undefined) {
    override.color = expectHexColor6(
      obj.color,
      joinJsonPointer(path, "color"),
    );
  }
  if (obj.opacity !== undefined) {
    override.opacity = expectNumberInRange(
      obj.opacity,
      0,
      1,
      joinJsonPointer(path, "opacity"),
    );
  }
  if (obj.radiusAngstrom !== undefined) {
    const radiusPath = joinJsonPointer(path, "radiusAngstrom");
    const radius = expectFiniteNumber(obj.radiusAngstrom, radiusPath);
    if (radius < MIN_OVERRIDE_RADIUS_ANGSTROM) {
      throw new FigureSpecResolutionError(
        `${radiusPath} must be >= ${MIN_OVERRIDE_RADIUS_ANGSTROM}, got ${radius}.`,
        "out-of-range",
        radiusPath,
      );
    }
    override.radiusAngstrom = radius;
  }
  return override;
}

function validateBonds(
  raw: unknown,
  path: string,
  canonicalizePairKeys: boolean,
): FigureSpecBonds {
  const obj = expectPlainObject(raw, path);
  assertAllowedKeys(obj, BONDS_KEYS, path);

  const result: FigureSpecBonds = {};
  if (obj.visible !== undefined) {
    result.visible = expectBoolean(obj.visible, joinJsonPointer(path, "visible"));
  }
  if (obj.opacity !== undefined) {
    result.opacity = expectNumberInRange(
      obj.opacity,
      0,
      1,
      joinJsonPointer(path, "opacity"),
    );
  }
  if (obj.radiusAngstrom !== undefined) {
    const radiusPath = joinJsonPointer(path, "radiusAngstrom");
    const radius = expectFiniteNumber(obj.radiusAngstrom, radiusPath);
    const valid =
      radius === 0 ||
      (radius >= MIN_BOND_RADIUS_ANGSTROM && radius <= MAX_BOND_RADIUS_ANGSTROM);
    if (!valid) {
      throw new FigureSpecResolutionError(
        `${radiusPath} must be 0 or in [${MIN_BOND_RADIUS_ANGSTROM}, ${MAX_BOND_RADIUS_ANGSTROM}], got ${radius}.`,
        "out-of-range",
        radiusPath,
      );
    }
    result.radiusAngstrom = radius;
  }
  if (obj.color !== undefined) {
    const colorPath = joinJsonPointer(path, "color");
    assertNotNull(obj.color, colorPath);
    if (obj.color === "byAtom") {
      result.color = "byAtom";
    } else if (
      typeof obj.color === "string" &&
      HEX_COLOR_6_PATTERN.test(obj.color)
    ) {
      result.color = obj.color.toLowerCase();
    } else {
      throw new FigureSpecResolutionError(
        `${colorPath} must be "byAtom" or a #RRGGBB hex color.`,
        "invalid-bond-color",
        colorPath,
      );
    }
  }
  if (obj.families !== undefined) {
    const familiesPath = joinJsonPointer(path, "families");
    const familiesObj = expectPlainObject(obj.families, familiesPath);
    const seenCanonical = new Map<string, string>();
    const normalizedEntries: Array<[string, FigureSpecBondOverride]> = [];

    for (const [rawKey, rawOverride] of Object.entries(familiesObj)) {
      const entryPath = joinJsonPointer(familiesPath, rawKey);
      const pair = parseElementPairKey(rawKey);
      if (!pair) {
        throw new FigureSpecResolutionError(
          `Invalid bond family key "${rawKey}". Expected "ElementA|ElementB" with non-empty trimmed symbols.`,
          "invalid-bond-family-key",
          entryPath,
        );
      }
      const canonicalKey = canonicalElementPairId(pair[0], pair[1]);
      const previousKey = seenCanonical.get(canonicalKey);
      if (previousKey !== undefined) {
        throw new FigureSpecResolutionError(
          `Duplicate unordered bond family "${rawKey}" conflicts with "${previousKey}" in bonds.families.`,
          "duplicate-bond-family-key",
          familiesPath,
        );
      }
      seenCanonical.set(canonicalKey, rawKey);
      normalizedEntries.push([
        canonicalizePairKeys ? canonicalKey : rawKey,
        validateBondOverride(rawOverride, entryPath),
      ]);
    }

    if (canonicalizePairKeys) {
      normalizedEntries.sort(([left], [right]) => left.localeCompare(right));
    }
    result.families = Object.fromEntries(normalizedEntries);
  }
  if (obj.relations !== undefined) {
    const relationsPath = joinJsonPointer(path, "relations");
    const relationsObj = expectPlainObject(obj.relations, relationsPath);
    const relationEntries: Array<[string, FigureSpecBondOverride]> = [];
    for (const [key, rawOverride] of Object.entries(relationsObj)) {
      const entryPath = joinJsonPointer(relationsPath, key);
      assertNonEmptyTrimmedKey(key, entryPath, "bond relation ID");
      relationEntries.push([key, validateBondOverride(rawOverride, entryPath)]);
    }
    result.relations = Object.fromEntries(relationEntries);
  }

  return result;
}

function validateBondOverride(
  raw: unknown,
  path: string,
): FigureSpecBondOverride {
  const obj = expectPlainObject(raw, path);
  assertAllowedKeys(obj, BOND_OVERRIDE_KEYS, path);

  const override: FigureSpecBondOverride = {};
  if (obj.visible !== undefined) {
    override.visible = expectBoolean(
      obj.visible,
      joinJsonPointer(path, "visible"),
    );
  }
  if (obj.opacity !== undefined) {
    override.opacity = expectNumberInRange(
      obj.opacity,
      0,
      1,
      joinJsonPointer(path, "opacity"),
    );
  }
  if (obj.radiusAngstrom !== undefined) {
    const radiusPath = joinJsonPointer(path, "radiusAngstrom");
    const radius = expectFiniteNumber(obj.radiusAngstrom, radiusPath);
    if (radius < MIN_OVERRIDE_RADIUS_ANGSTROM) {
      throw new FigureSpecResolutionError(
        `${radiusPath} must be >= ${MIN_OVERRIDE_RADIUS_ANGSTROM}, got ${radius}.`,
        "out-of-range",
        radiusPath,
      );
    }
    override.radiusAngstrom = radius;
  }
  return override;
}

function validatePolyhedra(raw: unknown, path: string): FigureSpecPolyhedra {
  const obj = expectPlainObject(raw, path);
  assertAllowedKeys(obj, POLYHEDRA_KEYS, path);

  const result: FigureSpecPolyhedra = {};
  if (obj.visible !== undefined) {
    result.visible = expectBoolean(obj.visible, joinJsonPointer(path, "visible"));
  }
  if (obj.opacity !== undefined) {
    result.opacity = expectNumberInRange(
      obj.opacity,
      0,
      1,
      joinJsonPointer(path, "opacity"),
    );
  }
  if (obj.edgeWidthScale !== undefined) {
    result.edgeWidthScale = expectNumberInRange(
      obj.edgeWidthScale,
      STRUCTURE_LINE_WIDTH_MIN,
      STRUCTURE_LINE_WIDTH_MAX,
      joinJsonPointer(path, "edgeWidthScale"),
    );
  }
  return result;
}

function validateUnitCell(raw: unknown, path: string): FigureSpecUnitCell {
  const obj = expectPlainObject(raw, path);
  assertAllowedKeys(obj, UNIT_CELL_KEYS, path);

  const result: FigureSpecUnitCell = {};
  if (obj.visible !== undefined) {
    result.visible = expectBoolean(obj.visible, joinJsonPointer(path, "visible"));
  }
  if (obj.opacity !== undefined) {
    result.opacity = expectNumberInRange(
      obj.opacity,
      0,
      1,
      joinJsonPointer(path, "opacity"),
    );
  }
  if (obj.lineStyle !== undefined) {
    const stylePath = joinJsonPointer(path, "lineStyle");
    assertNotNull(obj.lineStyle, stylePath);
    if (
      typeof obj.lineStyle !== "string" ||
      !VALID_UNIT_CELL_LINE_STYLES.has(obj.lineStyle as UnitCellLineStyle)
    ) {
      throw new FigureSpecResolutionError(
        `Invalid unitCell.lineStyle "${String(obj.lineStyle)}".`,
        "invalid-unit-cell-line-style",
        stylePath,
      );
    }
    result.lineStyle = obj.lineStyle as UnitCellLineStyle;
  }
  if (obj.lineWidthScale !== undefined) {
    result.lineWidthScale = expectNumberInRange(
      obj.lineWidthScale,
      STRUCTURE_LINE_WIDTH_MIN,
      STRUCTURE_LINE_WIDTH_MAX,
      joinJsonPointer(path, "lineWidthScale"),
    );
  }
  return result;
}

function validateScene(raw: unknown, path: string): FigureSpecScene {
  const obj = expectPlainObject(raw, path);
  assertAllowedKeys(obj, SCENE_KEYS, path);

  const result: FigureSpecScene = {};
  if (obj.material !== undefined) {
    const materialPath = joinJsonPointer(path, "material");
    assertNotNull(obj.material, materialPath);
    if (
      typeof obj.material !== "string" ||
      !VALID_MATERIAL_PRESET_IDS.has(obj.material)
    ) {
      throw new FigureSpecResolutionError(
        `Unknown material preset "${String(obj.material)}".`,
        "unknown-material-preset",
        materialPath,
      );
    }
    result.material = obj.material as MaterialPresetId;
  }
  if (obj.lighting !== undefined) {
    const lightingPath = joinJsonPointer(path, "lighting");
    const lightingObj = expectPlainObject(obj.lighting, lightingPath);
    assertAllowedKeys(lightingObj, SCENE_LIGHTING_KEYS, lightingPath);
    const lighting: FigureSpecSceneLighting = {};
    if (lightingObj.intensityScale !== undefined) {
      lighting.intensityScale = expectNumberInRange(
        lightingObj.intensityScale,
        MIN_LIGHT_STRENGTH,
        MAX_LIGHT_STRENGTH,
        joinJsonPointer(lightingPath, "intensityScale"),
      );
    }
    result.lighting = lighting;
  }
  if (obj.fog !== undefined) {
    const fogPath = joinJsonPointer(path, "fog");
    const fogObj = expectPlainObject(obj.fog, fogPath);
    assertAllowedKeys(fogObj, SCENE_FOG_KEYS, fogPath);
    const fog: FigureSpecSceneFog = {};
    if (fogObj.enabled !== undefined) {
      fog.enabled = expectBoolean(
        fogObj.enabled,
        joinJsonPointer(fogPath, "enabled"),
      );
    }
    if (fogObj.start !== undefined) {
      fog.start = expectNumberInRange(
        fogObj.start,
        0,
        1,
        joinJsonPointer(fogPath, "start"),
      );
    }
    if (fogObj.amount !== undefined) {
      fog.amount = expectNumberInRange(
        fogObj.amount,
        0,
        1,
        joinJsonPointer(fogPath, "amount"),
      );
    }
    if (fogObj.affectUnitCell !== undefined) {
      fog.affectUnitCell = expectBoolean(
        fogObj.affectUnitCell,
        joinJsonPointer(fogPath, "affectUnitCell"),
      );
    }
    result.fog = fog;
  }
  return result;
}

function validateLegend(raw: unknown, path: string): FigureSpecLegend {
  const obj = expectPlainObject(raw, path);
  assertAllowedKeys(obj, LEGEND_KEYS, path);

  const result: FigureSpecLegend = {};
  if (obj.visible !== undefined) {
    result.visible = expectBoolean(obj.visible, joinJsonPointer(path, "visible"));
  }
  if (obj.layout !== undefined) {
    const layoutPath = joinJsonPointer(path, "layout");
    assertNotNull(obj.layout, layoutPath);
    if (
      typeof obj.layout !== "string" ||
      !EXPORT_LEGEND_LAYOUT_OPTIONS.includes(obj.layout as ExportLegendLayout)
    ) {
      throw new FigureSpecResolutionError(
        `Invalid legend.layout "${String(obj.layout)}".`,
        "invalid-export-legend-layout",
        layoutPath,
      );
    }
    result.layout = obj.layout as ExportLegendLayout;
  }
  return result;
}

function validateAxes(raw: unknown, path: string): FigureSpecAxes {
  const obj = expectPlainObject(raw, path);
  assertAllowedKeys(obj, AXES_KEYS, path);

  const result: FigureSpecAxes = {};
  if (obj.visible !== undefined) {
    result.visible = expectBoolean(obj.visible, joinJsonPointer(path, "visible"));
  }
  if (obj.labels !== undefined) {
    result.labels = expectBoolean(obj.labels, joinJsonPointer(path, "labels"));
  }
  return result;
}

function validateExport(raw: unknown, path: string): FigureSpecExport {
  const obj = expectPlainObject(raw, path);
  assertAllowedKeys(obj, EXPORT_KEYS, path);

  const result: FigureSpecExport = {};

  if (obj.widthPx !== undefined) {
    result.widthPx = expectIntegerInRange(
      obj.widthPx,
      EXPORT_DIMENSION_MIN,
      EXPORT_DIMENSION_MAX,
      joinJsonPointer(path, "widthPx"),
    );
  }
  if (obj.heightPx !== undefined) {
    result.heightPx = expectIntegerInRange(
      obj.heightPx,
      EXPORT_DIMENSION_MIN,
      EXPORT_DIMENSION_MAX,
      joinJsonPointer(path, "heightPx"),
    );
  }
  if (obj.sizing !== undefined) {
    const sizingPath = joinJsonPointer(path, "sizing");
    assertNotNull(obj.sizing, sizingPath);
    if (
      typeof obj.sizing !== "string" ||
      !VALID_EXPORT_SIZINGS.has(obj.sizing as ExportSizing)
    ) {
      throw new FigureSpecResolutionError(
        `Invalid export.sizing "${String(obj.sizing)}".`,
        "invalid-export-sizing",
        sizingPath,
      );
    }
    result.sizing = obj.sizing as ExportSizing;
  }
  if (obj.format !== undefined) {
    const formatPath = joinJsonPointer(path, "format");
    assertNotNull(obj.format, formatPath);
    if (
      typeof obj.format !== "string" ||
      !EXPORT_FORMAT_OPTIONS.includes(obj.format as ExportFormat)
    ) {
      throw new FigureSpecResolutionError(
        `Invalid export.format "${String(obj.format)}".`,
        "invalid-export-format",
        formatPath,
      );
    }
    result.format = obj.format as ExportFormat;
  }
  if (obj.background !== undefined) {
    const bgPath = joinJsonPointer(path, "background");
    assertNotNull(obj.background, bgPath);
    if (
      typeof obj.background !== "string" ||
      !EXPORT_BACKGROUND_OPTIONS.includes(obj.background as ExportBackground)
    ) {
      throw new FigureSpecResolutionError(
        `Invalid export.background "${String(obj.background)}".`,
        "invalid-export-background",
        bgPath,
      );
    }
    result.background = obj.background as ExportBackground;
  }
  if (obj.supersampling !== undefined) {
    const ssPath = joinJsonPointer(path, "supersampling");
    assertNotNull(obj.supersampling, ssPath);
    if (
      typeof obj.supersampling !== "number" ||
      !Number.isInteger(obj.supersampling) ||
      !EXPORT_SUPERSAMPLING_OPTIONS.includes(
        obj.supersampling as ExportSupersampling,
      )
    ) {
      throw new FigureSpecResolutionError(
        `Invalid export.supersampling "${String(obj.supersampling)}".`,
        "supersampling-invalid",
        ssPath,
      );
    }
    result.supersampling = obj.supersampling as ExportSupersampling;
  }
  if (obj.meshQuality !== undefined) {
    const mqPath = joinJsonPointer(path, "meshQuality");
    assertNotNull(obj.meshQuality, mqPath);
    if (
      typeof obj.meshQuality !== "string" ||
      !EXPORT_MESH_QUALITY_OPTIONS.includes(
        obj.meshQuality as ExportMeshQuality,
      )
    ) {
      throw new FigureSpecResolutionError(
        `Invalid export.meshQuality "${String(obj.meshQuality)}".`,
        "invalid-export-mesh-quality",
        mqPath,
      );
    }
    result.meshQuality = obj.meshQuality as ExportMeshQuality;
  }
  if (obj.composition !== undefined) {
    const compPath = joinJsonPointer(path, "composition");
    assertNotNull(obj.composition, compPath);
    if (
      typeof obj.composition !== "string" ||
      !VALID_EXPORT_COMPOSITIONS.has(obj.composition as ExportComposition)
    ) {
      throw new FigureSpecResolutionError(
        `Invalid export.composition "${String(obj.composition)}".`,
        "invalid-export-composition",
        compPath,
      );
    }
    result.composition = obj.composition as ExportComposition;
  }

  const effectiveFormat = result.format ?? "png";
  if (effectiveFormat === "jpg" && result.background === "transparent") {
    throw new FigureSpecResolutionError(
      'JPG export does not support "transparent" background; use "white" or "black".',
      "jpg-needs-opaque-background",
      joinJsonPointer(path, "background"),
    );
  }

  const effectiveWidth = result.widthPx ?? 2000;
  const effectiveHeight = result.heightPx ?? 2000;
  const effectiveSupersampling = result.supersampling ?? 2;
  const renderWidth = effectiveWidth * effectiveSupersampling;
  const renderHeight = effectiveHeight * effectiveSupersampling;
  if (
    renderWidth > EXPORT_RENDER_DIMENSION_MAX ||
    renderHeight > EXPORT_RENDER_DIMENSION_MAX ||
    renderWidth * renderHeight > EXPORT_RENDER_PIXEL_MAX
  ) {
    throw new FigureSpecResolutionError(
      `Render pixel budget exceeded (${renderWidth}x${renderHeight} exceeds ${EXPORT_RENDER_DIMENSION_MAX}x${EXPORT_RENDER_DIMENSION_MAX}).`,
      "size-too-large",
      path,
    );
  }

  return result;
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

  const baseAlgorithm: BondAlgorithm =
    input.algorithm ?? defaultBondAlgorithmForScene(scene);

  if (input.cutoffs === undefined) {
    return {
      customProfile: null,
      mode: baseAlgorithm,
    };
  }

  const resolvedCutoffs: Record<string, BondCutoffRange> = {};
  for (const [rawKey, range] of Object.entries(input.cutoffs)) {
    const pair = parseElementPairKey(rawKey)!;
    const canonicalId = canonicalElementPairId(pair[0], pair[1]);
    const targetFamilyKey = familyKeyByCanonicalPair.get(canonicalId);
    if (targetFamilyKey !== undefined) {
      resolvedCutoffs[targetFamilyKey] = {
        max: range.maxAngstrom,
        min: range.minAngstrom,
      };
    } else if (presentElements.has(pair[0]) && presentElements.has(pair[1])) {
      resolvedCutoffs[canonicalId] = {
        max: range.maxAngstrom,
        min: range.minAngstrom,
      };
    } else {
      emitWarningOrThrow(warnings, strict, {
        code: "unknown-bond-family",
        message: `Bonding cutoff pair "${rawKey}" does not match any element pair in the target structure.`,
        path: joinJsonPointer("/bonding/cutoffs", rawKey),
      });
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
  input: FigureSpecCamera | undefined,
): { camera: CrystalCameraState; cameraHint: FigureSpecCameraHint } {
  const rollDegrees = normalizeRollDegreesExact(input?.rollDegrees ?? 0);

  let camera: CrystalCameraState;
  let canonicalCamera: FigureSpecCamera | undefined;

  if (input?.view !== undefined) {
    const resolved = resolveDirectionalCrystalCameraState(cellVectors, {
      basis: "direct",
      direction: input.view,
      rollDegrees,
      up: input.up,
    });
    if ("error" in resolved) {
      throw new FigureSpecResolutionError(
        resolved.error === "degenerate-up"
          ? "camera.up projects to zero perpendicular to camera.view."
          : "camera.view resolves to a degenerate zero vector.",
        resolved.error === "degenerate-up"
          ? "degenerate-camera-up"
          : "zero-vector",
        resolved.error === "degenerate-up" ? "/camera/up" : "/camera/view",
      );
    }
    camera = resolved.state;
    canonicalCamera = {
      view: [...input.view] as VectorTuple,
      ...(input.up ? { up: [...input.up] as VectorTuple } : {}),
      ...(rollDegrees !== 0 ? { rollDegrees } : {}),
    };
  } else if (input?.plane !== undefined) {
    const resolved = resolveDirectionalCrystalCameraState(cellVectors, {
      basis: "reciprocal",
      direction: input.plane,
      rollDegrees,
      up: input.up,
    });
    if ("error" in resolved) {
      throw new FigureSpecResolutionError(
        resolved.error === "degenerate-up"
          ? "camera.up projects to zero perpendicular to camera.plane."
          : "camera.plane resolves to a degenerate zero vector.",
        resolved.error === "degenerate-up"
          ? "degenerate-camera-up"
          : "zero-vector",
        resolved.error === "degenerate-up" ? "/camera/up" : "/camera/plane",
      );
    }
    camera = resolved.state;
    canonicalCamera = {
      plane: [...input.plane] as VectorTuple,
      ...(input.up ? { up: [...input.up] as VectorTuple } : {}),
      ...(rollDegrees !== 0 ? { rollDegrees } : {}),
    };
  } else {
    camera = resolveStandardCrystalCameraState(cellVectors, rollDegrees);
    canonicalCamera = rollDegrees !== 0 ? { rollDegrees } : undefined;
  }

  const pose = computeCrystalCameraPose(cellVectors, camera, 1);
  const cameraHint: FigureSpecCameraHint = {
    camera: canonicalCamera,
    quaternion: [
      pose.quaternion.x,
      pose.quaternion.y,
      pose.quaternion.z,
      pose.quaternion.w,
    ],
  };

  return { camera, cameraHint };
}

function resolveAppearanceDisplayAndExport(
  scene: SceneSpec,
  baseFigure: FigureDocumentState,
  input: FigureSpecInput | null,
  fingerprintMismatch: boolean,
  familyKeyByCanonicalPair: Map<string, string>,
  presentElements: ReadonlySet<string>,
  warnings: FigureSpecWarning[],
  strict: boolean,
): {
  display: FigureDisplayState;
  style: StyleState;
  lighting: FigureDocumentState["lighting"];
  exportSettings: ExportSettingsState;
  exportSizing: ExportSizing;
} {
  const visibility: ComponentVisibilityState = {
    atoms: input?.atoms?.visible ?? baseFigure.display.visibility.atoms,
    bonds: input?.bonds?.visible ?? baseFigure.display.visibility.bonds,
    boundaryAtoms:
      input?.structure?.periodicImages?.boundary ??
      baseFigure.display.visibility.boundaryAtoms,
    oneHopBondedAtoms:
      input?.structure?.periodicImages?.bondedNeighbors ??
      baseFigure.display.visibility.oneHopBondedAtoms,
    polyhedra:
      input?.polyhedra?.visible ?? baseFigure.display.visibility.polyhedra,
    unitCell:
      input?.unitCell?.visible ?? baseFigure.display.visibility.unitCell,
  };

  const opacity: ComponentOpacityState = {
    atoms:
      input?.atoms?.opacity !== undefined
        ? clampAtomOpacity(input.atoms.opacity * 100)
        : baseFigure.display.opacity.atoms,
    bonds:
      input?.bonds?.opacity !== undefined
        ? clampAtomOpacity(input.bonds.opacity * 100)
        : baseFigure.display.opacity.bonds,
    polyhedra:
      input?.polyhedra?.opacity !== undefined
        ? clampAtomOpacity(input.polyhedra.opacity * 100)
        : baseFigure.display.opacity.polyhedra,
    unitCell:
      input?.unitCell?.opacity !== undefined
        ? clampAtomOpacity(input.unitCell.opacity * 100)
        : baseFigure.display.opacity.unitCell,
  };

  const structureLineWidth: StructureLineWidthState = {
    polyhedra:
      input?.polyhedra?.edgeWidthScale ??
      baseFigure.display.structureLineWidth.polyhedra,
    unitCell:
      input?.unitCell?.lineWidthScale ??
      baseFigure.display.structureLineWidth.unitCell,
  };

  const display: FigureDisplayState = {
    opacity,
    showCrystalAxisLabels:
      input?.axes?.labels ?? baseFigure.display.showCrystalAxisLabels,
    structureLineWidth,
    unitCellLineStyle:
      input?.unitCell?.lineStyle ?? baseFigure.display.unitCellLineStyle,
    visibility,
  };

  const colorScheme = input?.atoms?.colorScheme ?? baseFigure.style.colorScheme;
  const distinguishSimilarColors =
    input?.atoms?.autoDistinguishColors ??
    baseFigure.style.distinguishSimilarColors;

  const objectStyles: ObjectStyleState = createDefaultObjectStyleState();
  const customElementColors: Record<string, string> = {};

  if (input?.atoms?.elements) {
    for (const [element, override] of Object.entries(input.atoms.elements)) {
      if (!presentElements.has(element)) {
        emitWarningOrThrow(warnings, strict, {
          code: "unknown-element",
          message: `Element "${element}" is not present in the target structure.`,
          path: joinJsonPointer("/atoms/elements", element),
        });
        continue;
      }
      if (override.color !== undefined) {
        customElementColors[element] = override.color;
      }
      const elementOverride: ElementObjectStyleOverride = {};
      if (override.visible !== undefined) {
        elementOverride.visible = override.visible;
      }
      if (override.opacity !== undefined) {
        elementOverride.opacity = clampAtomOpacity(override.opacity * 100);
      }
      if (override.radiusAngstrom !== undefined) {
        elementOverride.radius = clampAtomRadius(override.radiusAngstrom);
      }
      if (hasAnyDefinedKey(elementOverride)) {
        objectStyles.elementOverrides[element] = elementOverride;
      }
    }
  }

  if (input?.bonds?.families) {
    for (const [rawKey, override] of Object.entries(input.bonds.families)) {
      const pair = parseElementPairKey(rawKey)!;
      const canonicalKey = canonicalElementPairId(pair[0], pair[1]);
      const targetFamilyKey = familyKeyByCanonicalPair.get(canonicalKey);
      if (targetFamilyKey === undefined) {
        emitWarningOrThrow(warnings, strict, {
          code: "unknown-bond-family",
          message: `Bond family "${rawKey}" is not present in the target structure.`,
          path: joinJsonPointer("/bonds/families", rawKey),
        });
        continue;
      }
      const bondFamilyOverride: BondFamilyStyleOverride = {};
      if (override.visible !== undefined) {
        bondFamilyOverride.visible = override.visible;
      }
      if (override.opacity !== undefined) {
        bondFamilyOverride.opacity = clampAtomOpacity(override.opacity * 100);
      }
      if (override.radiusAngstrom !== undefined) {
        bondFamilyOverride.radius = clampBondRadius(override.radiusAngstrom);
      }
      if (hasAnyDefinedKey(bondFamilyOverride)) {
        objectStyles.bondFamilyOverrides[targetFamilyKey] = bondFamilyOverride;
      }
    }
  }

  if (!fingerprintMismatch) {
    if (input?.atoms?.sites) {
      const validSiteIds = new Set(
        scene.atoms.map((atom) => atomObjectStyleKey(atom)),
      );
      for (const [siteId, override] of Object.entries(input.atoms.sites)) {
        if (!validSiteIds.has(siteId)) {
          emitWarningOrThrow(warnings, strict, {
            code: "unknown-atom-site",
            message: `Atom site "${siteId}" is not present in the target structure.`,
            path: joinJsonPointer("/atoms/sites", siteId),
          });
          continue;
        }
        const atomOverride: AtomObjectStyleOverride = {};
        if (override.visible !== undefined) {
          atomOverride.visible = override.visible;
        }
        if (override.color !== undefined) {
          atomOverride.color = override.color;
        }
        if (override.opacity !== undefined) {
          atomOverride.opacity = clampAtomOpacity(override.opacity * 100);
        }
        if (override.radiusAngstrom !== undefined) {
          atomOverride.radius = clampAtomRadius(override.radiusAngstrom);
        }
        if (hasAnyDefinedKey(atomOverride)) {
          objectStyles.atomOverrides[siteId] = atomOverride;
        }
      }
    }

    if (input?.bonds?.relations) {
      const validRelationIds = new Set(
        scene.bonds.map((bond) => bond.relationId),
      );
      for (const [relationId, override] of Object.entries(
        input.bonds.relations,
      )) {
        if (!validRelationIds.has(relationId)) {
          emitWarningOrThrow(warnings, strict, {
            code: "unknown-bond-relation",
            message: `Bond relation "${relationId}" is not present in the target structure.`,
            path: joinJsonPointer("/bonds/relations", relationId),
          });
          continue;
        }
        const bondOverride: BondStyleOverride = {};
        if (override.visible !== undefined) {
          bondOverride.visible = override.visible;
        }
        if (override.opacity !== undefined) {
          bondOverride.opacity = clampAtomOpacity(override.opacity * 100);
        }
        if (override.radiusAngstrom !== undefined) {
          bondOverride.radius = clampBondRadius(override.radiusAngstrom);
        }
        if (hasAnyDefinedKey(bondOverride)) {
          objectStyles.bondOverrides[relationId] = bondOverride;
        }
      }
    }
  }

  const hasCustomElementColors = Object.keys(customElementColors).length > 0;
  const colorSchemeMode = hasCustomElementColors ? "custom" : "preset";
  const customColormap: CustomColormap | null = hasCustomElementColors
    ? {
        baseColorScheme: colorScheme,
        elements: customElementColors,
      }
    : null;

  let bondColorMode: BondColorMode = baseFigure.style.bondColorMode;
  let bondColor = baseFigure.style.bondColor;
  if (input?.bonds?.color !== undefined) {
    if (input.bonds.color === "byAtom") {
      bondColorMode = "bicolor";
      bondColor = DEFAULT_BOND_COLOR;
    } else {
      bondColorMode = "unicolor";
      bondColor = input.bonds.color;
    }
  }

  const style: StyleState = {
    atomRadius:
      input?.atoms?.radiusScale !== undefined
        ? cleanDecimal(input.atoms.radiusScale * 100)
        : baseFigure.style.atomRadius,
    atomRadiusModel:
      input?.atoms?.radiusModel ?? baseFigure.style.atomRadiusModel,
    bondColor,
    bondColorMode,
    bondThickness:
      input?.bonds?.radiusAngstrom !== undefined
        ? cleanDecimal(
            input.bonds.radiusAngstrom * (100 / BOND_RADIUS_UNIT_ANGSTROM),
          )
        : baseFigure.style.bondThickness,
    colorScheme,
    colorSchemeMode,
    customColormap,
    distinguishSimilarColors,
    fogAffectsUnitCell:
      input?.scene?.fog?.affectUnitCell ?? baseFigure.style.fogAffectsUnitCell,
    fogAmount:
      input?.scene?.fog?.amount !== undefined
        ? cleanDecimal(input.scene.fog.amount * 100)
        : baseFigure.style.fogAmount,
    fogEnabled: input?.scene?.fog?.enabled ?? baseFigure.style.fogEnabled,
    fogStart:
      input?.scene?.fog?.start !== undefined
        ? cleanDecimal(input.scene.fog.start * 100)
        : baseFigure.style.fogStart,
    materialPreset: input?.scene?.material ?? baseFigure.style.materialPreset,
    objectStyles,
  };

  const lighting = {
    strength:
      input?.scene?.lighting?.intensityScale ?? baseFigure.lighting.strength,
  };

  const format = input?.export?.format ?? baseFigure.export.format;
  const background: ExportBackground =
    input?.export?.background ??
    (format === "jpg" ? "white" : baseFigure.export.background);
  const components: ExportComponentSelection = {
    crystalAxes:
      input?.axes?.visible ?? baseFigure.export.components.crystalAxes,
    legend: input?.legend?.visible ?? baseFigure.export.components.legend,
    structure:
      input?.structure?.visible ?? baseFigure.export.components.structure,
  };
  const exportSizing: ExportSizing = input?.export?.sizing ?? "fixed";

  const exportSettings: ExportSettingsState = {
    // GUI's private aspectRatioLocked is never driven by FigureSpec export.sizing.
    aspectRatioLocked: false,
    background,
    combineComponents:
      input?.export?.composition !== undefined
        ? input.export.composition === "combined"
        : baseFigure.export.combineComponents,
    components,
    format,
    height: input?.export?.heightPx ?? baseFigure.export.height,
    legendLayout: input?.legend?.layout ?? baseFigure.export.legendLayout,
    meshQuality: input?.export?.meshQuality ?? baseFigure.export.meshQuality,
    supersampling:
      input?.export?.supersampling ?? baseFigure.export.supersampling,
    width: input?.export?.widthPx ?? baseFigure.export.width,
  };

  return {
    display,
    exportSettings,
    exportSizing,
    lighting,
    style,
  };
}

function serializeBonding(
  bonding: FigureBondingState,
  omitBondingAlgorithm: boolean,
): FigureSpecBonding | undefined {
  const customCutoffs =
    bonding.mode === CUSTOM_BONDING_MODE && bonding.customProfile
      ? bonding.customProfile.cutoffOverrides
      : undefined;
  const hasCutoffs =
    customCutoffs !== undefined && Object.keys(customCutoffs).length > 0;

  if (omitBondingAlgorithm && !hasCutoffs) {
    return undefined;
  }

  const algorithm: BondAlgorithm =
    bonding.mode === CUSTOM_BONDING_MODE
      ? bonding.customProfile?.baseAlgorithm ?? DEFAULT_BOND_ALGORITHM
      : bonding.mode;

  if (!hasCutoffs || !customCutoffs) {
    return { algorithm };
  }

  const normalizedEntries: Array<[string, FigureSpecBondCutoff]> = [];
  for (const [rawKey, range] of Object.entries(customCutoffs)) {
    const pair = parseElementPairKey(rawKey);
    const key = pair ? canonicalElementPairId(pair[0], pair[1]) : rawKey;
    normalizedEntries.push([
      key,
      { maxAngstrom: range.max, minAngstrom: range.min },
    ]);
  }
  normalizedEntries.sort(([left], [right]) => left.localeCompare(right));

  return {
    algorithm,
    cutoffs: Object.fromEntries(normalizedEntries),
  };
}

function serializeCamera(
  camera: CrystalCameraState,
  cellVectors: VectorTuple[],
  cameraHint: FigureSpecCameraHint | undefined,
): FigureSpecCamera | undefined {
  const currentPose = computeCrystalCameraPose(cellVectors, camera, 1);

  if (cameraHint) {
    const hintQuaternion = new Quaternion(...cameraHint.quaternion).normalize();
    if (cameraQuaternionsEquivalent(currentPose.quaternion, hintQuaternion)) {
      return cameraHint.camera
        ? cloneFigureSpecCamera(cameraHint.camera)
        : undefined;
    }
  }

  const standardCamera = resolveStandardCrystalCameraState(cellVectors, 0);
  const standardPose = computeCrystalCameraPose(cellVectors, standardCamera, 1);
  if (
    cameraQuaternionsEquivalent(currentPose.quaternion, standardPose.quaternion)
  ) {
    return undefined;
  }

  const { view, up } = serializeCrystalCameraToDirectViewUp(
    cellVectors,
    camera,
  );
  return { up, view };
}

function cloneFigureSpecCamera(camera: FigureSpecCamera): FigureSpecCamera {
  return {
    ...(camera.view ? { view: [...camera.view] as VectorTuple } : {}),
    ...(camera.plane ? { plane: [...camera.plane] as VectorTuple } : {}),
    ...(camera.up ? { up: [...camera.up] as VectorTuple } : {}),
    ...(camera.rollDegrees !== undefined
      ? { rollDegrees: normalizeRollDegreesExact(camera.rollDegrees) }
      : {}),
  };
}

function serializeAtomElementOverrides(
  style: StyleState,
): Record<string, FigureSpecAtomOverride> | undefined {
  const customElements =
    style.colorSchemeMode === "custom" ? style.customColormap?.elements : null;
  const keys = new Set<string>([
    ...Object.keys(style.objectStyles.elementOverrides),
    ...(customElements ? Object.keys(customElements) : []),
  ]);

  if (keys.size === 0) {
    return undefined;
  }

  const entries: Array<[string, FigureSpecAtomOverride]> = [];
  for (const element of Array.from(keys).sort((a, b) => a.localeCompare(b))) {
    const styleOverride = style.objectStyles.elementOverrides[element];
    const color = customElements?.[element];
    const serialized: FigureSpecAtomOverride = {
      ...(styleOverride?.visible !== undefined
        ? { visible: styleOverride.visible }
        : {}),
      ...(color !== undefined ? { color: color.toLowerCase() } : {}),
      ...(styleOverride?.opacity !== undefined
        ? { opacity: opacityPercentToFraction(styleOverride.opacity) }
        : {}),
      ...(styleOverride?.radius !== undefined
        ? { radiusAngstrom: styleOverride.radius }
        : {}),
    };
    if (hasAnyDefinedKey(serialized)) {
      entries.push([element, serialized]);
    }
  }

  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function serializeAtomSiteOverrides(
  style: StyleState,
): Record<string, FigureSpecAtomOverride> | undefined {
  const merged: Record<string, AtomObjectStyleOverride> = {};
  for (const [siteId, override] of Object.entries(
    style.objectStyles.atomOverrides,
  )) {
    if (hasAnyDefinedKey(override)) {
      merged[siteId] = { ...override };
    }
  }
  if (style.atomRadiusModel === CUSTOM_ATOM_RADIUS_MODEL) {
    for (const [siteId, radius] of Object.entries(
      style.objectStyles.customAtomRadii,
    )) {
      if (merged[siteId]?.radius === undefined) {
        merged[siteId] = {
          ...merged[siteId],
          radius,
        };
      }
    }
  }

  const keys = Object.keys(merged).sort((a, b) => a.localeCompare(b));
  if (keys.length === 0) {
    return undefined;
  }

  const entries: Array<[string, FigureSpecAtomOverride]> = [];
  for (const siteId of keys) {
    const override = merged[siteId]!;
    const serialized: FigureSpecAtomOverride = {
      ...(override.visible !== undefined ? { visible: override.visible } : {}),
      ...(override.color !== undefined
        ? { color: override.color.toLowerCase() }
        : {}),
      ...(override.opacity !== undefined
        ? { opacity: opacityPercentToFraction(override.opacity) }
        : {}),
      ...(override.radius !== undefined
        ? { radiusAngstrom: override.radius }
        : {}),
    };
    if (hasAnyDefinedKey(serialized)) {
      entries.push([siteId, serialized]);
    }
  }

  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function serializeBondFamilyOverrides(
  record: Record<string, BondFamilyStyleOverride>,
): Record<string, FigureSpecBondOverride> | undefined {
  const entries: Array<[string, FigureSpecBondOverride]> = [];
  for (const [rawKey, override] of Object.entries(record)) {
    const serialized = serializeBondOverrideEntry(override);
    if (!serialized) {
      continue;
    }
    const pair = parseElementPairKey(rawKey);
    const key = pair ? canonicalElementPairId(pair[0], pair[1]) : rawKey;
    entries.push([key, serialized]);
  }
  if (entries.length === 0) {
    return undefined;
  }
  entries.sort(([left], [right]) => left.localeCompare(right));
  return Object.fromEntries(entries);
}

function serializeBondRelationOverrides(
  record: Record<string, BondStyleOverride>,
): Record<string, FigureSpecBondOverride> | undefined {
  const entries: Array<[string, FigureSpecBondOverride]> = [];
  for (const [relationId, override] of Object.entries(record)) {
    const serialized = serializeBondOverrideEntry(override);
    if (serialized) {
      entries.push([relationId, serialized]);
    }
  }
  if (entries.length === 0) {
    return undefined;
  }
  entries.sort(([left], [right]) => left.localeCompare(right));
  return Object.fromEntries(entries);
}

function serializeBondOverrideEntry(
  override: BondStyleOverride,
): FigureSpecBondOverride | undefined {
  const serialized: FigureSpecBondOverride = {
    ...(override.visible !== undefined ? { visible: override.visible } : {}),
    ...(override.opacity !== undefined
      ? { opacity: opacityPercentToFraction(override.opacity) }
      : {}),
    ...(override.radius !== undefined
      ? { radiusAngstrom: override.radius }
      : {}),
  };
  return hasAnyDefinedKey(serialized) ? serialized : undefined;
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
  const left = parts[0]!;
  const right = parts[1]!;
  if (
    left.length === 0 ||
    right.length === 0 ||
    left.trim() !== left ||
    right.trim() !== right
  ) {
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

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new FigureSpecResolutionError(
        `Unknown field "${key}" at "${path || "/"}".`,
        "unknown-field",
        joinJsonPointer(path, key),
      );
    }
  }
}

function assertNotNull(value: unknown, path: string): void {
  if (value === null) {
    throw new FigureSpecResolutionError(
      `${path || "/"} must not be null.`,
      "invalid-type",
      path,
    );
  }
}

function assertNonEmptyTrimmedKey(
  key: string,
  path: string,
  label: string,
): void {
  if (key.length === 0 || key.trim() !== key) {
    throw new FigureSpecResolutionError(
      `Invalid ${label} "${key}": must be non-empty with no leading or trailing whitespace.`,
      "invalid-key",
      path,
    );
  }
}

function expectPlainObject(
  value: unknown,
  path: string,
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new FigureSpecResolutionError(
      `${path || "/"} must be an object.`,
      "invalid-type",
      path,
    );
  }
  return value as Record<string, unknown>;
}

function expectBoolean(value: unknown, path: string): boolean {
  assertNotNull(value, path);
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
  assertNotNull(value, path);
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new FigureSpecResolutionError(
      `${path} must be a finite number.`,
      "invalid-number",
      path,
    );
  }
  return value;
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

function expectIntegerInRange(
  value: unknown,
  min: number,
  max: number,
  path: string,
): number {
  const parsed = expectFiniteNumber(value, path);
  if (!Number.isInteger(parsed)) {
    throw new FigureSpecResolutionError(
      `${path} must be an integer, got ${parsed}.`,
      "invalid-integer",
      path,
    );
  }
  if (parsed < min || parsed > max) {
    throw new FigureSpecResolutionError(
      `${path} must be between ${min} and ${max}, got ${parsed}.`,
      "out-of-range",
      path,
    );
  }
  return parsed;
}

function expectHexColor6(value: unknown, path: string): string {
  assertNotNull(value, path);
  if (typeof value !== "string" || !HEX_COLOR_6_PATTERN.test(value)) {
    throw new FigureSpecResolutionError(
      `${path} must be a 6-digit #RRGGBB hex color.`,
      "invalid-color",
      path,
    );
  }
  return value.toLowerCase();
}

function expectNonZeroVectorTuple(value: unknown, path: string): VectorTuple {
  assertNotNull(value, path);
  if (!Array.isArray(value) || value.length !== 3) {
    throw new FigureSpecResolutionError(
      `${path} must be a 3-element numeric tuple.`,
      "invalid-vector",
      path,
    );
  }
  const tuple = value.map((entry, index) =>
    expectFiniteNumber(entry, joinJsonPointer(path, index)),
  ) as VectorTuple;
  const maxAbs = Math.max(
    Math.abs(tuple[0]),
    Math.abs(tuple[1]),
    Math.abs(tuple[2]),
  );
  if (maxAbs < ZERO_VECTOR_EPSILON) {
    throw new FigureSpecResolutionError(
      `${path} must be a non-zero vector.`,
      "zero-vector",
      path,
    );
  }
  return tuple;
}

function areVectorsCollinear(left: VectorTuple, right: VectorTuple): boolean {
  const leftScale = Math.max(
    Math.abs(left[0]),
    Math.abs(left[1]),
    Math.abs(left[2]),
  );
  const rightScale = Math.max(
    Math.abs(right[0]),
    Math.abs(right[1]),
    Math.abs(right[2]),
  );
  if (leftScale === 0 || rightScale === 0) {
    return true;
  }
  const l0 = left[0] / leftScale;
  const l1 = left[1] / leftScale;
  const l2 = left[2] / leftScale;
  const r0 = right[0] / rightScale;
  const r1 = right[1] / rightScale;
  const r2 = right[2] / rightScale;
  const cx = l1 * r2 - l2 * r1;
  const cy = l2 * r0 - l0 * r2;
  const cz = l0 * r1 - l1 * r0;
  const crossNorm = Math.hypot(cx, cy, cz);
  const leftNorm = Math.hypot(l0, l1, l2);
  const rightNorm = Math.hypot(r0, r1, r2);
  return crossNorm < ZERO_VECTOR_EPSILON * leftNorm * rightNorm;
}

function opacityPercentToFraction(percent: number): number {
  return cleanDecimal(percent / 100);
}

function cleanDecimal(value: number): number {
  if (!Number.isFinite(value) || value === 0) {
    return 0;
  }
  return Number(value.toPrecision(12));
}

function hasAnyDefinedKey(value: object): boolean {
  return Object.values(value).some((entry) => entry !== undefined);
}
