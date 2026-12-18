import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Deep link do recado: fila de arranque frio, idempotência e rota do chat.
 * O nativo é mockado: aqui se prova a decisão do JS, não o alarme do Android.
 */

const hoisted = vi.hoisted(() => ({
  pending: null as any,
  liveCallback: null as ((tap: any) => void) | null,
  dismissed: [] as number[],
}));

vi.mock("@/lib/mentorBeat", () => ({
  consumePendingRecado: async () => hoisted.pending,
  onRecadoTapped: async (callback: (tap: any) => void) => {
    hoisted.liveCallback = callback;
    return () => {
      hoisted.liveCallback = null;
    };
  },
  dismissRecadoNotification: async (notificationId?: number) => {
    if (notificationId) hoisted.dismissed.push(notificationId);
  },
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true },
  registerPlugin: () => ({}),
}));

import {
  __resetMentorDeepLinkForTests,
  bootstrapMentorDeepLink,
  mentorChatRoute,
  mentorTapRoute,
  onMentorTap,
} from "@/lib/mentorDeepLink";

const tap = {
  recadoId: 7001,
  messageId: 91,
  notificationId: 7001,
  title: "Mentor SOE",
  body: "São 4 revisões hoje. Comece por Direito Administrativo.",
  route: "/mentor",
  at: Date.now(),
};

describe("mentorDeepLink", () => {
  beforeEach(() => {
    __resetMentorDeepLinkForTests();
    hoisted.pending = null;
    hoisted.liveCallback = null;
    hoisted.dismissed = [];
  });

  it("guarda o toque do arranque frio até a tela existir", async () => {
    hoisted.pending = tap;
    bootstrapMentorDeepLink();

    await vi.waitFor(() => {
      expect(hoisted.liveCallback).not.toBeNull();
    });

    const received: any[] = [];
    onMentorTap((value) => received.push(value));

    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0].messageId).toBe(91);
  });

  it("tocar duas vezes no mesmo recado não duplica nem reabre", async () => {
    bootstrapMentorDeepLink();
    await vi.waitFor(() => expect(hoisted.liveCallback).not.toBeNull());

    const received: any[] = [];
    onMentorTap((value) => received.push(value));

    hoisted.liveCallback!(tap);
    hoisted.liveCallback!(tap);

    expect(received).toHaveLength(1);
    expect(hoisted.dismissed).toEqual([7001]);
  });

  it("recado diferente abre de novo", async () => {
    bootstrapMentorDeepLink();
    await vi.waitFor(() => expect(hoisted.liveCallback).not.toBeNull());

    const received: any[] = [];
    onMentorTap((value) => received.push(value));

    hoisted.liveCallback!(tap);
    hoisted.liveCallback!({
      ...tap,
      messageId: 92,
      recadoId: 7002,
      notificationId: 7002,
    });

    expect(received).toHaveLength(2);
    expect(received[1].messageId).toBe(92);
  });

  it("rota do toque aponta para a mensagem no chat", () => {
    expect(mentorChatRoute(tap)).toBe("/mentor?m=91");
    expect(mentorChatRoute({ ...tap, messageId: undefined })).toBe(
      "/mentor?m=7001",
    );
    expect(
      mentorChatRoute({ ...tap, messageId: undefined, recadoId: 0 as any }),
    ).toBe("/mentor");
  });

  it("toque no recado v2 abre a rota da ação validada", () => {
    expect(mentorTapRoute({ ...tap, route: "/revisions?topicId=4" })).toBe(
      "/revisions?topicId=4",
    );
    expect(mentorTapRoute({ ...tap, route: "/question-errors" })).toBe(
      "/question-errors",
    );
  });

  it("sem rota válida, o toque cai na mensagem do chat", () => {
    // Padrão legado do Android e rota externa não viram navegação.
    expect(mentorTapRoute(tap)).toBe("/mentor?m=91");
    expect(
      mentorTapRoute({ ...tap, route: "https://evil.example/revisions" }),
    ).toBe("/mentor?m=91");
    expect(mentorTapRoute({ ...tap, route: "//evil.example" })).toBe(
      "/mentor?m=91",
    );
    expect(mentorTapRoute({ ...tap, route: undefined })).toBe("/mentor?m=91");
  });

  it("follow-up explícito abre a conversa, mesmo com rota no payload", () => {
    expect(
      mentorTapRoute({ ...tap, kind: "follow_up", route: "/revisions" }),
    ).toBe("/mentor?m=91");
  });
});
