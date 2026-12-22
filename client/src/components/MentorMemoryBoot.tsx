import { useEffect, useRef } from "react";
import { trpc } from "@/lib/trpc";
import {
  createMentorMigrationTarget,
  migrateLegacyMentorSessions,
} from "@/lib/mentorMigrate";

/**
 * Migra UMA vez o histórico antigo do Mentor (localStorage) para a thread no
 * storage. A ordem é: gravar, conferir a contagem e só então apagar a chave
 * antiga. Histórico vazio ou corrompido não derruba o boot.
 *
 * Roda nas duas pontas porque o procedimento é o mesmo: servidor no desktop,
 * IndexedDB no Android (via link local).
 *
 * Na mesma inicialização, dispara a sincronização da reflexão local
 * (`localMentorReflectionSync`): ingere os dados atuais do aparelho para a
 * memória do Mentor já nascer atualizada, sem esperar o primeiro recado/
 * contexto pedir. Fire-and-forget — não trava a UI, não bloqueia a
 * migração, e a falha fica registrada (console + status gravado pelo
 * próprio sync), nunca em silêncio nem derrubando o boot. Import dinâmico
 * pelo mesmo motivo dos outros chamadores: localDb fora do bundle inicial.
 */
export function MentorMemoryBoot() {
  const utils = trpc.useUtils();
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    if (typeof window === "undefined" || !window.localStorage) return;

    void (async () => {
      try {
        const { localMentorReflectionSync } = await import("@/lib/localDb");
        await localMentorReflectionSync();
      } catch (error) {
        // Registrado, não silencioso: o sync já gravou o erro no status da
        // reflexão; aqui fica o rastro no console. Boot segue igual.
        console.error(
          "[MentorMemoryBoot] sincronização da reflexão falhou na inicialização:",
          error,
        );
      }
    })();

    void (async () => {
      try {
        const result = await migrateLegacyMentorSessions({
          storage: window.localStorage,
          // Contagem real (não uma página de 200) e retomada da mesma thread
          // se uma tentativa anterior caiu no meio.
          target: createMentorMigrationTarget(
            utils.client.mentor as unknown as Parameters<
              typeof createMentorMigrationTarget
            >[0],
          ),
        });
        if (result.status === "migrated") {
          utils.mentor.threadList.invalidate();
        }
      } catch {
        // Migração nunca derruba o boot: o localStorage continua no lugar.
      }
    })();
  }, [utils]);

  return null;
}

export default MentorMemoryBoot;
