import { useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { deliverRecado } from "@/lib/mentorBeat";
import { mentorTapRoute, onMentorTap } from "@/lib/mentorDeepLink";

/**
 * Leva o toque na notificação do Mentor para a conversa — ou, no recado
 * proativo v2, para a rota da ação dele (revisões, treino do tópico...).
 *
 * - arranque frio: o nativo guardou o toque e o deep link entrega na fila;
 * - app aberto: o nativo avisa por evento;
 * - em ambos: o recado entra na conversa, a abertura vira feedback
 *   ("opened") para o aprendizado e a rota validada abre; sem rota válida,
 *   /mentor?m=<id> como sempre. Follow-up pedido no chat não é recado
 *   proativo: abre a conversa e não registra feedback.
 *
 * Não pensa nada: não chama IA, não decide texto. Feedback é silencioso:
 * falhar aqui nunca bloqueia a navegação do toque.
 */
export function MentorRecadoBridge() {
  const [, setLocation] = useLocation();
  const proactiveFeedback = trpc.mentor.proactiveFeedback.useMutation();
  const feedbackRef = useRef(proactiveFeedback.mutate);
  feedbackRef.current = proactiveFeedback.mutate;

  useEffect(() => {
    const stop = onMentorTap((tap) => {
      const delivered = tap.body ? deliverRecado(tap) : false;
      // Toque velho (já tratado com o app aberto) não reabre a aba no arranque.
      const fresh = !tap.at || Date.now() - Number(tap.at) < 5 * 60_000;
      if (!delivered && !fresh) return;
      // Follow-up e notificação de teste não são recado proativo.
      if (tap.kind !== "follow_up" && tap.kind !== "test") {
        const messageId = Number(tap.messageId);
        try {
          feedbackRef.current(
            {
              type: "opened",
              ...(Number.isFinite(messageId) && messageId > 0
                ? { messageId }
                : {}),
              ...(tap.intent ? { intent: tap.intent } : {}),
            },
            { onError: () => {} },
          );
        } catch {
          // Aprendizado é bônus: o toque navega mesmo sem registrar.
        }
      }
      setLocation(mentorTapRoute(tap));
    });
    return stop;
  }, [setLocation]);

  return null;
}

export default MentorRecadoBridge;
