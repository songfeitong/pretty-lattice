import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import { Color, DoubleSide, Fog, type Group } from "three";

import type { FigureSpecWarning } from "../model/figureSpecResolver";
import {
  batchedInstanceRgbaProgramCacheKey,
  enableBatchedInstanceRgba,
} from "../scene/batchedInstanceRgba";
import { renderOffscreenSceneCanvas } from "../scene/exportRenderer";
import { MaterialPresetLights } from "../scene/MaterialPresetLights";
import { resolveStructureMaterialFamiliesForStyle } from "../scene/materialPresetResolver";
import { StructureMaterial } from "../scene/StructureMaterial";
import { createDepthPeeling, PEEL_LAYERS } from "./depthPeeling";
import { configureDocumentCamera, type PreparedRenderDocument } from "./projection";
import { buildSceneBatches } from "./sceneBatches";

const unlit = resolveStructureMaterialFamiliesForStyle({ materialPreset: "2d" });

export function RenderDocumentScene({ prepared, onOverflowCheck }: {
  prepared: PreparedRenderDocument;
  onOverflowCheck?: (result: Promise<boolean>) => void;
}) {
  const { document: doc } = prepared;
  const families = resolveStructureMaterialFamiliesForStyle({ materialPreset: doc.material });
  const { opaque, transparent, maxTransparentLayers, dispose } =
    useMemo(() => buildSceneBatches(prepared), [prepared]);
  const solid = useRef<Group>(null);
  const translucent = useRef<Group>(null);
  const peeling = useMemo(() => {
    if (!transparent.solids.length && !transparent.lines.length) return null;
    const k = doc.export.supersampling;
    return createDepthPeeling(doc.frame.widthPx * k, doc.frame.heightPx * k);
  }, [doc, transparent]);

  // R3F never disposes externally constructed primitive objects.
  useLayoutEffect(() => {
    if (peeling) {
      for (const pass of [opaque, transparent]) {
        for (const { mesh } of pass.solids) peeling.prepare(mesh.material, pass === transparent);
        for (const line of pass.lines) peeling.prepare(line.material, pass === transparent);
      }
    }
    return () => {
      peeling?.dispose();
      dispose();
    };
  }, [opaque, transparent, peeling, dispose]);

  // Positive priority takes over R3F's draw after the camera lights update.
  useFrame(({ gl, scene, camera }) => {
    const check = peeling?.render(gl, scene, camera, solid.current!, translucent.current!,
      !!onOverflowCheck && maxTransparentLayers > PEEL_LAYERS);
    if (check) onOverflowCheck?.(check);
  }, peeling ? 1 : 0);

  return (
    <>
      <MaterialPresetLights
        lighting={families.atom.lighting}
        intensityScale={doc.lighting.intensityScale}
      />
      {[opaque, transparent].map((pass, i) => (
        <group key={i} ref={pass === opaque ? solid : translucent}>
          {pass.solids.map(({ mesh, target, shading }) => {
            const shell = target === "polyhedron";
            // Keep all polyhedra on a constant non-slope-scaled offset so tilted
            // opaque faces never push behind nearby spheres and enabling peeling
            // never shifts opaque depth. 16 units clears the 2-unit 24-bit peel
            // tolerance even on Depth32Float (ANGLE Metal) at the front of the
            // frustum (z >= 0.21, where 1 float32 ULP is 1/4 of a 24-bit step).
            return (
              <primitive key={mesh.uuid} object={mesh}>
                <StructureMaterial
                  materialFamily={shading === "unlit" ? unlit[target] : families[target]}
                  color="#ffffff"
                  depthWrite
                  opacity={1}
                  toneMapped={shading === "lit" && doc.material !== "2d"}
                  transparent={false}
                  side={shell ? DoubleSide : undefined}
                  polygonOffset={shell}
                  polygonOffsetFactor={0}
                  polygonOffsetUnits={16}
                  onBeforeCompile={enableBatchedInstanceRgba}
                  customProgramCacheKey={batchedInstanceRgbaProgramCacheKey}
                />
              </primitive>
            );
          })}
          {pass.lines.map(line => <primitive key={line.uuid} object={line} />)}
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
