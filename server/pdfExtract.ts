/**
 * Extração de PDF no servidor (Node).
 *
 * A divisão em seções é pura e vive em `shared/pdfSections.ts`, para o APK usar
 * exatamente a mesma regra. Aqui só coletamos o texto por página com o
 * `pdfjs-dist` (ver `./pdfText`) e delegamos.
 */
import { extractPdfPages } from "./pdfText";
import {
  FALLBACK_TITLE,
  splitIntoSections,
  titleFromFileName,
} from "../shared/pdfSections";
import type { PdfDocument } from "../shared/pdfSections";

export type {
  PdfDocument,
  PdfPageSpan,
  PdfSection,
} from "../shared/pdfSections";
export { isSectionTitle, splitIntoSections } from "../shared/pdfSections";

export async function extractPdf(
  buffer: Buffer,
  fileName?: string,
): Promise<PdfDocument> {
  if (!buffer || buffer.length === 0) {
    throw new Error("Buffer de PDF vazio.");
  }

  const { pages, numPages } = await extractPdfPages(buffer);
  const totalPages = Math.max(numPages, pages.length);

  const sections = splitIntoSections(pages);
  const detectedTitle = sections.find(
    (section) => section.title !== FALLBACK_TITLE,
  )?.title;
  const title = (
    detectedTitle ??
    titleFromFileName(fileName) ??
    "Documento"
  ).trim();

  return { pages: totalPages, title, sections };
}
