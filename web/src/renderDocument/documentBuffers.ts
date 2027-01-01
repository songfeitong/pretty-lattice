import { Vector3 } from "three";

import { documentBufferSizes, type MeshBuffer, type RenderDocument } from "./schema";

export type BufferLoader = (sha256: string) => Promise<Uint8Array>;

export interface ResolvedMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

export interface ResolvedSlice {
  rgba: Uint8Array<ArrayBuffer>;
  hasPartialAlpha: boolean;
  hasZeroAlpha: boolean;
}

export interface ResolvedDocumentBuffers {
  meshBuffers: ResolvedMesh[];
  slices: ResolvedSlice[];
}

const MAX_ENTRIES = 32;
const MAX_BYTES = 64 * 1024 * 1024;
const cache = new Map<string, Uint8Array<ArrayBuffer>>();
const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

export function clearDocumentBufferCache() {
  cache.clear();
}

async function verifiedBytes(id: string, size: number, load?: BufferLoader) {
  if (!load) throw new Error("Missing document buffer loader.");
  const subtle = globalThis.crypto?.subtle;
  if (!subtle?.digest) throw new Error("Document buffer verification requires Web Crypto in a secure context.");
  const hit = cache.get(id);
  const source = hit ?? await load(id);
  if (source.byteLength !== size) throw new Error(`Invalid byte length for document buffer ${id}: expected ${size}.`);
  // Always isolate cached bytes from caller mutations and retain an exact-sized aligned ArrayBuffer.
  const cached = hit ?? new Uint8Array(source);
  if (!hit) {
    const hash = await subtle.digest("SHA-256", cached);
    const actual = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
    if (actual !== id) throw new Error(`SHA-256 mismatch for document buffer ${id}.`);
  }
  cache.delete(id);
  cache.set(id, cached);
  let total = 0;
  for (const value of cache.values()) total += value.byteLength;
  for (const [key, value] of cache) {
    if (cache.size <= MAX_ENTRIES && total <= MAX_BYTES) break;
    total -= value.byteLength;
    cache.delete(key);
  }
  return cached.slice();
}

function decodeMesh(bytes: Uint8Array, { vertexCount, triangleCount }: MeshBuffer, path: string): ResolvedMesh {
  let buffer = bytes.buffer;
  if (!littleEndian) {
    const view = new DataView(buffer);
    const words = new Uint32Array(bytes.byteLength / 4);
    for (let i = 0; i < words.length; i++) words[i] = view.getUint32(4 * i, true);
    buffer = words.buffer;
  }
  const positions = new Float32Array(buffer, 0, 3 * vertexCount);
  const normals = new Float32Array(buffer, 12 * vertexCount, 3 * vertexCount);
  const indices = new Uint32Array(buffer, 24 * vertexCount, 3 * triangleCount);
  for (let i = 0; i < positions.length; i += 3) {
    if (!Number.isFinite(positions[i]) || !Number.isFinite(positions[i + 1]) || !Number.isFinite(positions[i + 2])) {
      throw new Error(`Non-finite position at ${path}/positions/${i / 3}.`);
    }
    const x = normals[i]!, y = normals[i + 1]!, z = normals[i + 2]!;
    const lengthSq = x * x + y * y + z * z;
    if (!Number.isFinite(lengthSq) || lengthSq <= 1e-12) throw new Error(`Invalid normal at ${path}/normals/${i / 3}.`);
  }
  const origin = new Vector3(), ab = new Vector3(), ac = new Vector3();
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]!, b = indices[i + 1]!, c = indices[i + 2]!;
    if (a >= vertexCount || b >= vertexCount || c >= vertexCount || a === b || b === c || a === c) {
      throw new Error(`Expected distinct in-bounds indices at ${path}/triangles/${i / 3}.`);
    }
    origin.fromArray(positions, 3 * a);
    ab.fromArray(positions, 3 * b).sub(origin);
    ac.fromArray(positions, 3 * c).sub(origin);
    const n = ab.cross(ac);
    if (n.x === 0 && n.y === 0 && n.z === 0) throw new Error(`Degenerate triangle at ${path}/triangles/${i / 3}.`);
  }
  return { positions, normals, indices };
}

function decodeSlice(rgba: Uint8Array<ArrayBuffer>): ResolvedSlice {
  let hasZeroAlpha = false, hasPartialAlpha = false;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] === 0) hasZeroAlpha = true;
    else if (rgba[i] !== 255) hasPartialAlpha = true;
    if (hasZeroAlpha && hasPartialAlpha) break;
  }
  return { rgba, hasPartialAlpha, hasZeroAlpha };
}

export async function resolveDocumentBuffers(doc: RenderDocument, load?: BufferLoader): Promise<ResolvedDocumentBuffers> {
  const raw = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const [id, size] of documentBufferSizes(doc)) raw.set(id, await verifiedBytes(id, size, load));
  const meshes = new Map<string, ResolvedMesh>();
  const slices = new Map<string, ResolvedSlice>();
  return {
    meshBuffers: (doc.meshBuffers ?? []).map((item, i) => {
      // Equal byte lengths do not imply equal position/index boundaries.
      const key = `${item.sha256}:${item.vertexCount}`;
      const mesh = meshes.get(key) ?? decodeMesh(raw.get(item.sha256)!, item, `/meshBuffers/${i}`);
      meshes.set(key, mesh);
      return mesh;
    }),
    slices: (doc.slices ?? []).map(({ sha256 }) => {
      const slice = slices.get(sha256) ?? decodeSlice(raw.get(sha256)!);
      slices.set(sha256, slice);
      return slice;
    }),
  };
}
