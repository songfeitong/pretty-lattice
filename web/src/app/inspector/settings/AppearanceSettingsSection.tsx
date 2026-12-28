import { type Dispatch, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { Palette } from "lucide-react";

import { NumberStepper } from "@/components/ui/number-stepper";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import {
  STRUCTURE_LINE_WIDTH_MAX,
  STRUCTURE_LINE_WIDTH_MIN,
  STRUCTURE_LINE_WIDTH_STEP,
  type StructureLineWidthState,
  type UnitCellLineStyle,
} from "../../../model";
import {
  clampLightStrength,
  formatLightStrengthPercent,
  lightStrengthToSliderPosition,
  MAX_LIGHT_STRENGTH,
  MIN_LIGHT_STRENGTH,
  parseLightStrengthPercentInput,
  sliderPositionToLightStrength,
  snapLightStrengthSliderPosition,
} from "../../../model/viewState";
import {
  INSPECTOR_SELECT_ITEM_CLASS,
  INSPECTOR_SELECT_TRIGGER_CLASS,
  InspectorRangeRow,
  InspectorSelectRow,
  InspectorSettingsSection,
  InspectorSwitchRow,
} from "./InspectorSettingsControls";

export function AppearanceSettingsSection({
  distinguishSimilarColors,
  fogAffectsUnitCell,
  isCustomColorScheme,
  lightStrength,
  onDistinguishSimilarColorsChange,
  onFogAffectsUnitCellChange,
  onLightStrengthChange,
  onShowCrystalAxisLabelsChange,
  onStructureLineWidthChange,
  onUnitCellLineStyleChange,
  showCrystalAxisLabels,
  structureLineWidth,
  unitCellLineStyle,
}: {
  distinguishSimilarColors: boolean;
  fogAffectsUnitCell: boolean;
  isCustomColorScheme: boolean;
  lightStrength: number;
  onDistinguishSimilarColorsChange: (distinguishSimilarColors: boolean) => void;
  onFogAffectsUnitCellChange: (fogAffectsUnitCell: boolean) => void;
  onLightStrengthChange: (lightStrength: number) => void;
  onShowCrystalAxisLabelsChange: (showCrystalAxisLabels: boolean) => void;
  onStructureLineWidthChange: Dispatch<SetStateAction<StructureLineWidthState>>;
  onUnitCellLineStyleChange: (lineStyle: UnitCellLineStyle) => void;
  showCrystalAxisLabels: boolean;
  structureLineWidth: StructureLineWidthState;
  unitCellLineStyle: UnitCellLineStyle;
}) {
  const { t } = useTranslation();

  return (
    <InspectorSettingsSection
      id="inspector-appearance-settings"
      icon={Palette}
      title={t("settings.appearance")}
    >
      <InspectorSwitchRow
        checked={showCrystalAxisLabels}
        label={t("settings.showCrystalAxisLabels")}
        onCheckedChange={onShowCrystalAxisLabelsChange}
      />

      <InspectorSwitchRow
        checked={fogAffectsUnitCell}
        label={t("settings.applyDepthFadingToUnitCell")}
        onCheckedChange={onFogAffectsUnitCellChange}
      />

      <InspectorSelectRow label={t("settings.unitCellLineStyle")}>
        <Select
          value={unitCellLineStyle}
          onValueChange={(value) =>
            onUnitCellLineStyleChange(value as UnitCellLineStyle)
          }
        >
          <SelectTrigger
            size="sm"
            aria-label={t("settings.unitCellLineStyle")}
            className={INSPECTOR_SELECT_TRIGGER_CLASS}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent
            position="popper"
            className="!bg-background !text-foreground"
          >
            <SelectGroup>
              <SelectItem
                value="solid"
                className={INSPECTOR_SELECT_ITEM_CLASS}
              >
                {t("settings.solid")}
              </SelectItem>
              <SelectItem
                value="dashed"
                className={INSPECTOR_SELECT_ITEM_CLASS}
              >
                {t("settings.dashed")}
              </SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </InspectorSelectRow>

      <InspectorSelectRow label={t("settings.unitCellLineWidth")}>
        <NumberStepper
          aria-label={t("settings.unitCellLineWidth")}
          className="justify-self-end"
          min={STRUCTURE_LINE_WIDTH_MIN}
          max={STRUCTURE_LINE_WIDTH_MAX}
          step={STRUCTURE_LINE_WIDTH_STEP}
          suffix="px"
          value={structureLineWidth.unitCell}
          onValueChange={(unitCell) =>
            onStructureLineWidthChange((current) => ({
              ...current,
              unitCell,
            }))
          }
        />
      </InspectorSelectRow>

      <InspectorSelectRow label={t("settings.polyhedraEdgeWidth")}>
        <NumberStepper
          aria-label={t("settings.polyhedraEdgeWidth")}
          className="justify-self-end"
          min={STRUCTURE_LINE_WIDTH_MIN}
          max={STRUCTURE_LINE_WIDTH_MAX}
          step={STRUCTURE_LINE_WIDTH_STEP}
          suffix="px"
          value={structureLineWidth.polyhedra}
          onValueChange={(polyhedra) =>
            onStructureLineWidthChange((current) => ({
              ...current,
              polyhedra,
            }))
          }
        />
      </InspectorSelectRow>

      <InspectorSwitchRow
        checked={isCustomColorScheme ? false : distinguishSimilarColors}
        disabled={isCustomColorScheme}
        label={t("settings.distinguishSimilarColors")}
        onCheckedChange={onDistinguishSimilarColorsChange}
      />

      <InspectorRangeRow
        label={t("settings.lightStrength")}
        value={lightStrength}
        min={MIN_LIGHT_STRENGTH}
        max={MAX_LIGHT_STRENGTH}
        clampValue={clampLightStrength}
        formatPercent={formatLightStrengthPercent}
        onValueChange={onLightStrengthChange}
        parsePercentInput={parseLightStrengthPercentInput}
        sliderPositionToValue={sliderPositionToLightStrength}
        snapSliderPosition={snapLightStrengthSliderPosition}
        valueToSliderPosition={lightStrengthToSliderPosition}
      />
    </InspectorSettingsSection>
  );
}
