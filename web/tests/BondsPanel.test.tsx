import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import type { SceneSpec } from "../src/api/scene";
import { BondsPanel } from "../src/app/inspector/BondsPanel";
import {
  buildCanonicalAtomByElement,
  createBondAppearanceModel,
} from "../src/app/inspector/bondAppearanceModel";
import {
  createDefaultStyle,
  setBondFamilyVisible,
  setBondRelationVisible,
  type StyleState,
} from "../src/model";
import * as autoDistinctModule from "../src/model/colorSchemes/autoDistinct";
import { MotionProvider } from "../src/motion/MotionProvider";
import { MOTION_STORAGE_KEY } from "../src/motion/motionPreference";

describe("BondsPanel", () => {
  afterEach(() => {
    window.localStorage.clear();
  });
  test("uses atom-style family controls and keeps hidden relations in recovery", async () => {
    const user = userEvent.setup();
    render(<BondsPanelHarness />);

    const family = screen.getByRole("region", { name: "Na–Cl bonds" });
    expect(family.className).toContain("rounded-xl");
    const familyLabel = within(family).getByText("Na").parentElement;
    expect(familyLabel?.className).toContain("font-semibold");
    expect(familyLabel?.className).not.toContain("font-mono");
    expect(within(family).queryByText("2")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Na–Cl radius" }).getAttribute("value")).toBe(
      "0.10",
    );
    expect(screen.getByRole("textbox", { name: "Na–Cl opacity" }).getAttribute("value")).toBe(
      "100",
    );
    for (const input of [
      screen.getByRole("textbox", { name: "Na–Cl radius" }),
      screen.getByRole("textbox", { name: "Na–Cl opacity" }),
    ]) {
      expect(input.className).toContain("justify-self-center");
      expect(input.className).toContain("h-[22px]");
      expect(input.className).toContain("px-1.5");
      expect(input.className).toContain("text-center");
      expect(input.className).not.toContain("text-right");
    }

    await user.click(screen.getByRole("button", { name: "Na:0–Cl:1 visibility" }));
    await waitFor(() => expect(screen.getByText("Hidden bonds").isConnected).toBe(true));
    expect(screen.getByRole("button", { name: "Hidden bonds 1" }).getAttribute("aria-expanded"))
      .toBe("true");
    expect(screen.getByText("Cl:1 (0, 0, 0)").className).toContain("truncate");
    expect(screen.queryByRole("button", { name: "Reset Na–Cl" })).toBeNull();

    const restoreButton = screen.getByRole("button", {
      name: "Restore visibility for Na:0–Cl:1 (0, 0, 0)",
    });
    await user.hover(restoreButton);
    expect((await screen.findByRole("tooltip")).textContent).toBe("Restore visibility");
    await user.click(restoreButton);
    await waitFor(() => expect(screen.queryByText("Hidden bonds")).toBeNull());

    await user.click(screen.getByRole("button", { name: "Na–Cl visibility" }));
    expect(screen.queryByText("Hidden bonds")).toBeNull();
  });

  test("commits family appearance values without persistent length details", async () => {
    const user = userEvent.setup();
    render(<BondsPanelHarness selected={false} />);
    const family = screen.getByRole("region", { name: "Na–Cl bonds" });

    const radius = screen.getByRole("textbox", { name: "Na–Cl radius" });
    await user.clear(radius);
    await user.type(radius, "0.24{Enter}");
    expect(radius.getAttribute("value")).toBe("0.24");

    expect(family.querySelector('[data-slot="bond-family-details"]')).toBeNull();
    expect(screen.queryByText("Bond length")).toBeNull();
  });

  test("clears appearance inputs on focus and restores them on Escape", async () => {
    const user = userEvent.setup();
    render(<BondsPanelHarness selected={false} />);

    for (const name of ["Na–Cl radius", "Na–Cl opacity"]) {
      const input = screen.getByRole("textbox", { name }) as HTMLInputElement;
      const initialValue = input.value;

      await user.click(input);
      expect(input.value).toBe("");
      await user.keyboard("{Escape}");
      expect(input.value).toBe(initialValue);
    }
  });

  test("switches every family row to compact cutoff range controls", async () => {
    render(<BondsPanelHarness cutoffEditing selected />);

    expect(screen.getByText("Min (Å)").isConnected).toBe(true);
    expect(screen.getByText("Max (Å)").isConnected).toBe(true);
    expect(screen.getByRole("textbox", { name: "Minimum cutoff for Na–Cl" }).getAttribute("value"))
      .toBe("0.000");
    expect(screen.getByRole("textbox", { name: "Maximum cutoff for Na–Cl" }).getAttribute("value"))
      .toBe("1.200");
    expect(
      screen.getByRole("textbox", { name: "Maximum cutoff for Na–Cl" }).parentElement?.className,
    ).toContain("bond-family-controls-enter-cutoff");
    expect(
      screen.getByRole("textbox", { name: "Maximum cutoff for Na–Cl" }).className,
    ).toContain("focus-visible:ring-[1px]");
    expect(
      screen.getByRole("textbox", { name: "Maximum cutoff for Na–Cl" }).className,
    ).toContain("text-center");
    expect(screen.queryByRole("textbox", { name: "Na–Cl radius" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Na:0–Cl:1 radius" })).toBeNull();
  });

  test("only unmounts SelectedBondWorkspace when transitionEnd targets the workspace container", async () => {
    const user = userEvent.setup();
    render(<BondsPanelHarness selected />);

    const workspace = document.querySelector<HTMLElement>(
      '[data-slot="selected-bond-workspace"]',
    );
    expect(workspace).not.toBeNull();

    await user.click(screen.getByRole("button", { name: "Na:0–Cl:1 visibility" }));
    await waitFor(() =>
      expect(workspace?.getAttribute("aria-hidden")).toBe("true"),
    );

    // Bubbling child transitionEnd must not prematurely unmount the collapsing workspace.
    const innerContent = workspace?.firstElementChild as HTMLElement;
    fireEvent.transitionEnd(innerContent);
    expect(
      document.querySelector('[data-slot="selected-bond-workspace"]'),
    ).not.toBeNull();

    // Container transitionEnd cleans up the displayed snapshot.
    fireEvent.transitionEnd(workspace!);
    expect(
      document.querySelector('[data-slot="selected-bond-workspace"]'),
    ).toBeNull();
  });

  test("precomputes canonical element map and reuses memoized color overrides", () => {
    const scene = bondScene();
    scene.atoms.unshift({
      ...atom("Na-0-image-1-0-0", "Na", 0),
      isPeriodicImage: true,
      siteId: "Na-0",
    });
    const canonicalByElement = buildCanonicalAtomByElement(scene.atoms);
    expect(canonicalByElement.get("Na")?.id).toBe("Na-0");
    expect(canonicalByElement.get("Cl")?.id).toBe("Cl-1");

    const model = createBondAppearanceModel({
      bondsVisible: true,
      canonicalAtomByElement: canonicalByElement,
      colorOverrides: { Na: "#123456" },
      colorScheme: "vesta-soft",
      scene,
      style: createDefaultStyle(),
    });
    expect(model.resolveElementColor("Na")).toBe("#123456");
    expect(model.resolveAtomColor(scene.atoms[1])).toBe("#123456");
    expect(model.resolveElementColor("Missing")).toBe("#808080");
  });

  test("S3: does not recompute color overrides on unrelated bond edits in a conflict-free scene", async () => {
    const user = userEvent.setup();
    const autoDistinctSpy = spyOn(
      autoDistinctModule,
      "createAutoDistinctElementColorOverrides",
    );

    try {
      render(<BondsPanelHarness selected={false} />);
      // Initial mount computes once (NaCl has zero conflicts -> returns undefined -> memoized as null).
      expect(autoDistinctSpy).toHaveBeenCalledTimes(1);

      const radius = screen.getByRole("textbox", { name: "Na–Cl radius" });
      await user.clear(radius);
      await user.type(radius, "0.24{Enter}");
      expect(radius.getAttribute("value")).toBe("0.24");

      const opacity = screen.getByRole("textbox", { name: "Na–Cl opacity" });
      await user.clear(opacity);
      await user.type(opacity, "75{Enter}");
      expect(opacity.getAttribute("value")).toBe("75");

      // Unrelated radius and opacity edits must never re-run autoDistinct calculation.
      expect(autoDistinctSpy).toHaveBeenCalledTimes(1);
    } finally {
      autoDistinctSpy.mockRestore();
    }
  });

  test("S4: clears SelectedBondWorkspace immediately under Reduced Motion without waiting for transitionend, and handles transitionCancel under full motion", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(MOTION_STORAGE_KEY, "reduce");

    const { unmount } = render(
      <MotionProvider>
        <BondsPanelHarness selected />
      </MotionProvider>,
    );

    expect(
      document.querySelector('[data-slot="selected-bond-workspace"]'),
    ).not.toBeNull();

    await user.click(screen.getByRole("button", { name: "Na:0–Cl:1 visibility" }));
    // Under reduced motion, collapsed workspace clears immediately with no transitionend event.
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="selected-bond-workspace"]'),
      ).toBeNull(),
    );
    unmount();

    // Under full motion, transitionCancel on the container also cleans up the snapshot.
    window.localStorage.setItem(MOTION_STORAGE_KEY, "full");
    render(
      <MotionProvider>
        <BondsPanelHarness selected />
      </MotionProvider>,
    );
    const workspace = document.querySelector<HTMLElement>(
      '[data-slot="selected-bond-workspace"]',
    );
    expect(workspace).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Na:0–Cl:1 visibility" }));
    await waitFor(() =>
      expect(workspace?.getAttribute("aria-hidden")).toBe("true"),
    );
    fireEvent.transitionCancel(workspace!);
    expect(
      document.querySelector('[data-slot="selected-bond-workspace"]'),
    ).toBeNull();
  });
});

function BondsPanelHarness({ cutoffEditing = false, selected = true }: {
  cutoffEditing?: boolean;
  selected?: boolean;
}) {
  const [scene] = useState(bondScene);
  const [style, setStyle] = useState<StyleState>(createDefaultStyle());
  const [selectedBondId, setSelectedBondId] = useState<string | null>(
    selected ? "bond:one" : null,
  );
  return (
    <BondsPanel
      bondLocateRequest={null}
      bondOpacity={100}
      bondsVisible
      cutoffDrafts={cutoffEditing ? {
        "Na|Cl": {
          initialOverride: false,
          maxText: "1.200",
          minText: "0.000",
          pendingRemoval: false,
        },
      } : {}}
      cutoffEditing={cutoffEditing}
      invalidCutoffFeedbackPhase={null}
      invalidCutoffFields={new Set()}
      isSceneLoading={false}
      onBondLocateRequestHandled={() => {}}
      onBondVisibilityChange={(bond, visible) => {
        setStyle((current) => ({
          ...current,
          objectStyles: setBondRelationVisible(current.objectStyles, bond, visible),
        }));
        if (!visible) setSelectedBondId(null);
      }}
      onCutoffDraftChange={() => {}}
      onCutoffEditorKeyDown={() => {}}
      onCutoffRestoreToggle={() => {}}
      onFamilyVisibilityChange={(familyKey, visible) =>
        setStyle((current) => ({
          ...current,
          objectStyles: setBondFamilyVisible(
            current.objectStyles,
            familyKey,
            visible,
          ),
        }))
      }
      onStyleChange={setStyle}
      resetToken={0}
      scene={scene}
      selectedBondId={selectedBondId}
      style={style}
    />
  );
}

function bondScene(): SceneSpec {
  return {
    atoms: [atom("Na-0", "Na", 0), atom("Cl-1", "Cl", 1)],
    bondAlgorithm: "crystal-nn",
    bondFamilies: [{ elements: ["Na", "Cl"], key: "Na|Cl", minLength: 1, maxLength: 1.2 }],
    bonds: [bond("bond:one", 1), bond("bond:two", 1.2)],
    cell: { vectors: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] },
    connectivity: "ready",
    polyhedra: [],
    summary: {
      atomCount: 2,
      cell: { a: "1", alpha: "90", b: "1", beta: "90", c: "1", gamma: "90" },
      formula: "NaCl",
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
}

function atom(id: string, element: string, siteIndex: number): SceneSpec["atoms"][number] {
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

function bond(id: string, length: number): SceneSpec["bonds"][number] {
  return {
    endAtomIndex: 1,
    endImageOffset: [0, 0, 0],
    endSiteId: "Cl-1",
    familyKey: "Na|Cl",
    id,
    length,
    relationId: "relation:shared",
    relativeImageOffset: [0, 0, 0],
    startAtomIndex: 0,
    startImageOffset: [0, 0, 0],
    startSiteId: "Na-0",
    visibilityDependencies: [],
    visibilityDependencyGroups: [],
  };
}
