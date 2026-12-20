/**
 * Registro único do que o Mentor pode fazer, por plataforma.
 *
 * O prompt e as telas descrevem o comportamento a partir daqui. Se a capacidade
 * é falsa na plataforma, a frase não é gerada na origem; não existe filtro de
 * palavra depois.
 */
export type MentorPlatform = "android" | "electron" | "web";

export type MentorCapabilityKey =
  | "delivery_in_chat"
  | "push_outside_app"
  | "works_with_app_closed"
  | "sound"
  | "badge"
  | "pause_by_owner"
  | "deep_link_message"
  | "daily_limit"
  | "signal_count";

export interface MentorCapability {
  key: MentorCapabilityKey;
  available: boolean;
  platforms: Record<MentorPlatform, boolean>;
  claim: Record<MentorPlatform, string | null>;
  since?: string;
  condition?: string;
  count?: number;
}

const ALL = { android: true, electron: true, web: true };
const ANDROID_ONLY = { android: true, electron: false, web: false };
const NONE = { android: false, electron: false, web: false };

export const MENTOR_CAPABILITIES: MentorCapability[] = [
  {
    key: "delivery_in_chat",
    available: true,
    platforms: ALL,
    claim: {
      android:
        "Você procura o aluno sozinho quando ele abre o SOE, dentro desta conversa.",
      electron:
        "Você procura o aluno sozinho quando ele abre o SOE, dentro desta conversa.",
      web: "Você procura o aluno sozinho quando ele abre o SOE neste navegador, dentro desta conversa.",
    },
  },
  {
    key: "push_outside_app",
    available: true,
    platforms: ANDROID_ONLY,
    claim: {
      android:
        "Neste aparelho você também avisa por notificação, com o app fechado, quando o app nativo está instalado, a chave de IA está configurada, a permissão de notificação foi concedida e existe pelo menos um sinal com dado.",
      electron: null,
      web: null,
    },
    since: "6.10.2",
    condition:
      "app nativo, chave de IA, POST_NOTIFICATIONS concedida e pelo menos um sinal com dado",
  },
  {
    key: "works_with_app_closed",
    available: true,
    platforms: ANDROID_ONLY,
    claim: {
      android:
        "Com o app fechado, o aviso só sai se as quatro condições acima estiverem verdadeiras.",
      electron: null,
      web: null,
    },
    since: "6.10.2",
    condition: "mesmas quatro condições da notificação",
  },
  {
    key: "sound",
    available: true,
    platforms: ANDROID_ONLY,
    claim: {
      android: "O aviso usa o canal de notificação do Android.",
      electron: null,
      web: null,
    },
  },
  {
    key: "badge",
    available: false,
    platforms: NONE,
    claim: { android: null, electron: null, web: null },
  },
  {
    // Fase 0: não existe janela de horário. Quem cala é o dono.
    key: "pause_by_owner",
    available: true,
    platforms: ALL,
    claim: {
      android:
        "O aluno pode pausar você por 1, 7 ou 30 dias; durante a pausa você cala até a data de fim.",
      electron:
        "O aluno pode pausar você por 1, 7 ou 30 dias; durante a pausa você cala até a data de fim.",
      web: "O aluno pode pausar você por 1, 7 ou 30 dias; durante a pausa você cala até a data de fim.",
    },
  },
  {
    key: "deep_link_message",
    available: true,
    platforms: ANDROID_ONLY,
    claim: {
      android: "Tocar no aviso abre a conversa na mensagem do recado.",
      electron: null,
      web: null,
    },
  },
  {
    key: "daily_limit",
    available: false,
    platforms: NONE,
    claim: { android: null, electron: null, web: null },
  },
  {
    key: "signal_count",
    available: true,
    platforms: ALL,
    count: 15,
    claim: {
      android: "O catálogo desta versão tem 15 sinais ativos.",
      electron: "O catálogo desta versão tem 15 sinais ativos.",
      web: "O catálogo desta versão tem 15 sinais ativos.",
    },
  },
];

export function capabilityAvailable(
  key: MentorCapabilityKey,
  platform: MentorPlatform,
): boolean {
  const capability = MENTOR_CAPABILITIES.find((row) => row.key === key);
  return Boolean(capability?.platforms?.[platform]);
}

export function capabilityClaim(
  key: MentorCapabilityKey,
  platform: MentorPlatform,
): string | null {
  const capability = MENTOR_CAPABILITIES.find((row) => row.key === key);
  return capabilityAvailable(key, platform)
    ? (capability?.claim?.[platform] ?? null)
    : null;
}

const PLATFORM_LEAD: Record<MentorPlatform, string> = {
  android:
    "Você procura o aluno sozinho quando ele abre o SOE, dentro desta conversa.",
  electron:
    "Você procura o aluno sozinho quando ele abre o SOE, dentro desta conversa. Neste computador o recado aparece só aqui dentro.",
  web: "Você procura o aluno sozinho quando ele abre o SOE neste navegador, dentro desta conversa. Aqui o recado aparece só aqui dentro.",
};

/**
 * Bloco do prompt. Electron e web não geram vocabulário de aviso por fora;
 * Android gera a frase condicionada às quatro condições reais.
 */
export function mentorCapabilitiesPromptBlock(
  platform: MentorPlatform = "web",
): string {
  const safePlatform: MentorPlatform =
    platform === "android" || platform === "electron" ? platform : "web";
  const lines = [PLATFORM_LEAD[safePlatform]];
  if (safePlatform === "android") {
    lines.push(capabilityClaim("push_outside_app", "android") ?? "");
    lines.push(capabilityClaim("works_with_app_closed", "android") ?? "");
    lines.push(capabilityClaim("deep_link_message", "android") ?? "");
  }
  lines.push(capabilityClaim("pause_by_owner", safePlatform) ?? "");
  lines.push(capabilityClaim("signal_count", safePlatform) ?? "");
  lines.push(
    "Você fala quando um sinal com dado fizer sentido, a qualquer hora e quantas vezes fizer sentido; sem cooldown, sem silêncio noturno e sem teto, salvo pausa ou limite que o aluno configurar.",
  );
  return lines.filter(Boolean).join(" ");
}

/** Texto curto para o Perfil e o changelog, sempre pela mesma fonte. */
export function mentorCapabilitiesUiText(platform: MentorPlatform): string {
  if (platform === "android") {
    return "No Android, o Mentor procura você quando o app abre e também pode avisar por notificação, com o app fechado, se o app nativo estiver instalado, a chave de IA estiver configurada, a permissão de notificação estiver concedida e houver um sinal com dado.";
  }
  if (platform === "electron") {
    return "Neste computador, o Mentor procura você quando o SOE abre, dentro da conversa. Não há aviso por fora do app.";
  }
  return "Neste navegador, o Mentor procura você quando o SOE abre, dentro da conversa. Não há aviso por fora do app.";
}
