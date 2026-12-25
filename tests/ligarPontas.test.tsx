/**
 * Ligar-48 — fechamento de 4 pontas:
 *  1. UserSettings declara mentorAgendaState/mentorTimingLabels/
 *     mentorDecisionAudits (tipos reais, sem cast).
 *  2. Rotular timing B1 no status grava local (RMW) E sincroniza
 *     settings.mentorTimingLabels via updateV10Settings.
 *  3. Decisões/reescritas de redação: leitura-modificação-escrita nas duas
 *     superfícies — uma nunca apaga o que a outra gravou.
 *  4. Boot chama localMentorReflectionSync sem travar a UI; erro registrado.
 * Dado sintético apenas; banco pessoal jamais.
 */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserSettings } from "../shared/types";
import type { MentorAgendaState } from "../shared/mentorContext";
import type { MentorDecisionAudit } from "../shared/mentorCycle";
import type { MentorInterventionRecord } from "../shared/mentorIntervention";

const h = vi.hoisted(() => ({
  updateSettings: vi.fn(),
  reflectionSync: vi.fn(),
  essays: [] as any[],
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => false },
  registerPlugin: () => ({}),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/mentorBeat", () => ({
  MentorBeat: {
    pending: vi.fn().mockResolvedValue({ count: 0, canNotify: false }),
    scheduleTest: vi.fn(),
    requestExactAlarmPermission: vi.fn(),
  },
  requestMentorNotificationPermission: vi.fn(),
  mentorNativeDecisionLog: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/components/SubjectiveAnswersTab", () => ({
  default: () => null,
  HighlightedText: ({ text }: { text: string }) => <span>{text}</span>,
}));
vi.mock("@/lib/localDb", () => ({
  localMentorReflectionSync: (...args: any[]) => h.reflectionSync(...args),
}));
vi.mock("@/lib/mentorMigrate", () => ({
  createMentorMigrationTarget: () => ({}),
  migrateLegacyMentorSessions: vi.fn().mockResolvedValue({ status: "empty" }),
}));
vi.mock("@/lib/trpc", () => {
  const mutation = () => ({
    useMutation: () => ({
      mutate: h.updateSettings,
      mutateAsync: vi.fn().mockResolvedValue({}),
      isPending: false,
    }),
  });
  const utils = {
    client: { mentor: {} },
    mentor: {
      efficacy: { invalidate: vi.fn() },
      threadList: { invalidate: vi.fn() },
    },
    essay: { list: { invalidate: vi.fn() } },
    auth: { me: { fetch: vi.fn().mockResolvedValue({ settings: {} }) } },
  };
  return {
    trpc: {
      useUtils: () => utils,
      useContext: () => utils,
      v10: { updateV10Settings: mutation() },
      mentor: {
        beatPlan: { useQuery: () => ({ data: undefined }) },
        efficacy: { useQuery: () => ({ data: undefined }) },
      },
      discipline: {
        list: { useQuery: () => ({ data: [{ id: 1, name: "Português" }] }) },
      },
      essay: {
        list: { useQuery: () => ({ data: h.essays, isLoading: false }) },
        update: { useMutation: () => ({ mutateAsync: vi.fn() }) },
        save: mutation(),
        analyze: mutation(),
        transcribe: mutation(),
        delete: mutation(),
      },
    },
  };
});

import { MentorProactivityStatus } from "@/components/MentorProactivityStatus";
import { MentorMemoryBoot } from "@/components/MentorMemoryBoot";
import { EssaysTab } from "@/components/question-session/EssaysTab";
import {
  readEssayItemDecisions,
  readEssayRewrites,
  updateEssayItemDecision,
  updateEssayRewrite,
} from "@/lib/essayItemStore";

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  h.essays = [];
  h.reflectionSync.mockResolvedValue({ ingested: 0 });
});

describe("1. UserSettings declara os três campos do Mentor", () => {
  it("agenda, rótulos B1 e auditorias cabem sem cast", () => {
    const agenda: MentorAgendaState = {
      version: 1,
      assumptions: [
        { id: "capacidade", label: "Capacidade", value: 120, source: "aluno" },
      ],
      history: [],
      lastDecision: null,
      decidedProposalKeys: [],
      updatedAt: "2026-12-22T00:00:00.000Z",
    };
    const labels: MentorInterventionRecord[] = [
      {
        id: "revisao@1",
        signalType: "revisao_vencida",
        need: "oportunidade",
        intensityBand: "media",
        deliveredAt: 1,
        timingLabel: "cedo",
      },
    ];
    const audits: MentorDecisionAudit[] = [];
    const settings: Pick<
      UserSettings,
      "mentorAgendaState" | "mentorTimingLabels" | "mentorDecisionAudits"
    > = {
      mentorAgendaState: agenda,
      mentorTimingLabels: labels,
      mentorDecisionAudits: audits,
    };
    expect(settings.mentorAgendaState?.assumptions[0].value).toBe(120);
    expect(settings.mentorTimingLabels?.[0].timingLabel).toBe("cedo");
    expect(settings.mentorDecisionAudits).toEqual([]);
    // Ausente/null continuam válidos (dado antigo sem migração).
    const empty: Pick<
      UserSettings,
      "mentorAgendaState" | "mentorTimingLabels" | "mentorDecisionAudits"
    > = { mentorAgendaState: null };
    expect(empty.mentorTimingLabels).toBeUndefined();
  });
});

describe("2. rótulo B1 sincroniza settings.mentorTimingLabels", () => {
  it("grava local mesclando o persistido e envia o mesmo conjunto", async () => {
    const at = Date.now();
    window.localStorage.setItem(
      "soe_mentor_last_decision",
      JSON.stringify({
        at,
        action: "notify",
        reason: "fato_novo",
        intent: "revisao_vencida",
        fingerprint: "fp-sintetico",
        fact: "revisão vencida sintética",
        route: null,
        label: null,
      }),
    );
    const antigo = {
      id: "outro@1",
      signalType: "erro_recorrente",
      need: "oportunidade",
      intensityBand: "leve",
      deliveredAt: at - 60_000,
      timingLabel: "na_janela",
    };
    window.localStorage.setItem(
      "soe_mentor_timing_labels_v1",
      JSON.stringify([antigo]),
    );

    render(
      <MentorProactivityStatus
        keyPresent
        pausedUntil={null}
        pauseActive={false}
      />,
    );
    const cedo = await screen.findByRole("button", { name: "Cedo" });

    // Outra superfície grava depois da montagem: RMW não pode apagá-la.
    const deOutraSuperficie = {
      ...antigo,
      id: "outra-superficie@2",
      deliveredAt: at - 30_000,
      timingLabel: "tarde",
    };
    window.localStorage.setItem(
      "soe_mentor_timing_labels_v1",
      JSON.stringify([antigo, deOutraSuperficie]),
    );

    fireEvent.click(cedo);

    const local = JSON.parse(
      window.localStorage.getItem("soe_mentor_timing_labels_v1") ?? "[]",
    );
    expect(local.map((row: any) => row.id)).toEqual([
      "outro@1",
      "outra-superficie@2",
      `fp-sintetico@${at}`,
    ]);
    expect(local[2].timingLabel).toBe("cedo");

    expect(h.updateSettings).toHaveBeenCalledTimes(1);
    expect(h.updateSettings).toHaveBeenCalledWith({
      mentorTimingLabels: local,
    });
  });
});

describe("3. redação: RMW nas duas superfícies", () => {
  it("store: gravar um item preserva decisão/reescrita da outra superfície", () => {
    window.localStorage.setItem(
      "soe_essay_item_decisions_v1",
      JSON.stringify({ "essay-7-desvio-0": "aprovado" }),
    );
    window.localStorage.setItem(
      "soe_essay_rewrites_v1",
      JSON.stringify({ "essay-7-desvio-0": "reescrita do detalhe" }),
    );

    // Caminho do painel da página, com estado que não viu o detalhe.
    expect(updateEssayItemDecision("essay-7-plano-0", "contestado")).toEqual({
      "essay-7-desvio-0": "aprovado",
      "essay-7-plano-0": "contestado",
    });
    expect(
      updateEssayRewrite("essay-7-plano-0", "reescrita do painel"),
    ).toEqual({
      "essay-7-desvio-0": "reescrita do detalhe",
      "essay-7-plano-0": "reescrita do painel",
    });
    expect(readEssayItemDecisions()["essay-7-desvio-0"]).toBe("aprovado");
    expect(readEssayRewrites()["essay-7-desvio-0"]).toBe(
      "reescrita do detalhe",
    );
  });

  it("EssaysTab aprova sem apagar o painel e relê o que o painel grava", async () => {
    h.essays = [
      {
        id: 7,
        title: "Segurança pública sintética",
        banca: "CESPE",
        status: "corrected",
        createdAt: new Date().toISOString(),
        transcription: "texto sintético da redação",
        correction: {
          score: 8,
          feedback: "parecer sintético",
          gradeBreakdown: { Coesão: 1.5 },
          desvios: [
            {
              type: "coesão",
              trecho_original: "o problema é grande e precisa resolver",
              description: "conectivo ausente entre as orações",
              suggestion: "usar portanto para ligar a conclusão",
            },
          ],
          improvementPlan: ["retomar a tese no parágrafo final"],
        },
      },
    ];
    // Decisão/reescrita que o painel da página já gravou nestas chaves.
    window.localStorage.setItem(
      "soe_essay_item_decisions_v1",
      JSON.stringify({ "item-do-painel": "contestado" }),
    );
    window.localStorage.setItem(
      "soe_essay_rewrites_v1",
      JSON.stringify({ "item-do-painel": "reescrita do painel" }),
    );

    render(<EssaysTab />);
    fireEvent.click(await screen.findByText("Segurança pública sintética"));
    fireEvent.click(
      await screen.findByTestId("essay-detail-approve-essay-7-desvio-0"),
    );

    expect(readEssayItemDecisions()).toEqual({
      "item-do-painel": "contestado",
      "essay-7-desvio-0": "aprovado",
    });

    // Painel grava depois: o detalhe relê (evento) e nada some do storage.
    act(() => {
      updateEssayItemDecision("essay-7-plano-0", "contestado");
      updateEssayRewrite("essay-7-desvio-0", "reescrita vinda do painel");
    });
    await waitFor(() =>
      expect(
        screen.getByTestId("essay-detail-item-essay-7-plano-0").textContent,
      ).toContain("contestado"),
    );
    expect(readEssayItemDecisions()).toEqual({
      "item-do-painel": "contestado",
      "essay-7-desvio-0": "aprovado",
      "essay-7-plano-0": "contestado",
    });
    expect(readEssayRewrites()).toEqual({
      "item-do-painel": "reescrita do painel",
      "essay-7-desvio-0": "reescrita vinda do painel",
    });
  });
});

describe("4. boot sincroniza a reflexão sem travar a UI", () => {
  it("chama localMentorReflectionSync uma vez na inicialização", async () => {
    render(<MentorMemoryBoot />);
    await waitFor(() => expect(h.reflectionSync).toHaveBeenCalledTimes(1));
  });

  it("falha do sync é registrada e não derruba o boot", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    h.reflectionSync.mockRejectedValue(new Error("falha sintética de sync"));
    try {
      render(<MentorMemoryBoot />);
      await waitFor(() =>
        expect(consoleError).toHaveBeenCalledWith(
          expect.stringContaining("reflexão"),
          expect.any(Error),
        ),
      );
    } finally {
      consoleError.mockRestore();
    }
  });
});
