import { describe, expect, test } from "bun:test";
import type { Dispatch, SetStateAction } from "react";

import type { AtomSpec } from "../src/api/scene";
import { createAtomAppearanceEditor } from "../src/app/inspector/atomAppearanceEditor";
import {
  createCustomColormapFromStyle,
  createDefaultStyle,
  resolveAtomRadiusForStyle,
  setAtomOverrideProperty,
  setElementOverrideProperty,
  type StyleState,
} from "../src/model";

describe("atom appearance editor", () => {
  test("applies an element appearance as one functional update against current style", () => {
    const atoms = [atom("Na-0", 0), atom("Na-1", 1)];
    const initialStyle = createDefaultStyle();
    const customColormap = createCustomColormapFromStyle(atoms, initialStyle);
    const elementOverrides = setElementOverrideProperty(
      initialStyle.objectStyles,
      "Na",
      "opacity",
      73,
    );
    const objectStyles = setAtomOverrideProperty(
      elementOverrides,
      "Na-0",
      "opacity",
      21,
    );
    const currentStyle: StyleState = {
      ...initialStyle,
      colorSchemeMode: "custom",
      colorScheme: customColormap.baseColorScheme,
      customColormap: {
        ...customColormap,
        elements: { ...customColormap.elements, Na: "#123456" },
      },
      objectStyles,
    };
    const updates: SetStateAction<StyleState>[] = [];
    const elementColorChanges: [string, string][] = [];
    const editor = createAtomAppearanceEditor({
      atomOpacity: 100,
      atoms,
      atomsVisible: true,
      onElementColorChange: (element, color) => {
        elementColorChanges.push([element, color]);
      },
      onStyleChange: ((update) => updates.push(update)) as Dispatch<
        SetStateAction<StyleState>
      >,
    });

    editor.applyElementToAllAtoms("Na");

    expect(updates).toHaveLength(1);
    expect(typeof updates[0]).toBe("function");
    expect(elementColorChanges).toEqual([]);
    const update = updates[0];
    if (typeof update !== "function")
      throw new Error("expected functional update");
    const nextStyle = update(currentStyle);
    expect(nextStyle.objectStyles.elementOverrides.Na?.opacity).toBe(73);
    expect(
      nextStyle.objectStyles.atomOverrides["Na-0"]?.opacity,
    ).toBeUndefined();
    expect(nextStyle.customColormap?.elements.Na).toBe("#123456");
  });

  test("consecutive updates on the same editor instance compose functionally without clobbering each other", () => {
    const atoms = [atom("Na-0", 0, "Na"), atom("Cl-1", 1, "Cl")];
    let currentStyle = createDefaultStyle();
    const onStyleChange: Dispatch<SetStateAction<StyleState>> = (update) => {
      currentStyle =
        typeof update === "function" ? update(currentStyle) : update;
    };
    const editor = createAtomAppearanceEditor({
      atomOpacity: 100,
      atoms,
      atomsVisible: true,
      onElementColorChange: () => {},
      onStyleChange,
    });

    editor.setElementOpacity("Na", 70);
    editor.setElementRadius("Na", 0.85);
    editor.setAtomColor(atoms[0]!, "#112233");
    editor.setAtomVisible(atoms[0]!, false);

    expect(currentStyle.objectStyles.elementOverrides.Na?.opacity).toBe(70);
    expect(currentStyle.objectStyles.elementOverrides.Na?.radius).toBe(0.85);
    expect(currentStyle.objectStyles.atomOverrides["Na-0"]?.color).toBe("#112233");
    expect(currentStyle.objectStyles.atomOverrides["Na-0"]?.visible).toBe(false);

    editor.restoreAtomVisibility(atoms[0]!);
    expect(currentStyle.objectStyles.atomOverrides["Na-0"]?.visible).toBeUndefined();
    expect(currentStyle.objectStyles.atomOverrides["Na-0"]?.color).toBe("#112233");
    expect(currentStyle.objectStyles.elementOverrides.Na?.opacity).toBe(70);
    expect(currentStyle.objectStyles.elementOverrides.Na?.radius).toBe(0.85);
  });

  test("keeps customAtomRadii and customColormap.elements sparse when editing a single element or atom", () => {
    const atoms = [atom("Na-0", 0, "Na"), atom("Cl-1", 1, "Cl")];
    let currentStyle: StyleState = {
      ...createDefaultStyle(),
      atomRadius: 50,
      atomRadiusModel: "vdw",
    };
    const expectedClRadius = resolveAtomRadiusForStyle(atoms[1]!, currentStyle);
    const editor = createAtomAppearanceEditor({
      atomOpacity: 100,
      atoms,
      atomsVisible: true,
      onElementColorChange: () => {},
      onStyleChange: (update) => {
        currentStyle =
          typeof update === "function" ? update(currentStyle) : update;
      },
    });

    editor.setElementRadius("Na", 0.9);
    expect(currentStyle.atomRadiusModel).toBe("custom");
    expect(Object.keys(currentStyle.objectStyles.customAtomRadii)).toEqual([]);
    expect(Object.keys(currentStyle.objectStyles.elementOverrides)).toEqual(["Na"]);
    expect(resolveAtomRadiusForStyle(atoms[0]!, currentStyle)).toBe(0.9);
    expect(resolveAtomRadiusForStyle(atoms[1]!, currentStyle)).toBeCloseTo(
      expectedClRadius,
    );

    editor.setAtomColor(atoms[0]!, "#abcdef");
    expect(currentStyle.colorSchemeMode).toBe("custom");
    expect(Object.keys(currentStyle.customColormap?.elements ?? {})).toEqual([]);
    expect(currentStyle.objectStyles.atomOverrides["Na-0"]?.color).toBe("#abcdef");
  });
});

function atom(id: string, siteIndex: number, element = "Na"): AtomSpec {
  return {
    element,
    fractionalPosition: [siteIndex, 0, 0],
    id,
    imageOffset: [0, 0, 0],
    imageReasons: [],
    isPeriodicImage: false,
    position: [siteIndex, 0, 0],
    siteId: id,
    siteIndex,
    visibilityDependencies: [],
    visibilityDependencyGroups: [],
  };
}
