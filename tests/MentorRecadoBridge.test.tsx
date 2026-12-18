import { render } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { MentorRecadoBridge } from "@/components/MentorRecadoBridge";

/**
 * Toque no recado v2: registra feedback "opened", navega para a rota da
 * ação validada e nunca deixa o feedback quebrar a navegação.
 */

const h = vi.hoisted(() => ({
  handler: null as ((tap: any) => void) | null,
  setLocation: vi.fn(),
  feedback: vi.fn(),
  deliver: vi.fn((_tap: any) => true),
}));

vi.mock("wouter", () => ({
  useLocation: () => ["/mentor", h.setLocation],
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    mentor: {
      proactiveFeedback: {
        useMutation: () => ({ mutate: h.feedback }),
      },
    },
  },
}));

vi.mock("@/lib/mentorBeat", () => ({
  deliverRecado: (tap: any) => h.deliver(tap),
}));

vi.mock("@/lib/mentorDeepLink", async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    onMentorTap: (callback: (tap: any) => void) => {
      h.handler = callback;
      return () => {
        h.handler = null;
      };
    },
  };
});

const tap = {
  recadoId: 7001,
  messageId: 91,
  notificationId: 7001,
  title: "Mentor SOE",
  body: "São 4 revisões vencidas.",
  route: "/revisions?topicId=4",
  intent: "revisao_vencida",
  at: Date.now(),
};

beforeEach(() => {
  vi.clearAllMocks();
  h.deliver.mockReturnValue(true);
});

describe("MentorRecadoBridge", () => {
  test("recado v2 registra opened e abre a rota da ação", () => {
    render(<MentorRecadoBridge />);
    h.handler!(tap);

    expect(h.feedback).toHaveBeenCalledWith(
      { type: "opened", messageId: 91, intent: "revisao_vencida" },
      expect.anything(),
    );
    expect(h.setLocation).toHaveBeenCalledWith("/revisions?topicId=4");
  });

  test("sem rota válida cai na mensagem do chat", () => {
    render(<MentorRecadoBridge />);
    h.handler!({ ...tap, route: "https://evil.example/revisions" });

    expect(h.setLocation).toHaveBeenCalledWith("/mentor?m=91");
  });

  test("follow-up abre a conversa e não registra feedback", () => {
    render(<MentorRecadoBridge />);
    h.handler!({ ...tap, kind: "follow_up", route: "/mentor" });

    expect(h.feedback).not.toHaveBeenCalled();
    expect(h.setLocation).toHaveBeenCalledWith("/mentor?m=91");
  });

  test("feedback falhando não bloqueia a navegação", () => {
    h.feedback.mockImplementation(() => {
      throw new Error("sem rede");
    });
    render(<MentorRecadoBridge />);
    h.handler!(tap);

    expect(h.setLocation).toHaveBeenCalledWith("/revisions?topicId=4");
  });
});
