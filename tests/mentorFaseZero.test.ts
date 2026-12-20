/** @vitest-environment node */
/**
 * Fase 0 da proatividade: o dono cala o app, não o relógio.
 *
 * Prova, no servidor e nas regras puras:
 *   (a) pausa ativa silencia card e push, com motivo gravado `pausado_ate`;
 *   (b) o breakdown gravado é o veredito real (materialidade, novidade,
 *       urgência, peso da razão, penalidade), não 1/1/1/1 decorativo;
 *   (c) nenhum texto do app promete janela de horário, e a pausa 1/7/30 é a
 *       válvula oferecida ao aluno;
 *   (d) a pausa sobrevive a reinício e expira no dia certo.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as storage from "../server/jsonStorage";
import { appRouter } from "../server/routers";
import {
  MENTOR_CAPABILITIES,
  capabilityClaim,
  mentorCapabilitiesPromptBlock,
  mentorCapabilitiesUiText,
} from "@shared/mentorCapabilities";
import { MENTOR_DECISION_REASONS } from "@shared/mentorDecision";
import { MENTOR_REFUSALS, mentorVerdictBreakdown } from "@shared/mentorVerdict";
import type { MentorCatalogCandidate } from "@shared/mentorCatalog";
import {
  MENTOR_PAUSE_DAYS,
  MENTOR_DAILY_CAP_HARD,
  mentorPauseEnd,
  mentorPauseSkipReason,
  mentorPausedUntil,
  mentorValidityExpired,
} from "@shared/mentorPolicy";
import { addLocalDays, localDayISO } from "@shared/localDay";

const root = path.resolve(import.meta.dirname, "..");

let dir = "";
let userId = 0;

async function seed() {
  await storage.upsertUser({ openId: "aluno-f0", name: "Aluno F0" });
  const user = (await storage.getUserByOpenId("aluno-f0"))!;
  userId = user.id;
  const today = localDayISO();
  await storage.updateUserSettings(userId, {
    studyStreak: {
      current: 5,
      best: 9,
      lastStudyDate: addLocalDays(today, -3),
    },
    dailyGoalMinutes: 60,
    exams: [
      {
        id: "pf",
        name: "PF Agente",
        date: addLocalDays(today, 5),
        targetScore: 70,
      },
    ],
    studySessionLog: Array.from({ length: 6 }, (_, index) => ({
      date: addLocalDays(today, -(index + 1)),
      hourStart: 21,
      durationMin: 20 + index,
      accuracy: 0.7,
      questions: 10,
      correct: 7,
    })),
  } as any);

  const names = ["Raciocínio Lógico", "Português", "Direito Constitucional"];
  for (const [index, name] of names.entries()) {
    const { id: disciplineId } = await storage.createDiscipline({
      userId,
      name,
      color: "#111111",
      weight: 1,
    });
    const { id: topicId } = await storage.createTopic({
      userId,
      disciplineId,
      name: index === 1 ? "Crase" : `Revisão ${index === 0 ? "A" : "B"}`,
      studyDate: addLocalDays(today, -10),
      notes: null,
    });
    await storage.updateTopicPerformance(topicId, userId, {
      correctCount: index === 0 ? 4 : 6,
      errorCount: index === 0 ? 8 : 5,
    });
    await storage.createRevisions([
      {
        userId,
        topicId,
        revisionNumber: 1,
        scheduledDate: addLocalDays(today, -1),
        type: "revision",
      } as any,
    ]);
  }
  await storage.getOrCreateMentorThread(userId);
}

function caller() {
  return appRouter.createCaller({ user: { id: userId } } as any);
}

function atHour(hour: number, offsetDays = 0): number {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  date.setHours(hour, 0, 0, 0);
  return date.getTime();
}

async function assistantMessages(): Promise<any[]> {
  const thread = await storage.getOrCreateMentorThread(userId);
  const messages = await storage.listMentorMessages(userId, thread.id, 200);
  return messages.filter((message: any) => message.role === "assistant");
}

async function pause(days: number, now = Date.now()) {
  const until = mentorPauseEnd(now, days);
  await storage.updateUserSettings(userId, { mentorPausedUntil: until } as any);
  return until;
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "soe-f0-"));
  storage.setDataDir(dir);
  storage.resetCache();
  await seed();
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  storage.resetCache();
});

describe("(a) pausa do dono cala card e push", () => {
  it("pausa ativa: o ciclo não prepara nada e grava o motivo pausado_ate", async () => {
    const until = await pause(7);
    const result = await caller().mentor.proactiveCycle({ now: atHour(12) });
    expect(result.delivered).toBe(0);
    expect(result.prepared).toBe(0);
    expect(result.skipped).toContainEqual({
      key: "pausado_ate",
      reason: "pausado_ate",
    });
    expect(await assistantMessages()).toHaveLength(0);
    expect(
      await storage.listMentorOpportunities(userId, { limit: 10 }),
    ).toHaveLength(0);
    const turns = await storage.getMentorTurnsForLocalDay(
      userId,
      localDayISO(new Date(atHour(12))),
    );
    expect(turns.at(-1)?.skipReason).toBe("pausado_ate");
    expect(turns.at(-1)?.delivered).toBe(false);
    expect(turns.at(-1)?.measurements).toBeNull();
    // A data de fim que o aluno escolheu fica no settings, não escondida.
    const settings: any = await storage.getUserSettings(userId);
    expect(settings.mentorPausedUntil).toBe(until);
  });

  it("pausa ativa: o push não é gerado nem agendado", async () => {
    const until = await pause(1);
    const api = caller();

    const beat = await api.mentor.beatPlan();
    expect(beat.slots).toHaveLength(0);
    expect(beat.items).toHaveLength(0);
    expect(beat.pausedUntil).toBe(until);

    const turn = (await api.mentor.proactiveTurn({
      at: atHour(18),
    })) as any;
    expect(turn.delivered).toBe(false);
    expect(turn.skipReason).toBe("pausado_ate");
    expect(await storage.listMentorAgenda(userId)).toHaveLength(0);
    expect(await assistantMessages()).toHaveLength(0);
  });

  it("sem pausa (ou com a pausa vencida), o card volta a sair", async () => {
    await storage.updateUserSettings(userId, {
      mentorPausedUntil: new Date(atHour(12, -2)).toISOString(),
    } as any);
    const result = await caller().mentor.proactiveCycle({ now: atHour(12) });
    expect(result.delivered).toBe(1);
    expect(await assistantMessages()).toHaveLength(1);
  });

  it("o motivo gravado é sempre pausado_ate, nunca um motivo de horário", async () => {
    await pause(30);
    const result = await caller().mentor.proactiveCycle({ now: atHour(23) });
    expect(result.skipped.map((row) => row.reason)).not.toContain(
      "quiet_hours",
    );
    expect(result.skipped.map((row) => row.reason)).toContain("pausado_ate");
  });
});

describe("(b) breakdown real nos dois motores", () => {
  it("o breakdown gravado reproduz o score do veredito, sem 1/1/1/1", async () => {
    await caller().mentor.proactiveCycle({ now: atHour(12) });
    const [row] = await storage.listMentorOpportunities(userId, { limit: 10 });
    const decision = row.decision as any;
    expect(decision).toBeTruthy();
    const b = decision.breakdown;
    expect(typeof b.materiality).toBe("number");
    expect(typeof b.reasonWeight).toBe("number");
    // Fórmula do veredito: 0,45 razão + 0,25 materialidade + 0,2 urgência
    // + 0,1 novidade - penalidade. O breakdown tem que fechar com o score.
    const recomputed =
      Math.round(
        Math.max(
          0,
          Math.min(
            1,
            0.45 * b.reasonWeight +
              0.25 * b.materiality +
              0.2 * b.urgency +
              0.1 * b.novelty -
              b.penalty,
          ),
        ) * 1000,
      ) / 1000;
    expect(recomputed).toBe(decision.score);
    expect(b.value).toBe(b.materiality);
    expect(b.timing).toBe(b.reasonWeight);
    // O conjunto decorativo 1/1/1/1 morreu: a razão pesa e a prova não é "1".
    expect(b).not.toMatchObject({
      value: 1,
      novelty: 1,
      timing: 1,
      confidence: 1,
    });
    expect(b.confidence).toBeUndefined();
  });

  it("penalidade e novidade saem do histórico, não do gerador", () => {
    const candidate = {
      key: "sig|t1|hoje",
      group: "topic:1",
      attribute: "revisoes",
      form: "individual",
      window: "7d",
      value: 40,
      numberValue: 40,
      materialityValue: 3,
      materialityThreshold: 4,
      urgency: 0.5,
      reason: "prazo",
    } as unknown as MentorCatalogCandidate;
    const delivered = (value: number, at: string) => ({
      group: "topic:1",
      attribute: "revisoes",
      value,
      at,
      reason: "prazo" as const,
    });
    const now = Date.parse("2026-12-08T12:00:00.000Z");
    const before = mentorVerdictBreakdown(candidate, [], now);
    expect(before.materiality).toBe(0.75);
    expect(before.novelty).toBe(1);
    expect(before.penalty).toBe(0);

    const after = mentorVerdictBreakdown(
      candidate,
      [
        delivered(40, "2026-12-01T12:00:00.000Z"),
        delivered(38, "2026-12-05T12:00:00.000Z"),
      ],
      now,
    );
    // Mesmo valor e vizinho de histórico recente: novidade zero e penalidade.
    expect(after.novelty).toBe(0);
    expect(after.penalty).toBe(0.1);
    expect(after.score).toBeLessThan(before.score);
  });
});

describe("(c) nenhum texto promete janela de horário", () => {
  it("prompt e capacidades não citam 22h, 7h nem janela", () => {
    const forbiden = /22h|22:00|7h|quiet|janela de hor|horas de sil/i;
    for (const platform of ["android", "electron", "web"] as const) {
      expect(mentorCapabilitiesPromptBlock(platform)).not.toMatch(forbiden);
      expect(mentorCapabilitiesUiText(platform)).not.toMatch(forbiden);
      for (const cap of MENTOR_CAPABILITIES) {
        expect(cap.claim[platform] ?? "").not.toMatch(forbiden);
      }
    }
    expect(
      MENTOR_CAPABILITIES.some((cap) => String(cap.key) === "quiet_hours"),
    ).toBe(false);
    expect(MENTOR_DECISION_REASONS).not.toContain("quiet_hours");
    expect(MENTOR_REFUSALS).not.toContain("quiet_hours");
  });

  it("a pausa 1/7/30 é a válvula oferecida ao aluno", () => {
    expect([...MENTOR_PAUSE_DAYS]).toEqual([1, 7, 30]);
    const profile = fs.readFileSync(
      path.join(root, "client/src/pages/Profile.tsx"),
      "utf8",
    );
    expect(profile).not.toContain("mentorQuietHoursEnabled");
    expect(profile).toContain("mentorPausedUntil");
    expect(profile).toMatch(/Pausar/i);
    // As três durações saem da constante única, não de números soltos na tela.
    expect(profile).toContain("MENTOR_PAUSE_DAYS.map(");
    // A conta fica (fim do dia N à frente); o rótulo é que passa a ser honesto.
    expect(profile).toContain('days === 1 ? "Até amanhã"');
  });

  it("o texto do presente não promete horário em arquivo nenhum", () => {
    // Só o que o app mostra hoje: prompt, capacidades e Perfil. O changelog é
    // histórico já publicado e não é reescrito por esta frente.
    const semComentario = (src: string) =>
      src
        .split("\n")
        .filter((linha) => {
          const t = linha.trim();
          return (
            !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*")
          );
        })
        .join("\n");
    const forbiden = /22h|22:00|silêncio entre|horas de silêncio garantidas/i;
    for (const rel of [
      "shared/mentorCapabilities.ts",
      "client/src/pages/Profile.tsx",
    ]) {
      const src = semComentario(fs.readFileSync(path.join(root, rel), "utf8"));
      expect(src, rel).not.toMatch(forbiden);
    }
  });

  it("o engine não tem cópia da janela e usa a pausa da política única", () => {
    for (const file of [
      "server/mentorProactive.ts",
      "client/src/lib/mentorProactiveLocal.ts",
      "shared/mentorVerdict.ts",
      "shared/mentorDelivery.ts",
      "shared/mentorDecision.ts",
      "shared/mentorCycle.ts",
    ]) {
      const source = fs.readFileSync(path.join(root, file), "utf8");
      expect(source, file).not.toMatch(/quietHours|inQuietHours|quiet_hours/);
    }
    for (const file of [
      "server/mentorProactive.ts",
      "client/src/lib/mentorProactiveLocal.ts",
    ]) {
      const source = fs.readFileSync(path.join(root, file), "utf8");
      expect(source, file).toContain("mentorPauseSkipReason(");
      expect(source, file).toContain("mentorVerdictBreakdown(");
      // Sem teto/disjuntor (ordem do dono): o motor não cita o disjuntor
      // antigo; só pausa explícita e limite que o aluno configurou calam.
      expect(source, file).not.toContain("MENTOR_DAILY_CAP_HARD");
    }
  });
});

describe("(d) pausa sobrevive a reinício e expira no dia certo", () => {
  it("1, 7 e 30 dias caem no fim do dia local certo", () => {
    const now = new Date(2026, 11, 8, 22, 15, 0).getTime();
    for (const days of MENTOR_PAUSE_DAYS) {
      const until = mentorPauseEnd(now, days);
      const end = new Date(until);
      expect(localDayISO(end)).toBe(addLocalDays("2026-12-08", days));
      expect(end.getHours()).toBe(23);
      expect(end.getMinutes()).toBe(59);
      // Último milissegundo pausado, o seguinte já fala.
      expect(
        mentorPausedUntil({ mentorPausedUntil: until }, end.getTime()),
      ).toBe(end.getTime());
      expect(
        mentorPauseSkipReason({ mentorPausedUntil: until }, end.getTime()),
      ).toBe("pausado_ate");
      expect(
        mentorPauseSkipReason({ mentorPausedUntil: until }, end.getTime() + 1),
      ).toBeNull();
    }
  });

  it("a leitura da política é só a data de fim: lixo não pausa", () => {
    const now = Date.now();
    expect(mentorPauseSkipReason({}, now)).toBeNull();
    expect(mentorPauseSkipReason({ mentorPausedUntil: null }, now)).toBeNull();
    expect(mentorPauseSkipReason({ mentorPausedUntil: "" }, now)).toBeNull();
    expect(
      mentorPauseSkipReason({ mentorPausedUntil: "amanhã" }, now),
    ).toBeNull();
    expect(
      mentorPauseSkipReason(
        { mentorPausedUntil: new Date(now + 60_000).toISOString() },
        now,
      ),
    ).toBe("pausado_ate");
  });

  it("a pausa gravada sobrevive a reinício da base", async () => {
    const until = await pause(7);
    // Reinício: cache fora, leitura nova do que está no disco.
    storage.resetCache();
    const settings: any = await storage.getUserSettings(userId);
    expect(settings.mentorPausedUntil).toBe(until);
    expect(mentorPauseSkipReason(settings, Date.now())).toBe("pausado_ate");
    const result = await caller().mentor.proactiveCycle({ now: atHour(12) });
    expect(result.delivered).toBe(0);
    expect(result.skipped).toContainEqual({
      key: "pausado_ate",
      reason: "pausado_ate",
    });
  });

  it("a pausa entra pelo update de settings, não por fora do storage", async () => {
    const until = mentorPauseEnd(Date.now(), 1);
    const api = caller();
    await api.v10.updateV10Settings({ mentorPausedUntil: until } as any);
    storage.resetCache();
    const settings: any = await storage.getUserSettings(userId);
    expect(settings.mentorPausedUntil).toBe(until);
    // Retomar é gravar null: o app volta a falar no ciclo seguinte.
    await api.v10.updateV10Settings({ mentorPausedUntil: null } as any);
    const cleared: any = await storage.getUserSettings(userId);
    expect(cleared.mentorPausedUntil).toBeNull();
    expect(mentorPauseSkipReason(cleared, Date.now())).toBeNull();
  });
});

describe("validade numa fonte só, sem teto padrão", () => {
  it("validade vencida é a mesma decisão nos dois motores", () => {
    const now = Date.parse("2026-12-08T12:00:00.000Z");
    expect(mentorValidityExpired(new Date(now - 1).toISOString(), now)).toBe(
      true,
    );
    expect(mentorValidityExpired(new Date(now + 1).toISOString(), now)).toBe(
      false,
    );
    expect(mentorValidityExpired(now, now)).toBe(true);
    expect(mentorValidityExpired("lixo", now)).toBe(true);
  });

  it("não há disjuntor: a constante legada é infinita, sem 24 solto", () => {
    // Sem teto de quantidade (ordem do dono); o legado vale infinito para
    // quem ainda comparava com ele herdar "sem limite".
    expect(MENTOR_DAILY_CAP_HARD).toBe(Number.POSITIVE_INFINITY);
    for (const file of [
      "server/mentorProactive.ts",
      "client/src/lib/mentorProactiveLocal.ts",
    ]) {
      const source = fs.readFileSync(path.join(root, file), "utf8");
      expect(source).not.toMatch(/dailyCap: 24/);
    }
  });
});

describe("ferramenta de auditoria acionável", () => {
  it("sem DATA_DIR a mensagem diz o comando exato, sem inventar base", () => {
    const source = fs.readFileSync(
      path.join(root, "scripts/mentor-audit.ts"),
      "utf8",
    );
    expect(source).toContain("DATA_DIR=");
    expect(source).toContain("npm run audit:mentor --");
    // Nada de caminho de máquina cravado no repositório.
    expect(source).not.toMatch(/[A-Za-z]:\\\\|\/home\/|\/var\/lib\//);
    expect(source).toMatch(/soe\.sqlite/);
  });
});
