import { useEffect, useRef, useState } from "react";
import { Mic, Square, Volume2 } from "lucide-react";
import { toast } from "sonner";
import {
  mentorVoiceSupport,
  speakMentorText,
  startMentorDictation,
  stopMentorSpeech,
} from "@/lib/mentorVoice";

/** Ouvir o recado/mensagem do Mentor. Sem síntese, desabilita e explica. */
export function MentorSpeakButton({ text }: { text: string }) {
  const [supported] = useState(() => mentorVoiceSupport().tts);
  const [speaking, setSpeaking] = useState(false);

  useEffect(() => {
    return () => {
      if (speaking) stopMentorSpeech();
    };
  }, [speaking]);

  if (!text?.trim()) return null;
  return (
    <button
      type="button"
      disabled={!supported}
      title={
        supported
          ? speaking
            ? "Parar a leitura"
            : "Ouvir esta mensagem"
          : "Leitura em voz alta não está disponível neste aparelho/navegador."
      }
      aria-label={
        supported
          ? speaking
            ? "Parar a leitura da mensagem"
            : "Ouvir esta mensagem"
          : "Leitura em voz alta indisponível neste aparelho"
      }
      onClick={() => {
        if (speaking) {
          stopMentorSpeech();
          setSpeaking(false);
          return;
        }
        const started = speakMentorText(text, {
          onEnd: () => setSpeaking(false),
        });
        setSpeaking(started);
        if (!started) {
          toast.info(
            "Leitura em voz alta não está disponível neste aparelho/navegador.",
          );
        }
      }}
      className="mt-2 inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-border/70 px-3 py-1.5 text-[11px] font-semibold text-muted-foreground transition-colors hover:border-primary/60 hover:text-primary disabled:opacity-40"
    >
      {speaking ? <Square size={12} /> : <Volume2 size={13} />}
      {speaking ? "Parar" : "Ouvir"}
    </button>
  );
}

/** Ditado por voz no composer. Sem reconhecimento, desabilita e explica. */
export function MentorDictationButton({
  onTranscript,
}: {
  onTranscript: (text: string) => void;
}) {
  const [supported] = useState(() => mentorVoiceSupport().dictation);
  const [listening, setListening] = useState(false);
  const stopRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => stopRef.current?.();
  }, []);

  return (
    <button
      type="button"
      disabled={!supported}
      title={
        supported
          ? listening
            ? "Parar o ditado"
            : "Ditar por voz"
          : "Ditado por voz não está disponível neste aparelho/navegador. Digite a mensagem."
      }
      aria-label={
        supported
          ? listening
            ? "Parar o ditado por voz"
            : "Ditar mensagem por voz"
          : "Ditado por voz indisponível neste aparelho"
      }
      onClick={() => {
        if (listening) {
          stopRef.current?.();
          stopRef.current = null;
          setListening(false);
          return;
        }
        const stop = startMentorDictation({
          onTranscript,
          onError: (message) => toast.info(message),
          onEnd: () => {
            stopRef.current = null;
            setListening(false);
          },
        });
        if (!stop) {
          toast.info(
            "Ditado por voz não está disponível neste aparelho/navegador. Digite a mensagem.",
          );
          return;
        }
        stopRef.current = stop;
        setListening(true);
      }}
      className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full border transition-colors disabled:opacity-40 md:h-11 md:w-11 ${
        listening
          ? "animate-pulse border-primary bg-primary/10 text-primary"
          : "border-border/70 text-muted-foreground hover:border-primary/60 hover:text-primary"
      }`}
    >
      {listening ? <Square size={16} /> : <Mic size={17} />}
    </button>
  );
}
