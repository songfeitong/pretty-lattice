import { type ThreeEvent, useFrame, useThree } from "@react-three/fiber";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import {
  BatchedMesh,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Matrix4,
  MeshBasicMaterial,
  Vector3,
} from "three";

import type { BondColorMode } from "../model";
import type { SelectionActivation } from "../selection/selectionActivationPreference";
import { STRUCTURE_RENDER_ORDER } from "./renderOrder";
import type { SceneMeshDetail } from "./StructureSceneObjects";
import { StructureMaterial } from "./StructureMaterial";
import type { ResolvedStructureMaterialFamily } from "./materialPresetResolver";
import type { BondRenderItem } from "./BondRenderItems";
import {
  createBatchPickRegistry,
  itemForBatchId,
  registerBatchPickItem,
  type BatchPickRegistry,
} from "./batchPicking";
import {
  ATOM_HIGHLIGHT_PULSE_COLOR_MIX,
  ATOM_HIGHLIGHT_PULSE_MS,
  SELECTION_HANDOFF_MS,
  SELECTION_HANDOFF_WHITE_MIX,
  SELECTION_HIGHLIGHT_COLOR,
  atomPulseFade,
  easeOutCubic,
} from "./atomHighlight";
import { selectionPointerAction } from "./selectionActivation";
import {
  batchedInstanceRgbaProgramCacheKey,
  enableBatchedInstanceRgba,
  setBatchedInstanceRgba,
} from "./batchedInstanceRgba";

export interface BondBatchBuild {
  capacityKey: string;
  contentKey: string;
  instanceCount: number;
  itemCount: number;
  items: BondRenderItem[];
  maxIndexCount: number;
  maxVertexCount: number;
  mode: BondColorMode;
  radialSegments: number;
}

interface InitializedBondBatchMesh {
  batchIds: number[];
  capacityKey: string;
  mesh: BatchedMesh;
}

const BOND_UNIT_AXIS = new Vector3(0, 1, 0);

export function BatchedBonds({
  bondRenderItems,
  colorMode,
  inspectedBondId,
  interactionLocked,
  selectionActivation,
  materialFamily,
  meshDetail,
  onInspect,
  onLockedInteractionAttempt,
  onPulse,
  pulseBondId,
  pulseToken,
  selectionHighlightColor = SELECTION_HIGHLIGHT_COLOR,
}: {
  bondRenderItems: BondRenderItem[];
  colorMode: BondColorMode;
  inspectedBondId: string | null;
  interactionLocked: boolean;
  selectionActivation: SelectionActivation;
  materialFamily: ResolvedStructureMaterialFamily;
  meshDetail: SceneMeshDetail;
  onInspect?: (bondId: string | null) => void;
  onLockedInteractionAttempt?: () => void;
  onPulse?: (bondId: string) => void;
  pulseBondId: string | null;
  pulseToken: number;
  selectionHighlightColor?: string;
  thicknessScale?: number;
}) {
  const meshRef = useRef<BatchedMesh | null>(null);
  const pickRegistryRef = useRef<BatchPickRegistry<BondRenderItem>>(
    createBatchPickRegistry<BondRenderItem>(),
  );
  const initializedMeshRef = useRef<InitializedBondBatchMesh | null>(null);
  const appliedContentKeyRef = useRef<string | null>(null);
  const invalidate = useThree((state) => state.invalidate);
  const batch = useMemo(
    () =>
      createBondBatchBuild({
        bondRenderItems,
        colorMode,
        radialSegments: meshDetail.bondRadialSegments,
      }),
    [bondRenderItems, colorMode, meshDetail.bondRadialSegments],
  );
  const itemById = useMemo(
    () => new Map(bondRenderItems.map((item) => [item.id, item])),
    [bondRenderItems],
  );
  const inspectedItem = inspectedBondId
    ? (itemById.get(inspectedBondId) ?? null)
    : null;
  const pulseItem =
    inspectedItem || !pulseBondId || pulseToken === 0
      ? null
      : (itemById.get(pulseBondId) ?? null);
  const activeHighlightItem = inspectedItem ?? pulseItem;

  useLayoutEffect(() => {
    const mesh = meshRef.current;
    if (!mesh || !batch) {
      pickRegistryRef.current = createBatchPickRegistry<BondRenderItem>();
      initializedMeshRef.current = null;
      appliedContentKeyRef.current = null;
      return;
    }

    let initialized = initializedMeshRef.current;
    if (
      !initialized ||
      initialized.mesh !== mesh ||
      initialized.capacityKey !== batch.capacityKey
    ) {
      initialized = {
        batchIds: initializeBatchedBondMesh(mesh, batch),
        capacityKey: batch.capacityKey,
        mesh,
      };
      initializedMeshRef.current = initialized;
      appliedContentKeyRef.current = null;
    }

    if (appliedContentKeyRef.current === batch.contentKey) {
      return;
    }

    const pickRegistry = createBatchPickRegistry<BondRenderItem>();
    updateBatchedBondMeshInstances(mesh, batch, initialized.batchIds, pickRegistry);
    pickRegistryRef.current = pickRegistry;
    appliedContentKeyRef.current = batch.contentKey;
    invalidate();
  }, [batch, invalidate]);

  const itemForEvent = useCallback(
    (event: ThreeEvent<MouseEvent>) =>
      itemForBatchId(pickRegistryRef.current, event.batchId),
    [],
  );
  const handleClick = useCallback(
    (event: ThreeEvent<MouseEvent>) => {
      const item = itemForEvent(event);
      if (!item) {
        return;
      }
      event.stopPropagation();
      const action = selectionPointerAction({
        activation: selectionActivation,
        event: "click",
        interactionLocked,
        selected: item.id === inspectedBondId,
      });
      if (action === "locked-feedback") {
        onLockedInteractionAttempt?.();
      } else if (action === "select") {
        onInspect?.(item.id);
      } else if (action === "pulse") {
        onPulse?.(item.id);
      }
    },
    [
      inspectedBondId,
      interactionLocked,
      itemForEvent,
      onInspect,
      onLockedInteractionAttempt,
      onPulse,
      selectionActivation,
    ],
  );
  const handleDoubleClick = useCallback(
    (event: ThreeEvent<MouseEvent>) => {
      const item = itemForEvent(event);
      if (!item) {
        return;
      }
      event.stopPropagation();
      const action = selectionPointerAction({
        activation: selectionActivation,
        event: "double-click",
        interactionLocked,
        selected: item.id === inspectedBondId,
      });
      if (action === "locked-feedback") {
        onLockedInteractionAttempt?.();
      } else if (action === "select") {
        onInspect?.(item.id);
      }
    },
    [
      interactionLocked,
      inspectedBondId,
      itemForEvent,
      onInspect,
      onLockedInteractionAttempt,
      selectionActivation,
    ],
  );

  if (!batch) {
    return null;
  }

  const isTransparent = batch.items.some((item) => item.opacity < 1);

  return (
    <>
      <batchedMesh
        key={batch.capacityKey}
        ref={meshRef}
        args={[batch.instanceCount, batch.maxVertexCount, batch.maxIndexCount]}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        renderOrder={STRUCTURE_RENDER_ORDER.bondMesh}
      >
        <StructureMaterial
          color="#ffffff"
          depthWrite={!isTransparent}
          materialFamily={materialFamily}
          onBeforeCompile={enableBatchedInstanceRgba}
          opacity={1}
          transparent={isTransparent}
          customProgramCacheKey={batchedInstanceRgbaProgramCacheKey}
        />
      </batchedMesh>
      {activeHighlightItem ? (
        <BondHighlightAnimator
          key={[
            activeHighlightItem.id,
            inspectedItem ? "selected" : "pulse",
            inspectedItem ? "" : pulseToken,
          ].join(":")}
          inspected={inspectedItem !== null}
          item={activeHighlightItem}
          radius={activeHighlightItem.radius}
          selectionHighlightColor={selectionHighlightColor}
        />
      ) : null}
    </>
  );
}

export function createBondBatchBuild({
  bondRenderItems,
  colorMode,
  radialSegments,
}: {
  bondRenderItems: BondRenderItem[];
  colorMode: BondColorMode;
  radialSegments: number;
}): BondBatchBuild | null {
  const segments = Math.max(3, Math.floor(radialSegments));
  const items = bondRenderItems.filter(
    (item) => Number.isFinite(item.radius) && item.radius > 0,
  );

  if (items.length === 0) {
    return null;
  }

  const openEnded = colorMode === "bicolor";
  const instanceCount = colorMode === "bicolor" ? items.length * 2 : items.length;
  const { indexCount, vertexCount } = unitCylinderGeometryBudget(
    segments,
    openEnded,
  );

  return {
    capacityKey: bondBatchCapacityKey({
      colorMode,
      itemCount: items.length,
      radialSegments: segments,
    }),
    contentKey: bondBatchPopulationKey({
      colorMode,
      items,
      radialSegments: segments,
    }),
    instanceCount,
    itemCount: items.length,
    items,
    maxIndexCount: indexCount,
    maxVertexCount: vertexCount,
    mode: colorMode,
    radialSegments: segments,
  };
}

export function initializeBatchedBondMesh(
  mesh: BatchedMesh,
  batch: BondBatchBuild,
): number[] {
  const openEnded = batch.mode === "bicolor";
  const geometry = prepareBatchGeometry(
    unitBondCylinderGeometry(batch.radialSegments, openEnded),
  );
  const geometryId = mesh.addGeometry(geometry);
  geometry.dispose();

  mesh.perObjectFrustumCulled = true;
  mesh.sortObjects = true;

  const batchIds: number[] = [];
  for (let index = 0; index < batch.instanceCount; index += 1) {
    batchIds.push(mesh.addInstance(geometryId));
  }
  return batchIds;
}

export function updateBatchedBondMeshInstances(
  mesh: BatchedMesh,
  batch: BondBatchBuild,
  batchIds: readonly number[],
  pickRegistry: BatchPickRegistry<BondRenderItem>,
) {
  const matrix = new Matrix4();
  const halfPosition = new Vector3();
  const halfOffset = new Vector3();
  const scale = new Vector3();
  const startColor = new Color();
  const endColor = new Color();

  if (batch.mode === "bicolor") {
    let instanceIndex = 0;
    for (const item of batch.items) {
      const startBatchId = batchIds[instanceIndex++]!;
      const endBatchId = batchIds[instanceIndex++]!;
      const halfLength = item.length / 2;
      halfOffset
        .copy(BOND_UNIT_AXIS)
        .applyQuaternion(item.quaternion)
        .multiplyScalar(item.length / 4);
      scale.set(item.radius, halfLength, item.radius);

      halfPosition.copy(item.center).sub(halfOffset);
      matrix.compose(halfPosition, item.quaternion, scale);
      mesh.setMatrixAt(startBatchId, matrix);
      startColor.set(item.startColor);
      setBatchedInstanceRgba(mesh, startBatchId, startColor, item.opacity);
      registerBatchPickItem(pickRegistry, startBatchId, item);

      halfPosition.copy(item.center).add(halfOffset);
      matrix.compose(halfPosition, item.quaternion, scale);
      mesh.setMatrixAt(endBatchId, matrix);
      endColor.set(item.endColor);
      setBatchedInstanceRgba(mesh, endBatchId, endColor, item.opacity);
      registerBatchPickItem(pickRegistry, endBatchId, item);
    }
  } else {
    batch.items.forEach((item, index) => {
      const batchId = batchIds[index]!;
      scale.set(item.radius, item.length, item.radius);
      matrix.compose(item.center, item.quaternion, scale);
      mesh.setMatrixAt(batchId, matrix);
      startColor.set(item.startColor);
      setBatchedInstanceRgba(mesh, batchId, startColor, item.opacity);
      registerBatchPickItem(pickRegistry, batchId, item);
    });
  }

  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();
}

function BondHighlightAnimator({
  inspected,
  item,
  radius,
  selectionHighlightColor,
}: {
  inspected: boolean;
  item: BondRenderItem;
  radius: number;
  selectionHighlightColor: string;
}) {
  const invalidate = useThree((state) => state.invalidate);
  const tintMaterialRef = useRef<MeshBasicMaterial | null>(null);
  const startTimeRef = useRef(performance.now());
  const activeRef = useRef(true);

  useEffect(() => {
    startTimeRef.current = performance.now();
    activeRef.current = true;
    invalidate();
  }, [inspected, invalidate, item.id]);

  useFrame(() => {
    if (!activeRef.current) {
      return;
    }
    const tintMaterial = tintMaterialRef.current;
    if (!tintMaterial) {
      return;
    }
    const duration = inspected ? SELECTION_HANDOFF_MS : ATOM_HIGHLIGHT_PULSE_MS;
    const progress = Math.min(
      1,
      (performance.now() - startTimeRef.current) / duration,
    );
    const fade = inspected ? easeOutCubic(progress) : atomPulseFade(progress);
    if (inspected) {
      tintMaterial.color
        .set("#ffffff")
        .lerp(new Color(selectionHighlightColor), fade);
      tintMaterial.opacity =
        SELECTION_HANDOFF_WHITE_MIX +
        (0.85 - SELECTION_HANDOFF_WHITE_MIX) * fade;
    } else {
      tintMaterial.opacity = ATOM_HIGHLIGHT_PULSE_COLOR_MIX * fade;
    }
    if (progress >= 1) {
      activeRef.current = false;
      if (!inspected) {
        tintMaterial.opacity = 0;
      }
      return;
    }
    invalidate();
  });

  return (
    <group
      position={item.center}
      quaternion={item.quaternion}
      scale={[1, item.length, 1]}
      renderOrder={STRUCTURE_RENDER_ORDER.bondSelectionHighlight}
    >
      <mesh raycast={ignoreBondHighlightRaycast}>
        <cylinderGeometry args={[radius * 1.01, radius * 1.01, 1, 24]} />
        <meshBasicMaterial
          ref={tintMaterialRef}
          color={inspected ? selectionHighlightColor : "#ffffff"}
          depthWrite={false}
          opacity={0}
          transparent
        />
      </mesh>
    </group>
  );
}

function ignoreBondHighlightRaycast() {}

function prepareBatchGeometry<TGeometry extends BufferGeometry>(
  geometry: TGeometry,
): TGeometry {
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

export function unitBondCylinderGeometry(
  radialSegments: number,
  openEnded: boolean,
): CylinderGeometry {
  // Bicolor half-bonds omit end-caps so translucent bonds do not double-blend
  // coincident internal cap disks at the bond midpoint.
  return new CylinderGeometry(1, 1, 1, radialSegments, 1, openEnded);
}

const unitCylinderBudgetCache = new Map<
  string,
  { indexCount: number; vertexCount: number }
>();

function unitCylinderGeometryBudget(
  radialSegments: number,
  openEnded: boolean,
) {
  const cacheKey = `${radialSegments}:${openEnded ? "open" : "closed"}`;
  const cached = unitCylinderBudgetCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const geometry = unitBondCylinderGeometry(radialSegments, openEnded);
  const vertexCount = geometry.getAttribute("position").count;
  const indexCount = geometry.getIndex()?.count ?? vertexCount;
  geometry.dispose();
  const budget = { indexCount, vertexCount };
  unitCylinderBudgetCache.set(cacheKey, budget);
  return budget;
}

export function bondBatchCapacityKey({
  colorMode,
  itemCount,
  radialSegments,
}: {
  colorMode: BondColorMode;
  itemCount: number;
  radialSegments: number;
}): string {
  const instanceCount = colorMode === "bicolor" ? itemCount * 2 : itemCount;
  return `bonds:${colorMode}:${instanceCount}:${radialSegments}`;
}

export function bondBatchPopulationKey({
  colorMode,
  items,
  radialSegments,
}: {
  colorMode: BondColorMode;
  items: BondRenderItem[];
  radialSegments: number;
  radius?: number;
}): string {
  let hash = hashString(`${colorMode}:${radialSegments}`);
  for (const item of items) {
    hash = hashString(
      [
        hash,
        item.id,
        item.startAtomIndex,
        item.endAtomIndex,
        item.length,
        item.radius,
        item.opacity,
        item.center.toArray().join(","),
        item.quaternion.toArray().join(","),
        item.startColor,
        item.endColor,
      ].join(":"),
    );
  }
  return `bonds:${items.length}:${hash.toString(36)}`;
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}
