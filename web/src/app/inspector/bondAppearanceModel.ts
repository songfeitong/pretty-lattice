import type { AtomSpec, BondSpec, SceneSpec } from "../../api/scene";
import {
  baseColorSchemeForStyle,
  bondHasExplicitHiddenOverride,
  elementColorOverridesForStyle,
  resolveAtomAppearance,
  resolveBondVisibleForStyle,
  type StyleState,
} from "../../model";
import type { ElementColorOverrides } from "../../model/colorSchemes";

export interface BondAppearanceModel {
  canonicalAtomByElement: ReadonlyMap<string, AtomSpec>;
  colorOverrides: ElementColorOverrides | undefined;
  colorScheme: StyleState["colorScheme"];
  hiddenBonds: readonly BondSpec[];
  resolveAtomColor: (atom: AtomSpec | undefined) => string;
  resolveBondVisible: (bond: BondSpec) => boolean;
  resolveElementColor: (element: string) => string;
  resolveFamilyVisible: (familyKey: string) => boolean;
}

const FALLBACK_ATOM_COLOR = "#808080";

export function buildCanonicalAtomByElement(
  atoms: readonly AtomSpec[],
): ReadonlyMap<string, AtomSpec> {
  const byElement = new Map<string, AtomSpec>();
  for (const atom of atoms) {
    if (!atom.isPeriodicImage && !byElement.has(atom.element)) {
      byElement.set(atom.element, atom);
    }
  }
  return byElement;
}

export function collectHiddenBonds(
  bonds: readonly BondSpec[],
  objectStyles: StyleState["objectStyles"],
): BondSpec[] {
  const hiddenBonds: BondSpec[] = [];
  const seenHiddenRelations = new Set<string>();
  for (const bond of bonds) {
    if (
      !bondHasExplicitHiddenOverride(objectStyles, bond) ||
      seenHiddenRelations.has(bond.relationId)
    ) {
      continue;
    }
    seenHiddenRelations.add(bond.relationId);
    hiddenBonds.push(bond);
  }
  return hiddenBonds;
}

export function createBondAppearanceModel({
  bondsVisible,
  canonicalAtomByElement,
  colorOverrides,
  colorScheme,
  hiddenBonds,
  scene,
  style,
}: {
  bondsVisible: boolean;
  canonicalAtomByElement?: ReadonlyMap<string, AtomSpec>;
  /** Pass `null` when overrides were already computed with zero conflicts. */
  colorOverrides?: ElementColorOverrides | null;
  colorScheme?: StyleState["colorScheme"];
  hiddenBonds?: readonly BondSpec[];
  scene: SceneSpec;
  style: StyleState;
}): BondAppearanceModel {
  const resolvedCanonicalByElement =
    canonicalAtomByElement ?? buildCanonicalAtomByElement(scene.atoms);
  const resolvedColorScheme = colorScheme ?? baseColorSchemeForStyle(style);
  const resolvedColorOverrides =
    colorOverrides === undefined
      ? elementColorOverridesForStyle(scene.atoms, style)
      : (colorOverrides ?? undefined);
  const resolvedHiddenBonds =
    hiddenBonds ?? collectHiddenBonds(scene.bonds, style.objectStyles);

  const resolveAtomColor = (atom: AtomSpec | undefined): string => {
    if (!atom) {
      return FALLBACK_ATOM_COLOR;
    }
    return resolveAtomAppearance({
      atom,
      colorOverrides: resolvedColorOverrides,
      colorScheme: resolvedColorScheme,
      style,
    }).color;
  };

  const resolveElementColor = (element: string): string =>
    resolveAtomColor(resolvedCanonicalByElement.get(element));

  const resolveFamilyVisible = (familyKey: string): boolean =>
    bondsVisible &&
    (style.objectStyles.bondFamilyOverrides[familyKey]?.visible ?? true);

  const resolveBondVisible = (bond: BondSpec): boolean =>
    resolveBondVisibleForStyle(bond, style.objectStyles, bondsVisible);

  return {
    canonicalAtomByElement: resolvedCanonicalByElement,
    colorOverrides: resolvedColorOverrides,
    colorScheme: resolvedColorScheme,
    hiddenBonds: resolvedHiddenBonds,
    resolveAtomColor,
    resolveBondVisible,
    resolveElementColor,
    resolveFamilyVisible,
  };
}
