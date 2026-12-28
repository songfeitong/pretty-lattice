import { describe, expect, test } from "bun:test";

import {
  DEFAULT_DRAG_SENSITIVITY,
  DEFAULT_LIGHT_STRENGTH,
  DEFAULT_MOUSE_INERTIA,
  clampDragSensitivity,
  clampLightStrength,
  clampViewScale,
  createDefaultFigureDocumentState,
  createDefaultPreviewSettingsState,
  dragSensitivityToSliderPosition,
  formatDragSensitivityPercent,
  formatLightStrengthPercent,
  formatZoomPercent,
  lightStrengthToSliderPosition,
  parseDragSensitivityPercentInput,
  parseLightStrengthPercentInput,
  parseZoomPercentInput,
  setFigureLightStrength,
  setPreviewDragSensitivity,
  setPreviewInteractionLocked,
  setPreviewInteractionMode,
  setPreviewMeshQuality,
  setPreviewMouseInertia,
  setPreviewShowFpsOverlay,
  sliderPositionToDragSensitivity,
  sliderPositionToLightStrength,
  sliderPositionToViewScale,
  snapDragSensitivitySliderPosition,
  snapLightStrengthSliderPosition,
  snapZoomSliderPosition,
  viewScaleToSliderPosition,
} from "../src/model";
import { createDefaultCrystalCameraState } from "../src/scene/crystalCamera";

describe("preview settings and view state", () => {
  test("defaults to Trackball at fitted zoom with unlocked interaction", () => {
    expect(DEFAULT_DRAG_SENSITIVITY).toBe(1);
    expect(DEFAULT_MOUSE_INERTIA).toBe(true);
    expect(createDefaultPreviewSettingsState()).toEqual({
      dragSensitivity: DEFAULT_DRAG_SENSITIVITY,
      interactionLocked: false,
      interactionMode: "trackball",
      mouseInertia: DEFAULT_MOUSE_INERTIA,
      previewMeshQuality: "medium",
      showFpsOverlay: false,
    });
  });

  test("updates preview settings cleanly without mutating previous snapshots", () => {
    const initial = createDefaultPreviewSettingsState();
    const updated = setPreviewShowFpsOverlay(
      setPreviewMeshQuality(
        setPreviewMouseInertia(
          setPreviewDragSensitivity(
            setPreviewInteractionLocked(
              setPreviewInteractionMode(initial, "orbit"),
              true,
            ),
            2,
          ),
          false,
        ),
        "low",
      ),
      true,
    );

    expect(updated).toEqual({
      dragSensitivity: 2,
      interactionLocked: true,
      interactionMode: "orbit",
      mouseInertia: false,
      previewMeshQuality: "low",
      showFpsOverlay: true,
    });
    expect(initial.interactionMode).toBe("trackball");
  });

  test("round-trips canonical FigureDocumentState through JSON identically", () => {
    const camera = createDefaultCrystalCameraState([
      [4, 0, 0],
      [0, 4, 0],
      [0, 0, 4],
    ]);
    const doc = createDefaultFigureDocumentState(null, camera);
    doc.bonding = {
      customProfile: {
        baseAlgorithm: "crystal-nn",
        cutoffOverrides: { "Na|Cl": { max: 3.1, min: 1.8 } },
      },
      mode: "custom",
    };
    doc.style.colorSchemeMode = "custom";
    doc.style.customColormap = {
      baseColorScheme: "vesta-soft",
      elements: { Na: "#123456" },
    };
    doc.style.objectStyles.bondFamilyOverrides["Na|Cl"] = {
      opacity: 70,
      radius: 0.14,
      visible: false,
    };
    doc.style.objectStyles.bondOverrides["relation:Na-0:Cl-1"] = {
      visible: false,
    };
    doc.lighting = setFigureLightStrength(doc.lighting, 1.4);

    const roundTripped = JSON.parse(JSON.stringify(doc));
    expect(roundTripped).toEqual(doc);
  });

  test("clamps zoom at the shared 20 to 500 percent bounds", () => {
    expect(clampViewScale(0.1)).toBe(0.2);
    expect(clampViewScale(6)).toBe(5);
    expect(clampViewScale(Number.NaN)).toBe(1);
  });

  test("clamps drag sensitivity at the shared bounds", () => {
    expect(clampDragSensitivity(0.1)).toBe(0.5);
    expect(clampDragSensitivity(4)).toBe(2);
    expect(clampDragSensitivity(Number.NaN)).toBe(DEFAULT_DRAG_SENSITIVITY);
    expect(
      setPreviewDragSensitivity(createDefaultPreviewSettingsState(), 2)
        .dragSensitivity,
    ).toBe(2);
  });

  test("clamps light strength at the shared bounds", () => {
    expect(clampLightStrength(0.1)).toBe(0.5);
    expect(clampLightStrength(4)).toBe(2);
    expect(clampLightStrength(Number.NaN)).toBe(DEFAULT_LIGHT_STRENGTH);
    expect(
      setFigureLightStrength({ strength: DEFAULT_LIGHT_STRENGTH }, 1.5).strength,
    ).toBe(1.5);
  });

  test("maps the logarithmic drag sensitivity slider with 100 percent at the midpoint", () => {
    expect(dragSensitivityToSliderPosition(0.5)).toBeCloseTo(0);
    expect(dragSensitivityToSliderPosition(1)).toBeCloseTo(0.5);
    expect(dragSensitivityToSliderPosition(2)).toBeCloseTo(1);
    expect(sliderPositionToDragSensitivity(0.5)).toBeCloseTo(1);
  });

  test("maps the logarithmic light strength slider with 100 percent at the midpoint", () => {
    expect(lightStrengthToSliderPosition(0.5)).toBeCloseTo(0);
    expect(lightStrengthToSliderPosition(1)).toBeCloseTo(0.5);
    expect(lightStrengthToSliderPosition(2)).toBeCloseTo(1);
    expect(sliderPositionToLightStrength(0.5)).toBeCloseTo(1);
  });

  test("snaps the drag sensitivity slider to 100 percent near the midpoint", () => {
    expect(snapDragSensitivitySliderPosition(0.465)).toBe(0.5);
    expect(snapDragSensitivitySliderPosition(0.535)).toBe(0.5);
    expect(snapDragSensitivitySliderPosition(0.455)).toBe(0.455);
  });

  test("snaps the light strength slider to 100 percent near the midpoint", () => {
    expect(snapLightStrengthSliderPosition(0.465)).toBe(0.5);
    expect(snapLightStrengthSliderPosition(0.535)).toBe(0.5);
    expect(snapLightStrengthSliderPosition(0.455)).toBe(0.455);
  });

  test("parses and formats editable drag sensitivity percentages", () => {
    expect(formatDragSensitivityPercent(1)).toBe("100");
    expect(parseDragSensitivityPercentInput("150")).toBe(1.5);
    expect(parseDragSensitivityPercentInput("200%")).toBe(2);
    expect(parseDragSensitivityPercentInput("20")).toBe(0.5);
    expect(parseDragSensitivityPercentInput("-10")).toBeNull();
    expect(parseDragSensitivityPercentInput("not a number")).toBeNull();
  });

  test("parses and formats editable light strength percentages", () => {
    expect(formatLightStrengthPercent(1)).toBe("100");
    expect(parseLightStrengthPercentInput("150")).toBe(1.5);
    expect(parseLightStrengthPercentInput("200%")).toBe(2);
    expect(parseLightStrengthPercentInput("20")).toBe(0.5);
    expect(parseLightStrengthPercentInput("-10")).toBeNull();
    expect(parseLightStrengthPercentInput("not a number")).toBeNull();
  });

  test("maps the logarithmic slider with 100 percent at the midpoint", () => {
    expect(viewScaleToSliderPosition(0.2)).toBeCloseTo(0);
    expect(viewScaleToSliderPosition(1)).toBeCloseTo(0.5);
    expect(viewScaleToSliderPosition(5)).toBeCloseTo(1);
    expect(sliderPositionToViewScale(0.5)).toBeCloseTo(1);
  });

  test("snaps the zoom slider to 100 percent near the midpoint", () => {
    expect(snapZoomSliderPosition(0.475)).toBe(0.5);
    expect(snapZoomSliderPosition(0.525)).toBe(0.5);
    expect(snapZoomSliderPosition(0.455)).toBe(0.455);
  });

  test("parses and formats editable zoom percentages with clamping for positive values", () => {
    expect(formatZoomPercent(1)).toBe("100");
    expect(parseZoomPercentInput("250")).toBe(2.5);
    expect(parseZoomPercentInput("10%")).toBe(0.2);
    expect(parseZoomPercentInput("700")).toBe(5);
    expect(parseZoomPercentInput("-10")).toBeNull();
    expect(parseZoomPercentInput("0")).toBeNull();
    expect(parseZoomPercentInput("not a number")).toBeNull();
  });
});
