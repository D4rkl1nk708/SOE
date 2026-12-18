/**
 * Voz do Mentor via Web Speech API, quando a plataforma oferece.
 *
 * Desktop (Chrome/Edge) costuma ter síntese e reconhecimento; o WebView do
 * Android frequentemente tem síntese mas não reconhecimento. Nada aqui
 * assume suporte: quem chama consulta `mentorVoiceSupport` e desabilita o
 * botão com explicação quando falta. Sem rede própria e sem chave: é a API
 * do navegador/aparelho, com os limites dela.
 */

export interface MentorVoiceSupport {
  tts: boolean;
  dictation: boolean;
}

type VoiceWindow = {
  speechSynthesis?: {
    speak: (utterance: unknown) => void;
    cancel: () => void;
    getVoices?: () => Array<{ lang?: string; name?: string }>;
  };
  SpeechSynthesisUtterance?: new (text: string) => {
    lang: string;
    rate: number;
    voice: unknown;
    onend: (() => void) | null;
    onerror: (() => void) | null;
  };
  SpeechRecognition?: new () => MentorRecognition;
  webkitSpeechRecognition?: new () => MentorRecognition;
};

export interface MentorRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult:
    | ((event: {
        results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }>;
      }) => void)
    | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function voiceWindow(win?: unknown): VoiceWindow {
  if (win) return win as VoiceWindow;
  return (typeof window !== "undefined" ? window : {}) as VoiceWindow;
}

export function mentorVoiceSupport(win?: unknown): MentorVoiceSupport {
  const target = voiceWindow(win);
  return {
    tts: Boolean(target.speechSynthesis && target.SpeechSynthesisUtterance),
    dictation: Boolean(
      target.SpeechRecognition || target.webkitSpeechRecognition,
    ),
  };
}

/** Texto falável: tira markdown/código/links, mantém as frases. */
export function mentorSpeechText(text: string): string {
  return String(text ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[#>*_~|-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1200);
}

/**
 * Lê o recado/mensagem em voz alta (pt-BR quando houver voz). Devolve false
 * sem suporte ou sem texto; `onEnd` roda no fim, no erro e no cancelamento
 * por outra leitura.
 */
export function speakMentorText(
  text: string,
  options: { onEnd?: () => void; win?: unknown } = {},
): boolean {
  const target = voiceWindow(options.win);
  const clean = mentorSpeechText(text);
  if (!clean || !mentorVoiceSupport(target).tts) return false;
  try {
    target.speechSynthesis!.cancel();
    const utterance = new target.SpeechSynthesisUtterance!(clean);
    utterance.lang = "pt-BR";
    utterance.rate = 1;
    const voices = target.speechSynthesis!.getVoices?.() ?? [];
    const ptVoice =
      voices.find((voice) => /^pt[-_]BR/i.test(voice.lang ?? "")) ??
      voices.find((voice) => /^pt/i.test(voice.lang ?? ""));
    if (ptVoice) utterance.voice = ptVoice;
    utterance.onend = () => options.onEnd?.();
    utterance.onerror = () => options.onEnd?.();
    target.speechSynthesis!.speak(utterance);
    return true;
  } catch {
    options.onEnd?.();
    return false;
  }
}

export function stopMentorSpeech(win?: unknown): void {
  try {
    voiceWindow(win).speechSynthesis?.cancel();
  } catch {
    // Sem síntese não há o que parar.
  }
}

/**
 * Ditado para o composer. Devolve a função de parar, ou null sem suporte /
 * se o reconhecimento recusar começar (permissão, contexto inseguro).
 * `onTranscript` recebe só trechos finais, prontos para anexar ao texto.
 */
export function startMentorDictation(options: {
  onTranscript: (text: string) => void;
  onError?: (message: string) => void;
  onEnd?: () => void;
  win?: unknown;
}): (() => void) | null {
  const target = voiceWindow(options.win);
  const Recognition =
    target.SpeechRecognition ?? target.webkitSpeechRecognition;
  if (!Recognition) return null;
  let recognition: MentorRecognition;
  try {
    recognition = new Recognition();
  } catch {
    return null;
  }
  recognition.lang = "pt-BR";
  recognition.interimResults = false;
  recognition.continuous = false;
  recognition.onresult = (event) => {
    const parts: string[] = [];
    for (let index = 0; index < event.results.length; index += 1) {
      const result = event.results[index];
      const transcript = result?.[0]?.transcript?.trim();
      if (transcript) parts.push(transcript);
    }
    if (parts.length > 0) options.onTranscript(parts.join(" "));
  };
  recognition.onerror = (event) => {
    options.onError?.(
      event?.error === "not-allowed"
        ? "Microfone sem permissão para ditar."
        : "Não consegui ouvir o ditado agora.",
    );
  };
  recognition.onend = () => options.onEnd?.();
  try {
    recognition.start();
  } catch {
    return null;
  }
  return () => {
    try {
      recognition.stop();
    } catch {
      // Já parado.
    }
  };
}
