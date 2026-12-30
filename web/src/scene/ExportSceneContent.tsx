import { useLayoutEffect, useMemo } from "react";
import { OrthographicCamera } from "three";
import { useThree } from "@react-three/fiber";

import type { AtomSpec, SceneSpec } from "../api/scene";
import type {
  ComponentOpacityState,
  StyleState,
  UnitCellLineStyle,
} from "../model";
import {
  applyCameraPoseSnapshot,
  cameraOutwardFromSnapshot,
  type CameraPoseSnapshot,
} from "./cameraPose";
import type { ResolvedStructureMaterialFamilies } from "./materialPresetResolver";
import type { SceneLayout } from "./sceneLayout";
import type { SceneMeshDetail } from "./StructureSceneObjects";
import { MemoizedStructureSceneObjects, SceneFog } from "./StructureSceneObjects";
import { applyOrthographicExportFrame, type StructureExportFramePlan } from "./exportFrame";

export function ExportSceneContent({
  backgroundColor,
  cameraPose,
  colorSourceAtoms,
  componentOpacity,
  exportFramePlan,
  layout,
  materialFamilies,
  meshDetail,
  polyhedronEdgeLineWidthScale = 1,
  scene,
  showAtoms,
  showUnitCell,
  style,
  unitCellLineColor,
  unitCellLineStyle = "solid",
  unitCellLineWidthScale = 1,
}: {
  backgroundColor: string | null;
  cameraPose: CameraPoseSnapshot;
  colorSourceAtoms?: readonly AtomSpec[];
  componentOpacity: ComponentOpacityState;
  exportFramePlan: StructureExportFramePlan;
  layout: SceneLayout;
  materialFamilies: ResolvedStructureMaterialFamilies;
  meshDetail: SceneMeshDetail;
  polyhedronEdgeLineWidthScale?: number;
  scene: SceneSpec;
  showAtoms: boolean;
  showUnitCell: boolean;
  style: StyleState;
  unitCellLineColor?: string;
  unitCellLineStyle?: UnitCellLineStyle;
  unitCellLineWidthScale?: number;
}) {
  const { camera } = useThree();
  const baseCameraDistance = Math.max(4, layout.standardPose.distance);
  const cameraOutward = useMemo(
    () => cameraOutwardFromSnapshot(cameraPose),
    [cameraPose],
  );
  const cameraDistance = useMemo(
    () => exportCameraDepthAlongOutward(cameraPose, baseCameraDistance),
    [baseCameraDistance, cameraPose],
  );

  useLayoutEffect(() => {
    applyCameraPoseSnapshot(camera, cameraPose, layout.standardPose.distance, layout.span);
  }, [camera, cameraPose, layout.span, layout.standardPose.distance]);

  useLayoutEffect(() => {
    if (camera instanceof OrthographicCamera) {
      applyOrthographicExportFrame(camera, exportFramePlan);
    }
  }, [camera, exportFramePlan]);

  const fogColor = exportFogColor(backgroundColor);

  return (
    <>
      {fogColor ? (
        <SceneFog
          cameraDistance={cameraDistance}
          cameraOutward={cameraOutward}
          color={fogColor}
          layout={layout}
          sceneSpec={scene}
          style={style}
        />
      ) : null}
      <MemoizedStructureSceneObjects
        colorSourceAtoms={colorSourceAtoms}
        componentOpacity={componentOpacity}
        groupPosition={layout.groupPosition}
        materialFamilies={materialFamilies}
        meshDetail={meshDetail}
        polyhedronEdgeLineWidthScale={polyhedronEdgeLineWidthScale}
        scene={scene}
        showAtoms={showAtoms}
        showUnitCell={showUnitCell}
        style={style}
        unitCellLineColor={unitCellLineColor}
        unitCellLineStyle={unitCellLineStyle}
        unitCellLineWidthScale={unitCellLineWidthScale}
      />
    </>
  );
}

export function exportCameraDepthAlongOutward(
  cameraPose: CameraPoseSnapshot,
  baseCameraDistance: number,
): number {
  const outward = cameraOutwardFromSnapshot(cameraPose);
  const safeBaseDistance = Math.max(4, baseCameraDistance);
  const targetDepthOffset =
    cameraPose.target[0] * outward[0] +
    cameraPose.target[1] * outward[1] +
    cameraPose.target[2] * outward[2];
  return safeBaseDistance + targetDepthOffset;
}

export function exportFogColor(backgroundColor: string | null): string | null {
  // Three.js fog blends RGB without reducing alpha, so it cannot fade into a
  // transparent export background without leaving a colored silhouette.
  return backgroundColor;
}
