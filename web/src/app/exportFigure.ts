import { i18n } from "../i18n";
import { createFigureExportFiles as createFigureExportFilesCore } from "../export/figureExport";
import { exportFileStem } from "../export/fileNames";
import type {
  CreateFigureExportOptions,
  FigureExportFile,
} from "../export/types";
import {
  createFigureExportZipBlob,
  createZipBlob,
  downloadFigureExportFiles as downloadFigureExportFilesWithStem,
} from "../export/zipExport";

export type {
  CreateFigureExportOptions,
  FigureExportFile,
} from "../export/types";
export { createFigureExportZipBlob, createZipBlob };

export async function createFigureExportFiles(
  options: CreateFigureExportOptions,
): Promise<FigureExportFile[]> {
  return createFigureExportFilesCore(options, {
    invalidSettingsMessage: i18n.t("validation.exportSettingsInvalid"),
  });
}

export async function downloadFigureExportFiles(
  files: FigureExportFile[],
  sourceFileName: string | null,
) {
  await downloadFigureExportFilesWithStem(files, sourceFileName, exportFileStem);
}
