import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from "react";

import type { SceneSpec } from "../../api/scene";
import {
  baseColorSchemeForStyle,
  clearAtomOverridePropertyForElement,
  clearBondStyleProperty,
  clearObjectStyleProperty,
  createCustomColormapFromStyle,
  createDefaultComponentOpacity,
  deriveElementLegendEntries,
  elementColorOverridesForStyle,
  haveObjectStyleVisibilitiesChanged,
  setAtomOverrideProperty,
  setBondFamilyVisible,
  setBondRelationVisible,
  setPreviewMeshQuality as updatePreviewMeshQuality,
  visibleSceneForComponents,
  type ComponentOpacityState,
  type ComponentVisibilityState,
  type MeshQuality,
  type StructureLineWidthState,
  type StyleState,
  type UnitCellLineStyle,
} from "../../model";
import {
  useFigureWorkspaceSelector,
  useFigureWorkspaceStore,
} from "../state/figureWorkspaceStore";
import type {
  ConnectivityIntent,
  ConnectivityStatus,
} from "./useStructurePreview";

interface FigureAppearanceControllerOptions {
  closeActiveColorPicker: () => void;
  connectivityStatus: ConnectivityStatus;
  requestConnectivity: (intent?: ConnectivityIntent) => Promise<boolean>;
  scene: SceneSpec | null;
}

export function useFigureAppearanceController({
  closeActiveColorPicker,
  connectivityStatus,
  requestConnectivity,
  scene,
}: FigureAppearanceControllerOptions) {
  const store = useFigureWorkspaceStore();
  const display = useFigureWorkspaceSelector(store, (state) => state.figure.display);
  const style = useFigureWorkspaceSelector(store, (state) => state.figure.style);
  const previewMeshQuality = useFigureWorkspaceSelector(
    store,
    (state) => state.previewSettings.previewMeshQuality,
  );
  const componentVisibility = display.visibility;
  const componentOpacity = display.opacity;
  const unitCellLineStyle = display.unitCellLineStyle;
  const structureLineWidth = display.structureLineWidth;
  const showCrystalAxisLabels = display.showCrystalAxisLabels;

  const colorSchemeSelectionRef = useRef({
    colorScheme: style.colorScheme,
    colorSchemeMode: style.colorSchemeMode,
  });

  // Stabilize the objectStyles reference passed into visibleScene memoization so
  // non-visibility style edits (color, radius, opacity) never rebuild visibleScene.
  const stableVisibilityObjectStylesRef = useRef(style.objectStyles);
  if (
    haveObjectStyleVisibilitiesChanged(
      stableVisibilityObjectStylesRef.current,
      style.objectStyles,
    )
  ) {
    stableVisibilityObjectStylesRef.current = style.objectStyles;
  }
  const visibilityObjectStyles = stableVisibilityObjectStylesRef.current;

  const visibleScene = useMemo(
    () =>
      visibleSceneForComponents(
        scene,
        {
          atoms: true,
          bonds: componentVisibility.bonds,
          boundaryAtoms: componentVisibility.boundaryAtoms,
          oneHopBondedAtoms: componentVisibility.oneHopBondedAtoms,
          polyhedra: componentVisibility.polyhedra,
          unitCell: true,
        },
        visibilityObjectStyles,
      ),
    [
      componentVisibility.bonds,
      componentVisibility.boundaryAtoms,
      componentVisibility.oneHopBondedAtoms,
      componentVisibility.polyhedra,
      scene,
      visibilityObjectStyles,
    ],
  );

  const elementColorOverrides = useMemo(
    () =>
      scene
        ? elementColorOverridesForStyle(scene.atoms, {
            ...style,
            colorScheme: style.colorScheme,
            colorSchemeMode: style.colorSchemeMode,
            customColormap: style.customColormap,
            distinguishSimilarColors: style.distinguishSimilarColors,
          })
        : undefined,
    [
      scene,
      style.colorScheme,
      style.colorSchemeMode,
      style.customColormap,
      style.distinguishSimilarColors,
    ],
  );
  const legendColorScheme = baseColorSchemeForStyle(style);
  const legendEntries = useMemo(
    () => deriveElementLegendEntries(scene, legendColorScheme, elementColorOverrides),
    [elementColorOverrides, legendColorScheme, scene],
  );

  const setStyle = useCallback<Dispatch<SetStateAction<StyleState>>>(
    (action) => {
      store.update((current) => {
        const nextStyle =
          typeof action === "function" ? action(current.figure.style) : action;
        if (nextStyle === current.figure.style) {
          return current;
        }
        return {
          ...current,
          figure: {
            ...current.figure,
            style: nextStyle,
          },
        };
      });
    },
    [store],
  );

  const setPreviewMeshQuality = useCallback(
    (nextQuality: MeshQuality) => {
      store.update((current) => ({
        ...current,
        previewSettings: updatePreviewMeshQuality(
          current.previewSettings,
          nextQuality,
        ),
      }));
    },
    [store],
  );

  const setUnitCellLineStyle = useCallback(
    (nextUnitCellLineStyle: UnitCellLineStyle) => {
      store.update((current) => ({
        ...current,
        figure: {
          ...current.figure,
          display: {
            ...current.figure.display,
            unitCellLineStyle: nextUnitCellLineStyle,
          },
        },
      }));
    },
    [store],
  );

  const setStructureLineWidth = useCallback<
    Dispatch<SetStateAction<StructureLineWidthState>>
  >(
    (action) => {
      store.update((current) => {
        const nextStructureLineWidth =
          typeof action === "function"
            ? action(current.figure.display.structureLineWidth)
            : action;
        return {
          ...current,
          figure: {
            ...current.figure,
            display: {
              ...current.figure.display,
              structureLineWidth: nextStructureLineWidth,
            },
          },
        };
      });
    },
    [store],
  );

  const setShowCrystalAxisLabels = useCallback(
    (nextShowCrystalAxisLabels: boolean) => {
      store.update((current) => ({
        ...current,
        figure: {
          ...current.figure,
          display: {
            ...current.figure.display,
            showCrystalAxisLabels: nextShowCrystalAxisLabels,
          },
        },
      }));
    },
    [store],
  );

  useEffect(() => {
    const previousSelection = colorSchemeSelectionRef.current;
    const changedToPreset =
      style.colorSchemeMode === "preset" &&
      (previousSelection.colorSchemeMode !== "preset" ||
        previousSelection.colorScheme !== style.colorScheme);

    colorSchemeSelectionRef.current = {
      colorScheme: style.colorScheme,
      colorSchemeMode: style.colorSchemeMode,
    };
    if (changedToPreset) closeActiveColorPicker();
  }, [closeActiveColorPicker, style.colorScheme, style.colorSchemeMode]);

  const handleComponentVisibilityChange = useCallback(
    async (key: keyof ComponentVisibilityState, value: boolean) => {
      if (
        value &&
        (key === "bonds" || key === "polyhedra" || key === "oneHopBondedAtoms") &&
        connectivityStatus !== "ready"
      ) {
        const succeeded = await requestConnectivity(key);
        if (!succeeded) return;
      }

      store.update((current) => {
        let nextObjectStyles = current.figure.style.objectStyles;
        if (value && key === "atoms") {
          nextObjectStyles = clearObjectStyleProperty(nextObjectStyles, "visible");
        }
        if (value && key === "bonds") {
          nextObjectStyles = clearBondStyleProperty(nextObjectStyles, "visible");
        }

        return {
          ...current,
          figure: {
            ...current.figure,
            display: {
              ...current.figure.display,
              visibility: {
                ...current.figure.display.visibility,
                [key]: value,
              },
            },
            style:
              nextObjectStyles === current.figure.style.objectStyles
                ? current.figure.style
                : {
                    ...current.figure.style,
                    objectStyles: nextObjectStyles,
                  },
          },
        };
      });
    },
    [connectivityStatus, requestConnectivity, store],
  );

  const handleComponentOpacityChange = useCallback(
    (key: keyof ComponentOpacityState, value: number) => {
      store.update((current) => {
        const nextStyle =
          key === "atoms"
            ? {
                ...current.figure.style,
                objectStyles: clearObjectStyleProperty(
                  current.figure.style.objectStyles,
                  "opacity",
                ),
              }
            : current.figure.style;

        return {
          ...current,
          figure: {
            ...current.figure,
            display: {
              ...current.figure.display,
              opacity: {
                ...current.figure.display.opacity,
                [key]: value,
              },
            },
            style: nextStyle,
          },
        };
      });
    },
    [store],
  );

  const handleComponentOpacityReset = useCallback(() => {
    store.update((current) => ({
      ...current,
      figure: {
        ...current.figure,
        display: {
          ...current.figure.display,
          opacity: createDefaultComponentOpacity(),
        },
        style: {
          ...current.figure.style,
          objectStyles: clearObjectStyleProperty(
            current.figure.style.objectStyles,
            "opacity",
          ),
        },
      },
    }));
  }, [store]);

  const handleFogAffectsUnitCellChange = useCallback(
    (fogAffectsUnitCell: boolean) => {
      setStyle((current) => ({ ...current, fogAffectsUnitCell }));
    },
    [setStyle],
  );

  const handleDistinguishSimilarColorsChange = useCallback(
    (distinguishSimilarColors: boolean) => {
      setStyle((current) => ({ ...current, distinguishSimilarColors }));
    },
    [setStyle],
  );

  const handleLegendElementColorChange = useCallback(
    (element: string, color: string) => {
      setStyle((current) => {
        const draft = scene
          ? createCustomColormapFromStyle(scene.atoms, current)
          : current.customColormap ?? createCustomColormapFromStyle([], current);
        const objectStyles = scene
          ? clearAtomOverridePropertyForElement(
              current.objectStyles,
              scene.atoms,
              element,
              "color",
            )
          : current.objectStyles;

        return {
          ...current,
          colorSchemeMode: "custom",
          colorScheme: draft.baseColorScheme,
          customColormap: {
            baseColorScheme: draft.baseColorScheme,
            elements: { ...draft.elements, [element]: color },
          },
          objectStyles,
        };
      });
    },
    [scene, setStyle],
  );

  const hideAtom = useCallback(
    (atomId: string) => {
      setStyle((current) => ({
        ...current,
        objectStyles: setAtomOverrideProperty(
          current.objectStyles,
          atomId,
          "visible",
          false,
        ),
      }));
    },
    [setStyle],
  );

  const handleBondFamilyVisibilityChange = useCallback(
    (familyKey: string, visible: boolean) => {
      setStyle((current) => ({
        ...current,
        objectStyles: setBondFamilyVisible(
          current.objectStyles,
          familyKey,
          visible,
        ),
      }));
    },
    [setStyle],
  );

  const setBondVisible = useCallback(
    (bond: SceneSpec["bonds"][number], visible: boolean) => {
      setStyle((current) => ({
        ...current,
        objectStyles: setBondRelationVisible(
          current.objectStyles,
          bond,
          visible,
        ),
      }));
    },
    [setStyle],
  );

  return {
    componentOpacity,
    componentVisibility,
    elementColorOverrides,
    handleBondFamilyVisibilityChange,
    handleComponentOpacityChange,
    handleComponentOpacityReset,
    handleComponentVisibilityChange,
    handleDistinguishSimilarColorsChange,
    handleFogAffectsUnitCellChange,
    handleLegendElementColorChange,
    hideAtom,
    legendColorScheme,
    legendEntries,
    previewMeshQuality,
    setBondVisible,
    setPreviewMeshQuality,
    setShowCrystalAxisLabels,
    setStructureLineWidth,
    setStyle,
    setUnitCellLineStyle,
    showCrystalAxisLabels,
    structureLineWidth,
    style,
    unitCellLineStyle,
    visibleScene,
  };
}
