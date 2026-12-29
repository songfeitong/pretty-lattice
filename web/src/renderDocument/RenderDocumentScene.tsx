import { useLayoutEffect, useMemo } from "react";
import { Color, DoubleSide, Fog } from "three";

import {
  batchedInstanceRgbaProgramCacheKey,
  enableBatchedInstanceRgba,
} from "../scene/batchedInstanceRgba";
import { renderOffscreenSceneCanvas } from "../scene/exportRenderer";
import { MaterialPresetLights } from "../scene/MaterialPresetLights";
import { resolveStructureMaterialFamiliesForStyle } from "../scene/materialPresetResolver";
import { StructureMaterial } from "../scene/StructureMaterial";
import { buildLineBatches } from "./lineBatches";
import { configureDocumentCamera, type PreparedRenderDocument } from "./projection";
import { buildSolidBatches } from "./solidBatches";

export function RenderDocumentScene({ prepared }: { prepared: PreparedRenderDocument }) {
  const { document: doc } = prepared;
  const families = resolveStructureMaterialFamiliesForStyle({ materialPreset: doc.material });
  const solids = useMemo(() => buildSolidBatches(prepared), [prepared]);
  const lines = useMemo(() => buildLineBatches(prepared), [prepared]);
  // R3F never disposes externally constructed primitive objects.
  useLayoutEffect(() => () => {
    for (const batch of solids) batch.mesh.dispose();
    for (const line of lines) {
      line.geometry.dispose();
      line.material.dispose();
    }
  }, [solids, lines]);

  return (
    <>
      <MaterialPresetLights
        lighting={families.atom.lighting}
        intensityScale={doc.lighting.intensityScale}
      />
      {solids.map(({ mesh, transparent, target }) => {
        const shell = target === "polyhedron";
        return (
          <primitive key={mesh.uuid} object={mesh}>
            <StructureMaterial
              materialFamily={families[target]}
              color="#ffffff"
              depthWrite
              opacity={1}
              toneMapped={doc.material !== "2d"}
              transparent={transparent}
              side={shell ? DoubleSide : undefined}
              polygonOffset={shell}
              polygonOffsetFactor={3}
              polygonOffsetUnits={1}
              onBeforeCompile={enableBatchedInstanceRgba}
              customProgramCacheKey={batchedInstanceRgbaProgramCacheKey}
            />
          </primitive>
        );
      })}
      {lines.map(line => <primitive key={line.uuid} object={line} />)}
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

export function renderDocumentCanvas(prepared: PreparedRenderDocument) {
  const { document: doc, projection } = prepared;
  const backgroundColor = doc.background === "transparent" ? null : doc.background;
  return renderOffscreenSceneCanvas({
    backgroundColor,
    width: projection.widthPx,
    height: projection.heightPx,
    supersampling: doc.export.supersampling,
    element: <RenderDocumentScene prepared={prepared} />,
    configureFrame({ camera, scene }) {
      if (!("isOrthographicCamera" in camera) || !camera.isOrthographicCamera) throw new Error("Expected an orthographic export camera.");
      configureDocumentCamera(camera, prepared);
      scene.background = backgroundColor ? new Color(backgroundColor) : null;
      scene.fog = documentFog(prepared);
    },
  });
}
