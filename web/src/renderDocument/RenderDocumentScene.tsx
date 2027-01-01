import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import { Color, DoubleSide, Fog, FrontSide, type Group } from "three";

import type { FigureSpecWarning } from "../model/figureSpecResolver";
import {
  batchedInstanceRgbaProgramCacheKey,
  enableBatchedInstanceRgba,
} from "../scene/batchedInstanceRgba";
import { renderOffscreenSceneCanvas } from "../scene/exportRenderer";
import { MaterialPresetLights } from "../scene/MaterialPresetLights";
import { resolveStructureMaterialFamilyForTarget } from "../scene/materialPresetResolver";
import { StructureMaterial } from "../scene/StructureMaterial";
import { createDepthPeeling, PEEL_LAYERS } from "./depthPeeling";
import { configureDocumentCamera, type PreparedRenderDocument } from "./projection";
import { buildSceneBatches } from "./sceneBatches";
import { effectiveMaterial } from "./solidBatches";

export function RenderDocumentScene({ prepared, onOverflowCheck }: {
  prepared: PreparedRenderDocument;
  onOverflowCheck?: (result: Promise<boolean>) => void;
}) {
  const { document: doc } = prepared;
  const { passes, maxTransparentLayers, hasLitObjects, dispose } =
    useMemo(() => buildSceneBatches(prepared), [prepared]);
  // 2d presets carry zero light; enable standard studio lights when a 2d scene
  // contains an explicit lit override (Basic materials ignore lights).
  const lightingPreset = doc.material === "2d" && hasLitObjects ? "modern-matte" : doc.material;
  const lighting = resolveStructureMaterialFamilyForTarget(
    { materialPreset: lightingPreset },
    "atom",
  ).lighting;
  const solid = useRef<Group>(null);
  const translucent = useRef<Group>(null);
  const peeling = useMemo(() => {
    if (!maxTransparentLayers) return null;
    const k = doc.export.supersampling;
    return createDepthPeeling(doc.frame.widthPx * k, doc.frame.heightPx * k);
  }, [doc, passes, maxTransparentLayers]);

  // R3F never disposes externally constructed primitive objects.
  useLayoutEffect(() => {
    if (peeling) {
      for (const { solids, lines, direct, peel } of passes) {
        for (const { mesh } of solids) peeling.prepare(mesh.material, peel);
        for (const line of lines) peeling.prepare(line.material, peel);
        for (const { mesh } of direct.meshes) peeling.prepare(mesh.material, peel);
        for (const slice of direct.slices) peeling.prepare(slice.material, peel);
      }
    }
    return () => {
      peeling?.dispose();
      dispose();
    };
  }, [passes, peeling, dispose]);

  // Positive priority takes over R3F's draw after the camera lights update.
  useFrame(({ gl, scene, camera }) => {
    const check = peeling?.render(gl, scene, camera, solid.current!, translucent.current!,
      !!onOverflowCheck && maxTransparentLayers > PEEL_LAYERS);
    if (check) onOverflowCheck?.(check);
  }, peeling ? 1 : 0);

  return (
    <>
      <MaterialPresetLights
        lighting={lighting}
        intensityScale={doc.lighting.intensityScale}
      />
      {passes.map(({ solids, lines, direct, peel }, i) => (
        <group key={i} ref={peel ? translucent : solid}>
          {solids.map(({ mesh, target, material, side, flatShading }) => {
            const shell = target === "polyhedron";
            const family = resolveStructureMaterialFamilyForTarget({ materialPreset: material }, target);
            // Keep inline polyhedron meshes on a constant non-slope-scaled offset so
            // existing v1 documents keep identical depth ordering, tilted opaque faces
            // never push behind nearby spheres, and enabling peeling never shifts opaque
            // depth. Smooth binary isosurfaces (meshBuffers) disable polygonOffset below.
            return (
              <primitive key={mesh.uuid} object={mesh}>
                <StructureMaterial
                  materialFamily={family}
                  color="#ffffff"
                  depthWrite
                  opacity={1}
                  toneMapped={family.material.type !== "MeshBasicMaterial"}
                  transparent={false}
                  side={side === "double" ? DoubleSide : side === "front" ? FrontSide : undefined}
                  flatShading={flatShading}
                  polygonOffset={shell}
                  polygonOffsetFactor={0}
                  polygonOffsetUnits={16}
                  onBeforeCompile={enableBatchedInstanceRgba}
                  customProgramCacheKey={batchedInstanceRgbaProgramCacheKey}
                />
              </primitive>
            );
          })}
          {direct.meshes.map(({ mesh, item }) => {
            const family = resolveStructureMaterialFamilyForTarget(
              { materialPreset: effectiveMaterial(item, doc.material) },
              "atom",
            );
            return (
              <primitive key={mesh.uuid} object={mesh} dispose={null}>
                <StructureMaterial
                  materialFamily={family}
                  color={item.color}
                  opacity={item.opacity}
                  depthWrite
                  transparent={false}
                  toneMapped={family.material.type !== "MeshBasicMaterial"}
                  side={item.side === "double" ? DoubleSide : FrontSide}
                  flatShading={item.flatShading ?? false}
                  polygonOffset={false}
                />
              </primitive>
            );
          })}
          {direct.slices.map(mesh => <primitive key={mesh.uuid} object={mesh} />)}
          {lines.map(line => <primitive key={line.uuid} object={line} />)}
        </group>
      ))}
    </>
  );
}

export function documentFog({ document: doc, depthSpan, cameraDistance }: PreparedRenderDocument) {
  const { background, fog } = doc;
  if (background === "transparent" || !fog?.amount || fog.start === 1 || !depthSpan) return null;
  const near = cameraDistance + (fog.start - 0.5) * depthSpan;
  const far = near + (1 - fog.start) * depthSpan / fog.amount;
  return new Fog(background, near, far);
}

export async function renderDocumentCanvas(prepared: PreparedRenderDocument, warnings?: FigureSpecWarning[]) {
  const { document: doc, projection } = prepared;
  const backgroundColor = doc.background === "transparent" ? null : doc.background;
  let overflow: Promise<boolean> | undefined;
  const canvas = await renderOffscreenSceneCanvas({
    backgroundColor,
    width: projection.widthPx,
    height: projection.heightPx,
    supersampling: doc.export.supersampling,
    element: <RenderDocumentScene prepared={prepared}
      onOverflowCheck={warnings ? result => { overflow = result; } : undefined} />,
    configureFrame({ camera, scene }) {
      if (!("isOrthographicCamera" in camera) || !camera.isOrthographicCamera) throw new Error("Expected an orthographic export camera.");
      configureDocumentCamera(camera, prepared);
      scene.background = backgroundColor ? new Color(backgroundColor) : null;
      scene.fog = documentFog(prepared);
    },
  });
  if (overflow && await overflow) {
    warnings?.push({
      code: "transparent-depth-peeling-overflow",
      path: "",
      message: `More than ${PEEL_LAYERS} overlapping transparent layers detected; deeper layers were clipped.`,
    });
  }
  return canvas;
}
