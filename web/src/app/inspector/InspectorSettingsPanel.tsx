import { type Dispatch, type SetStateAction } from "react";

import { Separator } from "@/components/ui/separator";
import type { SelectionActivation } from "@/selection/selectionActivationPreference";

import type {
  MeshQuality,
  StructureLineWidthState,
  UnitCellLineStyle,
} from "../../model";
import type { InteractionMode } from "../../model/viewState";
import { AppearanceSettingsSection } from "./settings/AppearanceSettingsSection";
import { GeneralSettingsSection } from "./settings/GeneralSettingsSection";
import { InteractionSettingsSection } from "./settings/InteractionSettingsSection";
import { RenderingSettingsSection } from "./settings/RenderingSettingsSection";

export interface InspectorSettingsModel {
  distinguishSimilarColors: boolean;
  dragSensitivity: number;
  fogAffectsUnitCell: boolean;
  isCustomColorScheme: boolean;
  interactionMode: InteractionMode;
  lightStrength: number;
  mouseInertia: boolean;
  previewMeshQuality: MeshQuality;
  selectionActivation: SelectionActivation;
  showFpsOverlay: boolean;
  showCrystalAxisLabels: boolean;
  structureLineWidth: StructureLineWidthState;
  unitCellLineStyle: UnitCellLineStyle;
}

export interface InspectorSettingsActions {
  onDistinguishSimilarColorsChange: (distinguishSimilarColors: boolean) => void;
  onDragSensitivityChange: (dragSensitivity: number) => void;
  onFogAffectsUnitCellChange: (fogAffectsUnitCell: boolean) => void;
  onInteractionModeChange: (interactionMode: InteractionMode) => void;
  onLightStrengthChange: (lightStrength: number) => void;
  onMouseInertiaChange: (mouseInertia: boolean) => void;
  onPreviewMeshQualityChange: (meshQuality: MeshQuality) => void;
  onSelectionActivationChange: (activation: SelectionActivation) => void;
  onShowFpsOverlayChange: (showFpsOverlay: boolean) => void;
  onShowCrystalAxisLabelsChange: (showCrystalAxisLabels: boolean) => void;
  onStructureLineWidthChange: Dispatch<SetStateAction<StructureLineWidthState>>;
  onUnitCellLineStyleChange: (lineStyle: UnitCellLineStyle) => void;
}

export function InspectorSettingsPanel({
  actions,
  model,
}: {
  actions: InspectorSettingsActions;
  model: InspectorSettingsModel;
}) {
  return (
    <div className="flex flex-col gap-3">
      <GeneralSettingsSection />

      <Separator />

      <AppearanceSettingsSection
        distinguishSimilarColors={model.distinguishSimilarColors}
        fogAffectsUnitCell={model.fogAffectsUnitCell}
        isCustomColorScheme={model.isCustomColorScheme}
        lightStrength={model.lightStrength}
        onDistinguishSimilarColorsChange={
          actions.onDistinguishSimilarColorsChange
        }
        onFogAffectsUnitCellChange={actions.onFogAffectsUnitCellChange}
        onLightStrengthChange={actions.onLightStrengthChange}
        onShowCrystalAxisLabelsChange={actions.onShowCrystalAxisLabelsChange}
        onStructureLineWidthChange={actions.onStructureLineWidthChange}
        onUnitCellLineStyleChange={actions.onUnitCellLineStyleChange}
        showCrystalAxisLabels={model.showCrystalAxisLabels}
        structureLineWidth={model.structureLineWidth}
        unitCellLineStyle={model.unitCellLineStyle}
      />

      <Separator />

      <RenderingSettingsSection
        onPreviewMeshQualityChange={actions.onPreviewMeshQualityChange}
        onShowFpsOverlayChange={actions.onShowFpsOverlayChange}
        previewMeshQuality={model.previewMeshQuality}
        showFpsOverlay={model.showFpsOverlay}
      />

      <Separator />

      <InteractionSettingsSection
        dragSensitivity={model.dragSensitivity}
        interactionMode={model.interactionMode}
        mouseInertia={model.mouseInertia}
        onDragSensitivityChange={actions.onDragSensitivityChange}
        onInteractionModeChange={actions.onInteractionModeChange}
        onMouseInertiaChange={actions.onMouseInertiaChange}
        onSelectionActivationChange={actions.onSelectionActivationChange}
        selectionActivation={model.selectionActivation}
      />
    </div>
  );
}
