import { useTranslation } from "react-i18next";
import { MonitorCog } from "lucide-react";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { MESH_QUALITY_LABEL_KEYS } from "../../../i18n/exportSettingsText";
import { MESH_QUALITY_OPTIONS, type MeshQuality } from "../../../model";
import {
  INSPECTOR_SELECT_ITEM_CLASS,
  INSPECTOR_SELECT_TRIGGER_CLASS,
  InspectorSelectRow,
  InspectorSettingsSection,
  InspectorSwitchRow,
} from "./InspectorSettingsControls";

export function RenderingSettingsSection({
  onPreviewMeshQualityChange,
  onShowFpsOverlayChange,
  previewMeshQuality,
  showFpsOverlay,
}: {
  onPreviewMeshQualityChange: (meshQuality: MeshQuality) => void;
  onShowFpsOverlayChange: (showFpsOverlay: boolean) => void;
  previewMeshQuality: MeshQuality;
  showFpsOverlay: boolean;
}) {
  const { t } = useTranslation();

  return (
    <InspectorSettingsSection
      id="inspector-rendering-settings"
      icon={MonitorCog}
      title={t("settings.rendering")}
    >
      <InspectorSelectRow label={t("settings.previewQuality")}>
        <Select
          value={previewMeshQuality}
          onValueChange={(value) =>
            onPreviewMeshQualityChange(value as MeshQuality)
          }
        >
          <SelectTrigger
            size="sm"
            aria-label={t("settings.previewQuality")}
            className={INSPECTOR_SELECT_TRIGGER_CLASS}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent
            position="popper"
            className="!bg-background !text-foreground"
          >
            <SelectGroup>
              {MESH_QUALITY_OPTIONS.map((option) => (
                <SelectItem
                  key={option}
                  value={option}
                  className={INSPECTOR_SELECT_ITEM_CLASS}
                >
                  {t(MESH_QUALITY_LABEL_KEYS[option])}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </InspectorSelectRow>

      <InspectorSwitchRow
        checked={showFpsOverlay}
        label={t("settings.showFps")}
        onCheckedChange={onShowFpsOverlayChange}
      />
    </InspectorSettingsSection>
  );
}
