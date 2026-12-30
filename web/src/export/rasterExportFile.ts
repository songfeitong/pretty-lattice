import type { ExportBackground, ExportFormat } from "../model";
import type { RasterExportImage } from "../scene/exportRenderer";
import { encodeRasterTextPdf } from "./pdfTextExport";
import type { FigureExportFile } from "./types";

export async function rasterExportFile(
  image: RasterExportImage,
  { background, fileName, format, strictFonts }: {
    background: ExportBackground;
    fileName: string;
    format: ExportFormat;
    strictFonts?: boolean;
  },
): Promise<FigureExportFile> {
  const blob =
    format === "pdf"
      ? await encodeRasterTextPdf(image, { background, halo: false, strictFonts })
      : image.blob;

  return { blob, fileName, format, height: image.height, width: image.width };
}
