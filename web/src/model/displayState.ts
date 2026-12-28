import type {
  AtomSpec,
  BondSpec,
  PolyhedronSpec,
  SceneSpec,
  VisibilityDependency,
} from "../api/scene";
import {
  resolveAtomVisibleForStyle,
  resolveBondVisibleForStyle,
  type ObjectStyleState,
} from "./objectStyles";

export interface ComponentVisibilityState {
  atoms: boolean;
  unitCell: boolean;
  bonds: boolean;
  polyhedra: boolean;
  boundaryAtoms: boolean;
  oneHopBondedAtoms: boolean;
}

export const DEFAULT_COMPONENT_VISIBILITY: ComponentVisibilityState = {
  atoms: true,
  unitCell: true,
  bonds: true,
  polyhedra: false,
  boundaryAtoms: true,
  oneHopBondedAtoms: false,
};

export interface ComponentOpacityState {
  atoms: number;
  unitCell: number;
  bonds: number;
  polyhedra: number;
}

export const DEFAULT_COMPONENT_OPACITY: ComponentOpacityState = {
  atoms: 100,
  unitCell: 100,
  bonds: 100,
  polyhedra: 75,
};

export const COMPONENT_OPACITY_MAX: ComponentOpacityState = {
  atoms: 100,
  unitCell: 100,
  bonds: 100,
  polyhedra: 100,
};

export function createDefaultComponentVisibility(
  scene: SceneSpec | null = null,
): ComponentVisibilityState {
  if (scene?.connectivity === "deferred") {
    return {
      ...DEFAULT_COMPONENT_VISIBILITY,
      bonds: false,
      polyhedra: false,
      oneHopBondedAtoms: false,
    };
  }
  return { ...DEFAULT_COMPONENT_VISIBILITY };
}

export function createDefaultComponentOpacity(): ComponentOpacityState {
  return { ...DEFAULT_COMPONENT_OPACITY };
}

export function componentOpacityEquals(
  firstOpacity: ComponentOpacityState,
  secondOpacity: ComponentOpacityState,
): boolean {
  return (
    firstOpacity.atoms === secondOpacity.atoms &&
    firstOpacity.unitCell === secondOpacity.unitCell &&
    firstOpacity.bonds === secondOpacity.bonds &&
    firstOpacity.polyhedra === secondOpacity.polyhedra
  );
}

export function countPeriodicImageAtoms(scene: SceneSpec | null): number {
  if (!scene) {
    return 0;
  }

  return scene.atoms.filter((atom) => atom.isPeriodicImage).length;
}

export function hasPeriodicImageAtoms(scene: SceneSpec | null): boolean {
  return countPeriodicImageAtoms(scene) > 0;
}

export function hasPolyhedra(scene: SceneSpec | null): boolean {
  return (scene?.polyhedra.length ?? 0) > 0;
}

export function visibleSceneForComponents(
  scene: SceneSpec | null,
  visibility: ComponentVisibilityState,
  objectStyles?: ObjectStyleState,
): SceneSpec | null {
  if (!scene) {
    return scene;
  }

  // Filter periodic visibility and object-style visibility in a single O(A+B+P) pass.
  const atomIndexMap = new Map<number, number>();
  const atoms: AtomSpec[] = [];
  for (let atomIndex = 0; atomIndex < scene.atoms.length; atomIndex += 1) {
    const atom = scene.atoms[atomIndex]!;
    if (
      isAtomAvailable(atom, visibility) &&
      (!objectStyles || resolveAtomVisibleForStyle(atom, objectStyles))
    ) {
      atomIndexMap.set(atomIndex, atoms.length);
      atoms.push(atom);
    }
  }

  const bonds: BondSpec[] = [];
  if (visibility.bonds) {
    for (const bond of scene.bonds) {
      if (objectStyles && !resolveBondVisibleForStyle(bond, objectStyles)) {
        continue;
      }
      const startAtomIndex = atomIndexMap.get(bond.startAtomIndex);
      const endAtomIndex = atomIndexMap.get(bond.endAtomIndex);
      if (startAtomIndex !== undefined && endAtomIndex !== undefined) {
        bonds.push({ ...bond, startAtomIndex, endAtomIndex });
      }
    }
  }

  const polyhedra: PolyhedronSpec[] = [];
  if (visibility.polyhedra) {
    for (const polyhedron of scene.polyhedra) {
      const remapped = remapPolyhedron(polyhedron, atomIndexMap);
      if (remapped) {
        polyhedra.push(remapped);
      }
    }
  }

  return {
    ...scene,
    atoms,
    bonds,
    polyhedra,
  };
}

function isAtomAvailable(atom: AtomSpec, visibility: ComponentVisibilityState): boolean {
  if (!atom.isPeriodicImage) {
    return true;
  }

  return dependencyGroupsAllow(atom.visibilityDependencyGroups, visibility);
}

function remapPolyhedron(
  polyhedron: PolyhedronSpec,
  atomIndexMap: Map<number, number>,
): PolyhedronSpec | null {
  const centerAtomIndex = atomIndexMap.get(polyhedron.centerAtomIndex);
  if (centerAtomIndex === undefined) {
    return null;
  }

  const hullAtomIndices: number[] = [];
  for (const atomIndex of polyhedron.hullAtomIndices) {
    const visibleAtomIndex = atomIndexMap.get(atomIndex);
    if (visibleAtomIndex === undefined) {
      return null;
    }
    hullAtomIndices.push(visibleAtomIndex);
  }

  return { ...polyhedron, centerAtomIndex, hullAtomIndices };
}

function dependencyGroupsAllow(
  dependencyGroups: VisibilityDependency[][],
  visibility: ComponentVisibilityState,
): boolean {
  if (dependencyGroups.length === 0) {
    return true;
  }

  return dependencyGroups.some((dependencyGroup) =>
    dependencyGroup.every((dependency) => dependencyEnabled(dependency, visibility)),
  );
}

function dependencyEnabled(
  dependency: VisibilityDependency,
  visibility: ComponentVisibilityState,
): boolean {
  if (dependency === "boundaryAtoms") {
    return visibility.boundaryAtoms;
  }

  return visibility.oneHopBondedAtoms;
}
