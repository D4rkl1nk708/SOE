import { useEffect } from "react";
import { useLocation } from "wouter";
import { deliverRecado } from "@/lib/mentorBeat";
import { mentorChatRoute, onMentorTap } from "@/lib/mentorDeepLink";

/**
 * Leva o toque na notificação do Mentor para a conversa.
 *
 * - arranque frio: o nativo guardou o toque e o deep link entrega na fila;
 * - app aberto: o nativo avisa por evento;
 * - em ambos: o recado entra na conversa e a rota vai para `/mentor?m=<id>`.
 *
 * Não pensa nada: não chama IA, não decide texto.
 */
export function MentorRecadoBridge() {
  const [, setLocation] = useLocation();

  useEffect(() => {
    const stop = onMentorTap((tap) => {
      const delivered = tap.body ? deliverRecado(tap) : false;
      // Toque velho (já tratado com o app aberto) não reabre a aba no arranque.
      const fresh = !tap.at || Date.now() - Number(tap.at) < 5 * 60_000;
      if (delivered || fresh) setLocation(mentorChatRoute(tap));
    });
    return stop;
  }, [setLocation]);

  return null;
}

export default MentorRecadoBridge;
