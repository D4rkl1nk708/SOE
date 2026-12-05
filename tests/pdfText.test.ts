import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { extractPdf } from "../server/pdfExtract";
import { extractPdfPages, extractPdfText } from "../server/pdfText";

/**
 * Extração de PDF no servidor com `pdfjs-dist` (v6.9.20+).
 *
 * Cobre o fixture que o `pdf-parse` quebrava com `FormatError: Command token too
 * long`, e trava o bug de empacotamento: o Lab fazia `createRequire` em runtime,
 * que não resolve no app empacotado (sem `node_modules`).
 */
const FIXTURE = path.join("tests", "fixtures", "apostila.pdf");
const buffer = readFileSync(FIXTURE);

describe("extractPdfText (pdfjs-dist no servidor)", () => {
  it("extrai o texto do fixture que o pdf-parse não lia", async () => {
    const { text, numPages } = await extractPdfText(buffer);
    expect(numPages).toBe(2);
    expect(text).toContain("Introducao");
    expect(text).toContain("ato administrativo");
    expect(text.length).toBeGreaterThan(200);
  });

  it("mantém uma entrada de texto por página", async () => {
    const { pages } = await extractPdfPages(buffer);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toContain("Introducao");
    expect(pages[1]).toContain("Desenvolvimento");
  });

  it("recusa buffer vazio", async () => {
    await expect(extractPdfText(Buffer.alloc(0))).rejects.toThrow(
      /Buffer de PDF vazio/,
    );
  });

  it("não invalida o Buffer do chamador (pdf.js transfere cópia)", async () => {
    const original = Buffer.from(buffer);
    await extractPdfText(original);
    expect(original.equals(buffer)).toBe(true);
  });
});

describe("extractPdf (seções do documento)", () => {
  it("devolve páginas, título e seções do fixture", async () => {
    const doc = await extractPdf(buffer, "apostila.pdf");
    expect(doc.pages).toBe(2);
    expect(doc.sections.length).toBeGreaterThan(0);
    expect(doc.title.length).toBeGreaterThan(0);
    expect(doc.sections.map((s) => s.text).join(" ")).toContain(
      "interesse publico",
    );
  });
});

describe("server/labRouter (bug do createRequire no pacote)", () => {
  it("importa o PDF por módulo, sem createRequire em runtime", () => {
    const source = readFileSync(path.join("server", "labRouter.ts"), "utf-8");
    expect(source).not.toContain('import("module")');
    expect(source).not.toContain("pdf-parse/lib/pdf-parse.js");
    expect(source).not.toContain('require("pdf-parse');
    expect(source).toContain('from "./pdfText"');
    expect(source).toContain("extractPdfText(buffer)");
  });
});
