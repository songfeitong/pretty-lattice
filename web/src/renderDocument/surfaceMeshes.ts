import {
  BufferAttribute, BufferGeometry, ClampToEdgeWrapping, DataTexture, DoubleSide,
  Float32BufferAttribute, LinearFilter, Mesh, MeshBasicMaterial, NearestFilter,
  RGBAFormat, SRGBColorSpace, UnsignedByteType, type Material,
} from "three";

import type { ResolvedMesh, ResolvedSlice } from "./documentBuffers";
import { localPoint, sliceCorners, type PreparedRenderDocument } from "./projection";
import { isVisible, type MeshBuffer, type SlicePlane, type Vec3 } from "./schema";

function meshGeometry({ positions, normals, indices }: ResolvedMesh) {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new BufferAttribute(normals, 3));
  geometry.setIndex(new BufferAttribute(indices, 1));
  return geometry;
}

function surfaceMesh(item: MeshBuffer, geometry: BufferGeometry, origin: Vec3) {
  const mesh = new Mesh<BufferGeometry, Material>(geometry);
  mesh.position.set(...localPoint(item.meshOrigin, origin));
  return { mesh, item };
}

function sliceTexture(item: SlicePlane, { rgba }: ResolvedSlice) {
  const map = new DataTexture(rgba, item.width, item.height, RGBAFormat, UnsignedByteType);
  map.colorSpace = SRGBColorSpace;
  map.flipY = false;
  map.generateMipmaps = false;
  map.wrapS = map.wrapT = ClampToEdgeWrapping;
  map.minFilter = map.magFilter = item.filter === "nearest" ? NearestFilter : LinearFilter;
  map.needsUpdate = true;
  return map;
}

function sliceMesh(item: SlicePlane, map: DataTexture, origin: Vec3) {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(sliceCorners(item, origin).flat(), 3));
  geometry.setAttribute("uv", new Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);

  const material = new MeshBasicMaterial({
    map, color: 0xffffff, opacity: item.opacity, side: DoubleSide, toneMapped: false,
    fog: false, depthWrite: true, transparent: false,
    // Masked texels must neither occlude opaque geometry nor occupy a peel layer.
    alphaTest: 0.0001,
  });
  return new Mesh(geometry, material);
}

function pass() {
  return {
    meshes: [] as ReturnType<typeof surfaceMesh>[],
    slices: [] as ReturnType<typeof sliceMesh>[],
  };
}

export function buildSurfaceMeshes({ document, buffers, origin }: PreparedRenderDocument) {
  const opaque = pass(), transparent = pass();
  const geometries = new Map<string, BufferGeometry>();
  const textures = new Map<string, DataTexture>();
  let maxTransparentLayers = 0;
  document.meshBuffers?.forEach((item, i) => {
    if (!isVisible(item)) return;
    const key = `${item.sha256}:${item.vertexCount}:${item.triangleCount}`;
    let geometry = geometries.get(key);
    if (!geometry) {
      geometry = meshGeometry(buffers.meshBuffers[i]!);
      geometries.set(key, geometry);
    }
    const group = item.opacity < 1 ? transparent : opaque;
    group.meshes.push(surfaceMesh(item, geometry, origin));
    if (group === transparent) maxTransparentLayers += item.triangleCount;
  });
  document.slices?.forEach((item, i) => {
    if (!isVisible(item)) return;
    const data = buffers.slices[i]!;
    const key = `${item.sha256}:${item.width}:${item.height}:${item.filter ?? "linear"}`;
    let map = textures.get(key);
    if (!map) {
      map = sliceTexture(item, data);
      textures.set(key, map);
    }
    // Linear interpolation of a binary mask also creates fractional alpha.
    const peel = item.opacity < 1 || data.hasPartialAlpha || (data.hasZeroAlpha && item.filter !== "nearest");
    (peel ? transparent : opaque).slices.push(sliceMesh(item, map, origin));
    if (peel) maxTransparentLayers++;
  });
  function dispose() {
    for (const geometry of geometries.values()) geometry.dispose();
    for (const texture of textures.values()) texture.dispose();
    for (const group of [opaque, transparent]) {
      for (const { mesh } of group.meshes) mesh.material.dispose();
      for (const mesh of group.slices) {
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
    }
  }
  return { opaque, transparent, maxTransparentLayers, dispose };
}
