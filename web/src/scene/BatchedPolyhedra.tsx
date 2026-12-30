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
import { hashString, prepareBatchGeometry } from "./batchGeometry";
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
// Matches Three.js EdgesGeometry default 1-degree dihedral threshold and
// 4-decimal quantized Float32 vertex hashing.
const POLYHEDRON_EDGE_THRESHOLD_DOT = Math.cos(Math.PI / 180);
const POLYHEDRON_EDGE_HASH_PRECISION = 1e4;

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
  const seenEdgeKeys = new Set<string>();
  let maxIndexCount = 0;
  let maxVertexCount = 0;

  polyhedra.forEach((polyhedron, polyhedronIndex) => {
    const centerAtom = atoms[polyhedron.centerAtomIndex];
    if (!centerAtom) {
      return;
    }

    const fullMeshData = polyhedronMeshDataFromAtoms(polyhedron, atoms);
    if (!fullMeshData) {
      return;
    }

    const surfacePolyhedron = uniqueSurfacePolyhedron(
      polyhedron,
      atoms,
      seenSurfaceFaceKeys,
    );
    if (!surfacePolyhedron) {
      return;
    }

    const polyhedronEdgePositions = extractPolyhedronEdgePositions(
      fullMeshData.positions,
      fullMeshData.indices,
    );
    for (let offset = 0; offset + 5 < polyhedronEdgePositions.length; offset += 6) {
      const x0 = polyhedronEdgePositions[offset]!;
      const y0 = polyhedronEdgePositions[offset + 1]!;
      const z0 = polyhedronEdgePositions[offset + 2]!;
      const x1 = polyhedronEdgePositions[offset + 3]!;
      const y1 = polyhedronEdgePositions[offset + 4]!;
      const z1 = polyhedronEdgePositions[offset + 5]!;
      const edgeKey = polyhedronEdgeSegmentKey(x0, y0, z0, x1, y1, z1);
      if (seenEdgeKeys.has(edgeKey)) {
        continue;
      }
      seenEdgeKeys.add(edgeKey);
      edgePositions.push(x0, y0, z0, x1, y1, z1);
    }

    const surfaceMeshData =
      surfacePolyhedron === polyhedron
        ? fullMeshData
        : polyhedronMeshDataFromAtoms(surfacePolyhedron, atoms);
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

function uniqueSurfacePolyhedron(
  polyhedron: PolyhedronSpec,
  atoms: AtomSpec[],
  seenSurfaceFaceKeys: Set<string>,
): PolyhedronSpec | null {
  const pendingFaceKeys = new Set<string>();
  const uniqueFaces: PolyhedronSpec["faces"] = [];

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
    prepareBatchGeometry(geometry);
    const geometryId = mesh.addGeometry(geometry);
    geometry.dispose();
    const batchId = mesh.addInstance(geometryId);
    mesh.setMatrixAt(batchId, identity);
    mesh.setColorAt(batchId, item.color);
  }
}

export function createPolyhedronEdgeLine({
  fog,
  lineWidthScale,
  opacity,
  positions,
}: {
  fog: boolean;
  lineWidthScale: number;
  opacity: number;
  positions: number[];
}): LineSegments2 | null {
  if (positions.length === 0) {
    return null;
  }

  const lineGeometry = new LineSegmentsGeometry();
  lineGeometry.setPositions(positions);

  const material = new LineMaterial({
    alphaToCoverage: false,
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
  const edgeLine = useMemo(
    () =>
      createPolyhedronEdgeLine({
        fog,
        lineWidthScale,
        opacity,
        positions,
      }),
    [fog, lineWidthScale, opacity, positions],
  );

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

export function polyhedronEdgeSegmentKey(
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
): string {
  const hash0 = quantizedEdgeVertexKey(x0, y0, z0);
  const hash1 = quantizedEdgeVertexKey(x1, y1, z1);
  return hash0 < hash1 ? `${hash0}_${hash1}` : `${hash1}_${hash0}`;
}

function quantizedEdgeVertexKey(x: number, y: number, z: number): string {
  return (
    `${Math.round(Math.fround(x) * POLYHEDRON_EDGE_HASH_PRECISION)},` +
    `${Math.round(Math.fround(y) * POLYHEDRON_EDGE_HASH_PRECISION)},` +
    `${Math.round(Math.fround(z) * POLYHEDRON_EDGE_HASH_PRECISION)}`
  );
}

export function extractPolyhedronEdgePositions(
  positions: readonly number[],
  indices: readonly number[],
): number[] {
  const edgeData = new Map<
    string,
    { index0: number; index1: number; normal: Vector3 } | null
  >();
  const vertices = [new Vector3(), new Vector3(), new Vector3()] as const;
  const edge1 = new Vector3();
  const edge2 = new Vector3();
  const normal = new Vector3();
  const hashes: [string, string, string] = ["", "", ""];
  const edgePositions: number[] = [];

  for (let offset = 0; offset + 2 < indices.length; offset += 3) {
    const triIndices = [
      indices[offset]!,
      indices[offset + 1]!,
      indices[offset + 2]!,
    ] as const;

    for (let corner = 0; corner < 3; corner += 1) {
      const idx = triIndices[corner]!;
      const x = Math.fround(positions[idx * 3]!);
      const y = Math.fround(positions[idx * 3 + 1]!);
      const z = Math.fround(positions[idx * 3 + 2]!);
      vertices[corner]!.set(x, y, z);
      hashes[corner] =
        `${Math.round(x * POLYHEDRON_EDGE_HASH_PRECISION)},` +
        `${Math.round(y * POLYHEDRON_EDGE_HASH_PRECISION)},` +
        `${Math.round(z * POLYHEDRON_EDGE_HASH_PRECISION)}`;
    }

    if (
      hashes[0] === hashes[1] ||
      hashes[1] === hashes[2] ||
      hashes[2] === hashes[0]
    ) {
      continue;
    }

    edge1.subVectors(vertices[1], vertices[0]);
    edge2.subVectors(vertices[2], vertices[0]);
    normal.crossVectors(edge1, edge2);
    if (normal.lengthSq() <= 1e-20) {
      continue;
    }
    normal.normalize();

    for (let j = 0; j < 3; j += 1) {
      const jNext = (j + 1) % 3;
      const hash0 = hashes[j]!;
      const hash1 = hashes[jNext]!;
      const hash = `${hash0}_${hash1}`;
      const reverseHash = `${hash1}_${hash0}`;
      const reverseEdge = edgeData.get(reverseHash);

      if (reverseEdge) {
        if (normal.dot(reverseEdge.normal) <= POLYHEDRON_EDGE_THRESHOLD_DOT) {
          const v0 = vertices[j]!;
          const v1 = vertices[jNext]!;
          edgePositions.push(v0.x, v0.y, v0.z, v1.x, v1.y, v1.z);
        }
        edgeData.set(reverseHash, null);
      } else if (!edgeData.has(hash)) {
        edgeData.set(hash, {
          index0: triIndices[j]!,
          index1: triIndices[jNext]!,
          normal: normal.clone(),
        });
      }
    }
  }

  for (const unmatched of edgeData.values()) {
    if (!unmatched) {
      continue;
    }

    const { index0, index1 } = unmatched;
    edgePositions.push(
      Math.fround(positions[index0 * 3]!),
      Math.fround(positions[index0 * 3 + 1]!),
      Math.fround(positions[index0 * 3 + 2]!),
      Math.fround(positions[index1 * 3]!),
      Math.fround(positions[index1 * 3 + 1]!),
      Math.fround(positions[index1 * 3 + 2]!),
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

function hashNumber(initialHash: number, value: number): number {
  const safeValue = Number.isFinite(value) ? value : 0;
  return hashString(String(safeValue), initialHash);
}
