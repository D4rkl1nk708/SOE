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
