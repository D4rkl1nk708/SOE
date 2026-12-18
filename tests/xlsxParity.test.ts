import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as XLSX from "xlsx";

/**
 * Paridade do xlsx na troca 0.18.5 → 0.20.3 (vendorizada em `vendor/`).
 *
 * `tests/fixtures/xlsx-parity.json` foi gerado com a 0.18.5 a partir da planilha
 * `tests/fixtures/xlsx-parity.xlsx`. O teste refaz o mesmo retrato com a versão
 * instalada: nomes de aba, `!ref`, `decode_range`, `encode_cell`, tipos/valores
 * das células e `sheet_to_json` têm que sair idênticos.
 */
const FIXTURE_XLSX = path.join("tests", "fixtures", "xlsx-parity.xlsx");
const FIXTURE_JSON = path.join("tests", "fixtures", "xlsx-parity.json");

const expected = JSON.parse(readFileSync(FIXTURE_JSON, "utf-8"));

type CellSnapshot = {
  t: string;
  v: string | number | boolean | null;
  w: string | null;
} | null;

function snapshot(buffer: Buffer) {
  const wb = XLSX.read(buffer, {
    type: "buffer",
    cellText: true,
    cellFormula: false,
    codepage: 65001,
  });
  const sheetName = wb.SheetNames[0];
  const ws = wb.Sheets[sheetName];
  const range = XLSX.utils.decode_range(ws["!ref"]!);
  const cells: Record<string, CellSnapshot> = {};
  for (let r = range.s.r; r <= range.e.r; r += 1) {
    for (let c = range.s.c; c <= range.e.c; c += 1) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr] as
        | { t?: string; v?: string | number | boolean; w?: string }
        | undefined;
      cells[addr] = cell
        ? { t: cell.t ?? "", v: cell.v ?? null, w: cell.w ?? null }
        : null;
    }
  }
  return {
    sheetNames: wb.SheetNames,
    ref: ws["!ref"],
    range: { s: range.s, e: range.e },
    cells,
    headerRows: XLSX.utils.sheet_to_json(ws, { header: 1, defval: null }),
    controlSheet: XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[1]], {
      header: 1,
      defval: null,
    }),
    encoded: [
      XLSX.utils.encode_cell({ r: 0, c: 0 }),
      XLSX.utils.encode_cell({ r: 3, c: 25 }),
      XLSX.utils.encode_cell({ r: 9, c: 1 }),
    ],
    decoded: [
      XLSX.utils.decode_range("A1:H6"),
      XLSX.utils.decode_range("AA1:AZ9"),
    ],
  };
}

describe("xlsx instalado", () => {
  it("é a versão vendorizada 0.20.3", () => {
    expect(XLSX.version).toBe("0.20.3");
  });
});

describe("paridade com a 0.18.5", () => {
  it("lê a planilha de referência com o mesmo resultado", () => {
    const buffer = readFileSync(FIXTURE_XLSX);
    expect(snapshot(buffer)).toEqual(expected.snapshot);
  });

  it("aceita arrayBuffer do navegador sem mudar o resultado", () => {
    const bytes = readFileSync(FIXTURE_XLSX);
    const view = new Uint8Array(bytes);
    const wb = XLSX.read(view, { type: "array" });
    expect(wb.SheetNames).toEqual(expected.snapshot.sheetNames);
    expect(wb.Sheets["Edital"]["!ref"]).toBe(expected.snapshot.ref);
  });

  it("sobrevive ao round-trip: escreve, relê e o retrato continua igual", () => {
    const original = readFileSync(FIXTURE_XLSX);
    const wb = XLSX.read(original, { type: "buffer", cellText: true });
    const out = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    expect(out.length).toBeGreaterThan(0);
    expect(snapshot(out)).toEqual(expected.snapshot);
  });
});

describe("caminho do cliente (Edital.tsx)", () => {
  it("sheet_to_json com header:1 e defval:null devolve as mesmas linhas", () => {
    const wb = XLSX.read(readFileSync(FIXTURE_XLSX), { type: "buffer" });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null });
    expect(rows).toEqual(expected.snapshot.headerRows);
  });
});

describe("caminho do servidor (browserImportService)", () => {
  it("encode_cell/decode_range/WorkSheet devolvem os mesmos endereços", () => {
    const wb = XLSX.read(readFileSync(FIXTURE_XLSX), {
      type: "buffer",
      cellText: true,
      cellFormula: false,
      codepage: 65001,
    });
    const ws = wb.Sheets[wb.SheetNames[0]] as XLSX.WorkSheet;
    expect(ws["!ref"]).toBe(expected.snapshot.ref);
    const cell = ws[XLSX.utils.encode_cell({ r: 1, c: 1 })];
    expect(cell?.v).toBe("1");
  });
});
