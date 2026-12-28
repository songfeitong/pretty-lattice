import { useTranslation } from "react-i18next";
import { MousePointer2 } from "lucide-react";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useMotion } from "@/motion/MotionProvider";
import type { SelectionActivation } from "@/selection/selectionActivationPreference";

import {
  clampDragSensitivity,
  dragSensitivityToSliderPosition,
  formatDragSensitivityPercent,
  INTERACTION_MODE_OPTIONS,
  MAX_DRAG_SENSITIVITY,
  MIN_DRAG_SENSITIVITY,
  parseDragSensitivityPercentInput,
  sliderPositionToDragSensitivity,
  snapDragSensitivitySliderPosition,
  type InteractionMode,
} from "../../../model/viewState";
import {
  INSPECTOR_SELECT_ITEM_CLASS,
  INSPECTOR_SELECT_TRIGGER_CLASS,
  InspectorRangeRow,
  InspectorSelectRow,
  InspectorSettingsSection,
  InspectorSwitchRow,
} from "./InspectorSettingsControls";

const INTERACTION_MODE_LABEL_KEYS: Record<
  InteractionMode,
  "settings.orbit" | "settings.trackball"
> = {
  orbit: "settings.orbit",
  trackball: "settings.trackball",
};

const SELECTION_ACTIVATION_LABEL_KEYS: Record<
  SelectionActivation,
  "settings.singleClick" | "settings.doubleClick"
> = {
  single: "settings.singleClick",
  double: "settings.doubleClick",
};

export function InteractionSettingsSection({
  dragSensitivity,
  interactionMode,
  mouseInertia,
  onDragSensitivityChange,
  onInteractionModeChange,
  onMouseInertiaChange,
  onSelectionActivationChange,
  selectionActivation,
}: {
  dragSensitivity: number;
  interactionMode: InteractionMode;
  mouseInertia: boolean;
  onDragSensitivityChange: (dragSensitivity: number) => void;
  onInteractionModeChange: (interactionMode: InteractionMode) => void;
  onMouseInertiaChange: (mouseInertia: boolean) => void;
  onSelectionActivationChange: (activation: SelectionActivation) => void;
  selectionActivation: SelectionActivation;
}) {
  const { t } = useTranslation();
  const { reducedMotion } = useMotion();

  return (
    <InspectorSettingsSection
      id="inspector-interaction-settings"
      icon={MousePointer2}
      title={t("settings.interaction")}
    >
      <InspectorSelectRow label={t("settings.mouseControl")}>
        <Select
          value={interactionMode}
          onValueChange={(value) =>
            onInteractionModeChange(value as InteractionMode)
          }
        >
          <SelectTrigger
            size="sm"
            aria-label={t("settings.mouseControl")}
            className={INSPECTOR_SELECT_TRIGGER_CLASS}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent
            position="popper"
            className="!bg-background !text-foreground"
          >
            <SelectGroup>
              {INTERACTION_MODE_OPTIONS.map((option) => (
                <SelectItem
                  key={option.value}
                  value={option.value}
                  className={INSPECTOR_SELECT_ITEM_CLASS}
                >
                  {t(INTERACTION_MODE_LABEL_KEYS[option.value])}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </InspectorSelectRow>

      <InspectorSwitchRow
        checked={mouseInertia && !reducedMotion}
        disabled={interactionMode !== "trackball" || reducedMotion}
        label={t("settings.mouseInertia")}
        onCheckedChange={onMouseInertiaChange}
      />

      <InspectorRangeRow
        label={t("settings.dragSensitivity")}
        value={dragSensitivity}
        min={MIN_DRAG_SENSITIVITY}
        max={MAX_DRAG_SENSITIVITY}
        clampValue={clampDragSensitivity}
        formatPercent={formatDragSensitivityPercent}
        onValueChange={onDragSensitivityChange}
        parsePercentInput={parseDragSensitivityPercentInput}
        sliderPositionToValue={sliderPositionToDragSensitivity}
        snapSliderPosition={snapDragSensitivitySliderPosition}
        valueToSliderPosition={dragSensitivityToSliderPosition}
      />

      <InspectorSelectRow label={t("settings.selection")}>
        <ToggleGroup
          type="single"
          variant="primary"
          size="sm"
          spacing={1}
          value={selectionActivation}
          aria-label={t("settings.selection")}
          className="grid h-6 w-full grid-cols-2"
          onValueChange={(value) => {
            if (value) {
              onSelectionActivationChange(value as SelectionActivation);
            }
          }}
        >
          {(["single", "double"] as const).map((activation) => {
            const label = t(SELECTION_ACTIVATION_LABEL_KEYS[activation]);
            return (
              <ToggleGroupItem
                key={activation}
                value={activation}
                aria-label={label}
                className="h-6 w-full px-1 text-[11px]"
              >
                {label}
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
      </InspectorSelectRow>
    </InspectorSettingsSection>
  );
}
