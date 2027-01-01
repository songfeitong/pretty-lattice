import { AlertTriangleIcon, FolderOpen, ImageDown, RefreshCw, RotateCcw } from "lucide-react";
import {
  type DragEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";
import { MotionProvider, useMotion } from "@/motion/MotionProvider";
import { ThemeProvider, useTheme } from "@/theme/ThemeProvider";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { AtomInspectorCard } from "./AtomInspectorCard";
import { BondInspectorCard } from "./BondInspectorCard";
import type { BondCutoffRange, SceneSpec } from "../api/scene";
import {
  LatticeScene,
  previewSafeAreaForViewport,
} from "../scene/LatticeScene";
import { OrientationGizmo } from "../scene/OrientationGizmo";
import {
  CommonControlsPanel,
  type CommonPanelTab,
} from "./controls/commonPanel/CommonControlsPanel";
import { ViewControlRail } from "./controls/ViewControlRail";
import { createCameraInteractionStore } from "../model/cameraInteractionStore";
import {
  ColorPickerRegistryProvider,
  useColorPickerRegistry,
} from "./colorPickerRegistry";
import { createPreviewFpsStore } from "../model/previewFpsStore";
import { useFigureAppearanceController } from "./hooks/useFigureAppearanceController";
import { useFigureExportController } from "./hooks/useFigureExportController";
import { useLockedInteractionFeedback } from "./hooks/useLockedInteractionFeedback";
import { usePreviewCameraCommands } from "./hooks/usePreviewCameraCommands";
import { useSceneObjectInteractionController } from "./hooks/useSceneObjectInteractionController";
import { useStructurePreview } from "./hooks/useStructurePreview";
import type { StructurePreviewErrorKind } from "./hooks/useStructurePreview";
import { ElementLegend } from "./legend/ElementLegend";
import {
  orientationGizmoContainerStyle,
  orientationGizmoSizeForViewport,
  useViewportSize,
} from "./layout/overlayLayout";
import { StructureSummaryCard } from "./panels/StructureSummaryCard";
import {
  InspectorSidebar,
  InspectorToggle,
} from "./inspector/InspectorSidebar";
import {
  FigureWorkspaceProvider,
  useFigureWorkspaceSelector,
  useFigureWorkspaceStore,
} from "./state/figureWorkspaceStore";
import {
  hasPolyhedra,
  previewSafeAreaForInspector,
  sceneOffsetXForInspector,
  type FigureBondingState,
  type FigureDocumentState,
} from "../model";

const EMPTY_BOND_CUTOFF_OVERRIDES: Record<string, BondCutoffRange> = {};

export function App() {
  return (
    <MotionProvider>
      <ThemeProvider>
        <ColorPickerRegistryProvider>
          <FigureWorkspaceProvider>
            <AppContent />
          </FigureWorkspaceProvider>
        </ColorPickerRegistryProvider>
      </ThemeProvider>
    </MotionProvider>
  );
}

function AppContent() {
  const { t } = useTranslation();
  const { resolvedTheme } = useTheme();
  const { reducedMotion } = useMotion();
  const { closeActiveColorPicker } = useColorPickerRegistry();
  const workspaceStore = useFigureWorkspaceStore();
  const activeCommonPanelTab = useFigureWorkspaceSelector(
    workspaceStore,
    (state) => state.activeCommonPanelTab,
  );
  const isStructureSummaryCollapsed = useFigureWorkspaceSelector(
    workspaceStore,
    (state) => state.isStructureSummaryCollapsed,
  );
  const [cameraInteractionStore] = useState(createCameraInteractionStore);
  const [previewFpsStore] = useState(createPreviewFpsStore);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const dragDepthRef = useRef(0);
  const viewportSize = useViewportSize();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const afterWorkspaceResetRef = useRef<(nextScene: SceneSpec | null) => void>(
    () => {},
  );

  const handleResetForNewScene = useCallback(
    (nextScene: SceneSpec | null) => {
      closeActiveColorPicker();
      workspaceStore.resetForNewScene(nextScene);
      afterWorkspaceResetRef.current(nextScene);
    },
    [closeActiveColorPicker, workspaceStore],
  );
  const handleLaunchedSceneLoaded = useCallback(
    (nextScene: SceneSpec, figure: FigureDocumentState) => {
      closeActiveColorPicker();
      workspaceStore.initializeForLaunchedScene(nextScene, figure);
      afterWorkspaceResetRef.current(nextScene);
    },
    [closeActiveColorPicker, workspaceStore],
  );
  const handleResetAll = useCallback(
    (nextScene: SceneSpec) => {
      closeActiveColorPicker();
      workspaceStore.resetAll(nextScene);
      afterWorkspaceResetRef.current(nextScene);
    },
    [closeActiveColorPicker, workspaceStore],
  );
  const handlePreviewCleared = useCallback(() => {
    handleResetForNewScene(null);
  }, [handleResetForNewScene]);
  const handleBondAlgorithmSceneLoaded = useCallback(
    (nextScene: SceneSpec, bonding: FigureBondingState) => {
      closeActiveColorPicker();
      workspaceStore.setBondingState(bonding);
      workspaceStore.pruneObjectStylesForScene(nextScene);
    },
    [closeActiveColorPicker, workspaceStore],
  );

  const {
    bondAlgorithm,
    customBondingProfile,
    connectivityIntent,
    connectivityRetryable,
    connectivityStatus,
    errorKind,
    errorMessage,
    errorTitle,
    handleBondAlgorithmChange,
    handleBondCutoffOverridesChange,
    handleFileChange,
    handleOpenFile,
    handleResetAllSettings,
    requestConnectivity,
    previewStatus,
    scene,
    selectedFileName,
    setErrorMessage,
  } = useStructurePreview({
    onBondAlgorithmSceneLoaded: handleBondAlgorithmSceneLoaded,
    onLaunchedSceneLoaded: handleLaunchedSceneLoaded,
    onPreviewCleared: handlePreviewCleared,
    onResetAll: handleResetAll,
    onResetForNewScene: handleResetForNewScene,
  });
  const appearance = useFigureAppearanceController({
    closeActiveColorPicker,
    connectivityStatus,
    requestConnectivity,
    scene,
  });
  const interaction = useSceneObjectInteractionController({
    closeActiveColorPicker,
    componentVisibility: appearance.componentVisibility,
    connectivityStatus,
    hideAtom: appearance.hideAtom,
    requestConnectivity,
    setBondVisible: appearance.setBondVisible,
    visibleScene: appearance.visibleScene,
  });
  const {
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
    legendColorScheme,
    legendEntries,
    previewMeshQuality,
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
  } = appearance;
  const {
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
  } = interaction;
  const hasVisibleScene = visibleScene !== null;
  const {
    cameraCommand,
    cameraControlsPanelState,
    cameraOrientationRef,
    cameraOrientationVersion,
    handleCameraCommandAnimationActiveChange,
    handleCameraControlsInteractionActiveChange,
    handleCameraOrientationChange,
    handleCameraPrimaryChange,
    handleCameraRollChange,
    handleCameraRollPreviewChange,
    handleCameraRollPreviewStart,
    handleCameraSecondaryChange,
    handleCameraStateChange,
    handleDragSensitivityChange,
    handleGizmoAxisClick,
    handleInteractionLockedChange,
    handleInteractionModeChange,
    handleLightStrengthChange,
    handleMouseInertiaChange,
    handleResetView,
    handleShowFpsOverlayChange,
    isCameraCommandAnimationActive,
    isCameraControlsInteractionActive,
    isCameraRollInteractionActive,
    lightStrength,
    orientationGizmoFrameRequestRef,
    previewSettings,
    requestOrientationGizmoFrame,
    syncCameraAfterWorkspaceReset,
  } = usePreviewCameraCommands({
    cameraInteractionStore,
    previewFpsStore,
    scene,
  });
  const {
    exportError,
    exportProjectedSize,
    exportSettings,
    handleExportFigure,
    handleExportSettingsChange,
    isExporting,
    syncProjectedSizeForExportTab,
  } = useFigureExportController({
    cameraOrientationRef,
    componentOpacity,
    componentVisibility,
    lightStrength,
    scene,
    selectedFileName,
    showCrystalAxisLabels,
    style,
    structureLineWidth,
    unitCellLineStyle,
    visibleScene,
  });
  const {
    handleSceneContextMenuCapture,
    handleScenePointerDownCapture,
    handleScenePointerEndCapture,
    handleScenePointerMoveCapture,
    handleSceneWheelCapture,
    lockedInteractionFeedbackCount,
    resetLockedInteractionFeedback,
    triggerLockedInteractionFeedback,
  } = useLockedInteractionFeedback({
    hasVisibleScene,
    interactionLocked: previewSettings.interactionLocked,
  });

  afterWorkspaceResetRef.current = (nextScene) => {
    syncCameraAfterWorkspaceReset(nextScene);
    resetLockedInteractionFeedback();
  };

  const handleActiveCommonPanelTabChange = useCallback(
    (tab: CommonPanelTab) => {
      closeActiveColorPicker();
      workspaceStore.update((current) => ({
        ...current,
        activeCommonPanelTab: tab,
      }));
    },
    [closeActiveColorPicker, workspaceStore],
  );
  const handleStructureSummaryCollapsedChange = useCallback(
    (isCollapsed: boolean) => {
      workspaceStore.update((current) => ({
        ...current,
        isStructureSummaryCollapsed: isCollapsed,
      }));
    },
    [workspaceStore],
  );
  const previewSafeArea = previewSafeAreaForInspector();
  const sceneOffsetX = sceneOffsetXForInspector(isInspectorOpen, viewportSize.width);
  const effectivePreviewSafeArea = useMemo(
    () => previewSafeAreaForViewport(previewSafeArea, viewportSize.width),
    [previewSafeArea, viewportSize.width],
  );
  const orientationGizmoSize = useMemo(
    () => orientationGizmoSizeForViewport(viewportSize, effectivePreviewSafeArea),
    [effectivePreviewSafeArea, viewportSize],
  );
  const renderPreviewContextMenuContent = () => (
    <ContextMenuContent className="w-36">
      <ContextMenuGroup>
        <ContextMenuItem
          disabled={!scene || previewStatus === "loading"}
          onSelect={handleResetView}
        >
          <RotateCcw aria-hidden="true" />
          {t("actions.resetView")}
        </ContextMenuItem>
      </ContextMenuGroup>
      <ContextMenuSeparator />
      <ContextMenuGroup>
        <ContextMenuItem onSelect={() => fileInputRef.current?.click()}>
          <FolderOpen aria-hidden="true" />
          {t("actions.openFile")}
        </ContextMenuItem>
        <ContextMenuItem
          disabled={!scene || isExporting || previewStatus === "loading"}
          onSelect={() => {
            void handleExportFigure();
          }}
        >
          <ImageDown aria-hidden="true" />
          {t("actions.exportFigure")}
        </ContextMenuItem>
      </ContextMenuGroup>
      <ContextMenuSeparator />
      <ContextMenuGroup>
        <ContextMenuItem
          disabled={!scene || previewStatus === "loading"}
          onSelect={() => {
            void handleResetAllSettings();
          }}
        >
          <RefreshCw aria-hidden="true" />
          {t("actions.resetAll")}
        </ContextMenuItem>
      </ContextMenuGroup>
    </ContextMenuContent>
  );

  const hasDraggedFiles = (event: DragEvent<HTMLElement>) =>
    Array.from(event.dataTransfer?.types ?? []).includes("Files");

  const handleDragEnter = useCallback((event: DragEvent<HTMLElement>) => {
    if (!hasDraggedFiles(event)) {
      return;
    }
    event.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFile(true);
  }, []);

  const handleDragOver = useCallback((event: DragEvent<HTMLElement>) => {
    if (!hasDraggedFiles(event)) {
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "copy";
    }
  }, []);

  const handleDragLeave = useCallback((event: DragEvent<HTMLElement>) => {
    if (dragDepthRef.current === 0 && !hasDraggedFiles(event)) {
      return;
    }
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFile(false);
    }
  }, []);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      if (dragDepthRef.current === 0 && !hasDraggedFiles(event)) {
        return;
      }
      event.preventDefault();
      dragDepthRef.current = 0;
      setIsDraggingFile(false);
      const droppedFile = event.dataTransfer?.files?.[0];
      if (droppedFile) {
        void handleOpenFile(droppedFile);
      }
    },
    [handleOpenFile],
  );

  useEffect(() => {
    const clearDragState = () => {
      if (dragDepthRef.current === 0) {
        return;
      }
      dragDepthRef.current = 0;
      setIsDraggingFile(false);
    };
    window.addEventListener("blur", clearDragState);
    window.addEventListener("dragend", clearDragState);
    return () => {
      window.removeEventListener("blur", clearDragState);
      window.removeEventListener("dragend", clearDragState);
    };
  }, []);

  useEffect(() => {
    if (activeCommonPanelTab !== "export") {
      return;
    }

    syncProjectedSizeForExportTab();
  }, [activeCommonPanelTab, cameraOrientationVersion, syncProjectedSizeForExportTab]);

  return (
    <main
      className="relative h-dvh min-w-80 overflow-hidden bg-background text-foreground"
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        aria-label={t("preview.structureFile")}
        className="hidden"
        tabIndex={-1}
        onChange={(event) => void handleFileChange(event)}
      />

      <ContextMenu>
        <ContextMenuTrigger asChild>
          <section
            className="scene-stage absolute inset-0 transition-transform duration-[260ms] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduced:transition-none"
            style={{ transform: `translateX(${sceneOffsetX}px)` }}
            aria-label={t("preview.crystalStructurePreview")}
            onPointerCancelCapture={handleScenePointerEndCapture}
            onContextMenuCapture={handleSceneContextMenuCapture}
            onPointerDownCapture={handleScenePointerDownCapture}
            onPointerMoveCapture={handleScenePointerMoveCapture}
            onPointerUpCapture={handleScenePointerEndCapture}
            onWheelCapture={handleSceneWheelCapture}
          >
            {visibleScene ? (
              <LatticeScene
                cameraCommand={cameraCommand}
                cameraOrientationRef={cameraOrientationRef}
                onCameraOrientationFrame={requestOrientationGizmoFrame}
                onCameraOrientationChange={handleCameraOrientationChange}
                onCameraCommandAnimationActiveChange={handleCameraCommandAnimationActiveChange}
                onCameraControlsInteractionActiveChange={
                  handleCameraControlsInteractionActiveChange
                }
                onAtomInspect={handleAtomInspect}
                onAtomPulse={handleAtomPulse}
                onBondInspect={handleBondInspect}
                onBondPulse={handleBondPulse}
                onLockedInteractionAttempt={triggerLockedInteractionFeedback}
                cameraInteractionStore={cameraInteractionStore}
                suspendCameraOrientationUpdates={
                  isCameraCommandAnimationActive ||
                  isCameraControlsInteractionActive ||
                  isCameraRollInteractionActive
                }
                interactionLocked={previewSettings.interactionLocked}
                interactionMode={previewSettings.interactionMode}
                selectionActivation={selectionActivation}
                mouseInertia={previewSettings.mouseInertia}
                layoutScene={scene ?? visibleScene}
                safeArea={previewSafeArea}
                scene={visibleScene}
                inspectedAtomId={inspectedAtomId}
                inspectedBondId={inspectedBondId}
                pulseAtomId={
                  pulsedSceneObject?.kind === "atom"
                    ? pulsedSceneObject.id
                    : null
                }
                pulseToken={
                  pulsedSceneObject?.kind === "atom"
                    ? pulsedSceneObject.token
                    : 0
                }
                pulseBondId={
                  pulsedSceneObject?.kind === "bond"
                    ? pulsedSceneObject.id
                    : null
                }
                pulseBondToken={
                  pulsedSceneObject?.kind === "bond"
                    ? pulsedSceneObject.token
                    : 0
                }
                previewMeshQuality={previewMeshQuality}
                reducedMotion={reducedMotion}
                componentOpacity={componentOpacity}
                dragSensitivity={previewSettings.dragSensitivity}
                lightStrength={lightStrength}
                previewFpsStore={previewFpsStore}
                style={style}
                structureLineWidth={structureLineWidth}
                theme={resolvedTheme}
                showAtoms={componentVisibility.atoms}
                showFpsOverlay={previewSettings.showFpsOverlay}
                showUnitCell={componentVisibility.unitCell}
                unitCellLineStyle={unitCellLineStyle}
              />
            ) : (
              <div
                className="grid h-full w-full place-items-center bg-background text-sm text-muted-foreground"
                data-state={previewStatus}
              >
                {previewStatus === "loading" ? (
                  <span className="inline-flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      data-testid="loading-structure-spinner"
                      className="inline-flex size-3 shrink-0 rounded-full border-2 border-muted-foreground/30 border-t-muted-foreground motion-enabled:animate-spin motion-enabled:[animation-duration:450ms]"
                    />
                    {t("preview.loadingStructure")}
                  </span>
                ) : (
                  <div className="flex flex-col items-center gap-1.5 text-center">
                    <span>{t("preview.noStructureLoaded")}</span>
                    <span className="text-xs text-muted-foreground/75">
                      {t("preview.dropStructureHint")}
                    </span>
                  </div>
                )}
              </div>
            )}
          </section>
        </ContextMenuTrigger>
        {renderPreviewContextMenuContent()}
      </ContextMenu>

      {isDraggingFile ? (
        <div
          aria-hidden="true"
          data-testid="structure-drop-overlay"
          className="pointer-events-none absolute inset-3 z-50 grid place-items-center rounded-2xl border border-dashed border-foreground/30 bg-background/80 backdrop-blur-xs"
        >
          <div className="inline-flex items-center gap-2 rounded-full border border-border bg-card/95 px-4 py-2 text-sm font-medium text-foreground shadow-lg shadow-foreground/5">
            <FolderOpen className="size-4 text-muted-foreground" aria-hidden="true" />
            <span>{t("preview.dropStructureToOpen")}</span>
          </div>
        </div>
      ) : null}

      {visibleScene ? (
        <OrientationGizmo
          cameraOrientationRef={cameraOrientationRef}
          cellVectors={visibleScene.cell.vectors}
          className="absolute"
          frameRequestRef={orientationGizmoFrameRequestRef}
          onAxisClick={handleGizmoAxisClick}
          orientationVersion={cameraOrientationVersion}
          showLabels={showCrystalAxisLabels}
          theme={resolvedTheme}
          style={orientationGizmoContainerStyle(effectivePreviewSafeArea, orientationGizmoSize)}
        />
      ) : null}

      {legendEntries.length > 0 ? (
        <ElementLegend
          entries={legendEntries}
          materialPreset={style.materialPreset}
          offsetX={sceneOffsetX}
          onElementColorChange={handleLegendElementColorChange}
          safeArea={previewSafeArea}
        />
      ) : null}

      {inspectedAtomInfo ? (
        <AtomInspectorCard
          colorScheme={legendColorScheme}
          colorOverrides={elementColorOverrides}
          info={inspectedAtomInfo}
          isInspectorOpen={isInspectorOpen}
          onClose={clearSelection}
          onHide={handleHideAtom}
          onLocateInObjects={handleLocateAtomInObjects}
          style={style}
        />
      ) : null}

      {inspectedBondInfo ? (
        <BondInspectorCard
          colorScheme={legendColorScheme}
          colorOverrides={elementColorOverrides}
          info={inspectedBondInfo}
          isInspectorOpen={isInspectorOpen}
          onClose={clearSelection}
          onHide={handleHideBond}
          onLocateInObjects={handleLocateBondInObjects}
          style={style}
        />
      ) : null}

      <div
        className={cn(
          "absolute left-4 top-4 flex w-[296px] max-w-[calc(100vw-2rem)] flex-col gap-4",
          isInspectorOpen ? "max-[760px]:hidden" : null,
        )}
      >
        <StructureSummaryCard
          isCollapsed={isStructureSummaryCollapsed}
          onCollapsedChange={handleStructureSummaryCollapsedChange}
          onOpenStructure={() => fileInputRef.current?.click()}
          previewStatus={previewStatus}
          scene={scene}
          selectedFileName={selectedFileName}
        />

        {scene ? (
          <div>
            <CommonControlsPanel
              activeTab={activeCommonPanelTab}
              cameraState={cameraControlsPanelState}
              cellVectors={scene.cell.vectors}
              componentOpacity={componentOpacity}
              style={style}
              exportProjectedSize={exportProjectedSize ?? undefined}
              componentVisibility={componentVisibility}
              connectivityIntent={connectivityIntent}
              connectivityStatus={connectivityStatus}
              exportError={exportError}
              exportSettings={exportSettings}
              hasPolyhedra={hasPolyhedra(scene)}
              isExporting={isExporting}
              isLoadingStructure={previewStatus === "loading"}
              onActiveTabChange={handleActiveCommonPanelTabChange}
              onCameraPrimaryChange={handleCameraPrimaryChange}
              onCameraRollPreviewChange={handleCameraRollPreviewChange}
              onCameraRollPreviewStart={handleCameraRollPreviewStart}
              onCameraRollChange={handleCameraRollChange}
              onCameraSecondaryChange={handleCameraSecondaryChange}
              onCameraStateChange={handleCameraStateChange}
              onComponentOpacityChange={handleComponentOpacityChange}
              onComponentOpacityReset={handleComponentOpacityReset}
              onExport={handleExportFigure}
              onExportSettingsChange={handleExportSettingsChange}
              onStyleChange={setStyle}
              onComponentVisibilityChange={handleComponentVisibilityChange}
            />
          </div>
        ) : null}
      </div>

      {errorMessage ? (
        <Alert
          className={cn(
            "absolute top-4 z-20 w-[320px] rounded-xl shadow-sm shadow-foreground/5",
            scene ? "left-[386px]" : "left-[328px]",
            "max-[760px]:left-4 max-[760px]:right-4 max-[760px]:top-[10rem] max-[760px]:w-auto",
          )}
          onDismiss={() => setErrorMessage(null)}
        >
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle className="font-semibold">
            {localizedPreviewErrorTitle(errorKind, errorTitle, t)}
          </AlertTitle>
          <AlertDescription>
            {localizedPreviewErrorMessage(errorKind, errorMessage, t)}
            {errorKind === "bonding-error" && connectivityRetryable ? (
              <Button className="mt-2 h-7 px-2 text-xs" variant="outline" disabled={connectivityStatus === "loading"} onClick={() => void requestConnectivity(connectivityIntent ?? "preserve")}>{t("actions.retry")}</Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {scene ? (
        <>
          <ViewControlRail
            className={cn(isInspectorOpen ? "max-[760px]:hidden" : null)}
            interactionLocked={previewSettings.interactionLocked}
            lockedInteractionFeedbackCount={lockedInteractionFeedbackCount}
            onInteractionLockedChange={handleInteractionLockedChange}
            onResetView={handleResetView}
            cameraInteractionStore={cameraInteractionStore}
            previewFpsStore={previewFpsStore}
            showFps={previewSettings.showFpsOverlay}
          />

          <InspectorToggle
            isOpen={isInspectorOpen}
            onOpenChange={handleInspectorOpenChange}
          />

          <ContextMenu>
            <ContextMenuTrigger asChild>
              <div className="contents">
                <InspectorSidebar
                  activeObjectsTab={activeObjectsTab}
                  activeTab={activeInspectorTab}
                  atomLocateRequest={atomLocateRequest}
                  atomOpacity={componentOpacity.atoms}
                  atomsVisible={componentVisibility.atoms}
                  bondAlgorithm={bondAlgorithm}
                  bondLocateRequest={bondLocateRequest}
                  bondObjectsResetToken={bondObjectsResetToken}
                  bondsVisible={componentVisibility.bonds}
                  cutoffOverrides={
                    customBondingProfile?.cutoffOverrides ??
                    EMPTY_BOND_CUTOFF_OVERRIDES
                  }
                  hasCustomBondingProfile={customBondingProfile !== null}
                  isOpen={isInspectorOpen}
                  isSceneLoading={previewStatus === "loading" || connectivityStatus === "loading"}
                  scene={scene}
                  selectedAtomId={inspectedAtomId}
                  selectedBondId={inspectedBondId}
                  settingsModel={{
                    distinguishSimilarColors: style.distinguishSimilarColors,
                    dragSensitivity: previewSettings.dragSensitivity,
                    fogAffectsUnitCell: style.fogAffectsUnitCell,
                    isCustomColorScheme: style.colorSchemeMode === "custom",
                    interactionMode: previewSettings.interactionMode,
                    lightStrength,
                    mouseInertia: previewSettings.mouseInertia,
                    previewMeshQuality,
                    selectionActivation,
                    showCrystalAxisLabels,
                    showFpsOverlay: previewSettings.showFpsOverlay,
                    structureLineWidth,
                    unitCellLineStyle,
                  }}
                  settingsActions={{
                    onDistinguishSimilarColorsChange:
                      handleDistinguishSimilarColorsChange,
                    onDragSensitivityChange: handleDragSensitivityChange,
                    onFogAffectsUnitCellChange: handleFogAffectsUnitCellChange,
                    onInteractionModeChange: handleInteractionModeChange,
                    onLightStrengthChange: handleLightStrengthChange,
                    onMouseInertiaChange: handleMouseInertiaChange,
                    onPreviewMeshQualityChange: setPreviewMeshQuality,
                    onSelectionActivationChange:
                      handleSelectionActivationChange,
                    onShowCrystalAxisLabelsChange: setShowCrystalAxisLabels,
                    onShowFpsOverlayChange: handleShowFpsOverlayChange,
                    onStructureLineWidthChange: setStructureLineWidth,
                    onUnitCellLineStyleChange: setUnitCellLineStyle,
                  }}
                  style={style}
                  onActiveObjectsTabChange={handleActiveObjectsTabChange}
                  onActiveTabChange={handleActiveInspectorTabChange}
                  onAtomLocateRequestHandled={handleAtomLocateRequestHandled}
                  onBondLocateRequestHandled={handleBondLocateRequestHandled}
                  onBondVisibilityChange={handleBondVisibilityChange}
                  onBondCutoffChange={handleBondCutoffOverridesChange}
                  onBondCutoffEditingStart={() => handleBondInspect(null)}
                  bondOpacity={componentOpacity.bonds}
                  onBondFamilyVisibilityChange={handleBondFamilyVisibilityChange}
                  onBondAlgorithmChange={(nextBondAlgorithm) => {
                    void handleBondAlgorithmChange(nextBondAlgorithm);
                  }}
                  onElementColorChange={handleLegendElementColorChange}
                  onStyleChange={setStyle}
                />
              </div>
            </ContextMenuTrigger>
            {renderPreviewContextMenuContent()}
          </ContextMenu>
        </>
      ) : null}
    </main>
  );
}

function localizedPreviewErrorTitle(
  kind: StructurePreviewErrorKind | null,
  fallbackTitle: string,
  t: ReturnType<typeof useTranslation>["t"],
) {
  if (kind === "backend-unavailable") {
    return t("validation.pythonBackendUnavailable");
  }
  if (kind === "bonding-error") {
    return t("validation.bondingFailed");
  }
  if (kind) {
    return t("validation.unsupportedFile");
  }
  return fallbackTitle;
}

function localizedPreviewErrorMessage(
  kind: StructurePreviewErrorKind | null,
  fallbackMessage: string,
  t: ReturnType<typeof useTranslation>["t"],
) {
  if (kind === "backend-unavailable") {
    return t("validation.startLocalBackend");
  }
  if (kind === "file-too-large") {
    return t("validation.fileTooLarge");
  }
  if (kind === "parse-error") {
    return t("validation.parseError");
  }
  if (kind === "bonding-error") {
    return fallbackMessage;
  }
  if (kind === "static-example") {
    return t("validation.staticExampleFailed");
  }
  return fallbackMessage;
}
