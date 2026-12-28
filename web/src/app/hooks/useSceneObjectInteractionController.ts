import { useCallback, useEffect, useMemo } from "react";

import {
  writeSelectionActivation,
  type SelectionActivation,
} from "@/selection/selectionActivationPreference";

import type { SceneSpec } from "../../api/scene";
import { inspectedBondInfoForId, type ComponentVisibilityState } from "../../model";
import { ATOM_HIGHLIGHT_PULSE_MS } from "../../scene/atomHighlight";
import { inspectedAtomInfoForId } from "../atomInspector";
import type { InspectorSidebarTab } from "../inspector/InspectorSidebar";
import type { ObjectsPanelTab } from "../inspector/ObjectsPanel";
import {
  useFigureWorkspaceSelector,
  useFigureWorkspaceStore,
  type InspectedSceneObject,
} from "../state/figureWorkspaceStore";
import { useHideSelectedObjectShortcut } from "./useHideSelectedObjectShortcut";
import type {
  ConnectivityIntent,
  ConnectivityStatus,
} from "./useStructurePreview";

interface SceneObjectInteractionControllerOptions {
  closeActiveColorPicker: () => void;
  componentVisibility: ComponentVisibilityState;
  connectivityStatus: ConnectivityStatus;
  hideAtom: (atomId: string) => void;
  requestConnectivity: (intent?: ConnectivityIntent) => Promise<boolean>;
  setBondVisible: (bond: SceneSpec["bonds"][number], visible: boolean) => void;
  visibleScene: SceneSpec | null;
}

export function useSceneObjectInteractionController({
  closeActiveColorPicker,
  componentVisibility,
  connectivityStatus,
  hideAtom,
  requestConnectivity,
  setBondVisible,
  visibleScene,
}: SceneObjectInteractionControllerOptions) {
  const store = useFigureWorkspaceStore();
  const isInspectorOpen = useFigureWorkspaceSelector(
    store,
    (state) => state.isInspectorOpen,
  );
  const activeInspectorTab = useFigureWorkspaceSelector(
    store,
    (state) => state.activeInspectorTab,
  );
  const activeObjectsTab = useFigureWorkspaceSelector(
    store,
    (state) => state.activeObjectsTab,
  );
  const inspectedSceneObject = useFigureWorkspaceSelector(
    store,
    (state) => state.inspectedSceneObject,
  );
  const selectionActivation = useFigureWorkspaceSelector(
    store,
    (state) => state.selectionActivation,
  );
  const pulsedSceneObject = useFigureWorkspaceSelector(
    store,
    (state) => state.pulsedSceneObject,
  );
  const atomLocateRequest = useFigureWorkspaceSelector(
    store,
    (state) => state.atomLocateRequest,
  );
  const bondLocateRequest = useFigureWorkspaceSelector(
    store,
    (state) => state.bondLocateRequest,
  );
  const bondObjectsResetToken = useFigureWorkspaceSelector(
    store,
    (state) => state.bondObjectsResetToken,
  );

  const inspectedAtomId =
    inspectedSceneObject?.kind === "atom" ? inspectedSceneObject.id : null;
  const inspectedBondId =
    inspectedSceneObject?.kind === "bond" ? inspectedSceneObject.id : null;
  const inspectedAtomInfo = useMemo(
    () => inspectedAtomInfoForId(visibleScene, inspectedAtomId),
    [inspectedAtomId, visibleScene],
  );
  const inspectedBondInfo = useMemo(
    () => inspectedBondInfoForId(visibleScene, inspectedBondId),
    [inspectedBondId, visibleScene],
  );

  const clearSelection = useCallback(() => {
    store.update((current) =>
      current.inspectedSceneObject === null
        ? current
        : { ...current, inspectedSceneObject: null },
    );
  }, [store]);

  useEffect(() => {
    if (!pulsedSceneObject) return;
    const timeout = window.setTimeout(() => {
      store.update((current) =>
        current.pulsedSceneObject?.token === pulsedSceneObject.token
          ? { ...current, pulsedSceneObject: null }
          : current,
      );
    }, ATOM_HIGHLIGHT_PULSE_MS);
    return () => window.clearTimeout(timeout);
  }, [pulsedSceneObject, store]);

  useEffect(() => {
    if (!inspectedSceneObject) return;
    const selectionStillExists =
      inspectedSceneObject.kind === "atom"
        ? componentVisibility.atoms && inspectedAtomInfo !== null
        : componentVisibility.bonds && inspectedBondInfo !== null;
    if (!visibleScene || !selectionStillExists) clearSelection();
  }, [
    clearSelection,
    componentVisibility.atoms,
    componentVisibility.bonds,
    inspectedAtomInfo,
    inspectedBondInfo,
    inspectedSceneObject,
    visibleScene,
  ]);

  const handleAtomInspect = useCallback(
    (atomId: string | null) => {
      const nextSelection: InspectedSceneObject = atomId
        ? { kind: "atom", id: atomId }
        : null;
      store.update((current) => ({
        ...current,
        atomLocateRequest:
          atomId &&
          current.isInspectorOpen &&
          current.activeInspectorTab === "objects" &&
          current.activeObjectsTab === "atoms"
            ? {
                atomId,
                token: (current.atomLocateRequest?.token ?? 0) + 1,
              }
            : current.atomLocateRequest,
        inspectedSceneObject: nextSelection,
        pulsedSceneObject: null,
      }));
    },
    [store],
  );

  const handleBondInspect = useCallback(
    (bondId: string | null) => {
      const nextSelection: InspectedSceneObject = bondId
        ? { kind: "bond", id: bondId }
        : null;
      store.update((current) => ({
        ...current,
        bondLocateRequest:
          bondId &&
          current.isInspectorOpen &&
          current.activeInspectorTab === "objects" &&
          current.activeObjectsTab === "bonds"
            ? {
                bondId,
                token: (current.bondLocateRequest?.token ?? 0) + 1,
              }
            : current.bondLocateRequest,
        inspectedSceneObject: nextSelection,
        pulsedSceneObject: null,
      }));
    },
    [store],
  );

  const handlePulse = useCallback(
    (kind: "atom" | "bond", id: string) => {
      store.update((current) => {
        const inspected = current.inspectedSceneObject;
        if (inspected?.kind === kind && inspected.id === id) {
          return current;
        }
        return {
          ...current,
          inspectedSceneObject: null,
          pulsedSceneObject: {
            id,
            kind,
            token: (current.pulsedSceneObject?.token ?? 0) + 1,
          },
        };
      });
    },
    [store],
  );

  const handleInspectorOpenChange = useCallback(
    (isOpen: boolean) => {
      if (!isOpen) closeActiveColorPicker();
      store.update((current) => ({ ...current, isInspectorOpen: isOpen }));
    },
    [closeActiveColorPicker, store],
  );

  const handleActiveInspectorTabChange = useCallback(
    (tab: InspectorSidebarTab) => {
      closeActiveColorPicker();
      store.update((current) => ({ ...current, activeInspectorTab: tab }));
    },
    [closeActiveColorPicker, store],
  );

  const handleActiveObjectsTabChange = useCallback(
    (tab: ObjectsPanelTab) => {
      closeActiveColorPicker();
      store.update((current) => ({ ...current, activeObjectsTab: tab }));
      if (tab === "bonds" && connectivityStatus !== "ready") {
        void requestConnectivity("objects");
      }
    },
    [closeActiveColorPicker, connectivityStatus, requestConnectivity, store],
  );

  const handleSelectionActivationChange = useCallback(
    (activation: SelectionActivation) => {
      writeSelectionActivation(activation);
      store.update((current) => ({
        ...current,
        selectionActivation: activation,
      }));
    },
    [store],
  );

  const handleLocateAtomInObjects = useCallback(
    (atomId: string) => {
      closeActiveColorPicker();
      store.update((current) => ({
        ...current,
        activeInspectorTab: "objects",
        activeObjectsTab: "atoms",
        atomLocateRequest: {
          atomId,
          token: (current.atomLocateRequest?.token ?? 0) + 1,
        },
        isInspectorOpen: true,
      }));
    },
    [closeActiveColorPicker, store],
  );

  const handleLocateBondInObjects = useCallback(
    (bondId: string) => {
      closeActiveColorPicker();
      store.update((current) => ({
        ...current,
        activeInspectorTab: "objects",
        activeObjectsTab: "bonds",
        bondLocateRequest: {
          bondId,
          token: (current.bondLocateRequest?.token ?? 0) + 1,
        },
        isInspectorOpen: true,
      }));
    },
    [closeActiveColorPicker, store],
  );

  const handleHideAtom = useCallback(
    (atomId: string) => {
      hideAtom(atomId);
      clearSelection();
    },
    [clearSelection, hideAtom],
  );

  const handleBondVisibilityChange = useCallback(
    (bond: SceneSpec["bonds"][number], visible: boolean) => {
      setBondVisible(bond, visible);
      if (!visible) clearSelection();
    },
    [clearSelection, setBondVisible],
  );

  const handleHideBond = useCallback(
    (bond: SceneSpec["bonds"][number]) => {
      handleBondVisibilityChange(bond, false);
    },
    [handleBondVisibilityChange],
  );

  const handleAtomLocateRequestHandled = useCallback(
    (token: number) => {
      store.update((current) =>
        current.atomLocateRequest?.token === token
          ? { ...current, atomLocateRequest: null }
          : current,
      );
    },
    [store],
  );

  const handleBondLocateRequestHandled = useCallback(
    (token: number) => {
      store.update((current) =>
        current.bondLocateRequest?.token === token
          ? { ...current, bondLocateRequest: null }
          : current,
      );
    },
    [store],
  );

  const handleAtomPulse = useCallback(
    (atomId: string) => {
      handlePulse("atom", atomId);
    },
    [handlePulse],
  );

  const handleBondPulse = useCallback(
    (bondId: string) => {
      handlePulse("bond", bondId);
    },
    [handlePulse],
  );

  useHideSelectedObjectShortcut({
    onHideAtom: handleHideAtom,
    onHideBond: handleHideBond,
    selectedAtomId: inspectedAtomInfo?.canonicalAtom.siteId ?? null,
    selectedBond: inspectedBondInfo?.bond ?? null,
  });

  return {
    activeInspectorTab,
    activeObjectsTab,
    atomLocateRequest,
    bondLocateRequest,
    bondObjectsResetToken,
    clearSelection,
    handleActiveInspectorTabChange,
    handleActiveObjectsTabChange,
    handleAtomInspect,
    handleAtomLocateRequestHandled,
    handleAtomPulse,
    handleBondInspect,
    handleBondLocateRequestHandled,
    handleBondPulse,
    handleBondVisibilityChange,
    handleHideAtom,
    handleHideBond,
    handleInspectorOpenChange,
    handleLocateAtomInObjects,
    handleLocateBondInObjects,
    handleSelectionActivationChange,
    inspectedAtomId,
    inspectedAtomInfo,
    inspectedBondId,
    inspectedBondInfo,
    isInspectorOpen,
    pulsedSceneObject,
    selectionActivation,
  };
}
