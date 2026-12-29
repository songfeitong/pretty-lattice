import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test } from "bun:test";

import { AppearanceSettingsSection } from "../src/app/inspector/settings/AppearanceSettingsSection";

describe("AppearanceSettingsSection", () => {
  test("keeps Distinguish similar colors switch enabled and reflects state in custom color mode", () => {
    const toggled: boolean[] = [];

    render(
      <AppearanceSettingsSection
        distinguishSimilarColors={true}
        fogAffectsUnitCell={false}
        isCustomColorScheme={true}
        lightStrength={1}
        showCrystalAxisLabels={true}
        structureLineWidth={{ polyhedra: 1, unitCell: 1 }}
        unitCellLineStyle="solid"
        onDistinguishSimilarColorsChange={(checked) => {
          toggled.push(checked);
        }}
        onFogAffectsUnitCellChange={() => {}}
        onLightStrengthChange={() => {}}
        onShowCrystalAxisLabelsChange={() => {}}
        onStructureLineWidthChange={() => {}}
        onUnitCellLineStyleChange={() => {}}
      />,
    );

    const toggle = screen.getByRole("switch", {
      name: "Distinguish similar colors",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect((toggle as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(toggle);
    expect(toggled).toEqual([false]);
  });
});
