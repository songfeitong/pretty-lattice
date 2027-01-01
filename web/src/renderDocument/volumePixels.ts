// Bundled only by volumePixels.test.ts for real browser WebGL2 checks.
import {
  BufferGeometry, Float32BufferAttribute, Material, MeshStandardMaterial, SphereGeometry, WebGLRenderer, type Scene,
} from "three";

import { fixture, tiltedPlane } from "../../tests/renderDocumentFixture";
import type { FigureSpecWarning } from "../model/figureSpecResolver";
import { executeRenderJob } from "../render/executeRenderJob";
import { disposeOffscreenExportRenderer, setOffscreenExportRendererRuntimeForTesting } from "../scene/exportRenderer";
import { resolveDocumentBuffers } from "./documentBuffers";
import { prepareRenderDocument } from "./projection";
import { renderDocumentCanvas } from "./RenderDocumentScene";
import { validateRenderDocument, type MeshBuffer, type RenderDocument, type SlicePlane } from "./schema";

const assets = new Map<string, Uint8Array>();
async function register(bytes: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const id = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
  assets.set(id, bytes);
  return id;
}
const loadBuffer = async (id: string) => assets.get(id)!;
const frame = { mode: "fixed", widthPx: 128, heightPx: 128, pixelsPerAngstrom: 48 } as const;
const doc = (overrides: Partial<RenderDocument>) => fixture({ spheres: [], frame, ...overrides });
let renderer: WebGLRenderer;
let liveBuffers = 0;
const materials = new Set<string>();
const liveMaterials = new Set<Material>();
let sampleLayer: (() => void) | undefined;
setOffscreenExportRendererRuntimeForTesting({
  createWebGLRenderer(canvas, parameters) {
    renderer = new WebGLRenderer({ canvas, ...parameters });
    const gl = renderer.getContext();
    const create = gl.createBuffer.bind(gl), remove = gl.deleteBuffer.bind(gl);
    gl.createBuffer = () => { liveBuffers++; return create(); };
    gl.deleteBuffer = buffer => { if (buffer) liveBuffers--; remove(buffer); };
    const render = renderer.render.bind(renderer);
    renderer.render = (scene, camera) => {
      if ((scene as Scene).isScene) scene.traverseVisible(obj => {
        if (!("material" in obj) || !(obj.material instanceof Material)) return;
        const m = obj.material;
        const batched = "isBatchedMesh" in obj;
        if (!batched && !liveMaterials.has(m)) {
          liveMaterials.add(m);
          m.addEventListener("dispose", () => liveMaterials.delete(m));
        }
        if (m instanceof MeshStandardMaterial) {
          materials.add([batched ? "BatchedMesh" : obj.type, m.roughness, m.metalness, m.flatShading].join(":"));
        }
      });
      render(scene, camera);
      if ((scene as Scene).isScene && renderer.getRenderTarget()?.depthTexture) sampleLayer?.();
    };
    return renderer;
  },
});

async function pixels(input: RenderDocument) {
  const warnings: FigureSpecWarning[] = [];
  const buffers = await resolveDocumentBuffers(validateRenderDocument(input), loadBuffer);
  const canvas = await renderDocumentCanvas(prepareRenderDocument(input, buffers), warnings);
  const gl = renderer.getContext();
  const error = gl.getError();
  if (error || !(gl instanceof WebGL2RenderingContext)) throw new Error(`WebGL2 error ${error}`);
  const data = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
  function at(x: number, y = 64) {
    const offset = (x + y * canvas.width) * 4;
    return Array.from(data.subarray(offset, offset + 4));
  }
  return { at, data, warnings: warnings.map(w => w.code) };
}

async function binaryMesh(geometry: BufferGeometry): Promise<MeshBuffer> {
  const position = geometry.getAttribute("position"), normal = geometry.getAttribute("normal");
  const index = geometry.index!;
  const bytes = new Uint8Array(position.count * 24 + index.count * 4);
  const floats = new Float32Array(bytes.buffer);
  floats.set(position.array);
  floats.set(normal.array, position.count * 3);
  new Uint32Array(bytes.buffer, position.count * 24).set(index.array);
  geometry.dispose();
  return {
    sha256: await register(bytes), layout: "p3f32-n3f32-i3u32-le", vertexCount: position.count,
    triangleCount: index.count / 3, meshOrigin: [0, 0, 0], opacity: 1, color: "#e73a72",
  };
}

async function grazingFaces() {
  // Nine disjoint, nearly edge-on faces. Each hits one pixel at 48 px/Å.
  // ANGLE/Metal used to peel these same fragments until overflow.
  const geometry = new BufferGeometry();
  const positions = Array.from({ length: 9 }, (_, i) => [
    -43.5 / 48, (i + 0.421) / 48, 0,
    -44.5 / 48, (i + 0.399) / 48, 0.3,
    -32.5 / 48, (i + 0.641) / 48, 0.06,
  ]).flat();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setIndex(Array.from({ length: positions.length / 3 }, (_, i) => i));
  geometry.computeVertexNormals();
  const mesh = await binaryMesh(geometry);
  const { data, warnings } = await pixels(doc({ meshBuffers: [{ ...mesh, opacity: 0.5 }] }));
  return { alpha: Array.from(data.filter((a, i) => i % 4 === 3 && a > 0)), warnings };
}

async function plane(rgba: number[], height = 1): Promise<SlicePlane> {
  return {
    sha256: await register(new Uint8Array(rgba)), layout: "rgba8-srgb", width: rgba.length / (4 * height),
    height, origin: [-1, -1, 0], u: [2, 0, 0], v: [0, 2, 0], opacity: 1, filter: "nearest",
  };
}

async function checkMeshes(mesh: MeshBuffer) {
  const smooth = await pixels(doc({ meshBuffers: [mesh] }));
  const flat = await pixels(doc({ meshBuffers: [{ ...mesh, flatShading: true }] }));
  let changed = 0;
  for (let i = 0; i < smooth.data.length; i += 4) {
    if (Math.abs(smooth.data[i]! - flat.data[i]!) > 3) changed++;
  }
  const tilted = { ...tiltedPlane(false).meshes[0]!, opacity: 1 };
  const legacy = await pixels(doc({ meshes: [tilted] }));
  const defaults = await pixels(doc({
    meshes: [{ ...tilted, side: "double", flatShading: false }], meshBuffers: [], slices: [],
  }));
  const identical = legacy.data.every((value, i) => value === defaults.data[i]);
  const explicit = await pixels(doc({ meshes: [{ ...tilted, normals: tilted.vertices.map(() => [0, 0, 3]) }] }));
  const faces = await pixels(doc({ meshes: [{ ...tilted, flatShading: true }] }));
  const red: MeshBuffer = { ...mesh, color: "#ff0000", opacity: 0.62, shading: "unlit" };
  const green: MeshBuffer = { ...red, color: "#00ff00", meshOrigin: [0, 0, 0.4] };
  const spheres: RenderDocument["spheres"] = [
    { center: [0, 0, 0], radius: 0.5, opacity: 1, color: "#0000ff", shading: "unlit" },
  ];
  const mixed = await pixels(doc({ meshBuffers: [green, red], spheres }));
  const reverse = await pixels(doc({ meshBuffers: [red, green], spheres }));
  async function lobes(side: MeshBuffer["side"]) {
    const meshBuffers = Array.from({ length: 5 }, (_, i): MeshBuffer => ({ ...red, side, meshOrigin: [0, 0, i * 0.2] }));
    const result = await executeRenderJob({ kind: "document", fileName: "lobes", document: doc({ meshBuffers }) }, { loadBuffer });
    return { warnings: result.meta.warnings.map(w => w.code), driver: result.meta.webglRenderer };
  }
  // Per-object material mixing: modern-matte atoms + glossy isosurface + metallic sphere.
  const glossyMatte = await pixels(doc({
    material: "modern-matte",
    meshBuffers: [{ ...mesh, material: "glossy", color: "#ba9240", opacity: 0.62 }],
    spheres: [
      { center: [-0.8, 0, 0], radius: 0.35, color: "#808080", opacity: 1, material: "metallic" },
      { center: [0.8, 0, 0], radius: 0.35, color: "#808080", opacity: 1 },
    ],
  }));
  // 2d scene with explicit lit glossy sphere gets fallback studio lighting (non-black shaded)
  // while 2d sphere and glossy+unlit sphere render exact flat sRGB colors.
  const mixed2d = await pixels(doc({
    material: "2d",
    background: "#000000",
    spheres: [
      { center: [-0.8, 0, 0], radius: 0.35, color: "#ff0000", opacity: 1 },
      { center: [0, 0, 0], radius: 0.35, color: "#ffffff", opacity: 1, material: "glossy" },
      { center: [0.8, 0, 0], radius: 0.35, color: "#00ff00", opacity: 1, material: "glossy", shading: "unlit" },
    ],
  }));
  return {
    changed, identical, explicit: explicit.at(64), faces: faces.at(64),
    materials: [...materials], mixed: mixed.at(64), reverse: reverse.at(64),
    front: await lobes("front"), double: await lobes("double"),
    glossyMatteLeft: glossyMatte.at(26), glossyMatteRight: glossyMatte.at(102),
    mixed2dLeft: mixed2d.at(26), mixed2dCenter: mixed2d.at(64), mixed2dRight: mixed2d.at(102),
  };
}

async function checkSlices() {
  const row = Array.from({ length: 256 }, (_, i) => [i, 255 - i, (i * 73) % 256, 255]).flat();
  const gradient = await plane([...row, ...row], 2);
  const translucentRow = row.map((value, i) => i % 4 === 3 ? 128 : value);
  const partial = await plane([...row, ...translucentRow], 2);
  const errors = [];
  const layer = new Uint8Array(row.length);
  for (const mode of ["direct", "opaque", "peeled"]) {
    const slice: SlicePlane = {
      ...(mode === "peeled" ? partial : gradient), origin: [-4, -1, 0], u: [8, 0, 0],
    };
    if (mode === "peeled") {
      // Read the first straight-alpha layer before RGBA8 premultiplication rounds RGB.
      let pass = 0;
      sampleLayer = () => {
        if (++pass !== 2) return;
        const gl = renderer.getContext();
        gl.readPixels(0, 80, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, layer);
      };
    }
    const result = await pixels(doc({
      frame: { ...frame, widthPx: 256, pixelsPerAngstrom: 32 }, slices: [slice],
      spheres: mode === "opaque" ? [{ center: [0, 0, -1], color: "#ffffff", opacity: 0.5, radius: 0.2 }] : [],
    }));
    sampleLayer = undefined;
    errors.push(Math.max(...row.map((value, i) => Math.abs(result.data[4 * 256 * 80 + i]! - value))));
  }
  const layerError = Math.max(...translucentRow.map((value, i) => Math.abs(layer[i]! - value)));
  const rgba = await plane([33, 145, 140, 255, 0, 0, 0, 0, 248, 16, 41, 255, 5, 99, 247, 255], 2);
  const behind: SlicePlane = { ...await plane([11, 22, 33, 255]), origin: [-1, -1, -1] };
  const mask = await pixels(doc({ slices: [rgba, behind] }));
  const empty = await plane([255, 0, 0, 0]);
  const layers = Array.from({ length: 8 }, (_, i): SlicePlane => ({
    ...behind, opacity: 0.2, origin: [-1, -1, -i - 1],
  }));
  const eight = await pixels(doc({ slices: layers }));
  const hole = await pixels(doc({ slices: [{ ...empty, opacity: 0.5 }, ...layers] }));
  const nine = await pixels(doc({ slices: [{ ...behind, opacity: 0.5, origin: [-1, -1, 0] }, ...layers] }));
  const green = await plane([0, 255, 0, 128]);
  const intersection = [];
  for (const opacity of [1, 0.5]) {
    const result = await pixels(doc({
      material: "2d", background: "#000000", slices: [green],
      meshes: [{ ...tiltedPlane(false).meshes[0]!, opacity }],
    }));
    intersection.push([result.at(40), result.at(88)]);
  }
  return {
    errors, layerError, corners: [mask.at(40, 88), mask.at(88, 88), mask.at(40, 40), mask.at(88, 40)],
    hole: hole.at(64), eight: eight.at(64), holeWarnings: hole.warnings, nineWarnings: nine.warnings, intersection,
  };
}

async function repeat(mesh: MeshBuffer) {
  const input = doc({ meshBuffers: [{ ...mesh, opacity: 0.62 }], slices: [await plane([33, 145, 140, 128])] });
  const counts = [];
  for (let i = 0; i < 10; i++) {
    await pixels(input);
    counts.push({ ...renderer.info.memory, liveBuffers, materials: liveMaterials.size });
  }
  return counts;
}

const result = document.createElement("pre");
// Keep virtual time from jumping to the dump-dom deadline during async GPU queries and digests.
const pending = setInterval(() => {}, 1);
try {
  const mesh = await binaryMesh(new SphereGeometry(0.85, 12, 8));
  result.textContent = JSON.stringify({
    meshes: await checkMeshes(mesh), grazing: await grazingFaces(), slices: await checkSlices(), counts: await repeat(mesh),
  });
} catch (error) {
  result.textContent = JSON.stringify({ error: String(error), stack: (error as Error).stack });
} finally {
  await disposeOffscreenExportRenderer();
  clearInterval(pending);
  document.body.replaceChildren(result);
}
