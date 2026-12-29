import { describe, expect, test } from "bun:test";
import type { Dispatch, SetStateAction } from "react";

import type { AtomSpec, SceneSpec } from "../src/api/scene";
import { createAtomAppearanceEditor } from "../src/app/inspector/atomAppearanceEditor";
import {
  createCustomColormapFromStyle,
  createDefaultStyle,
  resolveAtomRadiusForStyle,
  setAtomOverrideProperty,
  setElementOverrideProperty,
  type StyleState,
} from "../src/model";
import { resolveFigureSpec } from "../src/model/figureSpecResolver";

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

  test("Bug #1: preserves imported vdw element and site radius overrides when editing another site in GUI", () => {
    const atoms = [
      atom("Ti-0", 0, "Ti"),
      atom("O-1", 1, "O"),
      atom("O-2", 2, "O"),
    ];
    const scene: SceneSpec = {
      atoms,
      bondAlgorithm: "crystal-nn",
      bondFamilies: [],
      bonds: [],
      cell: {
        vectors: [
          [4, 0, 0],
          [0, 4, 0],
          [0, 0, 4],
        ],
      },
      connectivity: "ready",
      polyhedra: [],
      summary: {
        atomCount: atoms.length,
        cell: {
          a: "4.00",
          alpha: "90.00",
          b: "4.00",
          beta: "90.00",
          c: "4.00",
          gamma: "90.00",
        },
        formula: "TiO2",
        symmetry: {
          available: false,
          crystalSystem: null,
          latticeSystem: null,
          pointGroup: null,
          pointGroupSchoenflies: null,
          spaceGroup: null,
          spaceGroupNumber: null,
        },
      },
    };

    const resolved = resolveFigureSpec(scene, {
      atoms: {
        elements: {
          Ti: { radiusAngstrom: 0.95 },
        },
        radiusModel: "vdw",
        radiusScale: 0.5,
        sites: {
          "O-1": { radiusAngstrom: 0.42 },
        },
      },
    });
    let currentStyle = resolved.figure.style;
    expect(currentStyle.atomRadiusModel).toBe("vdw");
    expect(resolveAtomRadiusForStyle(atoms[0]!, currentStyle)).toBe(0.95);
    expect(resolveAtomRadiusForStyle(atoms[1]!, currentStyle)).toBe(0.42);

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

    // Editing another site transitions atomRadiusModel from "vdw" to "custom"
    editor.setAtomRadius(atoms[2]!, 0.61);

    expect(currentStyle.atomRadiusModel).toBe("custom");
    expect(currentStyle.objectStyles.customRadiusBaseModel).toBe("vdw");
    expect(currentStyle.objectStyles.customRadiusPreviousScale).toBe(50);
    // Previously imported element & site radius overrides MUST survive intact!
    expect(currentStyle.objectStyles.elementOverrides.Ti?.radius).toBe(0.95);
    expect(currentStyle.objectStyles.atomOverrides["O-1"]?.radius).toBe(0.42);
    expect(currentStyle.objectStyles.atomOverrides["O-2"]?.radius).toBe(0.61);
    expect(resolveAtomRadiusForStyle(atoms[0]!, currentStyle)).toBe(0.95);
    expect(resolveAtomRadiusForStyle(atoms[1]!, currentStyle)).toBe(0.42);
    expect(resolveAtomRadiusForStyle(atoms[2]!, currentStyle)).toBe(0.61);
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
