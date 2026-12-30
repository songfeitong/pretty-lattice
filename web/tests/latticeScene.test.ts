import { describe, expect, test } from "bun:test";
import {
  BatchedMesh,
  Color,
  DirectionalLight,
  EdgesGeometry,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  OrthographicCamera,
  Quaternion,
  Raycaster,
  Vector3,
} from "three";

import type { AtomSpec, BondSpec, SceneSpec } from "../src/api/scene";
import {
  createDefaultComponentOpacity,
  createDefaultComponentVisibility,
  createDefaultStyle,
  setAtomOverrideProperty,
  setBondOverrideProperty,
  visibleSceneForComponents,
} from "../src/model";
import {
  STRUCTURE_MATERIAL_TARGETS,
  resolveStructureMaterialFamilyForStyle,
  resolveStructureMaterialFamilyForTarget,
} from "../src/scene/materialPresetResolver";
import {
  CELL_FRAME_LINE_WIDTH_PIXELS,
  EXPORT_SCENE_MESH_DETAIL_PRESETS,
  PREVIEW_SCENE_MESH_DETAIL,
  SCENE_FOG_COLOR,
  STRUCTURE_RENDER_ORDER,
  cellFrameLinePositions,
  computeSceneLayout,
  createSceneFog,
  polyhedronGeometryFromAtoms,
  previewSafeAreaForViewport,
} from "../src/scene/LatticeScene";
import { computeDepthFadingRange } from "../src/scene/sceneLayout";
import {
  EXPORT_RENDERER_PARAMETERS,
  INTERACTIVE_RENDERER_PARAMETERS,
} from "../src/scene/rendererParameters";
import {
  applyCameraPoseSnapshot,
  createCameraPoseSnapshot,
} from "../src/scene/cameraPose";
import {
  createPolyhedronEdgeLine,
  createPolyhedronSurfaceBatchBuild,
  extractPolyhedronEdgePositions,
  populateBatchedPolyhedraSurfaces,
} from "../src/scene/BatchedPolyhedra";
import { createCellFrameLine } from "../src/scene/CellFrame";
import {
  atomBatchCapacityKey,
  atomBatchContentKey,
  createAtomBatchBuild,
  initializeBatchedAtomMesh,
  updateBatchedAtomMeshInstances,
} from "../src/scene/BatchedAtoms";
import {
  bondBatchCapacityKey,
  bondBatchPopulationKey,
  createBondBatchBuild,
  initializeBatchedBondMesh,
  unitBondCylinderGeometry,
  updateBatchedBondMeshInstances,
} from "../src/scene/BatchedBonds";
import { createAtomRenderItems } from "../src/scene/AtomRenderItems";
import { createBondRenderItems } from "../src/scene/BondRenderItems";
import {
  createBatchPickRegistry,
  itemForBatchId,
  registerBatchPickItem,
} from "../src/scene/batchPicking";
import {
  createDefaultCrystalCameraState,
  stateWithDirectAxis,
} from "../src/scene/crystalCamera";
import {
  computeStructureExportAspectRatio,
  computeStructureProjectedBounds,
  type StructureExportFramePlan,
} from "../src/scene/exportFrame";
import { syncCameraHeadlight } from "../src/scene/CameraHeadlight";
import { structureLineWidthScale } from "../src/scene/exportRenderer";
import {
  exportCameraDepthAlongOutward,
  exportFogColor,
} from "../src/scene/ExportSceneContent";
import { cameraDepthAlongOutward } from "../src/scene/StructureSceneObjects";
import {
  applyOrthographicFrustum,
  computeCameraFitZoom,
  computeOrthographicFrustum,
  computeStandardCameraPose,
} from "../src/scene/viewMath";
import { computeOrientationGizmoAxes } from "../src/scene/orientationGizmoMath";

describe("computeSceneLayout", () => {
  test("anchors the preview on the unit-cell center instead of atom distribution", () => {
    const scene = sceneWithOffCenterAtoms();

    expect(computeSceneLayout(scene).groupPosition).toEqual([-2.5, -1.5, -1]);
  });

  test("uses the Naumann standard view with direct c projected upward", () => {
    const pose = computeStandardCameraPose(
      [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
      3,
    );

    expectVectorClose(pose.outward, standardCubicOutward());
    expectVectorClose(pose.cameraUp, standardCubicUp());
    expect(dot(pose.outward, pose.cameraUp)).toBeCloseTo(0);
    expect(dot([0, 0, 1], pose.cameraUp)).toBeGreaterThan(0);
  });

  test("keeps the same Naumann standard view for rectangular orthogonal cells", () => {
    const pose = computeStandardCameraPose(
      [
        [2, 0, 0],
        [0, 3, 0],
        [0, 0, 4],
      ],
      4,
    );

    expectVectorClose(pose.outward, standardCubicOutward());
    expectVectorClose(pose.cameraUp, standardCubicUp());
  });

  test("uses the same basal viewing angle for hexagonal cells", () => {
    const pose = computeStandardCameraPose(
      [
        [1, 0, 0],
        [-0.5, Math.sqrt(3) / 2, 0],
        [0, 0, 1],
      ],
      3,
    );

    expectVectorClose(pose.outward, standardCubicOutward());
    expectVectorClose(pose.cameraUp, standardCubicUp());
  });

  test("fits the camera from the geometric mean of projected and available size", () => {
    const safeArea = {
      bottom: 116,
      left: 420,
      right: 176,
      top: 40,
    };
    const zoom = computeCameraFitZoom(
      {
        projectedHeight: 17,
        projectedWidth: 17,
      },
      1000,
      800,
      safeArea,
    );

    expect(zoom).toBeCloseTo(Math.sqrt(404 * 644) / (17 * 2));
  });

  test("fits from projected area scale instead of a longest-side cap", () => {
    const safeArea = {
      bottom: 116,
      left: 420,
      right: 176,
      top: 40,
    };
    const zoom = computeCameraFitZoom(
      {
        projectedHeight: 2,
        projectedWidth: 4,
      },
      1000,
      800,
      safeArea,
    );

    expect(zoom).toBeCloseTo(Math.sqrt(404 * 644) / (Math.sqrt(2 * 4) * 2));
  });

  test("offsets the orthographic frustum toward the safe-area center", () => {
    const frustum = computeOrthographicFrustum(1000, 800, 100, {
      bottom: 116,
      left: 420,
      right: 176,
      top: 40,
    });

    expect((frustum.left + frustum.right) / 2).toBeCloseTo(-1.22);
    expect((frustum.bottom + frustum.top) / 2).toBeCloseTo(-0.38);
  });

  test("keeps the unit-cell center visually anchored while orthographic zoom changes", () => {
    const width = 1000;
    const height = 800;
    const safeArea = {
      bottom: 116,
      left: 420,
      right: 176,
      top: 40,
    };
    const expectedScreenX =
      safeArea.left + (width - safeArea.left - safeArea.right) / 2;
    const expectedScreenY =
      safeArea.top + (height - safeArea.top - safeArea.bottom) / 2;

    for (const zoom of [10, 25, 50, 100, 200]) {
      const camera = new OrthographicCamera();
      camera.position.set(10, 10, 10);
      camera.lookAt(0, 0, 0);
      applyOrthographicFrustum(camera, width, height, zoom, safeArea);
      camera.updateMatrixWorld(true);

      const projectedCenter = new Vector3(0, 0, 0).project(camera);
      const screenX = ((projectedCenter.x + 1) / 2) * width;
      const screenY = ((-projectedCenter.y + 1) / 2) * height;

      expect(screenX).toBeCloseTo(expectedScreenX);
      expect(screenY).toBeCloseTo(expectedScreenY);
    }
  });

  test("folds the preview safe area for narrow viewports", () => {
    const desktopSafeArea = {
      bottom: 116,
      left: 420,
      right: 176,
      top: 40,
    };

    expect(previewSafeAreaForViewport(desktopSafeArea, 1280)).toBe(
      desktopSafeArea,
    );
    expect(previewSafeAreaForViewport(desktopSafeArea, 390)).toEqual({
      bottom: 132,
      left: 16,
      right: 88,
      top: 476,
    });
  });

  test("describes the unit-cell frame as twelve screen-space line segments", () => {
    const positions = cellFrameLinePositions([
      [4, 0, 0],
      [1, 3, 0],
      [0, 0, 2],
    ]);

    expect(CELL_FRAME_LINE_WIDTH_PIXELS).toBe(1);
    expect(positions).toHaveLength(72);
    expect(positions.slice(0, 6)).toEqual([0, 0, 0, 4, 0, 0]);
    expect(positions.slice(-6)).toEqual([1, 3, 2, 5, 3, 2]);
  });

  test("draws transparent structure objects before polyhedron shells and overlays", () => {
    expect(STRUCTURE_RENDER_ORDER.atomMesh).toBeLessThan(
      STRUCTURE_RENDER_ORDER.bondMesh,
    );
    expect(STRUCTURE_RENDER_ORDER.bondMesh).toBeLessThan(
      STRUCTURE_RENDER_ORDER.unitCellFrame,
    );
    expect(STRUCTURE_RENDER_ORDER.unitCellFrame).toBeLessThan(
      STRUCTURE_RENDER_ORDER.polyhedronSurface,
    );
    expect(STRUCTURE_RENDER_ORDER.polyhedronSurface).toBeLessThan(
      STRUCTURE_RENDER_ORDER.polyhedronEdge,
    );
    expect(STRUCTURE_RENDER_ORDER.polyhedronEdge).toBeLessThan(
      STRUCTURE_RENDER_ORDER.atomSelectionRim,
    );
  });

  test("builds atom render items for batched atom rendering", () => {
    const defaultStyle = createDefaultStyle();
    const style = {
      ...defaultStyle,
      atomRadius: 150,
      objectStyles: setAtomOverrideProperty(
        defaultStyle.objectStyles,
        "Si-0",
        "opacity",
        35,
      ),
    };
    const [item] = createAtomRenderItems({
      atomOpacity: 70,
      atoms: [atom("Si-0", [1, 2, 3])],
      colorScheme: style.colorScheme,
      style,
    });

    expect(item?.id).toBe("Si-0");
    expect(item?.atom.id).toBe("Si-0");
    expect(item?.position).toEqual([1, 2, 3]);
    expect(item?.opacity).toBe(0.35);
    expect(item?.radius).toBeCloseTo(1.5);
    expect(item?.color.startsWith("#")).toBe(true);

    const [inheritedItem] = createAtomRenderItems({
      atomOpacity: 70,
      atoms: [atom("Si-0", [1, 2, 3])],
      colorScheme: defaultStyle.colorScheme,
      style: defaultStyle,
    });
    expect(inheritedItem?.opacity).toBe(0.7);

    const hiddenStyle = {
      ...defaultStyle,
      objectStyles: setAtomOverrideProperty(
        defaultStyle.objectStyles,
        "Si-0",
        "opacity",
        0,
      ),
    };
    expect(
      createAtomRenderItems({
        atomOpacity: 70,
        atoms: [atom("Si-0", [1, 2, 3])],
        colorScheme: hiddenStyle.colorScheme,
        style: hiddenStyle,
      }),
    ).toEqual([]);
  });

  test("resolves batched pick items including batch id zero", () => {
    const registry = createBatchPickRegistry<{ id: string; label: string }>();
    const item = { id: "Si-0", label: "first atom" };

    registerBatchPickItem(registry, 0, item);

    expect(itemForBatchId(registry, 0)).toBe(item);
    expect(itemForBatchId(registry, undefined)).toBeNull();
    expect(registry.batchIdByItemId.get("Si-0")).toBe(0);
  });

  test("excludes zero-opacity bonds before batching and picking", () => {
    const defaultStyle = createDefaultStyle();
    const hiddenBond = bond("bond-hidden", 0, 1);
    const visibleBond = bond("bond-visible", 1, 2);
    const style = {
      ...defaultStyle,
      objectStyles: setBondOverrideProperty(
        defaultStyle.objectStyles,
        hiddenBond.id,
        "opacity",
        0,
      ),
    };
    const items = createBondRenderItems({
      atoms: [
        atom("Si-0", [0, 0, 0]),
        atom("Si-1", [1, 0, 0]),
        atom("Si-2", [2, 0, 0]),
      ],
      bondColor: style.bondColor,
      bondOpacity: 80,
      bondRadius: 0.1,
      bonds: [hiddenBond, visibleBond],
      colorMode: style.bondColorMode,
      colorScheme: style.colorScheme,
      style,
    });

    expect(items.map((item) => item.id)).toEqual([visibleBond.id]);
    expect(items[0]?.opacity).toBe(0.8);
  });

  test("invalidates the bond population when RGBA or pick identity changes", () => {
    const style = createDefaultStyle();
    const [item] = createBondRenderItems({
      atoms: [atom("Si-0", [0, 0, 0]), atom("Si-1", [1, 0, 0])],
      bondColor: style.bondColor,
      bondOpacity: 80,
      bondRadius: 0.1,
      bonds: [bond("bond-original", 0, 1)],
      colorMode: style.bondColorMode,
      colorScheme: style.colorScheme,
      style,
    });
    expect(item).toBeDefined();
    if (!item) return;

    const keyFor = (items: typeof item[]) =>
      bondBatchPopulationKey({
        colorMode: style.bondColorMode,
        items,
        radialSegments: 12,
      });
    const initialKey = keyFor([item]);

    expect(keyFor([{ ...item, opacity: 0.4 }])).not.toBe(initialKey);
    expect(keyFor([{ ...item, id: "bond-replacement" }])).not.toBe(initialKey);
  });

  test("fits the preview layout from unit-cell bounds only", () => {
    const scene = sceneWithOffCenterAtoms();

    expect(computeSceneLayout(scene).span).toBeCloseTo(5);
    expect(computeSceneLayout(scene, "vdw").span).toBeCloseTo(5);
    expect(computeSceneLayout(scene, "vdw").cameraFitBounds).toEqual(
      computeSceneLayout(scene).cameraFitBounds,
    );
  });

  test("uses atom positions for the depth fading front and back references", () => {
    const scene = sceneWithOffCenterAtoms();
    const layout = computeSceneLayout(scene);
    const outward = new Vector3(...layout.standardPose.outward).normalize();
    const offset = new Vector3(...layout.groupPosition);
    const projections = scene.atoms.map((item) =>
      new Vector3(...item.position).add(offset).dot(outward),
    );
    const expectedFrontOffset = -Math.max(0, ...projections);
    const expectedBackOffset = Math.max(
      0.01 * layout.span,
      -Math.min(0, ...projections),
    );

    expect(layout.depthFadingFrontOffset).toBeCloseTo(expectedFrontOffset);
    expect(layout.depthFadingBackOffset).toBeCloseTo(expectedBackOffset);
  });

  test("tracks the standard-view projected fit size for slender unit cells", () => {
    const layout = computeSceneLayout(sceneWithLongCell());

    expect(layout.cameraFitBounds.projectedWidth).toBeGreaterThan(0);
    expect(layout.cameraFitBounds.projectedWidth).toBeLessThan(layout.span);
    expect(layout.cameraFitBounds.projectedHeight).toBeLessThan(layout.span);
  });

  test("uses the default standard-view projected footprint for 100 percent fit", () => {
    const layout = computeSceneLayout(sceneWithLongC());

    expect(layout.span).toBeCloseTo(10);
    expect(layout.cameraFitBounds.projectedWidth).toBeGreaterThan(0);
    expect(layout.cameraFitBounds.projectedHeight).toBeGreaterThan(0);
  });

  test("keeps the projected fit size fixed after the initial default view", () => {
    const scene = sceneWithLongC();
    const standardLayout = computeSceneLayout(scene);
    const aOutwardLayout = computeSceneLayout(
      scene,
      "uniform",
      stateWithDirectAxis(
        scene.cell.vectors,
        createDefaultCrystalCameraState(),
        "a",
      ),
    );

    expectVectorClose(aOutwardLayout.cameraPose.outward, [1, 0, 0]);
    expect(standardLayout.cameraFitBounds.projectedHeight).toBeGreaterThan(0);
    expect(aOutwardLayout.cameraFitBounds).toEqual(
      standardLayout.cameraFitBounds,
    );
  });

  test("resolves selected material family with per-target overrides", () => {
    const style = {
      ...createDefaultStyle(),
      materialPreset: "glossy",
    };
    const atomFamily = resolveStructureMaterialFamilyForTarget(style, "atom");
    const bondFamily = resolveStructureMaterialFamilyForTarget(style, "bond");
    const polyhedronFamily = resolveStructureMaterialFamilyForTarget(
      style,
      "polyhedron",
    );

    expect(STRUCTURE_MATERIAL_TARGETS).toEqual(["atom", "bond", "polyhedron"]);
    expect(atomFamily.id).toBe("glossy");
    expect(atomFamily.material.type).toBe("MeshStandardMaterial");
    expect(bondFamily).toEqual(atomFamily);
    expect(polyhedronFamily.id).toBe(atomFamily.id);
    expect(polyhedronFamily.lighting).toEqual(atomFamily.lighting);
    expect(polyhedronFamily.material.type).toBe("MeshStandardMaterial");
    expect(polyhedronFamily.material.props).not.toEqual(
      atomFamily.material.props,
    );
    expect(
      resolveStructureMaterialFamilyForStyle({
        ...style,
        materialPreset: "2d",
      }).material.type,
    ).toBe("MeshBasicMaterial");
    expect(
      resolveStructureMaterialFamilyForTarget(
        {
          ...style,
          materialPreset: "2d",
        },
        "polyhedron",
      ),
    ).toEqual(
      resolveStructureMaterialFamilyForTarget(
        {
          ...style,
          materialPreset: "2d",
        },
        "atom",
      ),
    );
  });

  test("keeps preview mesh detail aligned with the medium quality preset", () => {
    expect(PREVIEW_SCENE_MESH_DETAIL).toEqual({
      bondRadialSegments: 16,
      sphereHeightSegments: 24,
      sphereWidthSegments: 32,
    });
    expect(EXPORT_SCENE_MESH_DETAIL_PRESETS.low).toEqual({
      bondRadialSegments: 12,
      sphereHeightSegments: 16,
      sphereWidthSegments: 24,
    });
    expect(EXPORT_SCENE_MESH_DETAIL_PRESETS.medium).toBe(
      PREVIEW_SCENE_MESH_DETAIL,
    );
    expect(EXPORT_SCENE_MESH_DETAIL_PRESETS.high).toEqual({
      bondRadialSegments: 24,
      sphereHeightSegments: 32,
      sphereWidthSegments: 48,
    });
    expect(EXPORT_SCENE_MESH_DETAIL_PRESETS.xhigh.sphereWidthSegments).toBe(72);
    expect(EXPORT_SCENE_MESH_DETAIL_PRESETS.xhigh.bondRadialSegments).toBe(32);
  });

  test("scales exported structure line width from the tight content bounds", () => {
    expect(
      structureLineWidthScale(exportFramePlanWithBounds(2000, 2000), 1),
    ).toBeCloseTo(2);
    expect(
      structureLineWidthScale(exportFramePlanWithBounds(2000, 2000, 4), 4),
    ).toBeCloseTo(8);
    expect(
      structureLineWidthScale(exportFramePlanWithBounds(600, 600, 2), 2),
    ).toBeCloseTo(2);
    expect(
      structureLineWidthScale(exportFramePlanWithBounds(5000, 5000), 1),
    ).toBeCloseTo(5);
    expect(
      structureLineWidthScale(exportFramePlanWithBounds(2000, 2000), 1, 1.5),
    ).toBeCloseTo(3);
    expect(
      structureLineWidthScale(exportFramePlanWithBounds(2000, 2000), 2, 0.5),
    ).toBeCloseTo(1);
  });

  test("builds bicolor bonds with one shared unit cylinder and two pickable half-instances", () => {
    const style = createDefaultStyle();
    const items = createBondRenderItems({
      atoms: [
        { ...atom("Na-0", [0, 0, 0]), element: "Na" },
        { ...atom("Cl-1", [0, 4, 0]), element: "Cl" },
      ],
      bondColor: style.bondColor,
      bondOpacity: 80,
      bondRadius: 0.25,
      bonds: [bond("bond-0", 0, 1)],
      colorMode: "bicolor",
      colorScheme: style.colorScheme,
      style,
    });

    const batch = createBondBatchBuild({
      bondRenderItems: items,
      colorMode: "bicolor",
      radialSegments: 12,
    });
    expect(batch).not.toBeNull();
    if (!batch) {
      throw new Error("Expected bicolor bond batch.");
    }

    expect(batch.itemCount).toBe(1);
    expect(batch.instanceCount).toBe(2);

    const mesh = new BatchedMesh(
      batch.instanceCount,
      batch.maxVertexCount,
      batch.maxIndexCount,
    );
    const batchIds = initializeBatchedBondMesh(mesh, batch);
    expect(batchIds).toEqual([0, 1]);
    // Only 1 shared unit cylinder geometry is allocated regardless of bond count.
    expect(mesh.getGeometryIdAt(0)).toBe(0);
    expect(mesh.getGeometryIdAt(1)).toBe(0);

    const pickRegistry = createBatchPickRegistry<(typeof items)[number]>();
    updateBatchedBondMeshInstances(mesh, batch, batchIds, pickRegistry);

    expect(itemForBatchId(pickRegistry, 0)?.id).toBe("bond-0");
    expect(itemForBatchId(pickRegistry, 1)?.id).toBe("bond-0");
    expect(pickRegistry.itemByBatchId.get(0)).toBe(items[0]);
    expect(pickRegistry.itemByBatchId.get(1)).toBe(items[0]);
    expect(pickRegistry.batchIdByItemId.get("bond-0")).toBe(0);

    const startMatrix = new Matrix4();
    const endMatrix = new Matrix4();
    const startPos = new Vector3();
    const endPos = new Vector3();
    const startQuat = new Quaternion();
    const endQuat = new Quaternion();
    const startScale = new Vector3();
    const endScale = new Vector3();
    mesh.getMatrixAt(0, startMatrix).decompose(startPos, startQuat, startScale);
    mesh.getMatrixAt(1, endMatrix).decompose(endPos, endQuat, endScale);

    expectVectorClose([startPos.x, startPos.y, startPos.z], [0, 1, 0]);
    expectVectorClose([endPos.x, endPos.y, endPos.z], [0, 3, 0]);
    expectVectorClose([startScale.x, startScale.y, startScale.z], [0.25, 2, 0.25]);
    expectVectorClose([endScale.x, endScale.y, endScale.z], [0.25, 2, 0.25]);

    const startColor = new Color();
    const endColor = new Color();
    mesh.getColorAt(0, startColor);
    mesh.getColorAt(1, endColor);
    expect(startColor.getHexString()).toBe(new Color(items[0]!.startColor).getHexString());
    expect(endColor.getHexString()).toBe(new Color(items[0]!.endColor).getHexString());

    mesh.dispose();
  });

  test("omits internal midpoint end-caps on bicolor bond geometry and distinguishes capacity keys by mode", () => {
    const openGeometry = unitBondCylinderGeometry(12, true);
    const closedGeometry = unitBondCylinderGeometry(12, false);

    // Every normal on the open-ended bicolor half-bond is purely radial (ny === 0).
    const openNormals = openGeometry.getAttribute("normal");
    for (let i = 0; i < openNormals.count; i += 1) {
      expect(Math.abs(openNormals.getY(i))).toBeLessThan(1e-6);
    }

    // Raycasting along the cylinder axis through the midpoint y = 0 hits no cap on open-ended bicolor geometry.
    const material = new MeshBasicMaterial();
    const openMesh = new Mesh(openGeometry, material);
    const closedMesh = new Mesh(closedGeometry, material);
    openMesh.updateMatrixWorld(true);
    closedMesh.updateMatrixWorld(true);

    const axialRay = new Raycaster(new Vector3(0, 5, 0), new Vector3(0, -1, 0));
    expect(axialRay.intersectObject(openMesh)).toHaveLength(0);
    expect(axialRay.intersectObject(closedMesh).length).toBeGreaterThan(0);

    openGeometry.dispose();
    closedGeometry.dispose();
    material.dispose();

    // Even when total instanceCount matches (1 bicolor bond = 2 instances vs 2 unicolor bonds = 2 instances),
    // capacityKey and vertex/index budgets must distinguish cylinder topology.
    expect(
      bondBatchCapacityKey({ colorMode: "bicolor", itemCount: 1, radialSegments: 12 }),
    ).not.toBe(
      bondBatchCapacityKey({ colorMode: "unicolor", itemCount: 2, radialSegments: 12 }),
    );

    const style = createDefaultStyle();
    const atoms = [
      atom("Si-0", [0, 0, 0]),
      atom("Si-1", [0, 2, 0]),
      atom("Si-2", [0, 4, 0]),
    ];
    const bicolorItems = createBondRenderItems({
      atoms,
      bondColor: style.bondColor,
      bondOpacity: 50,
      bondRadius: 0.2,
      bonds: [bond("bond-0", 0, 1)],
      colorMode: "bicolor",
      colorScheme: style.colorScheme,
      style,
    });
    const unicolorItems = createBondRenderItems({
      atoms,
      bondColor: style.bondColor,
      bondOpacity: 50,
      bondRadius: 0.2,
      bonds: [bond("bond-0", 0, 1), bond("bond-1", 1, 2)],
      colorMode: "unicolor",
      colorScheme: style.colorScheme,
      style,
    });

    const bicolorBatch = createBondBatchBuild({
      bondRenderItems: bicolorItems,
      colorMode: "bicolor",
      radialSegments: 12,
    })!;
    const unicolorBatch = createBondBatchBuild({
      bondRenderItems: unicolorItems,
      colorMode: "unicolor",
      radialSegments: 12,
    })!;
    expect(bicolorBatch.instanceCount).toBe(2);
    expect(unicolorBatch.instanceCount).toBe(2);
    expect(bicolorBatch.capacityKey).not.toBe(unicolorBatch.capacityKey);
    expect(bicolorBatch.maxVertexCount).toBeLessThan(unicolorBatch.maxVertexCount);
    expect(bicolorBatch.maxIndexCount).toBeLessThan(unicolorBatch.maxIndexCount);
  });

  test("updates atom and bond BatchedMesh instances in place without changing capacity key", () => {
    const style = createDefaultStyle();
    const atoms = [atom("Si-0", [0, 0, 0]), atom("Si-1", [2, 0, 0])];
    const initialAtomItems = createAtomRenderItems({
      atomOpacity: 100,
      atoms,
      colorScheme: style.colorScheme,
      style,
    });
    const updatedAtomItems = createAtomRenderItems({
      atomOpacity: 50,
      atoms,
      colorScheme: style.colorScheme,
      style: { ...style, atomRadius: 80 },
    });

    const initialAtomBatch = createAtomBatchBuild({
      items: initialAtomItems,
      sphereHeightSegments: 16,
      sphereWidthSegments: 24,
    })!;
    const updatedAtomBatch = createAtomBatchBuild({
      items: updatedAtomItems,
      sphereHeightSegments: 16,
      sphereWidthSegments: 24,
    })!;

    expect(updatedAtomBatch.capacityKey).toBe(initialAtomBatch.capacityKey);
    expect(updatedAtomBatch.contentKey).not.toBe(initialAtomBatch.contentKey);
    expect(atomBatchCapacityKey({ itemCount: 2, sphereHeightSegments: 16, sphereWidthSegments: 24 }))
      .toBe(initialAtomBatch.capacityKey);
    expect(atomBatchContentKey({ items: updatedAtomItems, sphereHeightSegments: 16, sphereWidthSegments: 24 }))
      .toBe(updatedAtomBatch.contentKey);

    const atomMesh = new BatchedMesh(
      initialAtomBatch.itemCount,
      initialAtomBatch.maxVertexCount,
      initialAtomBatch.maxIndexCount,
    );
    const atomBatchIds = initializeBatchedAtomMesh(atomMesh, initialAtomBatch);
    const atomPickRegistry = createBatchPickRegistry<(typeof initialAtomItems)[number]>();
    updateBatchedAtomMeshInstances(atomMesh, initialAtomBatch, atomBatchIds, atomPickRegistry);
    updateBatchedAtomMeshInstances(atomMesh, updatedAtomBatch, atomBatchIds, atomPickRegistry);

    const atomPos = new Vector3();
    const atomQuat = new Quaternion();
    const atomScale = new Vector3();
    atomMesh.getMatrixAt(0, new Matrix4()).decompose(atomPos, atomQuat, atomScale);
    expect(atomScale.x).toBeCloseTo(updatedAtomItems[0]!.radius);
    expect(itemForBatchId(atomPickRegistry, 0)?.opacity).toBeCloseTo(0.5);
    atomMesh.dispose();

    const bondSpec = bond("bond-0", 0, 1);
    const initialBondItems = createBondRenderItems({
      atoms,
      bondColor: "#cccccc",
      bondOpacity: 100,
      bondRadius: 0.1,
      bonds: [bondSpec],
      colorMode: "bicolor",
      colorScheme: style.colorScheme,
      style,
    });
    const updatedBondItems = createBondRenderItems({
      atoms,
      bondColor: "#cccccc",
      bondOpacity: 40,
      bondRadius: 0.25,
      bonds: [bondSpec],
      colorMode: "bicolor",
      colorScheme: style.colorScheme,
      style,
    });
    const initialBondBatch = createBondBatchBuild({
      bondRenderItems: initialBondItems,
      colorMode: "bicolor",
      radialSegments: 12,
    })!;
    const updatedBondBatch = createBondBatchBuild({
      bondRenderItems: updatedBondItems,
      colorMode: "bicolor",
      radialSegments: 12,
    })!;

    expect(updatedBondBatch.capacityKey).toBe(initialBondBatch.capacityKey);
    expect(updatedBondBatch.contentKey).not.toBe(initialBondBatch.contentKey);
    expect(bondBatchCapacityKey({ colorMode: "bicolor", itemCount: 1, radialSegments: 12 }))
      .toBe(initialBondBatch.capacityKey);

    const bondMesh = new BatchedMesh(
      initialBondBatch.instanceCount,
      initialBondBatch.maxVertexCount,
      initialBondBatch.maxIndexCount,
    );
    const bondBatchIds = initializeBatchedBondMesh(bondMesh, initialBondBatch);
    const bondPickRegistry = createBatchPickRegistry<(typeof initialBondItems)[number]>();
    updateBatchedBondMeshInstances(bondMesh, initialBondBatch, bondBatchIds, bondPickRegistry);
    updateBatchedBondMeshInstances(bondMesh, updatedBondBatch, bondBatchIds, bondPickRegistry);

    const bondScale = new Vector3();
    bondMesh.getMatrixAt(0, new Matrix4()).decompose(atomPos, atomQuat, bondScale);
    expect(bondScale.x).toBeCloseTo(0.25);
    expect(itemForBatchId(bondPickRegistry, 1)?.opacity).toBeCloseTo(0.4);
    bondMesh.dispose();
  });

  test("keeps bonds with positive per-bond radius overrides when global bond thickness is zero", () => {
    const baseStyle = createDefaultStyle();
    const overriddenBond = bond("bond-override", 0, 1);
    const inheritedBond = bond("bond-inherited", 1, 2);
    const style = {
      ...baseStyle,
      bondThickness: 0,
      objectStyles: setBondOverrideProperty(
        baseStyle.objectStyles,
        overriddenBond.id,
        "radius",
        0.3,
      ),
    };
    const items = createBondRenderItems({
      atoms: [
        atom("Si-0", [0, 0, 0]),
        atom("Si-1", [2, 0, 0]),
        atom("Si-2", [4, 0, 0]),
      ],
      bondColor: style.bondColor,
      bondOpacity: 100,
      bondRadius: 0,
      bonds: [overriddenBond, inheritedBond],
      colorMode: "bicolor",
      colorScheme: style.colorScheme,
      style,
    });

    expect(items.map((item) => item.id)).toEqual([overriddenBond.id]);
    expect(items[0]?.radius).toBeCloseTo(0.3);

    const batch = createBondBatchBuild({
      bondRenderItems: items,
      colorMode: "bicolor",
      radialSegments: 12,
    });
    expect(batch).not.toBeNull();
    expect(batch?.itemCount).toBe(1);
  });

  test("computes depth fading offsets from the active camera outward direction", () => {
    const scene = sceneWithLongC();
    const layoutAlongA = computeSceneLayout(
      scene,
      "uniform",
      stateWithDirectAxis(scene.cell.vectors, createDefaultCrystalCameraState(), "a"),
    );
    const layoutAlongC = computeSceneLayout(
      scene,
      "uniform",
      stateWithDirectAxis(scene.cell.vectors, createDefaultCrystalCameraState(), "c"),
    );

    expect(layoutAlongC.depthFadingBackOffset).toBeGreaterThan(
      layoutAlongA.depthFadingBackOffset,
    );

    const rangeAlongC = computeDepthFadingRange(
      scene,
      layoutAlongC.groupPosition,
      [0, 0, 1],
      layoutAlongC.span,
    );
    expect(layoutAlongC.depthFadingBackOffset).toBeCloseTo(rangeAlongC.backOffset);
    expect(layoutAlongC.depthFadingFrontOffset).toBeCloseTo(rangeAlongC.frontOffset);
  });

  test("splits interactive and export renderer drawing buffer parameters", () => {
    expect(INTERACTIVE_RENDERER_PARAMETERS.antialias).toBe(true);
    expect(INTERACTIVE_RENDERER_PARAMETERS.preserveDrawingBuffer).toBe(false);
    expect(EXPORT_RENDERER_PARAMETERS.antialias).toBe(false);
    expect(EXPORT_RENDERER_PARAMETERS.preserveDrawingBuffer).toBe(true);
  });

  test("captures and applies a narrow orthographic camera pose snapshot", () => {
    const sourceOrientation = new Quaternion();
    const snapshot = createCameraPoseSnapshot(sourceOrientation, [1, 2, 3]);
    const camera = new OrthographicCamera();

    applyCameraPoseSnapshot(camera, snapshot, 10, 3);

    expect(snapshot).toEqual({
      projection: "orthographic",
      quaternion: [0, 0, 0, 1],
      target: [1, 2, 3],
    });
    expect(camera.position.x).toBeCloseTo(1);
    expect(camera.position.y).toBeCloseTo(2);
    expect(camera.position.z).toBeCloseTo(13);
    expect(camera.up.x).toBeCloseTo(0);
    expect(camera.up.y).toBeCloseTo(1);
    expect(camera.up.z).toBeCloseTo(0);
    expect(camera.near).toBeCloseTo(0.01);
    expect(camera.far).toBeGreaterThanOrEqual(1000);
  });

  test("maps depth fading start and amount to a linear scene fog range", () => {
    expect(createSceneFog(40, 10, 6, 1, 0, 25)).toBeNull();

    const earlyFog = createSceneFog(40, 10, 6, 1, 50, 0);
    const lateFog = createSceneFog(40, 10, 6, 1, 50, 100);
    const subtleFog = createSceneFog(40, 10, 6, 1, 25, 25);
    const strongFog = createSceneFog(40, 10, 6, 1, 100, 25);
    const darkFog = createSceneFog(40, 10, 6, 1, 50, 25, "#111111");

    expect(earlyFog).not.toBeNull();
    expect(lateFog).not.toBeNull();
    expect(subtleFog).not.toBeNull();
    expect(strongFog).not.toBeNull();
    expect(earlyFog?.color.getHexString()).toBe(SCENE_FOG_COLOR.slice(1));
    expect(darkFog?.color.getHexString()).toBe("111111");
    expect(earlyFog!.near).toBeCloseTo(37);
    expect(lateFog!.near).toBeGreaterThan(earlyFog!.near);
    expect(lateFog!.near).toBeCloseTo(42);
    expect(lateFog!.far).toBeLessThan(earlyFog!.far);
    expect(strongFog!.near).toBeCloseTo(subtleFog!.near);
    expect(strongFog!.far).toBeLessThan(subtleFog!.far);

    const backDepth = 40 + 6;
    const earlyBackFade =
      (backDepth - earlyFog!.near) / (earlyFog!.far - earlyFog!.near);
    const lateBackFade =
      (backDepth - lateFog!.near) / (lateFog!.far - lateFog!.near);
    expect(earlyBackFade).toBeCloseTo(0.5);
    expect(lateBackFade).toBeCloseTo(0.5);
    expect(strongFog!.far).toBeCloseTo(backDepth);
  });

  test("disables fog for transparent exports instead of using preview fog color", () => {
    expect(exportFogColor(null)).toBeNull();
    expect(exportFogColor("#123456")).toBe("#123456");
  });

  test("aligns fog depth with non-zero cameraPose.target in preview and export", () => {
    const scene = sceneWithOffCenterAtoms();
    const layout = computeSceneLayout(scene);
    const orientation = new Quaternion().setFromAxisAngle(
      new Vector3(0, 1, 0),
      Math.PI / 4,
    );
    const outward = new Vector3(0, 0, 1).applyQuaternion(orientation).normalize();
    const right = new Vector3(1, 0, 0).applyQuaternion(orientation).normalize();

    const originPose = createCameraPoseSnapshot(orientation, [0, 0, 0]);
    const axialShift = 5;
    const lateralShift = 7;
    const shiftedTarget = outward
      .clone()
      .multiplyScalar(axialShift)
      .add(right.clone().multiplyScalar(lateralShift));
    const shiftedPose = createCameraPoseSnapshot(orientation, [
      shiftedTarget.x,
      shiftedTarget.y,
      shiftedTarget.z,
    ]);
    const lateralOnlyTarget = right.clone().multiplyScalar(lateralShift);
    const lateralPose = createCameraPoseSnapshot(orientation, [
      lateralOnlyTarget.x,
      lateralOnlyTarget.y,
      lateralOnlyTarget.z,
    ]);

    const originCamera = new OrthographicCamera();
    const shiftedCamera = new OrthographicCamera();
    const lateralCamera = new OrthographicCamera();
    applyCameraPoseSnapshot(originCamera, originPose, layout.standardPose.distance, layout.span);
    applyCameraPoseSnapshot(shiftedCamera, shiftedPose, layout.standardPose.distance, layout.span);
    applyCameraPoseSnapshot(lateralCamera, lateralPose, layout.standardPose.distance, layout.span);

    const originExportDepth = exportCameraDepthAlongOutward(
      originPose,
      layout.standardPose.distance,
    );
    const shiftedExportDepth = exportCameraDepthAlongOutward(
      shiftedPose,
      layout.standardPose.distance,
    );
    const lateralExportDepth = exportCameraDepthAlongOutward(
      lateralPose,
      layout.standardPose.distance,
    );

    expect(
      cameraDepthAlongOutward(originCamera.position, outward, layout.standardPose.distance),
    ).toBeCloseTo(originExportDepth);
    expect(
      cameraDepthAlongOutward(shiftedCamera.position, outward, layout.standardPose.distance),
    ).toBeCloseTo(shiftedExportDepth);
    expect(
      cameraDepthAlongOutward(lateralCamera.position, outward, layout.standardPose.distance),
    ).toBeCloseTo(lateralExportDepth);

    // Pure lateral target shift must not alter view depth along outward.
    expect(lateralExportDepth).toBeCloseTo(originExportDepth);
    // Axial target shift translates view depth by exactly +axialShift.
    expect(shiftedExportDepth - originExportDepth).toBeCloseTo(axialShift);

    const range = computeDepthFadingRange(scene, layout.groupPosition, outward, layout.span);
    const originFog = createSceneFog(
      originExportDepth,
      layout.span,
      range.backOffset,
      range.frontOffset,
      50,
      25,
    )!;
    const shiftedFog = createSceneFog(
      shiftedExportDepth,
      layout.span,
      range.backOffset,
      range.frontOffset,
      50,
      25,
    )!;

    expect(shiftedFog.near - originFog.near).toBeCloseTo(axialShift);
    expect(shiftedFog.far - originFog.far).toBeCloseTo(axialShift);

    // Every atom's normalized fog fade remains invariant when target shifts.
    const offset = new Vector3(...layout.groupPosition);
    for (const atomSpec of scene.atoms) {
      const worldPoint = new Vector3(...atomSpec.position).add(offset);
      const originViewDepth = originCamera.position.clone().sub(worldPoint).dot(outward);
      const shiftedViewDepth = shiftedCamera.position.clone().sub(worldPoint).dot(outward);
      const originFactor =
        (originViewDepth - originFog.near) / (originFog.far - originFog.near);
      const shiftedFactor =
        (shiftedViewDepth - shiftedFog.near) / (shiftedFog.far - shiftedFog.near);
      expect(shiftedFactor).toBeCloseTo(originFactor);
    }
  });

  test("derives export aspect from the projected currently visible content", () => {
    const scene = sceneWithExportVisibilityAtoms();
    const visibility = createDefaultComponentVisibility(scene);
    const cameraPose = createCameraPoseSnapshot(new Quaternion());
    const componentOpacity = createDefaultComponentOpacity();
    const style = createDefaultStyle();

    const defaultVisibleScene = visibleSceneForComponents(scene, visibility);
    const withOneHopScene = visibleSceneForComponents(scene, {
      ...visibility,
      oneHopBondedAtoms: true,
    });

    expect(defaultVisibleScene).not.toBeNull();
    expect(withOneHopScene).not.toBeNull();
    expect(
      computeStructureExportAspectRatio({
        cameraPose,
        componentOpacity,
        scene: defaultVisibleScene!,
        showAtoms: true,
        showUnitCell: false,
        style,
      }),
    ).toBeCloseTo(2.25);
    expect(
      computeStructureExportAspectRatio({
        cameraPose,
        componentOpacity,
        scene: withOneHopScene!,
        showAtoms: true,
        showUnitCell: false,
        style,
      }),
    ).toBeCloseTo(9 / 14);

    const transparentOneHopStyle = {
      ...style,
      objectStyles: setAtomOverrideProperty(
        style.objectStyles,
        "Cl-1-one-hop",
        "opacity",
        0,
      ),
    };
    expect(
      computeStructureExportAspectRatio({
        cameraPose,
        componentOpacity,
        scene: withOneHopScene!,
        showAtoms: true,
        showUnitCell: false,
        style: transparentOneHopStyle,
      }),
    ).toBeCloseTo(2.25);
  });

  test("includes atoms and bonds with positive per-object overrides in export framing when global sliders are zero", () => {
    const baseStyle = createDefaultStyle();
    const cameraPose = createCameraPoseSnapshot(new Quaternion());
    const scene: SceneSpec = {
      ...sceneWithOffCenterAtoms(),
      atoms: [
        atom("Si-0", [0, 0, 0]),
        atom("Si-1", [6, 0, 0]),
      ],
      bonds: [bond("bond-0", 0, 1)],
    };

    const atomOverrideStyle = {
      ...baseStyle,
      atomRadius: 0,
      objectStyles: setAtomOverrideProperty(
        setAtomOverrideProperty(baseStyle.objectStyles, "Si-1", "opacity", 100),
        "Si-1",
        "radius",
        1.25,
      ),
    };
    const atomOverrideBounds = computeStructureProjectedBounds({
      cameraPose,
      componentOpacity: { atoms: 0, bonds: 0, polyhedra: 0, unitCell: 0 },
      scene,
      showAtoms: true,
      showUnitCell: false,
      style: atomOverrideStyle,
    });
    expect(atomOverrideBounds).not.toBeNull();
    expect(atomOverrideBounds?.width).toBeCloseTo(2.5);
    expect(atomOverrideBounds?.height).toBeCloseTo(2.5);

    const bondOverrideStyle = {
      ...baseStyle,
      bondThickness: 0,
      objectStyles: setBondOverrideProperty(
        setBondOverrideProperty(baseStyle.objectStyles, "bond-0", "opacity", 100),
        "bond-0",
        "radius",
        0.5,
      ),
    };
    const bondOverrideBounds = computeStructureProjectedBounds({
      cameraPose,
      componentOpacity: { atoms: 0, bonds: 0, polyhedra: 0, unitCell: 0 },
      scene,
      showAtoms: false,
      showUnitCell: false,
      style: bondOverrideStyle,
    });
    expect(bondOverrideBounds).not.toBeNull();
    expect(bondOverrideBounds?.width).toBeCloseTo(7);
    expect(bondOverrideBounds?.height).toBeCloseTo(1);
  });

  test("synchronizes CameraHeadlight relative to camera quaternion and explicit target", () => {
    const light = new DirectionalLight();
    const targetObject = new Object3D();
    const camera = new OrthographicCamera();
    camera.position.set(1, 2, 13);
    camera.quaternion.identity();

    syncCameraHeadlight(
      light,
      targetObject,
      camera,
      new Vector3(0.5, 0.25, 0),
      new Vector3(1, 2, 3),
    );

    expectVectorClose(
      [targetObject.position.x, targetObject.position.y, targetObject.position.z],
      [1, 2, 3],
    );
    expectVectorClose(
      [light.position.x, light.position.y, light.position.z],
      [1 + 5, 2 + 2.5, 13],
    );
  });

  test("builds polyhedron geometry from returned hull atoms and faces", () => {
    const scene = sceneWithOffCenterAtoms();
    const polyhedron = {
      centerAtomIndex: 0,
      hullAtomIndices: [0, 1, 2, 3],
      faces: [
        [0, 1, 2],
        [0, 1, 3],
        [0, 2, 3],
        [1, 2, 3],
      ],
      visibilityDependencies: [],
      visibilityDependencyGroups: [],
    } satisfies SceneSpec["polyhedra"][number];

    const geometry = polyhedronGeometryFromAtoms(polyhedron, scene.atoms);

    expect(geometry?.getAttribute("position").count).toBe(4);
    expect(geometry?.index?.count).toBe(12);
    geometry?.dispose();
  });

  test("skips polyhedron geometry when hull atoms or face indices are invalid", () => {
    const scene = sceneWithOffCenterAtoms();

    expect(
      polyhedronGeometryFromAtoms(
        {
          centerAtomIndex: 0,
          hullAtomIndices: [0, 999, 2],
          faces: [[0, 1, 2]],
          visibilityDependencies: [],
          visibilityDependencyGroups: [],
        },
        scene.atoms,
      ),
    ).toBeNull();
    expect(
      polyhedronGeometryFromAtoms(
        {
          centerAtomIndex: 0,
          hullAtomIndices: [0, 1, 2],
          faces: [[0, 1, 3]],
          visibilityDependencies: [],
          visibilityDependencyGroups: [],
        },
        scene.atoms,
      ),
    ).toBeNull();
  });

  test("builds one surface batch for valid polyhedra and skips invalid entries", () => {
    const scene = sceneWithOffCenterAtoms();
    const atoms = [
      ...scene.atoms,
      atom("Si-4", [1.1, 0.1, 0.1]),
      atom("Si-5", [1.3, 0.1, 0.1]),
      atom("Si-6", [1.1, 0.3, 0.1]),
      atom("Si-7", [1.1, 0.1, 0.3]),
    ];
    const validPolyhedron = tetrahedronPolyhedron();
    const secondValidPolyhedron = {
      ...tetrahedronPolyhedron(),
      centerAtomIndex: 4,
      hullAtomIndices: [4, 5, 6, 7],
    };
    const invalidCenterPolyhedron = {
      ...tetrahedronPolyhedron(),
      centerAtomIndex: 999,
    };
    const invalidFacePolyhedron = {
      ...tetrahedronPolyhedron(),
      faces: [[0, 1, 4]],
    } satisfies SceneSpec["polyhedra"][number];

    const batch = createPolyhedronSurfaceBatchBuild({
      atoms,
      colorScheme: createDefaultStyle().colorScheme,
      polyhedra: [
        validPolyhedron,
        invalidCenterPolyhedron,
        secondValidPolyhedron,
        invalidFacePolyhedron,
      ],
      style: createDefaultStyle(),
    });

    expect(batch).not.toBeNull();
    if (!batch) {
      throw new Error("Expected valid polyhedra to produce a surface batch.");
    }

    expect(batch.itemCount).toBe(2);
    expect(batch.maxVertexCount).toBe(8);
    expect(batch.maxIndexCount).toBe(24);
    expect(batch.items.map((item) => item.polyhedronIndex)).toEqual([0, 2]);
    expect(batch.edgePositions).toHaveLength(72);
    expect(batch.key.startsWith("polyhedra:2:")).toBe(true);
    const mesh = new BatchedMesh(
      batch.itemCount,
      batch.maxVertexCount,
      batch.maxIndexCount,
    );
    populateBatchedPolyhedraSurfaces(mesh, batch);
    expect(mesh.instanceCount).toBe(2);
    mesh.dispose();
  });

  test("rejects a late invalid face without claiming earlier faces or adding edges", () => {
    const { atoms } = sceneWithOffCenterAtoms();
    const style = createDefaultStyle();
    const valid = tetrahedronPolyhedron();
    const batch = createPolyhedronSurfaceBatchBuild({
      atoms: [...atoms, atom("Si-4", [NaN, 0, 0])],
      colorScheme: style.colorScheme,
      polyhedra: [
        { ...valid, hullAtomIndices: [0, 1, 2, 4] },
        valid,
      ],
      style,
    });

    expect(batch?.items.map((item) => item.polyhedronIndex)).toEqual([1]);
    expect(batch?.items[0]?.indices).toEqual(valid.faces.flat());
    expect(batch?.edgePositions).toHaveLength(36);
  });

  test("deduplicates coincident polyhedron surface faces and edges across the batch", () => {
    const scene = sceneWithOffCenterAtoms();
    const batch = createPolyhedronSurfaceBatchBuild({
      atoms: scene.atoms,
      colorScheme: createDefaultStyle().colorScheme,
      polyhedra: [
        tetrahedronPolyhedron(),
        {
          ...tetrahedronPolyhedron(),
          centerAtomIndex: 1,
        },
      ],
      style: createDefaultStyle(),
    });

    expect(batch).not.toBeNull();
    if (!batch) {
      throw new Error("Expected valid polyhedra to produce a surface batch.");
    }

    expect(batch.itemCount).toBe(1);
    expect(batch.maxVertexCount).toBe(4);
    expect(batch.maxIndexCount).toBe(12);
    expect(batch.items.map((item) => item.polyhedronIndex)).toEqual([0]);
    expect(batch.edgePositions).toHaveLength(36);
  });

  test("deduplicates shared edges between adjacent polyhedra regardless of endpoint order", () => {
    const scene = sceneWithOffCenterAtoms();
    // Second tetrahedron shares face (Si-1, Si-2, Si-3) with reversed winding and adds apex Si-4.
    const atoms = [
      ...scene.atoms,
      atom("Si-4", [0.3, 0.3, 0.3]),
    ];
    const adjacentPolyhedron: SceneSpec["polyhedra"][number] = {
      centerAtomIndex: 4,
      faces: [
        [0, 2, 1],
        [0, 1, 3],
        [1, 2, 3],
        [2, 0, 3],
      ],
      hullAtomIndices: [1, 2, 3, 4],
      visibilityDependencies: [],
      visibilityDependencyGroups: [],
    };
    const batch = createPolyhedronSurfaceBatchBuild({
      atoms,
      colorScheme: createDefaultStyle().colorScheme,
      polyhedra: [tetrahedronPolyhedron(), adjacentPolyhedron],
      style: createDefaultStyle(),
    });

    expect(batch).not.toBeNull();
    if (!batch) {
      throw new Error("Expected adjacent polyhedra to produce a surface batch.");
    }

    expect(batch.itemCount).toBe(2);
    // Two tetrahedra have 6 + 6 edges, sharing 3 edges of the common face -> 9 unique edges (54 floats).
    expect(batch.edgePositions).toHaveLength(54);
  });

  test("keeps nearly coincident but distinct polyhedron surface faces", () => {
    const scene = sceneWithOffCenterAtoms();
    const atoms = [
      ...scene.atoms,
      atom("Si-4", [0.10000001, 0.1, 0.1]),
      atom("Si-5", [0.3, 0.1, 0.1]),
      atom("Si-6", [0.1, 0.3, 0.1]),
      atom("Si-7", [0.1, 0.1, 0.3]),
    ];
    const batch = createPolyhedronSurfaceBatchBuild({
      atoms,
      colorScheme: createDefaultStyle().colorScheme,
      polyhedra: [
        tetrahedronPolyhedron(),
        {
          ...tetrahedronPolyhedron(),
          centerAtomIndex: 4,
          hullAtomIndices: [4, 5, 6, 7],
        },
      ],
      style: createDefaultStyle(),
    });

    expect(batch).not.toBeNull();
    if (!batch) {
      throw new Error("Expected valid polyhedra to produce a surface batch.");
    }

    expect(batch.itemCount).toBe(2);
    expect(batch.items.map((item) => item.polyhedronIndex)).toEqual([0, 1]);
    // Sub-1e-4 vertex offset quantizes to the same edge hashes, so shared edges are emitted once.
    expect(batch.edgePositions).toHaveLength(36);
  });

  test("disables alphaToCoverage on blended polyhedron edge and cell frame LineMaterial", () => {
    const polyEdge = createPolyhedronEdgeLine({
      fog: false,
      lineWidthScale: 1,
      opacity: 0.5,
      positions: [0, 0, 0, 1, 0, 0],
    });
    expect(polyEdge).not.toBeNull();
    expect(polyEdge!.material.alphaToCoverage).toBe(false);
    polyEdge!.geometry.dispose();
    polyEdge!.material.dispose();

    for (const lineStyle of ["solid", "dashed"] as const) {
      const cellFrame = createCellFrameLine({
        fog: false,
        lineStyle,
        lineWidthScale: 1,
        opacity: 0.8,
        vectors: [
          [1, 0, 0],
          [0, 1, 0],
          [0, 0, 1],
        ],
      });
      expect(cellFrame.material.alphaToCoverage).toBe(false);
      cellFrame.geometry.dispose();
      cellFrame.material.dispose();
    }
  });

  test("suppresses internal diagonal edges on split-index coplanar polyhedron faces like EdgesGeometry", () => {
    // Two coplanar triangles forming a unit square, using distinct vertex indices
    // for the shared diagonal endpoints (0, 2) vs (3, 4).
    const positions = [
      0, 0, 0, // 0
      1, 0, 0, // 1
      1, 1, 0, // 2
      0, 0, 0, // 3 (duplicate of 0)
      1, 1, 0, // 4 (duplicate of 2)
      0, 1, 0, // 5
    ];
    const indices = [
      0, 1, 2,
      3, 4, 5,
    ];

    const edgePositions = extractPolyhedronEdgePositions(positions, indices);
    // 4 outer edges * 2 endpoints * 3 coordinates = 24 floats (not 6 edges / 36 floats).
    expect(edgePositions).toHaveLength(24);

    // Match Three.js EdgesGeometry edge count on the same split-vertex geometry.
    const geometry = polyhedronGeometryFromAtoms(
      {
        centerAtomIndex: 0,
        faces: [
          [0, 1, 2],
          [3, 4, 5],
        ],
        hullAtomIndices: [0, 1, 2, 3, 4, 5],
        visibilityDependencies: [],
        visibilityDependencyGroups: [],
      },
      [
        atom("A-0", [0, 0, 0]),
        atom("A-1", [1, 0, 0]),
        atom("A-2", [1, 1, 0]),
        atom("A-3", [0, 0, 0]),
        atom("A-4", [1, 1, 0]),
        atom("A-5", [0, 1, 0]),
      ],
    )!;
    const referenceEdges = new EdgesGeometry(geometry);
    expect(edgePositions.length / 3).toBe(referenceEdges.getAttribute("position").count);
    referenceEdges.dispose();
    geometry.dispose();
  });

  test("normalizes orientation gizmo axes without orthogonalizing the cell", () => {
    const axes = computeOrientationGizmoAxes([
      [4, 0, 0],
      [1, 3, 0],
      [0, 0, 2],
    ]);

    expect(axes.map((axis) => axis.label)).toEqual(["a", "b", "c"]);
    expectVectorClose(axes[0]!.direction, [1, 0, 0]);
    expectVectorClose(axes[1]!.direction, [
      1 / Math.sqrt(10),
      3 / Math.sqrt(10),
      0,
    ]);
    expectVectorClose(axes[2]!.direction, [0, 0, 1]);
  });
});

function expectVectorClose(
  actual: [number, number, number],
  expected: [number, number, number],
) {
  expect(actual[0]).toBeCloseTo(expected[0]);
  expect(actual[1]).toBeCloseTo(expected[1]);
  expect(actual[2]).toBeCloseTo(expected[2]);
}

function standardCubicOutward(): [number, number, number] {
  const length = Math.sqrt(41);
  return [6 / length, 2 / length, 1 / length];
}

function standardCubicUp(): [number, number, number] {
  const length = Math.sqrt(1640);
  return [-6 / length, -2 / length, 40 / length];
}

function dot(left: [number, number, number], right: [number, number, number]) {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}

function tetrahedronPolyhedron(): SceneSpec["polyhedra"][number] {
  return {
    centerAtomIndex: 0,
    hullAtomIndices: [0, 1, 2, 3],
    faces: [
      [0, 1, 2],
      [0, 1, 3],
      [0, 2, 3],
      [1, 2, 3],
    ],
    visibilityDependencies: [],
    visibilityDependencyGroups: [],
  };
}

function sceneWithOffCenterAtoms(): SceneSpec {
  return {
    atoms: [
      atom("Si-0", [0.1, 0.1, 0.1]),
      atom("Si-1", [0.3, 0.1, 0.1]),
      atom("Si-2", [0.1, 0.3, 0.1]),
      atom("Si-3", [0.1, 0.1, 0.3]),
    ],
    bondAlgorithm: "crystal-nn",
    bonds: [],
    bondFamilies: [],
    connectivity: "ready",
    polyhedra: [],
    cell: {
      vectors: [
        [4, 0, 0],
        [1, 3, 0],
        [0, 0, 2],
      ],
    },
    summary: {
      atomCount: 4,
      cell: {
        a: "4.00",
        alpha: "90.00",
        b: "3.16",
        beta: "90.00",
        c: "2.00",
        gamma: "71.57",
      },
      formula: "Si",
      symmetry: {
        available: false,
        crystalSystem: null,
        latticeSystem: null,
        pointGroup: null,
        pointGroupSchoenflies: null,
        spaceGroup: null,
        spaceGroupNumber: null,
      },
    },
  };
}

function sceneWithExportVisibilityAtoms(): SceneSpec {
  return {
    atoms: [
      atom("Na-0", [0, 0, 0]),
      {
        ...atom("Na-0-boundary", [1, 0, 0]),
        imageOffset: [1, 0, 0],
        imageReasons: ["boundary"],
        isPeriodicImage: true,
        visibilityDependencies: ["boundaryAtoms"],
        visibilityDependencyGroups: [["boundaryAtoms"]],
      },
      {
        ...atom("Cl-1-one-hop", [0, -2, 0]),
        imageOffset: [0, -1, 0],
        imageReasons: ["bonded"],
        isPeriodicImage: true,
        visibilityDependencies: ["oneHopBondedAtoms"],
        visibilityDependencyGroups: [["oneHopBondedAtoms"]],
      },
    ],
    bondAlgorithm: "crystal-nn",
    bonds: [],
    bondFamilies: [],
    connectivity: "ready",
    cell: {
      vectors: [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
    },
    polyhedra: [],
    summary: {
      atomCount: 1,
      cell: {
        a: "1.00",
        alpha: "90.00",
        b: "1.00",
        beta: "90.00",
        c: "1.00",
        gamma: "90.00",
      },
      formula: "NaCl",
      symmetry: {
        available: false,
        crystalSystem: null,
        latticeSystem: null,
        pointGroup: null,
        pointGroupSchoenflies: null,
        spaceGroup: null,
        spaceGroupNumber: null,
      },
    },
  };
}

function sceneWithLongCell(): SceneSpec {
  return {
    ...sceneWithOffCenterAtoms(),
    atoms: [atom("Si-0", [0, 0, 0]), atom("Si-1", [10, 0, 0])],
    cell: {
      vectors: [
        [10, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
    },
    summary: {
      ...sceneWithOffCenterAtoms().summary,
      atomCount: 2,
    },
  };
}

function sceneWithLongC(): SceneSpec {
  return {
    ...sceneWithOffCenterAtoms(),
    atoms: [atom("Si-0", [0, 0, 0]), atom("Si-1", [0, 0, 10])],
    cell: {
      vectors: [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 10],
      ],
    },
    summary: {
      ...sceneWithOffCenterAtoms().summary,
      atomCount: 2,
    },
  };
}

function exportFramePlanWithBounds(
  contentWidth: number,
  contentHeight: number,
  supersampling = 1,
): StructureExportFramePlan {
  return {
    aspectRatio: contentWidth / contentHeight,
    bounds: {
      centerX: contentWidth / 2,
      centerY: contentHeight / 2,
      height: contentHeight,
      maxX: contentWidth,
      maxY: contentHeight,
      minX: 0,
      minY: 0,
      width: contentWidth,
    },
    centerX: contentWidth / 2,
    centerY: contentHeight / 2,
    height: contentHeight * supersampling,
    width: contentWidth * supersampling,
    zoom: supersampling,
  };
}

function atom(id: string, position: [number, number, number]): AtomSpec {
  const siteIndex = Number(id.match(/-(\d+)/)?.[1] ?? 0);
  return {
    element: "Si",
    fractionalPosition: [0, 0, 0],
    id,
    imageOffset: [0, 0, 0],
    isPeriodicImage: false,
    imageReasons: [],
    visibilityDependencies: [],
    visibilityDependencyGroups: [],
    position,
    siteId: id,
    siteIndex,
  };
}

function bond(
  id: string,
  startAtomIndex: number,
  endAtomIndex: number,
): BondSpec {
  return {
    endAtomIndex,
    endImageOffset: [0, 0, 0],
    endSiteId: `Si-${endAtomIndex}`,
    familyKey: "Si-Si",
    id,
    length: 1,
    relationId: id,
    relativeImageOffset: [0, 0, 0],
    startAtomIndex,
    startImageOffset: [0, 0, 0],
    startSiteId: `Si-${startAtomIndex}`,
    visibilityDependencies: [],
    visibilityDependencyGroups: [],
  };
}
