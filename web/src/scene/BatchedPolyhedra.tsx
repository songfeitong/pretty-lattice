import { useThree } from "@react-three/fiber";
import { memo, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  BatchedMesh,
  Color,
  DoubleSide,
  Matrix4,
  Vector3,
} from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";

import type {
  AtomSpec,
  PolyhedronSpec,
} from "../api/scene";
import {
  type ElementColorOverrides,
} from "../model/colorSchemes";
import type { StyleState } from "../model";
import { resolveAtomAppearance } from "../model";
import { StructureMaterial } from "./StructureMaterial";
import type { ResolvedStructureMaterialFamily } from "./materialPresetResolver";
import { STRUCTURE_RENDER_ORDER } from "./renderOrder";
import {
  polyhedronGeometryFromMeshData,
  polyhedronMeshDataFromAtoms,
} from "./structureGeometry";

export const POLYHEDRON_SURFACE_OPACITY = 0.5;
export const POLYHEDRON_EDGE_COLOR = "#cfd6e2";
export const POLYHEDRON_EDGE_LINE_WIDTH_PIXELS = 1;
export const POLYHEDRON_EDGE_OPACITY = 0.6;
const POLYHEDRON_EDGE_OPACITY_RATIO =
  POLYHEDRON_EDGE_OPACITY / POLYHEDRON_SURFACE_OPACITY;
// Matches Three.js EdgesGeometry default 1-degree dihedral threshold.
const POLYHEDRON_EDGE_THRESHOLD_DOT = Math.cos(Math.PI / 180);

export interface PolyhedronSurfaceBatchBuild {
  edgePositions: number[];
  itemCount: number;
  items: PolyhedronSurfaceRenderItem[];
  key: string;
  maxIndexCount: number;
  maxVertexCount: number;
}

export interface PolyhedronSurfaceRenderItem {
  color: Color;
  indices: number[];
  polyhedron: PolyhedronSpec;
  polyhedronIndex: number;
  positions: number[];
}

export function BatchedPolyhedra({
  atoms,
  colorScheme,
  colorOverrides,
  lineWidthScale,
  materialFamily,
  opacity,
  polyhedra,
  style,
}: {
  atoms: AtomSpec[];
  colorScheme: StyleState["colorScheme"];
  colorOverrides?: ElementColorOverrides;
  lineWidthScale: number;
  materialFamily: ResolvedStructureMaterialFamily;
  opacity: number;
  polyhedra: PolyhedronSpec[];
  style: StyleState;
}) {
  const meshRef = useRef<BatchedMesh | null>(null);
  const populatedBatchMeshRef = useRef<BatchedMesh | null>(null);
  const populatedBatchKeyRef = useRef<string | null>(null);
  const invalidate = useThree((state) => state.invalidate);
  const batch = useMemo(
    () =>
      createPolyhedronSurfaceBatchBuild({
        atoms,
        colorScheme,
        colorOverrides,
        polyhedra,
        style,
      }),
    [atoms, colorScheme, colorOverrides, polyhedra, style],
  );

  useLayoutEffect(() => {
    const mesh = meshRef.current;
    if (!mesh || !batch) {
      populatedBatchMeshRef.current = null;
      populatedBatchKeyRef.current = null;
      return;
    }

    if (
      populatedBatchMeshRef.current === mesh &&
      populatedBatchKeyRef.current === batch.key
    ) {
      return;
    }

    populateBatchedPolyhedraSurfaces(mesh, batch);
    populatedBatchMeshRef.current = mesh;
    populatedBatchKeyRef.current = batch.key;
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
    invalidate();
  }, [batch, invalidate]);

  if (!batch) {
    return null;
  }

  return (
    <group>
      {batch.itemCount > 0 ? (
        <batchedMesh
          key={batch.key}
          ref={meshRef}
          args={[batch.itemCount, batch.maxVertexCount, batch.maxIndexCount]}
          renderOrder={STRUCTURE_RENDER_ORDER.polyhedronSurface}
        >
          <StructureMaterial
            color="#ffffff"
            depthWrite
            materialFamily={materialFamily}
            opacity={opacity}
            polygonOffset
            polygonOffsetFactor={3}
            side={DoubleSide}
            transparent
          />
        </batchedMesh>
      ) : null}
      {batch.edgePositions.length > 0 ? (
        <PolyhedronEdges
          fog={style.fogEnabled}
          positions={batch.edgePositions}
          lineWidthScale={lineWidthScale}
          opacity={opacity}
        />
      ) : null}
    </group>
  );
}

export const MemoizedBatchedPolyhedra = memo(BatchedPolyhedra);

export function createPolyhedronSurfaceBatchBuild({
  atoms,
  colorScheme,
  colorOverrides,
  polyhedra,
  style,
}: {
  atoms: AtomSpec[];
  colorScheme: StyleState["colorScheme"];
  colorOverrides?: ElementColorOverrides;
  polyhedra: PolyhedronSpec[];
  style: StyleState;
}): PolyhedronSurfaceBatchBuild | null {
  const edgePositions: number[] = [];
  const items: PolyhedronSurfaceRenderItem[] = [];
  const seenSurfaceFaceKeys = new Set<string>();
  let maxIndexCount = 0;
  let maxVertexCount = 0;

  polyhedra.forEach((polyhedron, polyhedronIndex) => {
    const centerAtom = atoms[polyhedron.centerAtomIndex];
    if (!centerAtom) {
      return;
    }

    if (!isValidPolyhedronForAtoms(polyhedron, atoms)) {
      return;
    }

    const fullMeshData = polyhedronMeshDataFromAtoms(polyhedron, atoms);
    if (!fullMeshData) {
      return;
    }

    edgePositions.push(
      ...extractPolyhedronEdgePositions(fullMeshData.positions, fullMeshData.indices),
    );

    const surfacePolyhedron = uniqueSurfacePolyhedron(
      polyhedron,
      atoms,
      seenSurfaceFaceKeys,
    );
    if (!surfacePolyhedron) {
      return;
    }

    const surfaceMeshData = polyhedronMeshDataFromAtoms(surfacePolyhedron, atoms);
    if (!surfaceMeshData) {
      return;
    }

    const vertexCount = surfaceMeshData.positions.length / 3;
    const indexCount = surfaceMeshData.indices.length;
    if (vertexCount <= 0 || indexCount <= 0) {
      return;
    }

    items.push({
      color: new Color(
        resolveAtomAppearance({
          atom: centerAtom,
          colorOverrides,
          colorScheme,
          style,
        }).color,
      ),
      indices: surfaceMeshData.indices,
      polyhedron,
      polyhedronIndex,
      positions: surfaceMeshData.positions,
    });
    maxIndexCount += indexCount;
    maxVertexCount += vertexCount;
  });

  if (items.length === 0 && edgePositions.length === 0) {
    return null;
  }

  return {
    edgePositions,
    itemCount: items.length,
    items,
    key: polyhedronSurfaceBatchKey(items),
    maxIndexCount,
    maxVertexCount,
  };
}

function isValidPolyhedronForAtoms(
  polyhedron: PolyhedronSpec,
  atoms: AtomSpec[],
): boolean {
  if (polyhedron.faces.length === 0) {
    return false;
  }

  if (polyhedron.hullAtomIndices.some((atomIndex) => !atoms[atomIndex])) {
    return false;
  }

  return polyhedron.faces.every(
    (face) => polyhedronSurfaceFaceKey(polyhedron, atoms, face) !== null,
  );
}

function uniqueSurfacePolyhedron(
  polyhedron: PolyhedronSpec,
  atoms: AtomSpec[],
  seenSurfaceFaceKeys: Set<string>,
): PolyhedronSpec | null {
  const pendingFaceKeys = new Set<string>();
  const uniqueFaces: PolyhedronSpec["faces"] = [];

  for (const atomIndex of polyhedron.hullAtomIndices) {
    if (!atoms[atomIndex]) {
      return null;
    }
  }

  for (const face of polyhedron.faces) {
    const faceKey = polyhedronSurfaceFaceKey(polyhedron, atoms, face);
    if (!faceKey) {
      return null;
    }

    if (seenSurfaceFaceKeys.has(faceKey) || pendingFaceKeys.has(faceKey)) {
      continue;
    }

    pendingFaceKeys.add(faceKey);
    uniqueFaces.push(face);
  }

  for (const faceKey of pendingFaceKeys) {
    seenSurfaceFaceKeys.add(faceKey);
  }

  if (uniqueFaces.length === polyhedron.faces.length) {
    return polyhedron;
  }

  return {
    ...polyhedron,
    faces: uniqueFaces,
  };
}

function polyhedronSurfaceFaceKey(
  polyhedron: PolyhedronSpec,
  atoms: AtomSpec[],
  face: number[],
): string | null {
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

  const vertexKeys: string[] = [];
  for (const vertexIndex of face) {
    const atomIndex = polyhedron.hullAtomIndices[vertexIndex];
    if (atomIndex === undefined) {
      return null;
    }

    const atom = atoms[atomIndex];
    if (
      !atom ||
      atom.position.some((coordinate: number) => !Number.isFinite(coordinate))
    ) {
      return null;
    }

    vertexKeys.push(
      atom.position.map((coordinate: number) => String(coordinate)).join(","),
    );
  }

  return vertexKeys.sort().join("|");
}

export function populateBatchedPolyhedraSurfaces(
  mesh: BatchedMesh,
  batch: PolyhedronSurfaceBatchBuild,
) {
  const identity = new Matrix4();
  mesh.perObjectFrustumCulled = true;
  mesh.sortObjects = true;

  for (const item of batch.items) {
    const geometry = polyhedronGeometryFromMeshData({
      indices: item.indices,
      positions: item.positions,
    });
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const geometryId = mesh.addGeometry(geometry);
    geometry.dispose();
    const batchId = mesh.addInstance(geometryId);
    mesh.setMatrixAt(batchId, identity);
    mesh.setColorAt(batchId, item.color);
  }
}

function PolyhedronEdges({
  fog,
  lineWidthScale,
  opacity,
  positions,
}: {
  fog: boolean;
  lineWidthScale: number;
  opacity: number;
  positions: number[];
}) {
  const edgeLine = useMemo(() => {
    if (positions.length === 0) {
      return null;
    }

    const lineGeometry = new LineSegmentsGeometry();
    lineGeometry.setPositions(positions);

    const material = new LineMaterial({
      alphaToCoverage: true,
      color: POLYHEDRON_EDGE_COLOR,
      depthWrite: false,
      fog,
      linewidth: POLYHEDRON_EDGE_LINE_WIDTH_PIXELS * lineWidthScale,
      opacity: Math.min(1, opacity * POLYHEDRON_EDGE_OPACITY_RATIO),
      side: DoubleSide,
      transparent: true,
      worldUnits: false,
    });

    const line = new LineSegments2(lineGeometry, material);
    line.renderOrder = STRUCTURE_RENDER_ORDER.polyhedronEdge;
    return line;
  }, [fog, lineWidthScale, opacity, positions]);

  useEffect(() => {
    return () => {
      edgeLine?.geometry.dispose();
      edgeLine?.material.dispose();
    };
  }, [edgeLine]);

  if (!edgeLine) {
    return null;
  }

  return <primitive object={edgeLine} />;
}

function extractPolyhedronEdgePositions(
  positions: readonly number[],
  indices: readonly number[],
): number[] {
  const edgeNormals = new Map<
    string,
    { a: number; b: number; normals: Vector3[] }
  >();
  const v0 = new Vector3();
  const v1 = new Vector3();
  const v2 = new Vector3();
  const edge1 = new Vector3();
  const edge2 = new Vector3();

  for (let offset = 0; offset + 2 < indices.length; offset += 3) {
    const i0 = indices[offset]!;
    const i1 = indices[offset + 1]!;
    const i2 = indices[offset + 2]!;
    v0.set(positions[i0 * 3]!, positions[i0 * 3 + 1]!, positions[i0 * 3 + 2]!);
    v1.set(positions[i1 * 3]!, positions[i1 * 3 + 1]!, positions[i1 * 3 + 2]!);
    v2.set(positions[i2 * 3]!, positions[i2 * 3 + 1]!, positions[i2 * 3 + 2]!);
    edge1.subVectors(v1, v0);
    edge2.subVectors(v2, v0);
    const normal = new Vector3().crossVectors(edge1, edge2);
    if (normal.lengthSq() <= 1e-20) {
      continue;
    }
    normal.normalize();

    const triEdges: readonly [number, number][] = [
      [i0, i1],
      [i1, i2],
      [i2, i0],
    ];
    for (const [start, end] of triEdges) {
      const a = Math.min(start, end);
      const b = Math.max(start, end);
      const key = `${a}:${b}`;
      const existing = edgeNormals.get(key);
      if (existing) {
        existing.normals.push(normal);
      } else {
        edgeNormals.set(key, { a, b, normals: [normal] });
      }
    }
  }

  const edgePositions: number[] = [];
  for (const { a, b, normals } of edgeNormals.values()) {
    let keep = normals.length === 1;
    if (!keep) {
      for (let i = 0; i < normals.length && !keep; i += 1) {
        for (let j = i + 1; j < normals.length; j += 1) {
          if (normals[i]!.dot(normals[j]!) <= POLYHEDRON_EDGE_THRESHOLD_DOT) {
            keep = true;
            break;
          }
        }
      }
    }
    if (!keep) {
      continue;
    }

    edgePositions.push(
      positions[a * 3]!,
      positions[a * 3 + 1]!,
      positions[a * 3 + 2]!,
      positions[b * 3]!,
      positions[b * 3 + 1]!,
      positions[b * 3 + 2]!,
    );
  }

  return edgePositions;
}

function polyhedronSurfaceBatchKey(items: PolyhedronSurfaceRenderItem[]): string {
  let hash = hashString("polyhedra");
  for (const item of items) {
    hash = hashNumber(hash, item.polyhedronIndex);
    hash = hashString(item.color.getHexString(), hash);
    hash = hashNumberArray(item.positions, hash);
    hash = hashNumberArray(item.indices, hash);
  }
  return `polyhedra:${items.length}:${hash.toString(36)}`;
}

function hashNumberArray(values: readonly number[], initialHash: number): number {
  let hash = hashNumber(initialHash, values.length);
  for (let index = 0; index < values.length; index += 1) {
    hash = hashNumber(hash, values[index] ?? 0);
  }
  return hash;
}

function hashString(value: string, initialHash = 2166136261): number {
  let hash = initialHash;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function hashNumber(initialHash: number, value: number): number {
  const safeValue = Number.isFinite(value) ? value : 0;
  return hashString(String(safeValue), initialHash);
}
