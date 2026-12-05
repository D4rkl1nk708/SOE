/**
 * Extração de texto de PDF no servidor (Node), com `pdfjs-dist` — que já era
 * dependência do app por causa do leitor no celular.
 *
 * Substitui o `pdf-parse@1.1.1`, que custava 7,7 MB no bundle do servidor
 * (carregava um build antigo do pdf.js embutido) e falhava em PDF moderno com
 * `FormatError: Command token too long`. A regra de quebra de linha é a mesma de
 * `client/src/lib/pdfText.ts`, para servidor e APK lerem o texto igual.
 */
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
// @ts-expect-error - o pacote não publica tipos para o entry do worker.
import { WorkerMessageHandler } from "pdfjs-dist/legacy/build/pdf.worker.mjs";

type PdfTextItem = { str?: string; transform?: number[] };

// O app empacotado (Electron/APK) não leva `node_modules` nem worker separado:
// registrando o handler no processo, o pdf.js roda o worker em linha. Sem isso o
// bundle de produção estoura "Setting up fake worker failed".
const pdfGlobal = globalThis as typeof globalThis & {
  pdfjsWorker?: { WorkerMessageHandler: unknown };
};
if (!pdfGlobal.pdfjsWorker) {
  pdfGlobal.pdfjsWorker = { WorkerMessageHandler };
}

/** Mesma junção por eixo Y usada pelo leitor do celular. */
function pageTextFromItems(items: PdfTextItem[]): string {
  let text = "";
  let lastY: number | undefined;
  for (const item of items) {
    const str = typeof item?.str === "string" ? item.str : "";
    const y = Array.isArray(item?.transform) ? item.transform[5] : undefined;
    if (text.length === 0) {
      text = str;
    } else if (y !== undefined && y === lastY) {
      text += str;
    } else {
      text += `\n${str}`;
    }
    if (y !== undefined) lastY = y;
  }
  return text;
}

/** Texto de cada página, na ordem do documento. */
export async function extractPdfPages(
  buffer: Buffer,
): Promise<{ pages: string[]; numPages: number }> {
  if (!buffer || buffer.length === 0) {
    throw new Error("Buffer de PDF vazio.");
  }

  const doc = await pdfjs.getDocument({
    // Cópia própria: o pdf.js transfere o buffer para o worker e invalida o
    // original do chamador.
    data: new Uint8Array(buffer),
    isEvalSupported: false,
    useSystemFonts: true,
  }).promise;

  const numPages = doc.numPages;
  const pages: string[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent();
      pages.push(pageTextFromItems(content.items as PdfTextItem[]));
      page.cleanup();
    }
  } finally {
    await doc.destroy();
  }
  return { pages, numPages };
}

/** Texto do documento inteiro, no mesmo formato que o `pdf-parse` devolvia. */
export async function extractPdfText(
  buffer: Buffer,
): Promise<{ text: string; numPages: number }> {
  const { pages, numPages } = await extractPdfPages(buffer);
  return { text: pages.join("\n\n"), numPages };
}
