/** @vitest-environment node */
/**
 * P1 "medir a seguir": quando o motor descarta um achado, o descarte vira
 * demanda de medição em duas listas (sem_fato / sem_acao), com dia local fixo.
 *
 * A trilha é auditoria: não muda o veredito e nunca aparece para o aluno.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  buildCatalogCandidates,
  MENTOR_SIGNAL_CATALOG,
  renderCatalogTemplate,
  skippedFieldDemand,
} from "@shared/mentorCatalog";
import { buildStudentFacts } from "@shared/mentorFacts";
import { buildMentorStudentModel } from "@shared/mentorModel";
import {
  decideMentorVerdict,
  type MentorVerdictInput,
} from "@shared/mentorVerdict";
import { localDayISO } from "@shared/localDay";
import {
  catalogSkipDemand,
  measureDay,
  rankMentorMeasureDemands,
  rejectionDemand,
  type MentorMeasureDemand,
} from "@shared/mentorMeasurement";
import * as storage from "../server/jsonStorage";
import {
  mentorProactiveDisciplines,
  mentorProactiveErrors,
  mentorProactiveFacts,
  mentorProactiveNow,
  mentorProactiveRevisions,
  mentorProactiveSettings,
  mentorProactiveTopics,
} from "./mentorProactiveFixture";

/** Dia local fixo: o teste não lê o relógio da máquina. */
const DAY = localDayISO(new Date(mentorProactiveNow));

function fixture() {
  const model = buildMentorStudentModel({
    topics: mentorProactiveTopics,
    disciplines: mentorProactiveDisciplines,
    revisions: mentorProactiveRevisions,
    errors: mentorProactiveErrors,
    settings: mentorProactiveSettings,
    facts: mentorProactiveFacts,
    now: mentorProactiveNow,
  });
  const facts = buildStudentFacts({
    topics: mentorProactiveTopics,
    disciplines: mentorProactiveDisciplines,
    revisions: mentorProactiveRevisions,
    errors: mentorProactiveErrors,
    settings: mentorProactiveSettings,
    declaredFacts: [],
    model,
    now: mentorProactiveNow,
  });
  const candidates = buildCatalogCandidates({
    facts,
    model,
    revisions: mentorProactiveRevisions,
    errors: mentorProactiveErrors,
    now: mentorProactiveNow,
  });
  return { model, facts, candidates };
}

function input(
  overrides: Partial<MentorVerdictInput> = {},
): MentorVerdictInput {
  const { facts, candidates } = fixture();
  return {
    cycleId: "cycle-medir",
    now: mentorProactiveNow,
    hour: 12,
    quietHours: { enabled: true, fromHour: 22, toHour: 7 },
    daysToExam: 5,
    candidates,
    facts: facts as never,
    deliveries: [],
    reactions: [],
    disjuntor: { deliveriesToday: 0, maxPerDay: 24 },
    ...overrides,
  };
}

describe("medir a seguir: dia local fixo", () => {
  it("o dia sai do now de entrada, nunca do relógio da máquina", () => {
    expect(DAY).toBe("2026-12-08");
    expect(measureDay(mentorProactiveNow)).toBe(DAY);
    expect(measureDay(mentorProactiveNow + 86_400_000)).toBe("2026-12-09");
  });
});

describe("medir a seguir: sem_fato", () => {
  it("achado que morre por campo ausente entra com o campo identificado", () => {
    const candidate = fixture().candidates[0];
    const verdict = decideMentorVerdict(
      input({ candidates: [candidate], facts: [] as never }),
    );
    expect(verdict.action).toBe("silence");
    const row = verdict.rejected[0];
    expect(row.reason).toBe("sem_fato");
    expect(row.measurement?.list).toBe("sem_fato");
    expect(row.measurement?.signalId).toBe(candidate.signalId);
    expect(row.measurement?.family).toBe(candidate.family);
    expect(row.measurement?.missingField).toBe(candidate.attribute);
    expect(row.measurement?.subjectKey).toBe(
      candidate.subjects?.length
        ? candidate.subjects
            .map((subject) => `${subject.kind}:${subject.id}`)
            .sort()
            .join("+")
        : "student",
    );
    expect(row.measurement?.benefit).toContain("campo medido");
    expect(row.measurement?.day).toBe(DAY);

    const trail = rankMentorMeasureDemands([
      { measurements: [row.measurement!] },
    ]);
    expect(trail.sem_fato).toHaveLength(1);
    expect(trail.sem_fato[0].missingField).toBe(candidate.attribute);
    expect(trail.sem_acao).toHaveLength(0);
  });

  it("pulo do catálogo por falta de campo também vira demanda", () => {
    const spec = { ...MENTOR_SIGNAL_CATALOG[0], needsField: "nota_de_corte" };
    const demand = catalogSkipDemand(spec, "nota_de_corte", DAY);
    expect(demand.list).toBe("sem_fato");
    expect(demand.signalId).toBe(spec.id);
    expect(demand.family).toBe(spec.family);
    expect(demand.missingField).toBe("nota_de_corte");
    expect(demand.subjectKey).toBe(`scope:${spec.scope}`);
    expect(demand.day).toBe(DAY);
  });
});

describe("medir a seguir: sem_acao", () => {
  it("dado existe sem ação pronta entra na lista sem_acao", () => {
    const { candidates, facts } = fixture();
    const candidate = {
      ...candidates[0],
      prepared: { ...candidates[0].prepared, count: 0 },
    };
    const verdict = decideMentorVerdict(
      input({ candidates: [candidate], facts: facts as never }),
    );
    const row = verdict.rejected[0];
    expect(row.reason).toBe("sem_acao");
    expect(row.measurement?.list).toBe("sem_acao");
    expect(row.measurement?.signalId).toBe(candidate.signalId);
    expect(row.measurement?.missingField).toBe(`acao:${candidate.action}`);
    expect(row.measurement?.benefit).toContain("construtor");

    const trail = rankMentorMeasureDemands([
      { measurements: [row.measurement!] },
    ]);
    expect(trail.sem_acao).toHaveLength(1);
    expect(trail.sem_acao[0].missingField).toBe(`acao:${candidate.action}`);
    expect(trail.sem_fato).toHaveLength(0);
  });
});

describe("medir a seguir: dias distintos e deduplicação", () => {
  const candidate = {
    ...MENTOR_SIGNAL_CATALOG[0],
    key: "sinal#topico",
    signalId: MENTOR_SIGNAL_CATALOG[0].id,
    family: "A" as const,
    action: "revisao" as const,
    attribute: "overdue_revisions",
    relation: null,
    subjects: [{ kind: "topic" as const, id: 3, name: "Atos administrativos" }],
  };

  function demand(day: string, missingField?: string): MentorMeasureDemand {
    const row = rejectionDemand(candidate as never, "sem_fato", day);
    return missingField ? { ...row, missingField } : row;
  }

  it("o mesmo buraco pedido em dias diferentes é um item com dias contados", () => {
    const trail = rankMentorMeasureDemands([
      { measurements: [demand("2026-12-08"), demand("2026-12-08")] },
      { measurements: [demand("2026-12-09")] },
    ]);
    expect(trail.sem_fato).toHaveLength(1);
    expect(trail.sem_fato[0].distinctDays).toBe(2);
    expect(trail.sem_fato[0].days).toEqual(["2026-12-08", "2026-12-09"]);
    expect(trail.sem_fato[0].subjectKey).toBe("topic:3");
    expect(trail.sem_fato[0].subjectName).toBe("Atos administrativos");
    expect(trail.sem_fato[0].family).toBe("A");
  });

  it("ordena por dias distintos, nunca por contagem bruta", () => {
    const trail = rankMentorMeasureDemands([
      {
        measurements: [
          // Campo raro repetido 3x no mesmo dia: continua sendo 1 dia.
          demand("2026-12-08", "nota_de_corte"),
          demand("2026-12-08", "nota_de_corte"),
          demand("2026-12-08", "nota_de_corte"),
          // Buraco frequente em 2 dias: vem primeiro.
          demand("2026-12-08"),
          demand("2026-12-09"),
        ],
      },
    ]);
    expect(trail.sem_fato.map((item) => item.distinctDays)).toEqual([2, 1]);
    expect(trail.sem_fato[0].missingField).toBe("overdue_revisions");
    expect(trail.sem_fato[1].missingField).toBe("nota_de_corte");
  });
});

describe("medir a seguir: sem_acao vem do catálogo", () => {
  it("achado descartado por falta de ação pronta entra com o tipo que faltou", () => {
    const { model, facts } = fixture();
    const measurements: MentorMeasureDemand[] = [];
    // Acerto baixo com matéria sem erro registrado: o dado existe, a ação não.
    const built = buildCatalogCandidates({
      facts,
      model,
      revisions: mentorProactiveRevisions,
      errors: [],
      now: mentorProactiveNow,
      measurements,
    });
    // O achado continua descartado: nada muda para o aluno.
    expect(
      built.some((row) => row.signalId === "limiar.accuracy.topic.7d"),
    ).toBe(false);
    const row = measurements.find(
      (demand) => demand.signalId === "limiar.accuracy.topic.7d",
    );
    expect(row).toBeDefined();
    expect(row?.list).toBe("sem_acao");
    expect(row?.missingField).toBe("acao:questoes");
    expect(row?.subjectKey).toBe("topic:1");
    expect(row?.subjectName).toBe("Análise Combinatória");
    expect(row?.family).toBe("D");
    expect(row?.day).toBe(DAY);

    const trail = rankMentorMeasureDemands([{ measurements }]);
    expect(trail.sem_acao.length).toBeGreaterThan(0);
    expect(
      trail.sem_acao.every((item) => item.missingField.startsWith("acao:")),
    ).toBe(true);
  });

  it("com a fixture real a lista sem_acao deixa de sair vazia", () => {
    const { model, facts } = fixture();
    const measurements: MentorMeasureDemand[] = [];
    buildCatalogCandidates({
      facts,
      model,
      revisions: mentorProactiveRevisions,
      errors: mentorProactiveErrors,
      now: mentorProactiveNow,
      measurements,
    });
    const trail = rankMentorMeasureDemands([{ measurements }]);
    expect(trail.sem_acao.length).toBeGreaterThan(0);
    expect(trail.sem_acao[0].missingField).toBe("acao:questoes");
    expect(trail.sem_acao[0].days).toEqual([DAY]);
  });

  it("linha desligada com needsField não gera demanda", () => {
    const spec = MENTOR_SIGNAL_CATALOG[0];
    expect(
      skippedFieldDemand(
        { ...spec, enabled: true, needsField: "nota_de_corte" },
        mentorProactiveNow,
      )?.missingField,
    ).toBe("nota_de_corte");
    expect(
      skippedFieldDemand(
        { ...spec, enabled: false, needsField: "nota_de_corte" },
        mentorProactiveNow,
      ),
    ).toBeNull();
    expect(
      skippedFieldDemand(
        { ...spec, needsField: undefined },
        mentorProactiveNow,
      ),
    ).toBeNull();
    expect(
      skippedFieldDemand(
        { ...spec, enabled: false, needsField: undefined },
        mentorProactiveNow,
      ),
    ).toBeNull();
  });
});

describe("medir a seguir: nada muda para o aluno", () => {
  it("registrar a trilha não altera candidatos, veredito, texto nem silêncio", () => {
    const { model, facts, candidates } = fixture();
    const withSink: MentorMeasureDemand[] = [];
    const again = buildCatalogCandidates({
      facts,
      model,
      revisions: mentorProactiveRevisions,
      errors: mentorProactiveErrors,
      now: mentorProactiveNow,
      measurements: withSink,
    });
    expect(again).toEqual(candidates);
    // Nenhuma linha viva pede campo novo hoje: o pulo segue dormante.
    expect(withSink.filter((row) => row.list === "sem_fato")).toEqual([]);
    // O produtor novo coleta a falta de ação no mesmo laço do catálogo.
    expect(withSink.some((row) => row.list === "sem_acao")).toBe(true);

    const good = candidates[0];
    const broken = {
      ...candidates.find((row) => row.key !== good.key)!,
      prepared: {
        ...candidates.find((row) => row.key !== good.key)!.prepared,
        count: 0,
      },
    };
    const verdict = decideMentorVerdict(
      input({ candidates: [broken, good], facts: facts as never }),
    );
    expect(verdict.action).toBe("speak");
    expect(verdict.chosen?.candidateKey).toBe(good.key);
    expect(verdict.chosen?.text).toBe(renderCatalogTemplate(good));
    expect(
      verdict.rejected.map((row) => [row.candidateKey, row.reason]),
    ).toEqual([[broken.key, "sem_acao"]]);
    // O descarte tem trilha, e a fala escolhida continua idêntica.
    expect(verdict.rejected[0].measurement?.list).toBe("sem_acao");
  });
});

describe("medir a seguir: storage", () => {
  let dir = "";

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-medir-"));
    storage.setDataDir(dir);
    storage.resetCache();
  });

  afterEach(() => {
    if (dir && fs.existsSync(dir))
      fs.rmSync(dir, { recursive: true, force: true });
  });

  it("grava a trilha no turno e lê os dias distintos depois de reabrir", async () => {
    await storage.upsertUser({ openId: "aluno-medir", name: "Aluno" });
    const user = (await storage.getUserByOpenId("aluno-medir"))!;
    const { candidates } = fixture();
    const base = rejectionDemand(candidates[0], "sem_fato", "2026-12-08");

    await storage.recordMentorTurn(user.id, {
      kind: "proactive",
      contextHash: "c1",
      skipReason: "sem_fato",
      measurements: [base],
      delivered: false,
      at: new Date(2026, 11, 8, 12, 0, 0).toISOString(),
    });
    await storage.recordMentorTurn(user.id, {
      kind: "proactive",
      contextHash: "c2",
      skipReason: "sem_fato",
      measurements: [{ ...base, day: "2026-12-09" }],
      delivered: false,
      at: new Date(2026, 11, 9, 12, 0, 0).toISOString(),
    });

    // Reabre o banco: o campo sobrevive ao disco, não só ao cache.
    storage.resetCache();
    const turns = await storage.listMentorTurns(user.id);
    expect(turns).toHaveLength(2);
    expect(turns[1].measurements?.[0].missingField).toBe(base.missingField);

    const trail = rankMentorMeasureDemands(turns);
    expect(trail.sem_fato).toHaveLength(1);
    expect(trail.sem_fato[0].distinctDays).toBe(2);
    expect(trail.sem_acao).toHaveLength(0);
  });
});
