import type { AtomSpec } from "../api/scene";
import {
  autoDistinctElementColorOverrides,
  DEFAULT_COLOR_SCHEME_ID,
  elementColorsForScheme,
  type ElementColorOverrides,
  type ColorScheme,
} from "./colorSchemes";
import {
  DEFAULT_MATERIAL_PRESET_ID,
  type MaterialPresetId,
} from "./materialPresets";
import {
  createDefaultObjectStyleState,
  type AtomRadiusStyleModel,
  type ObjectStyleState,
} from "./objectStyles";

export const DEFAULT_BOND_COLOR = "#d2d2d2";

export type BondColorMode = "unicolor" | "bicolor";
export type ColorSchemeMode = "preset" | "custom";

export interface CustomColormap {
  baseColorScheme: ColorScheme;
  elements: Record<string, string>;
}

export interface StyleState {
  atomRadius: number;
  atomRadiusModel: AtomRadiusStyleModel;
  bondColor: string;
  bondColorMode: BondColorMode;
  bondThickness: number;
  colorScheme: ColorScheme;
  colorSchemeMode: ColorSchemeMode;
  customColormap: CustomColormap | null;
  distinguishSimilarColors: boolean;
  fogAffectsUnitCell: boolean;
  fogAmount: number;
  fogEnabled: boolean;
  fogStart: number;
  materialPreset: MaterialPresetId;
  objectStyles: ObjectStyleState;
}

export const DEFAULT_STYLE: StyleState = {
  atomRadius: 40,
  atomRadiusModel: "uniform",
  bondColor: DEFAULT_BOND_COLOR,
  bondColorMode: "bicolor",
  bondThickness: 100,
  colorScheme: DEFAULT_COLOR_SCHEME_ID,
  colorSchemeMode: "preset",
  customColormap: null,
  distinguishSimilarColors: true,
  fogAffectsUnitCell: false,
  fogAmount: 40,
  fogEnabled: true,
  fogStart: 40,
  materialPreset: DEFAULT_MATERIAL_PRESET_ID,
  objectStyles: createDefaultObjectStyleState(),
};

export const STYLE_SCALE_MIN: Pick<StyleState, "atomRadius" | "bondThickness"> = {
  atomRadius: 0,
  bondThickness: 0,
};

export const STYLE_SCALE_MAX: Pick<StyleState, "atomRadius" | "bondThickness"> = {
  atomRadius: 100,
  bondThickness: 200,
};

export const STYLE_FOG_AMOUNT_MIN = 0;
export const STYLE_FOG_AMOUNT_MAX = 100;
export const STYLE_FOG_START_MIN = 0;
export const STYLE_FOG_START_MAX = 100;

export function createDefaultStyle(): StyleState {
  return {
    ...DEFAULT_STYLE,
    objectStyles: createDefaultObjectStyleState(),
  };
}

export function createCustomColormapFromScheme(
  colorScheme: ColorScheme,
): CustomColormap {
  return {
    baseColorScheme: colorScheme,
    elements: {},
  };
}

export function createCustomColormapFromStyle(
  _atoms: readonly AtomSpec[],
  style: StyleState,
): CustomColormap {
  const baseColorScheme = baseColorSchemeForStyle(style);
  const elements =
    style.colorSchemeMode === "custom" && style.customColormap
      ? { ...style.customColormap.elements }
      : {};

  return {
    baseColorScheme,
    elements,
  };
}

export function hasCustomColormapChanges(customColormap: CustomColormap): boolean {
  const baseElements = elementColorsForScheme(customColormap.baseColorScheme);

  for (const [element, color] of Object.entries(customColormap.elements)) {
    if (color !== baseElements[element]) {
      return true;
    }
  }

  return false;
}

export function baseColorSchemeForStyle(style: StyleState): ColorScheme {
  if (style.colorSchemeMode === "custom" && style.customColormap) {
    return style.customColormap.baseColorScheme;
  }
  return style.colorScheme;
}

export function elementColorOverridesForStyle(
  atoms: readonly AtomSpec[],
  style: StyleState,
): ElementColorOverrides | undefined {
  const baseColorScheme = baseColorSchemeForStyle(style);
  const autoOverrides = autoDistinctElementColorOverrides(
    atoms,
    baseColorScheme,
    style.distinguishSimilarColors,
  );
  const customElements =
    style.colorSchemeMode === "custom"
      ? style.customColormap?.elements
      : undefined;
  const hasCustomElements =
    customElements !== undefined && Object.keys(customElements).length > 0;

  if (!autoOverrides) {
    return hasCustomElements ? customElements : undefined;
  }
  if (!hasCustomElements) {
    return autoOverrides;
  }

  return {
    ...autoOverrides,
    ...customElements,
  };
}
