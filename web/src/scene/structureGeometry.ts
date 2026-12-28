import { BufferGeometry, Float32BufferAttribute } from "three";

import type { AtomSpec, PolyhedronSpec } from "../api/scene";

export interface PolyhedronMeshData {
  indices: number[];
  positions: number[];
}

export function polyhedronMeshDataFromAtoms(
  polyhedron: PolyhedronSpec,
  atoms: AtomSpec[],
): PolyhedronMeshData | null {
  const positions: number[] = [];
  for (const atomIndex of polyhedron.hullAtomIndices) {
    const atom = atoms[atomIndex];
    if (!atom) {
      return null;
    }

    positions.push(...atom.position);
  }

  const indices: number[] = [];
  for (const face of polyhedron.faces) {
    if (
      face.length !== 3 ||
      new Set(face).size !== 3 ||
      face.some(
        (vertexIndex) =>
          !Number.isInteger(vertexIndex) ||
          vertexIndex < 0 ||
          vertexIndex >= polyhedron.hullAtomIndices.length,
      )
    ) {
      return null;
    }

    indices.push(...face);
  }

  if (indices.length === 0) {
    return null;
  }

  return { indices, positions };
}

export function polyhedronGeometryFromMeshData(
  data: PolyhedronMeshData,
): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(data.positions, 3));
  geometry.setIndex(data.indices);
  geometry.computeVertexNormals();
  return geometry;
}

export function polyhedronGeometryFromAtoms(
  polyhedron: PolyhedronSpec,
  atoms: AtomSpec[],
): BufferGeometry | null {
  const data = polyhedronMeshDataFromAtoms(polyhedron, atoms);
  if (!data) {
    return null;
  }

  return polyhedronGeometryFromMeshData(data);
}
