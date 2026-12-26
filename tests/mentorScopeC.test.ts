/** @vitest-environment node */
/**
 * Escopo C: caderno de erros vivo, painel de eficácia, streak derivada,
 * voz (feature-detection/fallback) e decisão fresca em background.
 * A decisão nativa é simulada pelo núcleo compartilhado, que o Java espelha
 * (MentorDecision.java): motivo morto cala, fato novo notifica, sem abrir app.
 */
import { describe, expect, it, vi } from "vitest";
import {
  dueQuestionErrorRetests,
  filterQuestionErrorRecords,
  initialQuestionErrorReview,
  mergeQuestionErrorReview,
  normalizeQuestionErrorReview,
  transitionQuestionErrorReview,
} from "@shared/errorNotebook";
import {
  collectStudyActivity,
  deriveStudyStreak,
  isStudyActivityEvent,
} from "@shared/studyStreak";
import { aggregateMentorEfficacy } from "@shared/mentorEfficacy";
import {
  buildMentorNativeSnapshotBase,
  decideMentorNative,
  finalizeMentorNativeSnapshot,
  type MentorNativeSnapshot,
} from "@shared/mentorNativeSnapshot";
import { buildMentorSignalsV2 } from "@shared/mentorProactiveV2";
import { mentorIntentsWithData, mentorIntentFallback } from "@shared/mentorWeek";
import { smartMergeDatabases } from "@shared/merge";
import {
  mentorSpeechText,
  mentorVoiceSupport,
  speakMentorText,
  startMentorDictation,
} from "../client/src/lib/mentorVoice";

const NOW = new Date("2026-12-18T10:00:00").getTime();

describe("caderno de erros vivo", () => {
  it("combina disciplina do plano e disciplina da base sem atribuir outro vínculo", () => {
    const errors = [
      { id: 1, disciplineId: 4, topicId: 2, cause: "leitura" },
      {
        id: 2,
        disciplineId: 0,
        bankDisciplina: "Direito Administrativo (Doutrina e Leis Federais)",
        cause: "leitura",
      },
      {
        id: 3,
        disciplineId: 7,
        bankDisciplina: "Direito Administrativo",
        cause: "leitura",
      },
      { id: 4, disciplineId: 4, topicId: 2, cause: "conceito" },
    ];
    const scope = {
      disciplineId: 4,
      disciplineName: "Direito Administrativo",
      cause: "leitura",
    };
    expect(
      filterQuestionErrorRecords(errors, scope).map((error) => error.id),
    ).toEqual([1, 2]);
    expect(
      filterQuestionErrorRecords(errors, { ...scope, topicId: 2 }).map(
        (error) => error.id,
      ),
    ).toEqual([1]);
    expect(filterQuestionErrorRecords(errors, { ids: [4] })).toEqual([
      errors[3],
    ]);
  });

  it("nasce pendente com re-teste em 1 dia; revisado agenda 3 dias", () => {
    const initial = initialQuestionErrorReview("2026-12-18T09:00:00.000Z");
    expect(initial.reviewState).toBe("pendente");
    const revisado = transitionQuestionErrorReview(
      { createdAt: "2026-12-17T09:00:00.000Z", ...initial },
      "revisado",
      NOW,
    );
    expect(revisado.reviewState).toBe("revisado");
    expect(revisado.retestDueAt).toBe("2026-12-21");
  });

  it("re-teste acertado sobe degrau; errado volta para pendente", () => {
    const pendente = { createdAt: "2026-12-16T09:00:00.000Z" };
    const acertou1 = transitionQuestionErrorReview(pendente, "acertei", NOW);
    expect(acertou1.reviewState).toBe("revisado");
    expect(acertou1.retestCount).toBe(1);
    const acertou2 = transitionQuestionErrorReview(
      { ...pendente, ...acertou1 },
      "acertei",
      NOW,
    );
    expect(acertou2.reviewState).toBe("superado");
    expect(acertou2.retestDueAt).toBeNull();
    const errou = transitionQuestionErrorReview(
      { ...pendente, ...acertou1 },
      "errei",
      NOW,
    );
    expect(errou.reviewState).toBe("pendente");
    expect(errou.retestDueAt).toBe("2026-12-19");
    expect(errou.lastRetestResult).toBe("errei");
  });

  it("legado sem estado é pendente com re-teste vencido", () => {
    const legacy = normalizeQuestionErrorReview({
      createdAt: "2026-12-10T09:00:00.000Z",
    });
    expect(legacy.reviewState).toBe("pendente");
    expect(legacy.retestDueAt).toBe("2026-12-11");
    const due = dueQuestionErrorRetests(
      [
        { id: 1, createdAt: "2026-12-10T09:00:00.000Z" },
        {
          id: 2,
          createdAt: "2026-12-10T09:00:00.000Z",
          reviewState: "superado" as const,
          retestDueAt: null,
        },
      ],
      "2026-12-18",
    );
    expect(due.map((row) => row.error.id)).toEqual([1]);
    expect(due[0].overdueDays).toBe(7);
  });

  it("merge fica com a transição mais recente e não ressuscita superado", () => {
    const merged = mergeQuestionErrorReview(
      {
        createdAt: "2026-12-10T09:00:00.000Z",
        reviewState: "superado",
        reviewStateUpdatedAt: "2026-12-15T09:00:00.000Z",
        retestDueAt: null,
        retestCount: 2,
      },
      { createdAt: "2026-12-10T09:00:00.000Z" },
    );
    expect(merged.reviewState).toBe("superado");
    expect(merged.retestCount).toBe(2);
  });

  it("merge de bancos preserva estado do erro duplicado", () => {
    const base = (review: Record<string, unknown>) => ({
      users: [{ id: 1, settings: { studyStreak: { current: 0, best: 0, lastStudyDate: null } } }],
      disciplines: [{ id: 1, userId: 1, name: "Português" }],
      topics: [{ id: 1, userId: 1, disciplineId: 1, name: "Crase" }],
      revisions: [],
      questionErrors: [
        {
          id: 1,
          userId: 1,
          topicId: 1,
          disciplineId: 1,
          questionId: "#123",
          statement: "Questão de crase",
          alternatives: [],
          createdAt: "2026-12-10T09:00:00.000Z",
          ...review,
        },
      ],
      counters: {},
    });
    const merged = smartMergeDatabases(
      base({}) as any,
      base({
        reviewState: "revisado",
        reviewStateUpdatedAt: "2026-12-17T09:00:00.000Z",
        retestDueAt: "2026-12-20",
        retestCount: 1,
      }) as any,
    );
    expect(merged.questionErrors).toHaveLength(1);
    expect(merged.questionErrors![0].reviewState).toBe("revisado");
    expect(merged.questionErrors![0].retestDueAt).toBe("2026-12-20");
  });

  it("sinal proativo cobra re-teste vencido com ação para o erro", () => {
    const data = {
      errorRetests: {
        due: 3,
        topic: "Crase",
        discipline: "Português",
        topicId: 7,
        errorId: 42,
        overdueDays: 2,
      },
    };
    expect(mentorIntentsWithData(data)).toContain("erro_reteste");
    const signal = buildMentorSignalsV2(data).find(
      (row) => row.intent === "erro_reteste",
    )!;
    expect(signal.fact).toContain("3 re-testes de erro vencidos");
    expect(signal.action.route).toBe("/question-errors?errorId=42");
    expect(mentorIntentFallback("erro_reteste", data)).toContain("Crase");
  });
});

describe("streak derivada de dias reais", () => {
  it("conta dias consecutivos reais e ignora contador guardado", () => {
    const streak = deriveStudyStreak(
      ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-17", "2026-12-10"],
      NOW,
      20,
    );
    expect(streak.current).toBe(3);
    expect(streak.best).toBe(20);
    expect(streak.lastStudyDate).toBe("2026-12-17");
    expect(streak.studiedToday).toBe(false);
  });

  it("evento administrativo do ledger não é estudo; revisão concluída é", () => {
    const admin = [
      { type: "revision", title: "Revisão agendada: Crase" },
      { type: "revision", title: "Revisão ignorada: Crase" },
      { type: "revision", title: "Revisão reaberta: Crase" },
      { type: "session", title: "Disciplinas mescladas: A → B" },
      { type: "session", title: "Consolidação: 2 grupo(s)" },
      { type: "lesson", title: "Lei seca: 3 cartão(ões) montado(s)" },
      { type: "spacing", title: "Espaçamento corrigido: 1 revisão(ões)" },
    ];
    for (const event of admin) expect(isStudyActivityEvent(event)).toBe(false);
    const estudo = [
      { type: "revision", title: "Revisão concluída: Crase" },
      { type: "revision", title: "Revisões concluídas em lote: Crase" },
      { type: "session", title: "Sessão guiada" },
      { type: "lesson", title: "Aula interativa estudada: Crase" },
      { type: "answer", title: "Acertou: Crase" },
      { type: "browser", title: "Estudou hoje: Crase" },
      { type: "error", title: "Erro registrado: Crase" },
    ];
    for (const event of estudo) expect(isStudyActivityEvent(event)).toBe(true);

    // Criar revisão hoje não zera os dias parado de quem estudou há 5.
    const activity = collectStudyActivity({
      settings: {
        studySessionLog: [{ startedAt: "2026-12-13T09:00:00" }],
        studyEvents: [
          {
            id: "rev-1",
            type: "revision",
            occurredAt: "2026-12-18T09:00:00",
            title: "Revisão agendada: Crase",
            detail: "Prevista para 2026-12-18",
          },
        ],
      },
    });
    const streak = deriveStudyStreak(activity, NOW);
    expect(streak.lastStudyDate).toBe("2026-12-13");
    expect(streak.studiedToday).toBe(false);
  });

  it("sequência quebrada zera o atual; hoje mantém viva", () => {
    expect(
      deriveStudyStreak(["2026-12-14", "2026-12-15"], NOW).current,
    ).toBe(0);
    const today = deriveStudyStreak(["2026-12-17", "2026-12-18"], NOW);
    expect(today.current).toBe(2);
    expect(today.studiedToday).toBe(true);
  });
});

describe("painel de eficácia", () => {
  it("agrega entregue/aberto/ignorado/adiado/avaliado/virou estudo", () => {
    const at = (hour: number) => new Date(`2026-12-17T${String(hour).padStart(2, "0")}:00:00`).getTime();
    const result = aggregateMentorEfficacy({
      now: NOW,
      delivered: [
        { messageId: 1, intent: "revisao_vencida", at: at(10) },
        { messageId: 2, intent: "revisao_vencida", at: at(20) },
        { messageId: 3, intent: "erro_reteste", at: at(20) },
        // turno repete a mensagem 1: não duplica o universo
        { messageId: 1, intent: null, at: at(10) },
      ],
      feedback: [
        { type: "opened", at: new Date(at(10) + 5 * 60_000).toISOString(), messageId: 1, intent: "revisao_vencida", hour: 10 },
        { type: "thumbs_up", at: new Date(at(10) + 6 * 60_000).toISOString(), messageId: 1, intent: "revisao_vencida", hour: 10 },
        { type: "ignored", at: new Date(at(20) + 24 * 3600_000).toISOString(), messageId: 2, intent: "revisao_vencida", hour: 20 },
        { type: "snoozed", at: new Date(at(20) + 10 * 60_000).toISOString(), messageId: 3, intent: "erro_reteste", hour: 20 },
        { type: "opened", at: new Date(at(20) + 15 * 60_000).toISOString(), messageId: 3, intent: "erro_reteste", hour: 20 },
      ],
      // estudo 1h depois da abertura da mensagem 1; nada depois da 3
      studyAt: [at(11)],
    });
    expect(result.totals.delivered).toBe(3);
    expect(result.totals.opened).toBe(2);
    expect(result.totals.ignored).toBe(1);
    expect(result.totals.snoozed).toBe(1);
    expect(result.totals.rated).toBe(1);
    expect(result.totals.converted).toBe(1);
    expect(result.byIntent.find((row) => row.key === "erro_reteste")?.opened).toBe(1);
    expect(result.byHourBand.find((row) => row.key === "manha")?.converted).toBe(1);
    expect(result.byHourBand.find((row) => row.key === "noite")?.delivered).toBe(2);
  });
});

describe("voz: feature-detection e fallback", () => {
  it("sem API, suporte falso e nada quebra", () => {
    expect(mentorVoiceSupport({})).toEqual({ tts: false, dictation: false });
    expect(speakMentorText("Olá", { win: {} })).toBe(false);
    expect(
      startMentorDictation({ onTranscript: () => {}, win: {} }),
    ).toBeNull();
  });

  it("TTS mockado fala texto limpo em pt-BR", () => {
    const spoken: any[] = [];
    class FakeUtterance {
      lang = "";
      rate = 1;
      voice: unknown = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(public text: string) {}
    }
    const win = {
      SpeechSynthesisUtterance: FakeUtterance,
      speechSynthesis: {
        cancel: vi.fn(),
        speak: (utterance: unknown) => spoken.push(utterance),
        getVoices: () => [{ lang: "pt-BR", name: "Voz" }],
      },
    };
    expect(mentorVoiceSupport(win).tts).toBe(true);
    expect(speakMentorText("**Crase** de novo.", { win })).toBe(true);
    expect(spoken[0].text).toBe("Crase de novo.");
    expect(spoken[0].lang).toBe("pt-BR");
    expect(mentorSpeechText("[link](https://exemplo.com) e `código`")).toBe(
      "link e código",
    );
  });

  it("ditado mockado entrega transcrição final", () => {
    class FakeRecognition {
      lang = "";
      interimResults = true;
      continuous = true;
      onresult: any = null;
      onerror: any = null;
      onend: any = null;
      start() {
        this.onresult?.({
          results: [[{ transcript: "quero revisar crase" }]],
        });
      }
      stop() {}
    }
    const heard: string[] = [];
    const stop = startMentorDictation({
      onTranscript: (text) => heard.push(text),
      win: { webkitSpeechRecognition: FakeRecognition },
    });
    expect(stop).not.toBeNull();
    expect(heard).toEqual(["quero revisar crase"]);
  });
});

function snapshotFixture(
  patch: Partial<MentorNativeSnapshot> = {},
): MentorNativeSnapshot {
  const base = buildMentorNativeSnapshotBase({
    data: {
      pendingRevisions: 2,
      streak: { current: 5, studiedToday: false },
      lastStudyDay: "2026-12-17",
      errorRetests: { due: 1, topic: "Crase", errorId: 9 },
    },
    revisions: [
      { topicId: 7, scheduledDate: "2026-12-16", completed: false },
      { topicId: 7, scheduledDate: "2026-12-17", completed: false },
    ],
    errors: [
      {
        id: 9,
        topicId: 7,
        createdAt: "2026-12-15T09:00:00.000Z",
        reviewState: "pendente",
        retestDueAt: "2026-12-16",
      },
    ],
    topics: [{ id: 7, name: "Crase", disciplineId: 1 }],
    disciplines: [{ id: 1, name: "Português" }],
    now: NOW,
  });
  return {
    ...finalizeMentorNativeSnapshot(base, {
      pausedUntil: null,
      dailyCap: 2,
      deliveredToday: 0,
      now: NOW,
    }),
    ...patch,
  };
}

describe("decisão fresca em background (simulação do worker)", () => {
  it("fato novo notifica sem abrir o app", () => {
    const decision = decideMentorNative({
      snapshot: snapshotFixture(),
      now: NOW + 30 * 60_000,
      mode: "periodic",
    });
    expect(decision.action).toBe("notify");
    expect(decision.reason).toBe("fato_novo");
    expect(decision.fact).toBeTruthy();
    expect(decision.route).toBeTruthy();
  });

  it("motivo morto cala o recado agendado (já estudou, fila zerou)", () => {
    const snapshot = snapshotFixture({
      revisionDueDays: [],
      retestDueDays: [],
      errorPattern: null,
      lastStudyDay: "2026-12-18",
      streakCurrent: 6,
    });
    const decision = decideMentorNative({
      snapshot,
      now: NOW + 60_000,
      mode: "scheduled",
      scheduledIntent: "sequencia_risco",
      scheduledFingerprint: "sequencia_risco|5",
    });
    expect(decision.action).toBe("skip");
    expect(decision.reason).toBe("motivo_morto");
  });

  it("motivo vivo entrega; slot agendado não é roubado por sinal mais forte", () => {
    const alive = decideMentorNative({
      snapshot: snapshotFixture(),
      now: NOW + 60_000,
      mode: "scheduled",
      scheduledIntent: "revisao_vencida",
    });
    expect(["deliver", "swap"]).toContain(alive.action);

    const weakScheduled = decideMentorNative({
      snapshot: snapshotFixture({
        revisionDueDays: [
          { day: "2026-12-10", count: 30, topic: "Crase", topicId: 7 },
        ],
      }),
      now: NOW + 60_000,
      mode: "scheduled",
      scheduledIntent: "sequencia_risco",
    });
    expect(weakScheduled.action).toBe("deliver");
    expect(weakScheduled.intent).toBe("sequencia_risco");
  });

  it("pausa, teto explícito e snapshot velho calam; novidade/espaçamento não", () => {
    const base = snapshotFixture();
    expect(
      decideMentorNative({
        snapshot: { ...base, pausedUntil: NOW + 3600_000 },
        now: NOW,
        mode: "periodic",
      }).reason,
    ).toBe("pausado");
    // Teto explícito do snapshot (2) continua valendo...
    expect(
      decideMentorNative({
        snapshot: { ...base, deliveredToday: 2 },
        now: NOW,
        mode: "periodic",
      }).reason,
    ).toBe("teto_atingido");
    // ...sem teto (0), muitos entregues hoje não calam.
    expect(
      decideMentorNative({
        snapshot: { ...base, dailyCap: 0, deliveredToday: 30 },
        now: NOW,
        mode: "periodic",
      }).action,
    ).toBe("notify");
    const first = decideMentorNative({
      snapshot: base,
      now: NOW,
      mode: "periodic",
    });
    expect(
      decideMentorNative({
        snapshot: {
          ...base,
          history: [{ fingerprint: first.fingerprint!, at: NOW }],
          lastNotifyAt: null,
          // todos os sinais já entregues
          revisionDueDays: base.revisionDueDays,
        },
        now: NOW + 5 * 3600_000,
        mode: "periodic",
      }).action,
    ).toBe("notify"); // sem cooldown, sinal já entregue também pode voltar
    // Sem espaçamento mínimo: 1 min depois do último aviso fala de novo.
    const encostado = decideMentorNative({
      snapshot: { ...base, lastNotifyAt: NOW - 60_000 },
      now: NOW,
      mode: "periodic",
    });
    expect(encostado.action).toBe("notify");
    expect(encostado.reason).toBe("fato_novo");
    expect(
      decideMentorNative({
        snapshot: base,
        now: NOW + 8 * 24 * 3600_000,
        mode: "periodic",
      }).reason,
    ).toBe("snapshot_velho");
    // Recado agendado iminente não segura o worker (sem reserva/gap).
    expect(
      decideMentorNative({
        snapshot: {
          ...base,
          scheduled: [{ intent: "revisao_vencida", at: NOW + 10 * 60_000 }],
        },
        now: NOW,
        mode: "periodic",
      }).action,
    ).toBe("notify");
  });

  it("relógio avança sobre o snapshot: revisão de amanhã vira vencida", () => {
    const snapshot = snapshotFixture({
      revisionDueDays: [{ day: "2026-12-19", count: 1, topic: "Crase", topicId: 7 }],
      retestDueDays: [],
      lastStudyDay: "2026-12-18",
      streakCurrent: 1,
    });
    const tomorrow = new Date("2026-12-19T10:00:00").getTime();
    const decision = decideMentorNative({
      snapshot,
      now: tomorrow,
      mode: "periodic",
    });
    expect(decision.action).toBe("notify");
    expect(decision.intent).toBe("revisao_vencida");
  });
});
