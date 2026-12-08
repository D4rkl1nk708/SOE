/**
 * 6.10.2 (QA, ressalva alta): credencial não sai do aparelho em backup.
 *
 * Um só lugar decide o que é segredo do aluno. O desktop já usava esta regra
 * (`server/jsonStorage.ts`); o celular exportava `users` cru e levava
 * `settings.aiApiKey` em texto claro no `.json` do backup. Agora os dois usam
 * esta função, e o import nunca aceita credencial vinda de arquivo.
 */

/** Campos de `user.settings` que nunca vão para arquivo nem para a rede. */
export const BACKUP_SECRET_FIELDS = ["aiApiKey", "pushToken"] as const;

type Settings = Record<string, unknown>;

/** Cópia do usuário sem credencial nenhuma (backup, export, sync). */
export function withoutSecrets<T extends { settings?: object }>(user: T): T {
  if (!user || !user.settings) return user;
  const safeSettings: Settings = { ...(user.settings as Settings) };
  for (const field of BACKUP_SECRET_FIELDS) delete safeSettings[field];
  return { ...user, settings: safeSettings as T["settings"] };
}

/**
 * Restaura o usuário importado mantendo a credencial que já está NO APARELHO.
 *
 * Backup de dados do aluno não carrega credencial: o que vier no arquivo é
 * descartado, e a chave local (se existir) continua valendo. Assim restaurar um
 * backup antigo não apaga a chave, e um arquivo adulterado não instala chave.
 */
export function keepLocalSecrets<T extends { id?: unknown; settings?: object }>(
  incoming: T[],
  local: T[],
): T[] {
  if (incoming.length === 0) return incoming;

  return incoming.map((user) => {
    const previous = local.find(
      (candidate) => candidate.id === user.id && candidate.settings,
    ) as T | undefined;
    const incomingSettings: Settings = {
      ...((user.settings ?? {}) as Settings),
    };
    let touched = false;

    for (const field of BACKUP_SECRET_FIELDS) {
      // O arquivo nunca manda credencial.
      if (field in incomingSettings) {
        delete incomingSettings[field];
        touched = true;
      }
      const localValue = previous
        ? (previous.settings as Settings)[field]
        : undefined;
      if (typeof localValue === "string" && localValue.length > 0) {
        incomingSettings[field] = localValue;
        touched = true;
      }
    }

    if (!touched) return user;
    return { ...user, settings: incomingSettings as T["settings"] };
  });
}
