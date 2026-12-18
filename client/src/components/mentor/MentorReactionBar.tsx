import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { SmilePlus } from "lucide-react";
import {
  MENTOR_REACTION_EMOJIS,
  type MentorMessageReactions,
} from "@shared/mentorReactions";
import { cn } from "@/lib/utils";

export type { MentorMessageReactions };

interface Props {
  reactions?: MentorMessageReactions | null;
  /** Bolha do aluno fica à direita: picker e chip acompanham o lado. */
  align?: "left" | "right";
  disabled?: boolean;
  onReact: (emoji: string | null) => void;
  children: ReactNode;
}

/**
 * Reação a uma fala, no padrão de mensageiro: uma por ator (aluno e Mentor),
 * chip sobreposto no canto inferior, picker por hover no desktop e por toque
 * longo no celular. Tocar de novo no mesmo emoji remove a reação do aluno.
 * Não confundir com a reação de oportunidade (começar/depois/dispensar).
 */
export function MentorReactionBar({
  reactions,
  align = "left",
  disabled = false,
  onReact,
  children,
}: Props) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerPos, setPickerPos] = useState<{
    top: number;
    left: number;
  } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const longPressTimer = useRef<number | null>(null);
  const longPressFired = useRef(false);

  const userEmoji = reactions?.user?.emoji ?? null;
  const mentorEmoji = reactions?.mentor?.emoji ?? null;
  const hasChip = Boolean(userEmoji || mentorEmoji);

  const clearLongPress = () => {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };

  useEffect(() => clearLongPress, []);

  useEffect(() => {
    if (!pickerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPickerOpen(false);
    };
    const close = () => setPickerOpen(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [pickerOpen]);

  const startLongPress = (event: React.PointerEvent) => {
    if (disabled || event.pointerType === "mouse") return;
    // Botões e links dentro da mensagem têm o próprio toque.
    if (
      (event.target as HTMLElement).closest(
        "button, a, textarea, input, [data-no-reaction-longpress]",
      )
    ) {
      return;
    }
    longPressFired.current = false;
    clearLongPress();
    longPressTimer.current = window.setTimeout(() => {
      longPressFired.current = true;
      openPicker();
      try {
        navigator.vibrate?.(10);
      } catch {}
    }, 450);
  };

  const openPicker = () => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (rect) {
      const width = Math.min(6 * 44 + 5 * 2 + 12, window.innerWidth - 16);
      const height = 44 + 12;
      const wantedLeft = align === "right" ? rect.right - width : rect.left;
      const left = Math.min(
        Math.max(8, wantedLeft),
        Math.max(8, window.innerWidth - width - 8),
      );
      const above = rect.top - height - 8;
      const top =
        above >= 8
          ? above
          : Math.min(rect.bottom + 8, window.innerHeight - height - 8);
      setPickerPos({ top: Math.max(8, top), left });
    }
    setPickerOpen(true);
  };

  const togglePicker = () => {
    if (pickerOpen) setPickerOpen(false);
    else openPicker();
  };

  const pick = (emoji: string) => {
    setPickerOpen(false);
    onReact(emoji === userEmoji ? null : emoji);
  };

  return (
    <div
      ref={rootRef}
      className={cn("group/reaction relative min-w-0", hasChip && "mb-3")}
      onPointerDown={startLongPress}
      onPointerUp={clearLongPress}
      onPointerLeave={clearLongPress}
      onPointerCancel={clearLongPress}
      onContextMenu={(event) => {
        if (longPressFired.current) event.preventDefault();
      }}
    >
      {children}

      {!disabled && (
        <button
          type="button"
          aria-label="Reagir a esta mensagem"
          aria-haspopup="true"
          aria-expanded={pickerOpen}
          onClick={togglePicker}
          className={cn(
            "absolute -top-3 z-20 flex h-11 w-11 items-center justify-center rounded-full border border-border bg-card text-muted-foreground shadow-md transition-all hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
            "pointer-events-none opacity-0 group-hover/reaction:pointer-events-auto group-hover/reaction:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-70",
            pickerOpen && "pointer-events-auto opacity-100",
            align === "right" ? "-left-3" : "-right-3",
          )}
        >
          <SmilePlus size={18} />
        </button>
      )}

      {pickerOpen &&
        !disabled &&
        createPortal(
          <>
            <button
              type="button"
              aria-label="Fechar reações"
              className="fixed inset-0 z-[110] cursor-default bg-transparent"
              onClick={() => setPickerOpen(false)}
            />
            <div
              role="menu"
              aria-label="Escolher reação"
              style={
                pickerPos
                  ? { top: pickerPos.top, left: pickerPos.left }
                  : undefined
              }
              className="fixed z-[120] grid max-w-[calc(100vw-1rem)] grid-cols-6 gap-0.5 rounded-2xl border border-border bg-card p-1.5 shadow-2xl"
            >
              {MENTOR_REACTION_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  role="menuitemradio"
                  aria-checked={emoji === userEmoji}
                  aria-label={
                    emoji === userEmoji
                      ? `Remover reação ${emoji}`
                      : `Reagir com ${emoji}`
                  }
                  onClick={() => pick(emoji)}
                  className={cn(
                    "flex h-11 w-11 items-center justify-center rounded-xl text-[20px] leading-none transition-transform hover:scale-110 hover:bg-secondary/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                    emoji === userEmoji &&
                      "bg-[var(--primary-bg-subtle)] ring-1 ring-[var(--primary-border)]",
                  )}
                >
                  {emoji}
                </button>
              ))}
            </div>
          </>,
          document.querySelector("[data-soe-surface='focus']") ?? document.body,
        )}

      {hasChip && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => !disabled && togglePicker()}
          aria-label={[
            userEmoji ? `Sua reação: ${userEmoji}` : null,
            mentorEmoji ? `Reação do Mentor: ${mentorEmoji}` : null,
          ]
            .filter(Boolean)
            .join(". ")}
          title={[
            userEmoji ? `Você: ${userEmoji}` : null,
            mentorEmoji ? `Mentor: ${mentorEmoji}` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
          className={cn(
            "absolute -bottom-3 z-20 flex min-h-[28px] min-w-11 items-center justify-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 text-[14px] leading-none shadow-md after:absolute after:-inset-y-2 after:inset-x-0 after:content-['']",
            align === "right" ? "right-3" : "left-3",
          )}
        >
          {userEmoji && <span aria-hidden="true">{userEmoji}</span>}
          {mentorEmoji && <span aria-hidden="true">{mentorEmoji}</span>}
        </button>
      )}
    </div>
  );
}

export default MentorReactionBar;
