import type { BufferGeometry } from "three";

export function prepareBatchGeometry<TGeometry extends BufferGeometry>(
  geometry: TGeometry,
): TGeometry {
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

export function hashString(value: string, initialHash = 2166136261): number {
  let hash = initialHash;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}
