import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Monitor,
  Moon,
  Sun,
  UserRoundCog,
  type LucideIcon,
} from "lucide-react";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useMotion } from "@/motion/MotionProvider";
import {
  MOTION_PREFERENCES,
  type MotionPreference,
} from "@/motion/motionPreference";
import {
  THEME_PREFERENCES,
  type ThemePreference,
} from "@/theme/themePreference";
import { useTheme } from "@/theme/ThemeProvider";

import {
  currentLanguagePreference,
  setLanguagePreference,
  SUPPORTED_LANGUAGES,
  type LanguagePreference,
} from "../../../i18n";
import {
  INSPECTOR_SELECT_ITEM_CLASS,
  INSPECTOR_SELECT_TRIGGER_CLASS,
  InspectorSelectRow,
  InspectorSettingsSection,
} from "./InspectorSettingsControls";

const INSPECTOR_LANGUAGE_LABEL_KEYS: Record<
  LanguagePreference,
  | "language.system"
  | "language.english"
  | "language.simplifiedChinese"
  | "language.traditionalChinese"
> = {
  system: "language.system",
  en: "language.english",
  "zh-CN": "language.simplifiedChinese",
  "zh-TW": "language.traditionalChinese",
};

const THEME_PREFERENCE_LABEL_KEYS: Record<
  ThemePreference,
  "settings.system" | "settings.light" | "settings.dark"
> = {
  system: "settings.system",
  light: "settings.light",
  dark: "settings.dark",
};

const THEME_PREFERENCE_ICONS: Record<ThemePreference, LucideIcon> = {
  system: Monitor,
  light: Sun,
  dark: Moon,
};

const MOTION_PREFERENCE_LABEL_KEYS: Record<
  MotionPreference,
  "settings.system" | "settings.reduced" | "settings.full"
> = {
  system: "settings.system",
  reduce: "settings.reduced",
  full: "settings.full",
};

export function GeneralSettingsSection() {
  const { t } = useTranslation();
  const [languagePreference, setLocalLanguagePreference] = useState(
    currentLanguagePreference,
  );
  const { setTheme, theme } = useTheme();
  const { motion, setMotion } = useMotion();

  return (
    <InspectorSettingsSection
      id="inspector-general-settings"
      icon={UserRoundCog}
      title={t("settings.general")}
    >
      <InspectorSelectRow label={t("settings.theme")}>
        <TooltipProvider>
          <ToggleGroup
            type="single"
            variant="primary"
            size="sm"
            spacing={1}
            value={theme}
            aria-label={t("settings.theme")}
            className="theme-preference-toggle grid h-6 w-full grid-cols-3"
            onValueChange={(value) => {
              if (value) {
                setTheme(value as ThemePreference);
              }
            }}
          >
            {THEME_PREFERENCES.map((preference) => {
              const Icon = THEME_PREFERENCE_ICONS[preference];
              const label = t(THEME_PREFERENCE_LABEL_KEYS[preference]);

              return (
                <Tooltip key={preference}>
                  <TooltipTrigger asChild>
                    <span className="block min-w-0">
                      <ToggleGroupItem
                        value={preference}
                        aria-label={label}
                        className="h-6 w-full min-w-0 px-0"
                      >
                        <Icon aria-hidden="true" />
                      </ToggleGroupItem>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>{label}</TooltipContent>
                </Tooltip>
              );
            })}
          </ToggleGroup>
        </TooltipProvider>
      </InspectorSelectRow>

      <InspectorSelectRow label={t("settings.language")}>
        <Select
          value={languagePreference}
          onValueChange={(value) => {
            const preference = value as LanguagePreference;
            setLocalLanguagePreference(preference);
            void setLanguagePreference(preference);
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label={t("settings.language")}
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
                value="system"
                className={INSPECTOR_SELECT_ITEM_CLASS}
              >
                {t(INSPECTOR_LANGUAGE_LABEL_KEYS.system)}
              </SelectItem>
              {SUPPORTED_LANGUAGES.map((language) => (
                <SelectItem
                  key={language}
                  value={language}
                  className={INSPECTOR_SELECT_ITEM_CLASS}
                >
                  {t(INSPECTOR_LANGUAGE_LABEL_KEYS[language])}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </InspectorSelectRow>

      <InspectorSelectRow label={t("settings.motion")}>
        <Select
          value={motion}
          onValueChange={(value) => setMotion(value as MotionPreference)}
        >
          <SelectTrigger
            size="sm"
            aria-label={t("settings.motion")}
            className={INSPECTOR_SELECT_TRIGGER_CLASS}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent
            position="popper"
            className="!bg-background !text-foreground"
          >
            <SelectGroup>
              {MOTION_PREFERENCES.map((preference) => (
                <SelectItem
                  key={preference}
                  value={preference}
                  className={INSPECTOR_SELECT_ITEM_CLASS}
                >
                  {t(MOTION_PREFERENCE_LABEL_KEYS[preference])}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </InspectorSelectRow>
    </InspectorSettingsSection>
  );
}
