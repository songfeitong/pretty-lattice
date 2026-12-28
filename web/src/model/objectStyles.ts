import type {
  AtomRadiusModel,
  AtomSpec,
  BondSpec,
  SceneSpec,
} from "../api/scene";
import {
  atomColorForScheme,
  type ColorScheme,
  type ElementColorOverrides,
} from "./colorSchemes";
import { atomRadiusForModel } from "./elementRadii";

export const CUSTOM_ATOM_RADIUS_MODEL = "custom";

export type AtomRadiusStyleModel =
  | AtomRadiusModel
  | typeof CUSTOM_ATOM_RADIUS_MODEL;

export interface AtomObjectStyleOverride {
  color?: string;
  opacity?: number;
  radius?: number;
  visible?: boolean;
}

export interface ElementObjectStyleOverride {
  opacity?: number;
  radius?: number;
  visible?: boolean;
}

export interface BondFamilyStyleOverride {
  opacity?: number;
  radius?: number;
  visible?: boolean;
}

export interface BondStyleOverride {
  opacity?: number;
  radius?: number;
  visible?: boolean;
}

export type BondStyleProperty = keyof BondStyleOverride;

export interface ObjectStyleState {
  atomOverrides: Record<string, AtomObjectStyleOverride>;
  bondFamilyOverrides: Record<string, BondFamilyStyleOverride>;
  bondOverrides: Record<string, BondStyleOverride>;
  customAtomRadii: Record<string, number>;
  customRadiusBaseModel: AtomRadiusModel | null;
  customRadiusPreviousScale: number | null;
  elementOverrides: Record<string, ElementObjectStyleOverride>;
}

export interface AtomAppearance {
  color: string;
  opacity: number;
  radius: number;
  visible: boolean;
}

export interface AtomAppearanceStyleContext {
  atomOpacity?: number;
  atomRadius: number;
  atomRadiusModel: AtomRadiusStyleModel;
  globalAtomsVisible?: boolean;
  objectStyles: ObjectStyleState;
}

export type ObjectStyleProperty = "color" | "opacity" | "radius" | "visible";

const MIN_ATOM_RADIUS = 0.01;
const MIN_ATOM_OPACITY = 0;
const MAX_ATOM_OPACITY = 100;

export function createDefaultObjectStyleState(): ObjectStyleState {
  return {
    atomOverrides: {},
    bondFamilyOverrides: {},
    bondOverrides: {},
    customAtomRadii: {},
    customRadiusBaseModel: null,
    customRadiusPreviousScale: null,
    elementOverrides: {},
  };
}

export function resolveBondRadiusForStyle(
  bond: BondSpec,
  objectStyles: ObjectStyleState,
  baseRadius: number,
): number {
  return clampBondRadius(
    objectStyles.bondOverrides[bond.relationId]?.radius ??
      objectStyles.bondFamilyOverrides[bond.familyKey]?.radius ??
      baseRadius,
  );
}

export function resolveBondOpacityForStyle(
  bond: BondSpec,
  objectStyles: ObjectStyleState,
  baseOpacity: number,
): number {
  return clampAtomOpacity(
    objectStyles.bondOverrides[bond.relationId]?.opacity ??
      objectStyles.bondFamilyOverrides[bond.familyKey]?.opacity ??
      baseOpacity,
  );
}

export function resolveBondVisibleForStyle(
  bond: BondSpec,
  objectStyles: ObjectStyleState,
  globalBondsVisible = true,
): boolean {
  const bondOverride = objectStyles.bondOverrides[bond.relationId];
  const familyOverride = objectStyles.bondFamilyOverrides[bond.familyKey];
  return (bondOverride?.visible ?? familyOverride?.visible ?? true) && globalBondsVisible;
}

export function bondHasExplicitHiddenOverride(
  objectStyles: ObjectStyleState,
  bond: Pick<BondSpec, "relationId">,
): boolean {
  return objectStyles.bondOverrides[bond.relationId]?.visible === false;
}

export function setBondFamilyOverrideProperty(
  objectStyles: ObjectStyleState,
  familyKey: string,
  property: "radius" | "opacity",
  value: number,
): ObjectStyleState;
export function setBondFamilyOverrideProperty(
  objectStyles: ObjectStyleState,
  familyKey: string,
  property: "visible",
  value: boolean,
): ObjectStyleState;
export function setBondFamilyOverrideProperty(
  objectStyles: ObjectStyleState,
  familyKey: string,
  property: BondStyleProperty,
  value: number | boolean,
): ObjectStyleState {
  const bondFamilyOverrides = {
    ...objectStyles.bondFamilyOverrides,
    [familyKey]: {
      ...objectStyles.bondFamilyOverrides[familyKey],
      [property]: clampBondStyleValue(property, value),
    },
  };
  return { ...objectStyles, bondFamilyOverrides };
}

export function setBondOverrideProperty(
  objectStyles: ObjectStyleState,
  relationId: string,
  property: "radius" | "opacity",
  value: number,
): ObjectStyleState;
export function setBondOverrideProperty(
  objectStyles: ObjectStyleState,
  relationId: string,
  property: "visible",
  value: boolean,
): ObjectStyleState;
export function setBondOverrideProperty(
  objectStyles: ObjectStyleState,
  relationId: string,
  property: BondStyleProperty,
  value: number | boolean,
): ObjectStyleState {
  const bondOverrides = {
    ...objectStyles.bondOverrides,
    [relationId]: {
      ...objectStyles.bondOverrides[relationId],
      [property]: clampBondStyleValue(property, value),
    },
  };
  return { ...objectStyles, bondOverrides };
}

export function setBondFamilyVisible(
  objectStyles: ObjectStyleState,
  familyKey: string,
  visible: boolean,
): ObjectStyleState {
  if (!visible) {
    return setBondFamilyOverrideProperty(objectStyles, familyKey, "visible", false);
  }

  const currentOverride = objectStyles.bondFamilyOverrides[familyKey];
  if (!currentOverride || currentOverride.visible === undefined) {
    return objectStyles;
  }

  const nextOverride = removeBondOverrideProperty(currentOverride, "visible");
  const bondFamilyOverrides = { ...objectStyles.bondFamilyOverrides };
  if (hasBondOverride(nextOverride)) {
    bondFamilyOverrides[familyKey] = nextOverride;
  } else {
    delete bondFamilyOverrides[familyKey];
  }
  return { ...objectStyles, bondFamilyOverrides };
}

export function setBondRelationVisible(
  objectStyles: ObjectStyleState,
  bondOrRelationId: Pick<BondSpec, "relationId"> | string,
  visible: boolean,
): ObjectStyleState {
  const relationId =
    typeof bondOrRelationId === "string"
      ? bondOrRelationId
      : bondOrRelationId.relationId;

  if (!visible) {
    return setBondOverrideProperty(objectStyles, relationId, "visible", false);
  }

  const currentOverride = objectStyles.bondOverrides[relationId];
  if (!currentOverride || currentOverride.visible === undefined) {
    return objectStyles;
  }

  const nextOverride = removeBondOverrideProperty(currentOverride, "visible");
  const bondOverrides = { ...objectStyles.bondOverrides };
  if (hasBondOverride(nextOverride)) {
    bondOverrides[relationId] = nextOverride;
  } else {
    delete bondOverrides[relationId];
  }
  return { ...objectStyles, bondOverrides };
}

export function clearBondOverridePropertyForFamily(
  objectStyles: ObjectStyleState,
  bonds: readonly BondSpec[],
  familyKey: string,
  property: BondStyleProperty,
): ObjectStyleState {
  const relationIds = new Set(
    bonds.filter((bond) => bond.familyKey === familyKey).map((bond) => bond.relationId),
  );
  const bondOverrides: Record<string, BondStyleOverride> = {};
  for (const [relationId, override] of Object.entries(objectStyles.bondOverrides)) {
    const nextOverride = relationIds.has(relationId)
      ? removeBondOverrideProperty(override, property)
      : override;
    if (hasBondOverride(nextOverride)) {
      bondOverrides[relationId] = nextOverride;
    }
  }
  return { ...objectStyles, bondOverrides };
}

export function clearBondStyleProperty(
  objectStyles: ObjectStyleState,
  property: BondStyleProperty,
): ObjectStyleState {
  const bondFamilyOverrides: Record<string, BondFamilyStyleOverride> = {};
  for (const [familyKey, override] of Object.entries(objectStyles.bondFamilyOverrides)) {
    const nextOverride = removeBondOverrideProperty(override, property);
    if (hasBondOverride(nextOverride)) {
      bondFamilyOverrides[familyKey] = nextOverride;
    }
  }

  const bondOverrides: Record<string, BondStyleOverride> = {};
  for (const [relationId, override] of Object.entries(objectStyles.bondOverrides)) {
    const nextOverride = removeBondOverrideProperty(override, property);
    if (hasBondOverride(nextOverride)) {
      bondOverrides[relationId] = nextOverride;
    }
  }

  return {
    ...objectStyles,
    bondFamilyOverrides,
    bondOverrides,
  };
}

export function pruneObjectStylesForScene(
  objectStyles: ObjectStyleState,
  scene: Pick<SceneSpec, "bondFamilies" | "bonds">,
): ObjectStyleState {
  const validFamilyKeys = new Set(scene.bondFamilies.map((family) => family.key));
  const validRelationIds = new Set(scene.bonds.map((bond) => bond.relationId));

  let changed = false;
  const bondFamilyOverrides: Record<string, BondFamilyStyleOverride> = {};
  for (const [familyKey, override] of Object.entries(objectStyles.bondFamilyOverrides)) {
    if (validFamilyKeys.has(familyKey) && hasBondOverride(override)) {
      bondFamilyOverrides[familyKey] = override;
    } else {
      changed = true;
    }
  }

  const bondOverrides: Record<string, BondStyleOverride> = {};
  for (const [relationId, override] of Object.entries(objectStyles.bondOverrides)) {
    if (validRelationIds.has(relationId) && hasBondOverride(override)) {
      bondOverrides[relationId] = override;
    } else {
      changed = true;
    }
  }

  if (!changed) {
    return objectStyles;
  }

  return {
    ...objectStyles,
    bondFamilyOverrides,
    bondOverrides,
  };
}

export function haveObjectStyleVisibilitiesChanged(
  previous: ObjectStyleState,
  next: ObjectStyleState,
): boolean {
  if (previous === next) {
    return false;
  }

  return (
    visibilityMapChanged(previous.atomOverrides, next.atomOverrides) ||
    visibilityMapChanged(previous.elementOverrides, next.elementOverrides) ||
    visibilityMapChanged(previous.bondFamilyOverrides, next.bondFamilyOverrides) ||
    visibilityMapChanged(previous.bondOverrides, next.bondOverrides)
  );
}

export function clampBondRadius(value: number): number {
  if (!Number.isFinite(value)) {
    return 0.01;
  }
  return Math.max(0.01, value);
}

export function resolveAtomAppearance({
  atom,
  colorOverrides,
  colorScheme,
  style,
}: {
  atom: AtomSpec;
  colorOverrides?: ElementColorOverrides;
  colorScheme: ColorScheme;
  style: AtomAppearanceStyleContext;
}): AtomAppearance {
  const elementOverride = style.objectStyles.elementOverrides[atom.element];
  const atomOverride = atomOverrideForAtom(style.objectStyles, atom);

  return {
    color:
      atomOverride?.color ??
      atomColorForScheme(atom, colorScheme, colorOverrides),
    opacity: resolveAtomOpacityForStyle(
      atom,
      style.objectStyles,
      style.atomOpacity,
    ),
    radius: clampAtomRadius(
      atomOverride?.radius ??
        elementOverride?.radius ??
        baseAtomRadiusForStyle(atom, style),
    ),
    visible:
      (atomOverride?.visible ?? elementOverride?.visible ?? true) &&
      (style.globalAtomsVisible ?? true),
  };
}

export function resolveAtomRadiusForStyle(
  atom: AtomSpec,
  style: AtomAppearanceStyleContext,
): number {
  const elementOverride = style.objectStyles.elementOverrides[atom.element];
  const atomOverride = atomOverrideForAtom(style.objectStyles, atom);

  return clampAtomRadius(
    atomOverride?.radius ??
      elementOverride?.radius ??
      baseAtomRadiusForStyle(atom, style),
  );
}

export function resolveAtomVisibleForStyle(
  atom: AtomSpec,
  objectStyles: ObjectStyleState,
  globalAtomsVisible = true,
): boolean {
  const atomOverride = atomOverrideForAtom(objectStyles, atom);
  const elementOverride = objectStyles.elementOverrides[atom.element];
  return (atomOverride?.visible ?? elementOverride?.visible ?? true) && globalAtomsVisible;
}

export function resolveAtomOpacityForStyle(
  atom: AtomSpec,
  objectStyles: ObjectStyleState,
  atomOpacity = 100,
): number {
  const atomOverride = atomOverrideForAtom(objectStyles, atom);
  const elementOverride = objectStyles.elementOverrides[atom.element];
  return clampAtomOpacity(
    atomOverride?.opacity ?? elementOverride?.opacity ?? atomOpacity,
  );
}

export function baseAtomRadiusForStyle(
  atom: AtomSpec,
  style: AtomAppearanceStyleContext,
): number {
  if (style.atomRadiusModel === CUSTOM_ATOM_RADIUS_MODEL) {
    const atomStyleKey = atomObjectStyleKey(atom);
    return clampAtomRadius(
      style.objectStyles.customAtomRadii[atomStyleKey] ??
        style.objectStyles.customAtomRadii[atom.id] ??
        atomRadiusForModel(
          atom,
          style.objectStyles.customRadiusBaseModel ?? "uniform",
        ) *
          ((style.objectStyles.customRadiusPreviousScale ?? style.atomRadius) / 100),
    );
  }

  return clampAtomRadius(
    atomRadiusForModel(atom, style.atomRadiusModel) * (style.atomRadius / 100),
  );
}

export function canonicalAtomsForObjectStyles(
  atoms: readonly AtomSpec[],
): AtomSpec[] {
  return atoms.filter((atom) => !atom.isPeriodicImage);
}

export function clearObjectStyleProperty(
  objectStyles: ObjectStyleState,
  property: ObjectStyleProperty,
): ObjectStyleState {
  return cleanObjectStyleState({
    ...objectStyles,
    atomOverrides: clearAtomOverrideProperty(
      objectStyles.atomOverrides,
      property,
    ),
    elementOverrides:
      property === "color"
        ? objectStyles.elementOverrides
        : clearElementOverrideProperty(objectStyles.elementOverrides, property),
    customAtomRadii:
      property === "radius" ? {} : objectStyles.customAtomRadii,
    customRadiusBaseModel:
      property === "radius" ? null : objectStyles.customRadiusBaseModel,
    customRadiusPreviousScale:
      property === "radius" ? null : objectStyles.customRadiusPreviousScale,
  });
}

export function clearAtomOverridePropertyForElement(
  objectStyles: ObjectStyleState,
  atoms: readonly AtomSpec[],
  element: string,
  property: ObjectStyleProperty,
): ObjectStyleState {
  const atomIds = new Set(
    atoms
      .filter((atom) => atom.element === element)
      .flatMap((atom) => [atom.id, atomObjectStyleKey(atom)]),
  );

  const atomOverrides: Record<string, AtomObjectStyleOverride> = {};
  for (const [atomId, override] of Object.entries(objectStyles.atomOverrides)) {
    const nextOverride = atomIds.has(atomId)
      ? removeAtomOverrideProperty(override, property)
      : override;
    if (hasAtomOverride(nextOverride)) {
      atomOverrides[atomId] = nextOverride;
    }
  }

  return {
    ...objectStyles,
    atomOverrides,
  };
}

export function clearAtomOverridePropertyForAtom(
  objectStyles: ObjectStyleState,
  atom: AtomSpec,
  property: ObjectStyleProperty,
): ObjectStyleState {
  const atomIds = new Set([atom.id, atomObjectStyleKey(atom)]);
  const atomOverrides: Record<string, AtomObjectStyleOverride> = {};

  for (const [atomId, override] of Object.entries(objectStyles.atomOverrides)) {
    const nextOverride = atomIds.has(atomId)
      ? removeAtomOverrideProperty(override, property)
      : override;
    if (hasAtomOverride(nextOverride)) {
      atomOverrides[atomId] = nextOverride;
    }
  }

  return {
    ...objectStyles,
    atomOverrides,
  };
}

export function atomHasExplicitHiddenOverride(
  objectStyles: ObjectStyleState,
  atom: AtomSpec,
): boolean {
  return atomOverrideForAtom(objectStyles, atom)?.visible === false;
}

export function setAtomOverrideProperty(
  objectStyles: ObjectStyleState,
  atomId: string,
  property: ObjectStyleProperty,
  value: string | number | boolean,
): ObjectStyleState {
  const currentOverride = objectStyles.atomOverrides[atomId] ?? {};
  const atomOverrides = {
    ...objectStyles.atomOverrides,
    [atomId]: {
      ...currentOverride,
      [property]: clampObjectStyleValue(property, value),
    },
  };

  return {
    ...objectStyles,
    atomOverrides,
  };
}

export function setElementOverrideProperty(
  objectStyles: ObjectStyleState,
  element: string,
  property: Exclude<ObjectStyleProperty, "color">,
  value: number | boolean,
): ObjectStyleState {
  const currentOverride = objectStyles.elementOverrides[element] ?? {};
  const elementOverrides = {
    ...objectStyles.elementOverrides,
    [element]: {
      ...currentOverride,
      [property]: clampObjectStyleValue(property, value),
    },
  };

  return {
    ...objectStyles,
    elementOverrides,
  };
}

export function clampAtomRadius(value: number): number {
  if (!Number.isFinite(value)) {
    return MIN_ATOM_RADIUS;
  }

  return Math.max(MIN_ATOM_RADIUS, value);
}

export function clampAtomOpacity(value: number): number {
  if (!Number.isFinite(value)) {
    return MAX_ATOM_OPACITY;
  }

  return Math.round(
    Math.min(MAX_ATOM_OPACITY, Math.max(MIN_ATOM_OPACITY, value)),
  );
}

export function atomObjectStyleKey(atom: AtomSpec): string {
  return atom.siteId || atom.id;
}

function atomOverrideForAtom(
  objectStyles: ObjectStyleState,
  atom: AtomSpec,
): AtomObjectStyleOverride | undefined {
  return (
    objectStyles.atomOverrides[atomObjectStyleKey(atom)] ??
    objectStyles.atomOverrides[atom.id]
  );
}

function visibilityMapChanged(
  previous: Record<string, { visible?: boolean }>,
  next: Record<string, { visible?: boolean }>,
): boolean {
  if (previous === next) {
    return false;
  }

  for (const [key, override] of Object.entries(previous)) {
    if (override.visible !== next[key]?.visible) {
      return true;
    }
  }
  for (const [key, override] of Object.entries(next)) {
    if (override.visible !== previous[key]?.visible) {
      return true;
    }
  }
  return false;
}

function clearAtomOverrideProperty(
  atomOverrides: Record<string, AtomObjectStyleOverride>,
  property: ObjectStyleProperty,
): Record<string, AtomObjectStyleOverride> {
  const nextOverrides: Record<string, AtomObjectStyleOverride> = {};

  for (const [atomId, override] of Object.entries(atomOverrides)) {
    const nextOverride = removeAtomOverrideProperty(override, property);
    if (hasAtomOverride(nextOverride)) {
      nextOverrides[atomId] = nextOverride;
    }
  }

  return nextOverrides;
}

function clearElementOverrideProperty(
  elementOverrides: Record<string, ElementObjectStyleOverride>,
  property: Exclude<ObjectStyleProperty, "color">,
): Record<string, ElementObjectStyleOverride> {
  const nextOverrides: Record<string, ElementObjectStyleOverride> = {};

  for (const [element, override] of Object.entries(elementOverrides)) {
    const nextOverride = { ...override };
    delete nextOverride[property];
    if (hasElementOverride(nextOverride)) {
      nextOverrides[element] = nextOverride;
    }
  }

  return nextOverrides;
}

function removeAtomOverrideProperty(
  override: AtomObjectStyleOverride,
  property: ObjectStyleProperty,
): AtomObjectStyleOverride {
  const nextOverride = { ...override };
  delete nextOverride[property];
  return nextOverride;
}

function hasAtomOverride(override: AtomObjectStyleOverride): boolean {
  return (
    override.color !== undefined ||
    override.opacity !== undefined ||
    override.radius !== undefined ||
    override.visible !== undefined
  );
}

function hasElementOverride(override: ElementObjectStyleOverride): boolean {
  return (
    override.opacity !== undefined ||
    override.radius !== undefined ||
    override.visible !== undefined
  );
}

function removeBondOverrideProperty<T extends BondStyleOverride>(
  override: T,
  property: BondStyleProperty,
): T {
  const nextOverride = { ...override };
  delete nextOverride[property];
  return nextOverride;
}

function hasBondOverride(override: BondStyleOverride): boolean {
  return (
    override.opacity !== undefined ||
    override.radius !== undefined ||
    override.visible !== undefined
  );
}

function clampBondStyleValue(
  property: BondStyleProperty,
  value: number | boolean,
): number | boolean {
  if (property === "radius") {
    return clampBondRadius(Number(value));
  }
  if (property === "opacity") {
    return clampAtomOpacity(Number(value));
  }
  return Boolean(value);
}

function clampObjectStyleValue(
  property: ObjectStyleProperty,
  value: string | number | boolean,
): string | number | boolean {
  if (property === "radius") {
    return clampAtomRadius(Number(value));
  }
  if (property === "opacity") {
    return clampAtomOpacity(Number(value));
  }
  return value;
}

function cleanObjectStyleState(objectStyles: ObjectStyleState): ObjectStyleState {
  return {
    ...objectStyles,
    atomOverrides: Object.fromEntries(
      Object.entries(objectStyles.atomOverrides).filter(([, override]) =>
        hasAtomOverride(override),
      ),
    ),
    elementOverrides: Object.fromEntries(
      Object.entries(objectStyles.elementOverrides).filter(([, override]) =>
        hasElementOverride(override),
      ),
    ),
    bondFamilyOverrides: Object.fromEntries(
      Object.entries(objectStyles.bondFamilyOverrides).filter(([, override]) =>
        hasBondOverride(override),
      ),
    ),
    bondOverrides: Object.fromEntries(
      Object.entries(objectStyles.bondOverrides).filter(([, override]) =>
        hasBondOverride(override),
      ),
    ),
  };
}
