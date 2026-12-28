import { i18n } from "../i18n";
import {
  createFigureExportFile as createFigureExportFileCore,
  createFigureExportFiles as createFigureExportFilesCore,
} from "../export/figureExport";
import { exportFileStem } from "../export/fileNames";
import type {
  CreateFigureExportOptions,
  FigureExportFile,
} from "../export/types";
import {
  createFigureExportZipBlob,
  createZipBlob,
  downloadBlob,
  downloadFigureExportFiles as downloadFigureExportFilesWithStem,
  downloadFigureExportZip as downloadFigureExportZipWithStem,
} from "../export/zipExport";

export type {
  CreateFigureExportOptions,
  FigureExportFile,
} from "../export/types";
export {
  createFigureExportZipBlob,
  createZipBlob,
  downloadBlob,
};

export async function createFigureExportFiles(
  options: CreateFigureExportOptions,
): Promise<FigureExportFile[]> {
  return createFigureExportFilesCore(options, {
    invalidSettingsMessage: i18n.t("validation.exportSettingsInvalid"),
  });
}

export async function createFigureExportFile(
  options: CreateFigureExportOptions,
): Promise<FigureExportFile> {
  return createFigureExportFileCore(options);
}

export async function downloadFigureExportZip(
  files: FigureExportFile[],
  sourceFileName: string | null,
) {
  await downloadFigureExportZipWithStem(files, sourceFileName, exportFileStem);
}

export async function downloadFigureExportFiles(
  files: FigureExportFile[],
  sourceFileName: string | null,
) {
  await downloadFigureExportFilesWithStem(files, sourceFileName, exportFileStem);
}
