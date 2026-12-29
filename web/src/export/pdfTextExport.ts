import type { PDFDocument, PDFFont } from "pdf-lib";

import type { ExportBackground } from "../model";
import type { RasterExportImage } from "../scene/exportRenderer";
import {
  exportTextColor,
  exportTextHaloColor,
  hexColorToRgbComponents,
} from "./rasterCanvas";

const GEIST_PDF_REGULAR_FONT_URL = new URL(
  "../assets/fonts/Geist-Regular.ttf",
  import.meta.url,
).href;
const GEIST_PDF_ITALIC_FONT_URL = new URL(
  "../assets/fonts/Geist-MediumItalic.ttf",
  import.meta.url,
).href;

const pdfFontBytesCache = new Map<string, Promise<Uint8Array>>();

export function clearPdfFontCache() {
  pdfFontBytesCache.clear();
}

export interface EncodeRasterTextPdfOptions {
  background?: ExportBackground;
  halo?: boolean;
  strictFonts?: boolean;
}

export async function encodeRasterTextPdf(
  rasterImage: RasterExportImage,
  options: EncodeRasterTextPdfOptions = {},
): Promise<Blob> {
  const { StandardFonts, rgb } = await import("pdf-lib");
  const { pdf, page } = await createRasterPdf(rasterImage);

  const textItems = rasterImage.textItems ?? [];
  if (textItems.length > 0) {
    const background = options.background ?? "white";
    const { regularFont, italicFont } = await embedPdfTextFonts(
      pdf,
      StandardFonts,
      options.strictFonts ?? false,
    );
    const textColor = rgb(...hexColorToRgbComponents(exportTextColor(background)));
    const textHaloColor = rgb(
      ...hexColorToRgbComponents(exportTextHaloColor(background)),
    );

    for (const item of textItems) {
      const font = item.fontStyle === "italic" ? italicFont : regularFont;
      const width = font.widthOfTextAtSize(item.label, item.size);
      const x = item.fontStyle === "italic" ? item.x - width / 2 : item.x;
      const y = rasterImage.height - item.y - item.size * 0.36;

      if (options.halo) {
        const haloOffset = Math.max(0.75, item.size / 96);
        for (const [offsetX, offsetY] of [
          [-1, 0],
          [1, 0],
          [0, -1],
          [0, 1],
        ] as const) {
          page.drawText(item.label, {
            color: textHaloColor,
            font,
            size: item.size,
            x: x + offsetX * haloOffset,
            y: y + offsetY * haloOffset,
          });
        }
      }

      page.drawText(item.label, {
        color: textColor,
        font,
        size: item.size,
        x,
        y,
      });
    }
  }

  return savePdfBlob(pdf);
}

export async function createRasterPdf(rasterImage: RasterExportImage) {
  const { PDFDocument } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([rasterImage.width, rasterImage.height]);
  const imageBytes = new Uint8Array(await rasterImage.blob.arrayBuffer());
  const image = await pdf.embedPng(imageBytes);

  page.drawImage(image, {
    height: rasterImage.height,
    width: rasterImage.width,
    x: 0,
    y: 0,
  });

  return { pdf, page };
}

export async function savePdfBlob(pdf: PDFDocument): Promise<Blob> {
  const pdfBytes = await pdf.save();
  const pdfBuffer = new ArrayBuffer(pdfBytes.byteLength);
  new Uint8Array(pdfBuffer).set(pdfBytes);
  return new Blob([pdfBuffer], { type: "application/pdf" });
}

async function embedPdfTextFonts(
  pdf: PDFDocument,
  standardFonts: typeof import("pdf-lib").StandardFonts,
  strictFonts: boolean,
): Promise<{ regularFont: PDFFont; italicFont: PDFFont }> {
  type PdfFontkit = Parameters<PDFDocument["registerFontkit"]>[0];
  type PdfFontkitModule = typeof import("@pdf-lib/fontkit") & {
    default?: PdfFontkit;
  };
  const fallbackFonts = async () => ({
    italicFont: await pdf.embedFont(standardFonts.HelveticaOblique),
    regularFont: await pdf.embedFont(standardFonts.Helvetica),
  });

  try {
    const fontkitModule = (await import("@pdf-lib/fontkit")) as PdfFontkitModule;
    const fontkit = fontkitModule.default ?? fontkitModule;
    pdf.registerFontkit(fontkit);
    const [regularFontBytes, italicFontBytes] = await Promise.all([
      geistRegularBytes(),
      fetchCachedFontBytes(GEIST_PDF_ITALIC_FONT_URL),
    ]);

    return {
      italicFont: await pdf.embedFont(italicFontBytes),
      regularFont: await pdf.embedFont(regularFontBytes),
    };
  } catch (error) {
    if (strictFonts) {
      throw error instanceof Error
        ? error
        : new Error("Failed to embed Geist PDF fonts.");
    }
    if (import.meta.env.DEV) {
      console.warn(
        "Falling back to PDF standard fonts because Geist embedding failed.",
        error,
      );
    }
    return fallbackFonts();
  }
}

export function geistRegularBytes() {
  return fetchCachedFontBytes(GEIST_PDF_REGULAR_FONT_URL);
}

function fetchCachedFontBytes(url: string): Promise<Uint8Array> {
  const cached = pdfFontBytesCache.get(url);
  if (cached) {
    return cached;
  }

  const pending = fetchFontBytes(url).catch((error) => {
    pdfFontBytesCache.delete(url);
    throw error;
  });
  pdfFontBytesCache.set(url, pending);
  return pending;
}

async function fetchFontBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to load PDF font asset: ${url}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}
