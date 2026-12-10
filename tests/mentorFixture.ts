import type {
  MentorFactLite,
  MentorPolicyContext,
  MentorPolicyData,
} from "@shared/mentorPolicy";

/**
 * Fixture única do recado conversacional (§7 do desenho do Arquiteto).
 *
 * Todos os números dos testes novos saem daqui: 8970 revisões vencidas,
 * 40 revisões hoje (12 de Raciocínio Lógico), 32% e 12 questões na disciplina
 * fraca, 7 de 9 erros em Crase, 3 dias parado, prova em 5 dias, 250 minutos de
 * Constitucional e 6 redações.
 */

const todayRevisions: NonNullable<MentorPolicyData["todayRevisions"]> =
  Array.from({ length: 40 }, (_, index) =>
    index < 12
      ? {
          discipline: "Raciocínio Lógico",
          topic: index % 2 === 0 ? "Análise Combinatória" : "Probabilidade",
          revisionNumber: index + 1,
        }
      : {
          discipline: index % 2 === 0 ? "Português" : "Direito Constitucional",
          topic: index % 2 === 0 ? "Crase" : "Controle de Constitucionalidade",
          revisionNumber: index + 1,
        },
  );

export const mentorFixtureData: MentorPolicyData = {
  pendingRevisions: 8970,
  todayRevisions,
  weakDisciplines: [
    { name: "Raciocínio Lógico", accuracy: 32, questionsResolved: 12 },
  ],
  recentErrors: [
    { discipline: "Português", topic: "Crase", count: 7, total: 9 },
  ],
  daysWithoutStudy: 3,
  daysToExam: 5,
  minutesByDiscipline: [{ name: "Direito Constitucional", minutes: 250 }],
  essays: 6,
};

/**
 * Fatos salvos da fixture. O segundo é longo de propósito: é o que prova o
 * limite de 6 palavras coladas do aluno (`fato_colado`).
 */
export const mentorFixtureFacts: MentorFactLite[] = [
  {
    kind: "preference",
    key: "ordem_estudo",
    value: "prefere resolver questões antes de teoria",
    confidence: 0.7,
  },
  {
    kind: "preference",
    key: "rotina",
    value: "gosta de estudar de manhã cedo antes do trabalho",
    confidence: 0.6,
  },
];

/** Contexto pronto para `decideMentorDelivery`/`assertRecado`. */
export function mentorFixtureCtx(
  overrides: Partial<MentorPolicyContext> = {},
): MentorPolicyContext {
  return {
    now: new Date(2026, 11, 8, 9, 0, 0).getTime(),
    data: mentorFixtureData,
    facts: mentorFixtureFacts,
    ...overrides,
  };
}
