import { describe, it, expect, beforeEach } from "vitest";
import { readJson, writeJson } from "../client/src/lib/safeStorage";

describe("leitura tolerante do localStorage (tela branca)", () => {
  beforeEach(() => localStorage.clear());

  it("valor corrompido devolve o fallback em vez de lançar", () => {
    localStorage.setItem("soe_links", "{isso não é json");
    expect(() => JSON.parse(localStorage.getItem("soe_links")!)).toThrow();
    expect(readJson("soe_links", {})).toEqual({});
  });

  it("chave ausente devolve o fallback", () => {
    expect(readJson("nao_existe", { a: 1 })).toEqual({ a: 1 });
  });

  it("string vazia devolve o fallback", () => {
    localStorage.setItem("vazio", "");
    expect(readJson("vazio", [])).toEqual([]);
  });

  it("null literal devolve o fallback (não null)", () => {
    localStorage.setItem("nulo", "null");
    expect(readJson("nulo", [])).toEqual([]);
  });

  it("dado válido é devolvido como está", () => {
    localStorage.setItem("ok", JSON.stringify({ a: [1, 2] }));
    expect(readJson("ok", {})).toEqual({ a: [1, 2] });
  });

  it("writeJson grava e readJson lê de volta", () => {
    expect(writeJson("rt", { x: 1 })).toBe(true);
    expect(readJson("rt", {})).toEqual({ x: 1 });
  });
});
