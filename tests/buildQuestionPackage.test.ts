/** @vitest-environment node */
/**
 * Gerador de pacote da base (scripts/build-question-package.mjs), com
 * foco no diff `--previous`: ids removidos viram tombstones, contagens
 * de novas/removidas/alteradas vão para manifesto + changelog, e sem
 * anterior o pacote sai como antes (sem diff/digests). O pacote gerado
 * é validado pelo parser real do app (`parseQuestionPackage`).
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseQuestionPackage } from "../shared/questionBank";

const SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "scripts",
  "build-question-package.mjs",
);

function row(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    banca: "FGV",
    ano: 2024,
    orgao: "Orgao",
    cargo: "Cargo",
    concurso: "Concurso",
    numero_na_prova: 1,
    disciplina: "TI",
    assunto: "geral",
    formato: "multipla_escolha",
    enunciado: `Enunciado ${id}`,
    texto_apoio: null,
    alternativas: [{ letra: "A", texto: "a" }],
    gabarito: "A",
    anulada: 0,
    imagem: null,
    fonte_prova_url: null,
    fonte_gabarito_url: null,
    fonte_tipo: null,
    atualidade: "ok",
    hash_texto: `hash-${id}`,
    ...extra,
  };
}

describe("build-question-package --previous (diff/tombstones/changelog)", () => {
  let dir: string;
  let base1: string;
  let base2: string;

  function writeBase(name: string, rows: ReturnType<typeof row>[]) {
    const path = join(dir, name);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "ti.json"), JSON.stringify(rows));
    return path;
  }

  function build(base: string, out: string, args: string[] = []) {
    return execFileSync(
      process.execPath,
      [SCRIPT, base, out, "--min-app", "6.0.0", ...args],
      { encoding: "utf8" },
    );
  }

  async function readPackage(zipPath: string) {
    const data = readFileSync(zipPath);
    return parseQuestionPackage(
      data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
    );
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "soe-banco-pacote-"));
    // v1: q1..q4 ativas. v2: q1 igual, q2 alterada, q3 anulada,
    // q4 removida da base, q5 nova.
    base1 = writeBase("v1.0.0", [row("q1"), row("q2"), row("q3"), row("q4")]);
    base2 = writeBase("v1.1.0", [
      row("q1"),
      row("q2", { enunciado: "Enunciado q2 corrigido", hash_texto: "hash-q2b" }),
      row("q3", { anulada: 1 }),
      row("q5"),
    ]);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("sem --previous: comportamento atual, sem diff nem digests", async () => {
    const out = join(dir, "p1.zip");
    build(base1, out, ["--version", "1.0.0"]);
    const pkg = await readPackage(out);
    expect(pkg.manifest.packageVersion).toBe("1.0.0");
    expect(pkg.manifest.diff).toBeUndefined();
    expect(pkg.manifest.questionDigests).toBeUndefined();
    expect(pkg.manifest.changelog).toBeUndefined();
    expect(pkg.tombstones).toEqual([]);
    expect(pkg.questions.map((q) => q.id).sort()).toEqual([
      "q1",
      "q2",
      "q3",
      "q4",
    ]);
  });

  it("--previous <zip>: removida vira expurgada, anulada mantém status, contagens no manifesto e changelog", async () => {
    const p1 = join(dir, "p1.zip");
    const p2 = join(dir, "p2.zip");
    build(base1, p1, ["--version", "1.0.0"]);
    const log = build(base2, p2, [
      "--version",
      "1.1.0",
      "--previous",
      p1,
      "--changelog",
      "Correções da auditoria.",
    ]);
    expect(log).toContain("1 questão nova, 2 removidas, 1 alterada");

    const pkg = await readPackage(p2);
    expect(pkg.manifest.diff).toEqual({
      previousVersion: "1.0.0",
      added: 1,
      removed: 2,
      changed: 1,
    });
    expect(pkg.manifest.changelog).toContain("Correções da auditoria.");
    expect(pkg.manifest.changelog).toContain(
      "Desde a v1.0.0: 1 questão nova, 2 removidas, 1 alterada (total de 3).",
    );
    expect(pkg.tombstones).toEqual(
      expect.arrayContaining([
        { id: "q3", status: "anulada", retiredIn: "1.1.0" },
        expect.objectContaining({
          id: "q4",
          status: "expurgada",
          retiredIn: "1.1.0",
        }),
      ]),
    );
    expect(pkg.tombstones).toHaveLength(2);
    expect(Object.keys(pkg.manifest.questionDigests ?? {}).sort()).toEqual([
      "q1",
      "q2",
      "q5",
    ]);
  });

  it("--previous <pasta da base>: mesmo diff, versão do nome da pasta", async () => {
    const p2 = join(dir, "p2.zip");
    build(base2, p2, ["--version", "1.1.0", "--previous", base1]);
    const pkg = await readPackage(p2);
    expect(pkg.manifest.diff).toEqual({
      previousVersion: "1.0.0",
      added: 1,
      removed: 2,
      changed: 1,
    });
    expect(pkg.tombstones.map((t) => t.id).sort()).toEqual(["q3", "q4"]);
  });

  it("--previous <manifest> com questionDigests: diff só pelo manifesto e tombstones carregados", async () => {
    const p1 = join(dir, "p1.zip");
    const p2 = join(dir, "p2.zip");
    const p3 = join(dir, "p3.zip");
    build(base1, p1, ["--version", "1.0.0"]);
    build(base2, p2, ["--version", "1.1.0", "--previous", p1]);
    const manifest2 = (await readPackage(p2)).manifest;
    const manifestPath = join(dir, "manifest.json");
    writeFileSync(manifestPath, JSON.stringify(manifest2));

    // v3 volta à base1: q3/q4 retornam (tombstones caem), q5 sai
    // (expurgada nova), q2 volta ao texto antigo (alterada).
    build(base1, p3, ["--version", "1.2.0", "--previous", manifestPath]);
    const pkg = await readPackage(p3);
    expect(pkg.manifest.diff).toEqual({
      previousVersion: "1.1.0",
      added: 2,
      removed: 1,
      changed: 1,
    });
    expect(pkg.tombstones).toEqual([
      expect.objectContaining({
        id: "q5",
        status: "expurgada",
        retiredIn: "1.2.0",
      }),
    ]);
  });

  it("--previous <pasta do pacote extraído>: lê manifest + ndjson", async () => {
    const extracted = join(dir, "extraido");
    mkdirSync(extracted, { recursive: true });
    // Pacote anterior montado à mão no formato do gerador.
    const question = (id: string) => ({
      id,
      banca: "FGV",
      ano: 2024,
      orgao: "Orgao",
      cargo: "Cargo",
      concurso: "Concurso",
      numeroNaProva: 1,
      disciplina: "TI",
      assunto: "geral",
      formato: "multipla_escolha",
      enunciado: `Enunciado ${id}`,
      textoApoio: null,
      alternativas: [{ letra: "A", texto: "a" }],
      gabarito: "A",
      imagem: null,
      atualidade: "ok",
      hashTexto: `hash-${id}`,
      fonteProvaUrl: null,
      fonteGabaritoUrl: null,
      fonteTipo: null,
    });
    writeFileSync(
      join(extracted, "questoes.ndjson"),
      [question("q1"), question("q9")]
        .map((q) => JSON.stringify(q))
        .join("\n") + "\n",
    );
    writeFileSync(
      join(extracted, "manifest.json"),
      JSON.stringify({
        packageVersion: "0.9.0",
        tombstones: [{ id: "q0", status: "expurgada", retiredIn: "0.9.0" }],
      }),
    );

    const out = join(dir, "p.zip");
    build(base1, out, ["--version", "1.0.0", "--previous", extracted]);
    const pkg = await readPackage(out);
    expect(pkg.manifest.diff).toEqual({
      previousVersion: "0.9.0",
      added: 3,
      removed: 1,
      changed: 0,
    });
    // q9 removida vira expurgada nesta versão; q0 é carregada da anterior.
    expect(pkg.tombstones).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "q9", status: "expurgada", retiredIn: "1.0.0" }),
        { id: "q0", status: "expurgada", retiredIn: "0.9.0" },
      ]),
    );
  });

  it("manifesto anterior sem digests e sem ndjson: recusa pedindo zip/pasta", () => {
    const manifestPath = join(dir, "manifest.json");
    writeFileSync(
      manifestPath,
      JSON.stringify({ packageVersion: "1.0.0", total: 4 }),
    );
    const out = join(dir, "p2.zip");
    let stderr = "";
    try {
      build(base2, out, ["--version", "1.1.0", "--previous", manifestPath]);
    } catch (error) {
      stderr = String((error as { stderr?: unknown }).stderr ?? "");
    }
    expect(stderr).toContain("questionDigests");
    expect(existsSync(out)).toBe(false);
  });
});
