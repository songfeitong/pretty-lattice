import type { AtomSpec, SceneSpec } from "../api/scene";
import type { CameraPoseSnapshot } from "../scene/cameraPose";
import type {
  RasterExportCanvas,
  RasterExportImage,
  RenderStructureCanvasOptions,
} from "../scene/exportRenderer";
import type {
  ComponentOpacityState,
  ComponentVisibilityState,
  ExportSettingsState,
  StyleState,
  StructureLineWidthState,
  UnitCellLineStyle,
} from "../model";
import {
  exportBackgroundColor,
  rasterFormatForExportFormat,
} from "./rasterCanvas";

const DARK_BACKGROUND_UNIT_CELL_LINE_COLOR = "#bbbbbb";

export interface RenderExportStructureOptions {
  cameraPose: CameraPoseSnapshot;
  colorSourceAtoms?: readonly AtomSpec[];
  componentOpacity: ComponentOpacityState;
  componentVisibility: ComponentVisibilityState;
  lightStrength: number;
  settings: ExportSettingsState;
  style: StyleState;
  structureLineWidth: StructureLineWidthState;
  unitCellLineStyle: UnitCellLineStyle;
  visibleScene: SceneSpec;
}

function structureCanvasOptions({
  cameraPose,
  colorSourceAtoms,
  componentOpacity,
  componentVisibility,
  lightStrength,
  settings,
  style,
  structureLineWidth,
  unitCellLineStyle,
  visibleScene,
}: RenderExportStructureOptions): RenderStructureCanvasOptions {
  return {
    backgroundColor: exportBackgroundColor(settings.background),
    cameraPose,
    colorSourceAtoms,
    componentOpacity,
    height: settings.height,
    lightStrength,
    meshQuality: settings.meshQuality,
    scene: visibleScene,
    showAtoms: componentVisibility.atoms,
    showUnitCell: componentVisibility.unitCell,
    style,
    structureLineWidth,
    supersampling: settings.supersampling,
    unitCellLineColor:
      settings.background === "black" ? DARK_BACKGROUND_UNIT_CELL_LINE_COLOR : undefined,
    unitCellLineStyle,
    width: settings.width,
  };
}

export async function renderExportCanvas(
  options: RenderExportStructureOptions,
): Promise<RasterExportCanvas> {
  const { renderStructureRasterCanvas } = await import("../scene/exportRenderer");
  return renderStructureRasterCanvas(structureCanvasOptions(options));
}

export async function renderExportRaster(
  options: RenderExportStructureOptions,
): Promise<RasterExportImage> {
  const { renderStructureRasterImage } = await import("../scene/exportRenderer");

  return renderStructureRasterImage({
    ...structureCanvasOptions(options),
    imageFormat: rasterFormatForExportFormat(options.settings.format),
  });
}
