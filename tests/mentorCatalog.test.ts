/** @vitest-environment node */
/**
 * P0: o catálogo é dado. Uma linha nova não exige função nova; o teste
 * garante que só os oito padrões existem e que nenhum molde escreve dígito
 * decorativo.
 */
import { describe, expect, it } from "vitest";
import type { Topic } from "@shared/types";
import {
  MENTOR_PATTERN_EVALUATORS,
  MENTOR_SIGNAL_CATALOG,
  buildCatalogCandidates,
  catalogTemplateIssue,
  renderCatalogTemplate,
  type MentorPattern,
} from "@shared/mentorCatalog";
import { buildStudentFacts } from "@shared/mentorFacts";
import { buildMentorStudentModel } from "@shared/mentorModel";
import {
  candidateFactLites,
  candidateNumbers,
  catalogPolicyData,
} from "@shared/mentorCycle";
import { assertRecado } from "@shared/mentorPolicy";
import { decideMentorVerdict } from "@shared/mentorVerdict";
import {
  mentorProactiveDisciplines,
  mentorProactiveErrors,
  mentorProactiveFacts,
  mentorProactiveNow,
  mentorProactiveRevisions,
  mentorProactiveSettings,
  mentorProactiveTopics,
} from "./mentorProactiveFixture";

const PATTERNS: MentorPattern[] = [
  "limiar",
  "delta",
  "tendencia",
  "ausencia",
  "prazo",
  "contradicao",
  "razao",
  "decaimento",
];

function fixture(settings = mentorProactiveSettings) {
  const model = buildMentorStudentModel({
    topics: mentorProactiveTopics,
    disciplines: mentorProactiveDisciplines,
    revisions: mentorProactiveRevisions,
    errors: mentorProactiveErrors,
    settings,
    facts: mentorProactiveFacts,
    now: mentorProactiveNow,
  });
  const facts = buildStudentFacts({
    topics: mentorProactiveTopics,
    disciplines: mentorProactiveDisciplines,
    revisions: mentorProactiveRevisions,
    errors: mentorProactiveErrors,
    settings,
    declaredFacts: [],
    model,
    now: mentorProactiveNow,
  });
  return { model, facts };
}

describe("catálogo P0", () => {
  it("tem 12 a 20 linhas, cada padrão usado tem avaliador e não liga needsField", () => {
    expect(MENTOR_SIGNAL_CATALOG.length).toBeGreaterThanOrEqual(12);
    expect(MENTOR_SIGNAL_CATALOG.length).toBeLessThanOrEqual(20);
    expect(
      MENTOR_SIGNAL_CATALOG.some(
        (row) => row.id === "razao.minutes_per_hit.discipline.7d",
      ),
    ).toBe(false);
    for (const row of MENTOR_SIGNAL_CATALOG) {
      expect(PATTERNS).toContain(row.pattern);
      expect(MENTOR_PATTERN_EVALUATORS[row.pattern]).toBeTypeOf("function");
    }
    expect(
      MENTOR_SIGNAL_CATALOG.filter(
        (row) => row.enabled && row.needsField != null,
      ),
    ).toEqual([]);
    expect(Object.keys(MENTOR_PATTERN_EVALUATORS).sort()).toEqual(
      [...PATTERNS].sort(),
    );
  });

  it("declara individual ou agregado e o agregado agrupa pelo sinal", () => {
    const aggregated = MENTOR_SIGNAL_CATALOG.filter(
      (row) => row.form === "aggregated",
    );
    const individual = MENTOR_SIGNAL_CATALOG.filter(
      (row) => row.form === "individual",
    );
    expect(aggregated.length).toBeGreaterThan(0);
    expect(individual.length).toBeGreaterThan(0);
    expect(individual.map((row) => row.id)).toEqual(
      expect.arrayContaining([
        "delta.accuracy.topic.7d",
        "tendencia.accuracy.topic.30d",
        "contradicao.daily_goal_minutes.student.day",
      ]),
    );
    const { model, facts } = fixture();
    const candidates = buildCatalogCandidates({
      facts,
      model,
      revisions: mentorProactiveRevisions,
      errors: mentorProactiveErrors,
      topics: mentorProactiveTopics,
      now: mentorProactiveNow,
    });
    const aggregateCandidates = candidates.filter(
      (candidate) => candidate.form === "aggregated",
    );
    expect(aggregateCandidates.length).toBeGreaterThan(0);
    for (const candidate of aggregateCandidates) {
      expect(candidate.group).toBe(`signal:${candidate.signalId}`);
      expect(candidate.key).toBe(`${candidate.signalId}#${candidate.group}`);
      expect(candidate.examples?.length ?? 0).toBeLessThanOrEqual(3);
      expect(candidate.examples?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it("requirements usam o sujeito do próprio fato e não dependem da ordem", () => {
    const topics = mentorProactiveTopics.map((topic) => ({
      ...topic,
      performance: {
        ...topic.performance,
        ...(topic.id === 1
          ? { incidencia: 0.8, accuracy: 70 }
          : topic.id === 2
            ? { incidencia: 0.8, accuracy: 30 }
            : {}),
      },
    })) as Topic[];
    const model = buildMentorStudentModel({
      topics,
      disciplines: mentorProactiveDisciplines,
      revisions: mentorProactiveRevisions,
      errors: mentorProactiveErrors,
      settings: mentorProactiveSettings,
      facts: mentorProactiveFacts,
      now: mentorProactiveNow,
    });
    const facts = buildStudentFacts({
      topics,
      disciplines: mentorProactiveDisciplines,
      revisions: mentorProactiveRevisions,
      errors: mentorProactiveErrors,
      settings: mentorProactiveSettings,
      declaredFacts: [],
      model,
      now: mentorProactiveNow,
    });
    const normal = buildCatalogCandidates({
      facts,
      model,
      revisions: mentorProactiveRevisions,
      errors: mentorProactiveErrors,
      now: mentorProactiveNow,
    });
    const reversedModel = buildMentorStudentModel({
      topics: [...topics].reverse(),
      disciplines: [...mentorProactiveDisciplines].reverse(),
      revisions: [...mentorProactiveRevisions].reverse(),
      errors: [...mentorProactiveErrors].reverse(),
      settings: mentorProactiveSettings,
      facts: mentorProactiveFacts,
      now: mentorProactiveNow,
    });
    const reversed = buildCatalogCandidates({
      facts: [...facts].reverse(),
      model: reversedModel,
      revisions: [...mentorProactiveRevisions].reverse(),
      errors: [...mentorProactiveErrors].reverse(),
      now: mentorProactiveNow,
    });
    const incidencia = normal.filter(
      (candidate) => candidate.signalId === "limiar.incidencia.topic.all",
    );
    expect(incidencia.length).toBe(1);
    expect(incidencia[0].numberAttribute).toBe("accuracy");
    expect(incidencia[0].examples?.[0]?.value).toBe(30);
    expect(renderCatalogTemplate(incidencia[0])).toContain("30%");
    expect(renderCatalogTemplate(incidencia[0])).not.toContain("80%");
    expect(catalogPolicyData({}, incidencia[0]).weakDisciplines).toContainEqual(
      expect.objectContaining({ accuracy: 30 }),
    );
    expect(reversed.map((candidate) => candidate.key).sort()).toEqual(
      normal.map((candidate) => candidate.key).sort(),
    );
    expect(
      reversed.map((candidate) => renderCatalogTemplate(candidate)).sort(),
    ).toEqual(
      normal.map((candidate) => renderCatalogTemplate(candidate)).sort(),
    );
  });

  it("número ausente não vira o primary e registra atributo_ausente", () => {
    const topics = mentorProactiveTopics.map((topic) =>
      topic.id === 2
        ? {
            ...topic,
            performance: {
              ...topic.performance,
              questionsResolved: 0,
              accuracy: 0,
              correctCount: 0,
              errorCount: 4,
              incidencia: 0.8,
            },
          }
        : topic,
    ) as Topic[];
    const model = buildMentorStudentModel({
      topics,
      disciplines: mentorProactiveDisciplines,
      revisions: mentorProactiveRevisions,
      errors: mentorProactiveErrors,
      settings: mentorProactiveSettings,
      facts: mentorProactiveFacts,
      now: mentorProactiveNow,
    });
    const facts = buildStudentFacts({
      topics,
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
    const missing = candidates.find(
      (candidate) =>
        candidate.signalId === "limiar.incidencia.topic.all" &&
        candidate.precheckRefusal === "atributo_ausente",
    );
    expect(missing).toBeTruthy();
    const verdict = decideMentorVerdict({
      cycleId: "cycle-missing",
      now: mentorProactiveNow,
      candidates: [missing!],
      facts: facts as any,
      deliveries: [],
      disjuntor: { deliveriesToday: 0, maxPerDay: 24 },
    });
    expect(verdict.action).toBe("silence");
    expect(verdict.rejected[0].reason).toBe("atributo_ausente");
  });

  it("singular e plural nos moldes de contagem", () => {
    const { model, facts } = fixture();
    const base = buildCatalogCandidates({
      facts,
      model,
      revisions: mentorProactiveRevisions,
      errors: mentorProactiveErrors,
      now: mentorProactiveNow,
    })[0];
    const cases = [
      [
        "prazo.overdue_queue.student.day",
        "Lote de hoje: 1 revisão de 2 tópicos vencidos",
        "Lote de hoje: 2 revisões de 2 tópicos vencidos",
      ],
      ["delta.accuracy.topic.7d", "1 ponto", "2 pontos"],
      ["tendencia.accuracy.topic.30d", "1 leitura", "2 leituras"],
      ["limiar.days_without_study.student.day", "1 dia", "2 dias"],
      ["prazo.days_to_exam.student.day", "Falta 1 dia", "Faltam 2 dias"],
    ] as const;
    for (const [id, one, many] of cases) {
      const spec = MENTOR_SIGNAL_CATALOG.find((row) => row.id === id)!;
      const render = (n: number) =>
        renderCatalogTemplate({
          ...base,
          template: spec.template,
          numberValue: n,
          numberText: String(n),
          secondNumberValue: 2,
          displayTopicName: "Tópico A",
          topicName: "Tópico A",
          disciplineName: "Matéria A",
          extra: { causa: "conceito", exemplos: "Tópico A e Tópico B" },
        });
      expect(render(1)).toContain(one);
      expect(render(2)).toContain(many);
      for (const template of MENTOR_SIGNAL_CATALOG.filter((row) =>
        row.template.includes("{n}"),
      )) {
        const text = renderCatalogTemplate({
          ...base,
          template: template.template,
          numberValue: 1,
          numberText: "1",
          extra: { causa: "conceito", exemplos: "Tópico A e Tópico B" },
        });
        expect(text).not.toMatch(
          /\b1 (revisões|tópicos|dias|pontos|leituras|minutos|disciplinas)\b/,
        );
        const two = renderCatalogTemplate({
          ...base,
          template: template.template,
          numberValue: 2,
          numberText: "2",
          extra: { causa: "conceito", exemplos: "Tópico A e Tópico B" },
        });
        expect(two).not.toMatch(
          /\b2 (revisão|tópico|dia|ponto|leitura|minuto|disciplina)\b/,
        );
      }
    }
  });

  it("ids são únicos e só usam os três construtores existentes", () => {
    const ids = MENTOR_SIGNAL_CATALOG.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of MENTOR_SIGNAL_CATALOG) {
      expect(["revisao", "questoes", "bloco"]).toContain(row.action);
      expect(row.template.length).toBeGreaterThan(8);
    }
  });

  it("nenhum molde tem dígito fora de {n}/{m}", () => {
    for (const row of MENTOR_SIGNAL_CATALOG) {
      expect(catalogTemplateIssue(row.template), row.id).toBeNull();
    }
  });

  it("a fixture gera candidatos com fato, ação e chave estável", () => {
    const { model, facts } = fixture();
    const candidates = buildCatalogCandidates({
      facts,
      model,
      revisions: mentorProactiveRevisions,
      errors: mentorProactiveErrors,
      now: mentorProactiveNow,
    });
    expect(candidates.length).toBeGreaterThan(0);
    const factKeys = new Set(facts.map((fact) => fact.key));
    for (const candidate of candidates) {
      expect(candidate.key.startsWith(`${candidate.signalId}#`)).toBe(true);
      expect(candidate.factKeys.length).toBeGreaterThanOrEqual(1);
      for (const key of candidate.factKeys)
        expect(factKeys.has(key)).toBe(true);
      expect(candidate.prepared.count).toBeGreaterThan(0);
      expect(candidate.evidence.length).toBeGreaterThanOrEqual(1);
      const candidateFacts = candidateFactLites(candidate);
      const guard = assertRecado(
        renderCatalogTemplate(candidate),
        {
          now: mentorProactiveNow,
          data: catalogPolicyData({}, candidate),
          facts: candidateFacts,
          dailyCap: 24,
          deliveredToday: 0,
          allowedNumbers: candidateNumbers(candidate),
        },
        "relatorio",
      );
      if (
        candidate.signalId === "limiar.streak.student.day" &&
        !candidateFacts.some((fact) => /\p{L}/u.test(fact.value))
      ) {
        // CTO 14/12: fato só-dígito não prova nada. O card cala.
        expect(
          guard.ok,
          `${candidate.signalId}: ${JSON.stringify(guard)}`,
        ).toBe(false);
        expect(guard.reason).toBe("sem_dado_verificavel");
        continue;
      }
      expect(guard.ok, `${candidate.signalId}: ${JSON.stringify(guard)}`).toBe(
        true,
      );
    }
  });

  it("limiar.streak entrega quando o fato citável tem palavra", () => {
    // A fixture base está 3 dias parada (sequência derivada quebrada).
    // Para o limiar existir, atividade real até ontem: sessões de 06 e
    // 07/12 somadas às de 01–05/12 mantêm a sequência viva em 08/12.
    const { model, facts } = fixture({
      ...mentorProactiveSettings,
      studySessionLog: [
        ...(mentorProactiveSettings.studySessionLog ?? []),
        ...["2026-12-06", "2026-12-07"].map((date) => ({
          date,
          hourStart: 21,
          durationMin: 25,
          accuracy: 0.7,
          disciplineId: 1,
          questions: 10,
          correct: 7,
          startedAt: `${date}T21:00:00`,
          endedAt: `${date}T21:25:00`,
        })),
      ],
    });
    expect(model.streak).toBeGreaterThanOrEqual(3);
    const candidates = buildCatalogCandidates({
      facts,
      model,
      revisions: mentorProactiveRevisions,
      errors: mentorProactiveErrors,
      now: mentorProactiveNow,
    });
    const candidate = candidates.find(
      (row) => row.signalId === "limiar.streak.student.day",
    );
    expect(candidate).toBeDefined();
    const guard = assertRecado(
      renderCatalogTemplate(candidate!),
      {
        now: mentorProactiveNow,
        data: catalogPolicyData({}, candidate!),
        facts: [
          {
            kind: "student_fact",
            key: "streak|phrase",
            value: `está em ${candidate!.numberValue}`,
          },
        ],
        dailyCap: 24,
        deliveredToday: 0,
        allowedNumbers: candidateNumbers(candidate!),
      },
      "relatorio",
    );
    expect(guard.ok, JSON.stringify(guard)).toBe(true);
  });
});
