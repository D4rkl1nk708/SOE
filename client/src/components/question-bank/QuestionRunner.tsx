import { bankStatus } from "./bankApi";
import { BankOwner } from "@/lib/bankOwner";
import { useContext, useEffect, useRef, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Flag,
  History,
  SkipForward,
  Star,
  X,
  XCircle,
  ZoomIn,
} from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/apple";
import { cn } from "@/lib/utils";
import { isCorrectAnswer } from "@shared/questionBank";
import {
  bankImageUrl,
  bankLabel,
  isCertoErrado,
  newBankAttemptId,
  type BankQuestion,
} from "./bankApi";
import {
  QUESTION_REPORT_REASONS,
  addQuestionReport,
  hasQuestionReport,
  type QuestionReportReason,
} from "./questionReports";

/** Anel de foco visível para tudo que é acionável dentro do banco. */
export const BANK_FOCUS_CLS =
  "[&_button]:focus-visible:outline-none [&_button]:focus-visible:ring-2 [&_button]:focus-visible:ring-primary/60 [&_a]:focus-visible:outline-none [&_a]:focus-visible:ring-2 [&_a]:focus-visible:ring-primary/60 [&_input]:focus-visible:ring-2 [&_input]:focus-visible:ring-primary/50 [&_select]:focus-visible:ring-2 [&_select]:focus-visible:ring-primary/50 [&_summary]:focus-visible:outline-none [&_summary]:focus-visible:ring-2 [&_summary]:focus-visible:ring-primary/60";

/** Volta ao topo da área rolável (o <main> do Layout, não a janela). */
export function scrollQuestionBankToTop() {
  document.querySelector("main")?.scrollTo({ top: 0 });
  window.scrollTo({ top: 0 });
}

/**
 * Imagem de questão do pacote, com estados honestos: carregando ≠ erro.
 * Zoom com botão de fechar e Esc. Usada no treino, na prova do simulado
 * da base e no simulado inteligente.
 */
export function BankQuestionImage({ imageName }: { imageName: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [zoom, setZoom] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setUrl(null);
    setState("loading");
    setZoom(false);
    void bankImageUrl(imageName).then((resolved) => {
      if (cancelled) return;
      if (resolved) {
        setUrl(resolved);
        setState("ready");
      } else {
        setState("error");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [imageName]);

  useEffect(() => {
    if (!zoom) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setZoom(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoom]);

  if (state === "loading") {
    return (
      <p role="status" className="mt-3 text-[12px] text-muted-foreground">
        Carregando imagem da questão…
      </p>
    );
  }
  if (state === "error" || !url) {
    return (
      <p className="mt-3 text-[12px] text-muted-foreground">
        Esta questão tem imagem no pacote, mas ela não pôde ser carregada agora.
      </p>
    );
  }
  return (
    <>
      <button
        type="button"
        onClick={() => setZoom(true)}
        className="relative mt-3 block max-w-full overflow-hidden rounded-[10px] border border-border"
        aria-label="Ampliar imagem da questão"
      >
        <img
          src={url}
          alt="Imagem da questão"
          onError={() => setState("error")}
          className="max-h-80 w-auto max-w-full object-contain"
        />
        <span className="absolute bottom-2 right-2 grid h-7 w-7 place-items-center rounded-full bg-background/85 text-foreground">
          <ZoomIn size={14} />
        </span>
      </button>
      {zoom && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Imagem ampliada"
          className="fixed inset-0 z-50 grid place-items-center bg-black/80 p-4"
          onClick={() => setZoom(false)}
        >
          <button
            type="button"
            autoFocus
            aria-label="Fechar imagem ampliada"
            onClick={(e) => {
              e.stopPropagation();
              setZoom(false);
            }}
            className="absolute right-4 top-4 grid h-11 w-11 place-items-center rounded-full bg-background/90 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          >
            <X size={18} />
          </button>
          <img
            src={url}
            alt="Imagem da questão ampliada"
            className="max-h-full max-w-full object-contain"
          />
        </div>
      )}
    </>
  );
}

/**
 * "Reportar questão": grava na lista local do aparelho (sem servidor),
 * exportável em JSON na aba Questões.
 */
export function ReportQuestionButton({ question }: { question: BankQuestion }) {
  const [open, setOpen] = useState(false);
  const userId = useContext(BankOwner);
  const [reason, setReason] = useState<QuestionReportReason>("quebrada");
  const [note, setNote] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setOpen(false);
    setNote("");
    setReason("quebrada");
    setSaved(hasQuestionReport(question.id, userId));
  }, [question.id, userId]);

  if (!open) {
    return (
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex min-h-11 items-center gap-1.5 rounded-[9px] border border-border px-3 text-[12px] font-medium text-muted-foreground hover:bg-secondary/60 md:min-h-9"
        >
          <Flag size={13} />
          {saved ? "Questão reportada · editar reporte" : "Reportar questão"}
        </button>
        {saved && (
          <span className="text-[11.5px] text-muted-foreground">
            Guardado neste aparelho; exporte na aba Questões.
          </span>
        )}
      </div>
    );
  }
  return (
    <div
      className="mt-3 space-y-2.5 rounded-[10px] border border-border bg-secondary/30 px-3.5 py-3"
      role="group"
      aria-label="Reportar problema nesta questão"
    >
      <p className="text-[12.5px] font-medium text-foreground">
        Qual o problema com esta questão?
      </p>
      <div className="flex flex-wrap gap-1.5">
        {QUESTION_REPORT_REASONS.map((option) => (
          <button
            key={option.id}
            type="button"
            aria-pressed={reason === option.id}
            onClick={() => setReason(option.id)}
            className={cn(
              "flex min-h-11 items-center rounded-full border px-3 text-[12px] font-medium md:min-h-9",
              reason === option.id
                ? "border-primary bg-primary/10 text-foreground"
                : "border-border text-muted-foreground hover:bg-secondary/60",
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
      <input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        aria-label="Observação sobre o problema (opcional)"
        placeholder="Observação (opcional)"
        className="h-11 w-full rounded-[9px] border border-border bg-card px-2.5 text-[12.5px] text-foreground outline-none focus:border-primary md:h-9"
      />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={async () => {
            const version = await bankStatus()
              .then((status) => status.version)
              .catch(() => undefined);
            if (!addQuestionReport(question, reason, note, userId, version)) {
              // localStorage recusou: não dizer salvo, manter o
              // formulário aberto para a observação não se perder.
              setSaved(hasQuestionReport(question.id, userId));
              toast.error(
                "Não foi possível salvar o reporte neste aparelho (armazenamento cheio ou indisponível). Ele não foi guardado.",
              );
              return;
            }
            setSaved(true);
            setOpen(false);
            toast.success(
              "Reporte salvo neste aparelho. Exporte a lista na aba Questões.",
            );
          }}
          className="flex min-h-11 items-center rounded-[9px] bg-primary px-4 text-[12.5px] font-medium text-primary-foreground hover:opacity-90 md:min-h-9"
        >
          Salvar reporte
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="flex min-h-11 items-center rounded-[9px] border border-border px-4 text-[12.5px] font-medium text-foreground hover:bg-secondary/60 md:min-h-9"
        >
          Cancelar
        </button>
      </div>
    </div>
  );
}

export type Confidence = "chute" | "acho" | "certeza";

const CONFIDENCE_OPTIONS: { id: Confidence; label: string }[] = [
  { id: "chute", label: "Chute" },
  { id: "acho", label: "Acho que sei" },
  { id: "certeza", label: "Certeza" },
];

export type AnswerResult = {
  attemptId?: string;
  question: BankQuestion;
  chosen: string;
  correct: boolean;
  confidence: Confidence | null;
  seconds: number;
};

export type BankNavigation = {
  index: number;
  total: number;
  correct: number;
  answered: number;
  onPrevious?: () => void;
  onSkip?: () => void;
  onNext?: () => void;
};

/**
 * Cartão de resolução de uma questão da base. Gabarito só aparece depois
 * de responder; enunciado/apoio/alternativas são texto puro (sem HTML).
 * Quem registra a tentativa é o pai (onAnswered), uma única vez.
 */
export function moveBankRadioFocus(
  event: React.KeyboardEvent<HTMLElement>,
  choose: (letter: string) => void,
) {
  const direction = (
    { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<
      string,
      number
    >
  )[event.key];
  if (direction === undefined) return;
  const buttons = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
      '[role="radio"]:not(:disabled)',
    ),
  ];
  if (!buttons.length) return;
  const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next = buttons[(current + direction + buttons.length) % buttons.length];
  event.preventDefault();
  next.focus();
  if (next.dataset.letter) choose(next.dataset.letter);
}

export function BankQuestionCard({
  question,
  favorite,
  onToggleFavorite,
  history,
  onAnswered,
  onReflect,
  footer,
  hideConfidence = false,
  revealAnswer = false,
  chosenAnswer = null,
  navigation,
  sessionResult = null,
}: {
  question: BankQuestion;
  favorite?: boolean;
  onToggleFavorite?: (q: BankQuestion) => void;
  history?: {
    at: string;
    correct: boolean;
    chosenAnswer?: string;
    /** Gabarito atual difere do gravado nesta resposta (selo A3). */
    gabaritoCorrigido?: boolean;
  }[];
  onAnswered?: (result: AnswerResult) => void | Promise<void>;
  onReflect?: (result: AnswerResult, explanation: string) => Promise<void>;
  footer?: (result: AnswerResult | null) => React.ReactNode;
  hideConfidence?: boolean;
  /**
   * Revisão pós-prova: mostra o gabarito direto (com a marcação feita na
   * prova), sem pedir para responder de novo nem registrar tentativa.
   */
  revealAnswer?: boolean;
  chosenAnswer?: string | null;
  /** Barra de ações da sessão (Anterior/Pular/Responder/Próxima). */
  navigation?: BankNavigation;
  /** Resposta já registrada nesta sessão: revisitar não duplica. */
  sessionResult?: {
    chosen: string;
    correct: boolean;
    attemptId?: string;
  } | null;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [confidence, setConfidence] = useState<Confidence | null>(null);
  const [result, setResult] = useState<AnswerResult | null>(null);
  const showSupportByDefault = Boolean(
    navigation && (question.textoApoio?.length ?? 0) <= 650,
  );
  const [apoioOpen, setApoioOpen] = useState(showSupportByDefault);
  const [reflection, setReflection] = useState("");
  const [savingReflection, setSavingReflection] = useState(false);
  const startedAt = useRef(Date.now());
  const answeredRef = useRef(false);

  useEffect(() => {
    setChosen(null);
    setConfidence(null);
    setReflection("");
    setResult(null);
    setApoioOpen(showSupportByDefault);
    answeredRef.current = false;
    startedAt.current = Date.now();
  }, [question.id, showSupportByDefault]);

  const certoErrado = isCertoErrado(question);
  const alternatives = certoErrado
    ? [
        { letra: "C", texto: "Certo" },
        { letra: "E", texto: "Errado" },
      ]
    : question.alternativas;

  // Pós-prova: resultado derivado da marcação da prova, sem nova resposta.
  const revealedResult: AnswerResult | null = revealAnswer
    ? {
        question,
        chosen: chosenAnswer ?? "",
        correct: isCorrectAnswer(question, chosenAnswer),
        confidence: null,
        seconds: 0,
      }
    : null;
  const sessionShown: AnswerResult | null = sessionResult
    ? {
        question,
        attemptId: sessionResult.attemptId,
        chosen: sessionResult.chosen,
        correct: sessionResult.correct,
        confidence: null,
        seconds: 0,
      }
    : null;
  const shownResult = result ?? sessionShown ?? revealedResult;

  const answer = () => {
    if (!chosen || answeredRef.current) return;
    answeredRef.current = true;
    const correct = isCorrectAnswer(question, chosen);
    const res: AnswerResult = {
      attemptId: newBankAttemptId(),
      question,
      chosen,
      correct,
      confidence,
      seconds: Math.max(1, Math.round((Date.now() - startedAt.current) / 1000)),
    };
    setResult(res);
    void onAnswered?.(res);
  };

  // Atalhos da sessão: A–E/1–5 seleciona, Enter responde/avança,
  // P ou → pula/avança, ← volta. Fora de campos de texto.
  useEffect(() => {
    if (!navigation) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      )
        return;
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (target?.closest('[role="dialog"]')) return;
      if (e.key.startsWith("Arrow") && target?.closest('[role="radiogroup"]'))
        return;
      if (
        e.key === "Enter" &&
        target?.closest("button:not([role=radio]), a, summary")
      )
        return;
      const key = e.key.toLowerCase();
      if (!shownResult && /^[a-e]$/.test(key)) {
        const alt = alternatives.find((a) => a.letra.toLowerCase() === key);
        if (alt) {
          e.preventDefault();
          setChosen(alt.letra);
        }
        return;
      }
      if (!shownResult && /^[1-5]$/.test(key)) {
        const alt = alternatives[Number(key) - 1];
        if (alt) {
          e.preventDefault();
          setChosen(alt.letra);
        }
        return;
      }
      if (e.key === "Enter") {
        if (shownResult) {
          e.preventDefault();
          navigation.onNext?.();
        } else if (chosen) {
          e.preventDefault();
          answer();
        }
        return;
      }
      if (key === "p" || e.key === "ArrowRight") {
        e.preventDefault();
        if (shownResult) navigation.onNext?.();
        else navigation.onSkip?.();
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        navigation.onPrevious?.();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigation, shownResult, chosen, alternatives]);

  const isLast = navigation ? navigation.index + 1 >= navigation.total : false;

  const statement = (
    <p className="mt-4 whitespace-pre-wrap text-[15px] leading-7 text-foreground">
      {question.enunciado}
    </p>
  );
  return (
    <Card
      className={cn("mx-auto w-full max-w-[780px] p-4 sm:p-6", BANK_FOCUS_CLS)}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-primary">
            {bankLabel(question)}
          </p>
          <p className="mt-0.5 text-[12px] leading-5 text-muted-foreground">
            {[question.orgao, question.cargo, question.concurso]
              .filter(Boolean)
              .join(" · ")}
            {question.numeroNaProva != null &&
              ` · Questão ${question.numeroNaProva}`}
          </p>
          <p className="text-[12px] leading-5 text-muted-foreground">
            {question.disciplina}
            {question.assunto &&
              ` · ${
                question.assunto === "geral"
                  ? "Geral / não classificado"
                  : question.assunto
              }`}
            {question.atualidade === "revisar" && " · pode estar desatualizada"}
          </p>
        </div>
        {onToggleFavorite && (
          <button
            type="button"
            onClick={() => onToggleFavorite(question)}
            aria-label={favorite ? "Desfavoritar questão" : "Favoritar questão"}
            aria-pressed={Boolean(favorite)}
            className={cn(
              "grid h-11 w-11 shrink-0 place-items-center rounded-[10px] border border-border transition-colors hover:bg-secondary/60",
              favorite ? "text-amber-500" : "text-muted-foreground",
            )}
          >
            <Star size={16} fill={favorite ? "currentColor" : "none"} />
          </button>
        )}
      </div>

      {navigation && statement}

      {question.textoApoio && (
        <div className="mt-3 rounded-[10px] border border-border bg-secondary/30">
          <button
            type="button"
            onClick={() => setApoioOpen((v) => !v)}
            aria-expanded={apoioOpen}
            className="flex min-h-11 w-full items-center justify-between px-3 py-2 text-left text-[12.5px] font-medium text-foreground md:min-h-9"
          >
            <span className="flex items-center gap-1.5">
              <BookOpen size={14} /> Texto de apoio
            </span>
            <ChevronDown
              size={14}
              className={cn("transition-transform", apoioOpen && "rotate-180")}
            />
          </button>
          {apoioOpen && (
            <p className="whitespace-pre-wrap px-3 pb-3 text-[13px] leading-6 text-foreground">
              {question.textoApoio}
            </p>
          )}
        </div>
      )}

      {!navigation && statement}

      {question.imagem && <BankQuestionImage imageName={question.imagem} />}

      <div
        className="mt-4 space-y-2"
        role="radiogroup"
        aria-label="Alternativas"
        onKeyDown={(event) => moveBankRadioFocus(event, setChosen)}
      >
        {alternatives.map((alt, index) => {
          const selected = revealAnswer
            ? chosenAnswer === alt.letra
            : sessionResult
              ? sessionResult.chosen === alt.letra
              : chosen === alt.letra;
          const isGabarito =
            shownResult && isCorrectAnswer(question, alt.letra);
          const isWrongChoice = shownResult && selected && !shownResult.correct;
          return (
            <button
              key={alt.letra}
              type="button"
              role="radio"
              aria-checked={selected}
              data-letter={alt.letra}
              tabIndex={selected || (!chosen && index === 0) ? 0 : -1}
              disabled={Boolean(shownResult)}
              onClick={() => setChosen(alt.letra)}
              className={cn(
                "flex min-h-12 w-full items-start gap-3 rounded-[10px] border px-3.5 py-3 text-left text-[14px] leading-6 transition-colors",
                !shownResult && selected
                  ? "border-primary bg-primary/10 text-foreground"
                  : "border-border text-foreground hover:bg-secondary/50",
                isGabarito &&
                  "border-emerald-500/60 bg-emerald-500/10 text-foreground",
                isWrongChoice &&
                  "border-destructive/60 bg-destructive/10 text-foreground",
                shownResult && !isGabarito && !isWrongChoice && "opacity-70",
              )}
            >
              <span
                className={cn(
                  "grid h-7 w-7 shrink-0 place-items-center rounded-full border text-[12px] font-bold",
                  isGabarito
                    ? "border-emerald-500 bg-emerald-500 text-white"
                    : isWrongChoice
                      ? "border-destructive bg-destructive text-white"
                      : selected
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-secondary text-foreground",
                )}
              >
                {alt.letra}
              </span>
              <span className="min-w-0 flex-1 whitespace-pre-wrap">
                {alt.texto}
              </span>
              {isGabarito && (
                <span className="flex shrink-0 items-center gap-1 text-[11px] font-semibold text-emerald-600">
                  <Check size={14} /> Gabarito
                </span>
              )}
              {isWrongChoice && (
                <span className="flex shrink-0 items-center gap-1 text-[11px] font-semibold text-[var(--accent-red)]">
                  <X size={14} /> Sua resposta
                </span>
              )}
            </button>
          );
        })}
      </div>

      {!shownResult && !hideConfidence && (
        <details className="mt-4" open={!navigation || undefined}>
          <summary className="cursor-pointer py-2 text-sm text-muted-foreground">
            Confiança (opcional)
          </summary>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {CONFIDENCE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={confidence === opt.id}
                onClick={() =>
                  setConfidence((c) => (c === opt.id ? null : opt.id))
                }
                className={cn(
                  "flex min-h-11 items-center rounded-full border px-3 py-1.5 text-[12px] font-medium transition-colors md:min-h-9",
                  confidence === opt.id
                    ? "border-primary bg-primary/10 text-foreground"
                    : "border-border text-muted-foreground hover:bg-secondary/60",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </details>
      )}

      {!shownResult && !navigation ? (
        <button
          type="button"
          disabled={!chosen}
          onClick={answer}
          className="mt-4 flex h-11 items-center rounded-[10px] bg-primary px-5 text-[13px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40 md:h-10"
        >
          Confirmar resposta
        </button>
      ) : shownResult ? (
        <div
          role="status"
          aria-live="polite"
          className={cn(
            "mt-4 rounded-[10px] border px-3.5 py-3",
            shownResult.correct
              ? "border-emerald-500/50 bg-emerald-500/10"
              : "border-destructive/50 bg-destructive/10",
          )}
        >
          <p className="flex items-center gap-1.5 text-[13.5px] font-semibold text-foreground">
            {shownResult.correct ? (
              <CheckCircle2 size={16} className="text-emerald-500" />
            ) : (
              <XCircle size={16} className="text-[var(--accent-red)]" />
            )}
            {shownResult.correct
              ? "Você acertou."
              : revealAnswer && !chosenAnswer
                ? `Em branco. Gabarito: ${question.gabarito}.`
                : `Você errou. Gabarito: ${question.gabarito}.`}
          </p>
          <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[12px]">
            {question.fonteProvaUrl && (
              <a
                href={question.fonteProvaUrl}
                target="_blank"
                rel="noreferrer"
                className="flex min-h-11 items-center gap-1 py-1.5 font-medium text-primary hover:underline md:min-h-9"
              >
                Prova oficial <ExternalLink size={12} />
              </a>
            )}
            {question.fonteGabaritoUrl && (
              <a
                href={question.fonteGabaritoUrl}
                target="_blank"
                rel="noreferrer"
                className="flex min-h-11 items-center gap-1 py-1.5 font-medium text-primary hover:underline md:min-h-9"
              >
                Gabarito oficial <ExternalLink size={12} />
              </a>
            )}
          </div>
        </div>
      ) : null}

      {footer?.(shownResult)}

      {navigation ? (
        <div className="sticky bottom-0 z-20 mt-4 flex flex-wrap items-center gap-1.5 sm:bottom-2 sm:gap-2 rounded-[10px] border border-border bg-background/95 px-2.5 py-2 shadow-sm backdrop-blur">
          <button
            type="button"
            disabled={navigation.index === 0}
            onClick={navigation.onPrevious}
            className="flex h-11 items-center gap-1 rounded-[9px] border border-border px-2 text-xs sm:px-3 sm:text-[13px] font-medium text-foreground hover:bg-secondary/60 disabled:opacity-40 md:h-10"
          >
            <ChevronLeft size={15} /> Anterior
          </button>
          {!shownResult && (
            <button
              type="button"
              onClick={navigation.onSkip}
              className="flex h-11 items-center gap-1 rounded-[9px] border border-border px-2 text-xs sm:px-3 sm:text-[13px] font-medium text-foreground hover:bg-secondary/60 md:h-10"
            >
              <SkipForward size={15} /> Pular
            </button>
          )}
          <span className="ml-auto hidden text-[12px] tabular-nums text-muted-foreground sm:block">
            {navigation.correct}/{navigation.answered} acertos
          </span>
          {!shownResult ? (
            <button
              type="button"
              disabled={!chosen}
              onClick={answer}
              className="flex h-11 items-center justify-center rounded-[9px] bg-primary px-2 text-xs sm:px-3 sm:text-[13px] font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-40 md:h-10"
            >
              Confirmar resposta
            </button>
          ) : (
            <button
              type="button"
              onClick={navigation.onNext}
              className="flex h-11 items-center gap-1 rounded-[9px] bg-primary px-2 text-xs sm:px-5 sm:text-[13px] font-semibold text-primary-foreground hover:opacity-90 md:h-10"
            >
              {isLast ? "Concluir" : "Próxima questão"}
              {!isLast && <ChevronRight size={15} />}
            </button>
          )}
        </div>
      ) : null}

      {shownResult?.attemptId && !shownResult.correct && onReflect && (
        <div className="mt-3 space-y-2">
          <textarea
            aria-label="Por que errei?"
            placeholder="Por que errei?"
            maxLength={2000}
            value={reflection}
            onChange={(event) => setReflection(event.target.value)}
            className="w-full rounded-md border bg-background p-2 text-sm"
          />
          <button
            type="button"
            disabled={savingReflection || !reflection.trim()}
            className="rounded-md border px-3 py-2 text-sm disabled:opacity-50"
            onClick={async () => {
              setSavingReflection(true);
              try {
                await onReflect(shownResult, reflection.trim());
                toast.success("Explicação salva.");
              } catch {
                toast.error(
                  "A tentativa ainda não está no histórico. Tente salvar novamente.",
                );
              } finally {
                setSavingReflection(false);
              }
            }}
          >
            Salvar explicação
          </button>
        </div>
      )}

      <ReportQuestionButton question={question} />

      {history && history.length > 0 && (
        <details className="mt-3">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 py-2.5 text-[12px] font-medium text-muted-foreground md:min-h-9">
            <History size={13} /> Tentativas anteriores ({history.length})
          </summary>
          <ul className="mt-1.5 space-y-1 text-[12px] text-muted-foreground">
            {history.map((h, i) => (
              <li key={i}>
                {h.at && !Number.isNaN(Date.parse(h.at))
                  ? new Date(h.at).toLocaleString("pt-BR")
                  : "data não registrada (pendente local)"}{" "}
                — {h.correct ? "acertou" : "errou"}
                {h.chosenAnswer ? ` (marcou ${h.chosenAnswer})` : ""}
                {h.gabaritoCorrigido && (
                  <span className="ml-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-600">
                    gabarito corrigido desde sua resposta
                  </span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}
