import { trpc } from "@/lib/trpc";
import { weightedQuotas } from "@shared/weightedQuotas";
import { bankScopeKey, indexBankStudyScopes } from "./bankStudyScope";
import { PortableDraftResume } from "./PortableDraftResume";
import { usePortableDrafts } from "@/lib/portableDrafts";
import type { PortableDraft } from "@shared/studyContinuity";
import { BankOwner, bankKey } from "@/lib/bankOwner";
import { useContext } from "react";
import { topicLabel, type TopicGroups } from "./TopicFilter";
import { mockExamScore } from "@shared/mockExamStats";
import { nanoid } from "nanoid";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Clock, Flag, Plus, Trash2 } from "lucide-react";
import { Card, SectionLabel } from "@/components/apple";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { isCorrectAnswer, gabaritoHashOf } from "@shared/questionBank";
import {
  bankLabel,
  drawBank,
  emptyFilter,
  groupRecorteQuestions,
  getBankQuestion,
  isCertoErrado,
  loadAllBankQuestions,
  normalizeName,
  queryBank,
  type BankFilterState,
  type BankQuestion,
  type BankUserState,
  type FacetValue,
} from "./bankApi";
import {
  BANK_FOCUS_CLS,
  BankQuestionCard,
  moveBankRadioFocus,
  BankQuestionImage,
  ReportQuestionButton,
  scrollQuestionBankToTop,
} from "./QuestionRunner";

type Quota = {
  disciplina: string;
  assunto?: string;
  banca: string;
  anoMin: string;
  anoMax: string;
  formato: string;
  quantidade: number;
  onlyIds?: string[];
  editalTopic?: string;
};

export type BankMockResult = {
  name: string;
  questions: BankQuestion[];
  answers: Record<string, string>;
  correct: number;
  wrong: number;
  blank: number;
  netScore: number;
  bankScoring: { negativeMarking: boolean; wrongCertoErrado: number };
  submissionId: string;
  completedAt: string;
  bankVersion?: string;
  durationMinutes: number;
  recorte: boolean;
};

type BankMockDraft = {
  exam: BankQuestion[];
  answers: Record<string, string>;
  current: number;
  durationMinutes: number;
  startedAt: number;
  netCebraspe: boolean;
  mode: "quotas" | "recorte";
  recorte: { orgao: string; cargo: string; ano: string; concurso: string };
  submissionId: string;
  bankVersion?: string;
  submission?: BankMockResult;
};

function readMockDraft(mockDraftKey: string): BankMockDraft | null {
  try {
    const draft = JSON.parse(localStorage.getItem(mockDraftKey) ?? "null");
    return draft?.exam?.length && draft.submissionId && draft.startedAt
      ? draft
      : null;
  } catch {
    return null;
  }
}

const inputCls =
  "h-11 w-full rounded-[9px] border border-border bg-card px-2.5 text-[12.5px] text-foreground outline-none focus:border-primary md:h-9";
const labelCls = "text-[11px] font-medium text-muted-foreground";

function formatClock(totalSeconds: number) {
  const s = Math.max(0, totalSeconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`
    : `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

/**
 * Simulado montado só da base: quotas por disciplina/banca/ano/formato ou
 * recorte de prova (concurso+órgão+cargo+banca+ano, por numeroNaProva). Sem
 * feedback até entregar; fatia insuficiente avisa antes e nunca completa
 * com outra banca em silêncio. Registro (tentativas + mockExams) é do pai.
 */
export function BankSimulado({
  disciplinas,
  topicGroups,
  bancas,
  orgaos = [],
  cargos = [],
  concursos = [],
  userState,
  favoriteIds,
  onToggleFavorite,
  onFinish,
  onRecovery,
  bankVersion,
}: {
  bankVersion?: string;
  disciplinas: FacetValue[];
  topicGroups: TopicGroups;
  bancas: FacetValue[];
  /** Datalists do recorte, a partir das questões carregadas (top 200). */
  orgaos?: FacetValue[];
  cargos?: FacetValue[];
  concursos?: FacetValue[];
  userState: BankUserState;
  favoriteIds: Set<string>;
  onToggleFavorite: (q: BankQuestion) => void;
  onFinish: (result: BankMockResult) => void | Promise<void>;
  onRecovery?: (result: BankMockResult) => Promise<void>;
}) {
  const { draft: syncedExam, save: saveMock } = usePortableDrafts("mock");
  const mockDraftKey = bankKey("soe-bank-mock-draft", useContext(BankOwner));
  const [editalOpen, openEdital] = useState(false);
  const [desired, setDesired] = useState(30);
  const [editalFormat, setEditalFormat] = useState("");
  const [editalBanca, setEditalBanca] = useState("");
  const [preview, setPreview] = useState<(Quota & { available: number })[]>([]);
  const edital = trpc.edital.coverage.useQuery(undefined, {
    enabled: editalOpen,
  });
  const { data: settingsData } = trpc.dashboard.getStats.useQuery();
  const utils = trpc.useUtils();
  const examKey = edital.data?.activeExamId ?? "edital";
  const profile =
    settingsData?.settings?.studyContinuity?.exams?.[examKey]?.value;
  const saveExamProfile = trpc.study.updateContinuity.useMutation({
    onSuccess: () => {
      void utils.dashboard.getStats.invalidate();
      toast.success("Configuração do concurso salva.");
    },
    onError: (error) => toast.error(error.message),
  });
  const [openingRecovery, setOpeningRecovery] = useState(false);
  const [draft] = useState(() => readMockDraft(mockDraftKey));
  const [mode, setMode] = useState<"quotas" | "recorte">(
    draft?.mode ?? "quotas",
  );
  const [quotas, setQuotas] = useState<Quota[]>([
    {
      disciplina: "",
      banca: "",
      anoMin: "",
      anoMax: "",
      formato: "",
      quantidade: 10,
    },
  ]);
  const [recorte, setRecorte] = useState(
    draft?.recorte ?? {
      orgao: "",
      cargo: "",
      ano: "",
      concurso: "",
    },
  );
  const [durationMinutes, setDurationMinutes] = useState(
    draft?.durationMinutes ?? 60,
  );
  const [shuffleOptions, setShuffleOptions] = useState(false);
  const [netCebraspe, setNetCebraspe] = useState(draft?.netCebraspe ?? true);
  const [building, setBuilding] = useState(false);
  const [warning, setWarning] = useState("");

  const [exam, setExam] = useState<BankQuestion[] | null>(draft?.exam ?? null);
  const [answers, setAnswers] = useState<Record<string, string>>(
    draft?.answers ?? {},
  );
  const [current, setCurrent] = useState(draft?.current ?? 0);
  const [remaining, setRemaining] = useState(
    draft
      ? Math.max(
          0,
          draft.durationMinutes * 60 -
            Math.floor((Date.now() - draft.startedAt) / 1000),
        )
      : 0,
  );
  const [submitted, setSubmitted] = useState<BankMockResult | null>(
    draft?.submission ?? null,
  );
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(Boolean(draft?.submission));
  const [saved, setSaved] = useState(false);
  const [confirmBlank, setConfirmBlank] = useState(false);
  const startedAt = useRef(draft?.startedAt ?? 0);
  const submissionId = useRef(draft?.submissionId ?? "");
  const mockCleared = useRef(new Set<string>());
  const mockResolutions = useRef<PortableDraft["resolutions"]>(undefined);
  const examVersion = useRef(draft?.bankVersion);
  const submittedRef = useRef(Boolean(draft?.submission));
  const currentSyncedConflict =
    syncedExam &&
    syncedExam.id === submissionId.current &&
    Object.keys(syncedExam.conflicts ?? {}).length > 0
      ? syncedExam
      : null;

  useEffect(() => {
    try {
      if (!exam || saved) {
        if (readMockDraft(mockDraftKey)?.submissionId === submissionId.current)
          localStorage.removeItem(mockDraftKey);
      } else
        localStorage.setItem(
          mockDraftKey,
          JSON.stringify({
            exam,
            answers,
            current,
            durationMinutes,
            startedAt: startedAt.current,
            netCebraspe,
            mode,
            recorte,
            submissionId: submissionId.current,
            bankVersion: examVersion.current,
            submission: submitted ?? undefined,
          }),
        );
    } catch {
      toast.error("Não foi possível guardar o rascunho do simulado.", {
        id: mockDraftKey,
      });
    }
  }, [
    mockDraftKey,
    exam,
    answers,
    current,
    durationMinutes,
    netCebraspe,
    mode,
    recorte,
    submitted,
    saved,
  ]);

  useEffect(() => {
    if (!exam || !submissionId.current || !startedAt.current) return;
    if (saved) {
      saveMock(null, submissionId.current);
      return;
    }
    if (submitted) return;
    saveMock({
      mode: "mock",
      id: submissionId.current,
      ids: exam.map((q) => q.id),
      choiceOrder: Object.fromEntries(
        exam.map((q) => [q.id, q.alternativas.map((a) => a.letra)]),
      ),
      keyHashes: Object.fromEntries(
        exam.flatMap((q) => {
          const hash = gabaritoHashOf(q);
          return hash ? [[q.id, hash]] : [];
        }),
      ),
      index: current,
      answers: Object.fromEntries(
        Object.entries(answers).map(([id, chosen]) => [id, { chosen }]),
      ),
      startedAt: startedAt.current,
      duration: durationMinutes,
      negative: netCebraspe,
      resolutions: mockResolutions.current,
      cleared: [...mockCleared.current],
      version: examVersion.current,
      recorte: mode === "recorte" ? recorte : undefined,
    });
  }, [
    answers,
    current,
    durationMinutes,
    exam,
    mode,
    netCebraspe,
    recorte,
    saved,
    saveMock,
    submitted,
  ]);

  const resumeSyncedMock = async (snapshot: PortableDraft) => {
    if (!snapshot.startedAt || !snapshot.duration) return;
    try {
      const loaded = await Promise.all(snapshot.ids.map(getBankQuestion));
      const questions = loaded.filter((q): q is BankQuestion => q != null);
      if (questions.length !== snapshot.ids.length) {
        setWarning(
          `${snapshot.ids.length - questions.length} questões do simulado faltam nesta versão da Base SOE.`,
        );
        return;
      }
      const changed = questions.filter(
        (q) =>
          snapshot.keyHashes?.[q.id] &&
          snapshot.keyHashes[q.id] !== gabaritoHashOf(q),
      );
      if (changed.length) {
        setWarning(
          `O gabarito de ${changed.length} questões mudou. Instale a versão ${snapshot.version ?? "anterior"} da base para retomar esse simulado.`,
        );
        return;
      }
      const ordered = questions.map((q) => {
        const order = snapshot.choiceOrder?.[q.id];
        if (!order?.length) return q;
        const alternatives = [...q.alternativas].sort(
          (a, b) => order.indexOf(a.letra) - order.indexOf(b.letra),
        );
        return { ...q, alternativas: alternatives };
      });
      startedAt.current = snapshot.startedAt;
      submissionId.current = snapshot.id;
      examVersion.current = snapshot.version;
      mockResolutions.current = snapshot.resolutions
        ? { ...snapshot.resolutions }
        : undefined;
      mockCleared.current = new Set(snapshot.cleared ?? []);
      submittedRef.current = false;
      setSaved(false);
      setWarning("");
      setMode(snapshot.recorte ? "recorte" : "quotas");
      if (snapshot.recorte) setRecorte(snapshot.recorte);
      setDurationMinutes(snapshot.duration);
      setRemaining(
        Math.max(
          0,
          snapshot.duration * 60 -
            Math.floor((Date.now() - snapshot.startedAt) / 1000),
        ),
      );
      setNetCebraspe(Boolean(snapshot.negative));
      setAnswers(
        Object.fromEntries(
          Object.entries(snapshot.answers).map(([id, answer]) => [
            id,
            answer.chosen,
          ]),
        ),
      );
      setCurrent(Math.min(snapshot.index, questions.length - 1));
      setExam(ordered);
    } catch {
      setWarning("Não foi possível retomar o simulado sincronizado.");
    }
  };

  const totalQuota = quotas.reduce((sum, q) => sum + (q.quantidade || 0), 0);

  useEffect(() => {
    if (!exam || submitted || currentSyncedConflict) return;
    const timer = setInterval(() => {
      const left =
        durationMinutes * 60 -
        Math.floor((Date.now() - startedAt.current) / 1000);
      setRemaining(left);
      if (left <= 0) void submit();
    }, 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exam, submitted, durationMinutes, answers, currentSyncedConflict]);

  const quotaFilter = (q: Quota): BankFilterState => ({
    ...emptyFilter(),
    disciplinas: q.disciplina ? [q.disciplina] : [],
    assuntos: q.disciplina && q.assunto ? [q.assunto] : [],
    bancas: q.banca ? [q.banca] : [],
    anoMin: q.anoMin ? Number(q.anoMin) : null,
    anoMax: q.anoMax ? Number(q.anoMax) : null,
    formatos: q.formato ? [q.formato] : [],
    onlyIds: q.onlyIds,
  });

  const restoreExamProfile = () => {
    if (!profile) return;
    setDesired(profile.total);
    setDurationMinutes(profile.minutes);
    setEditalBanca(profile.banca);
    setEditalFormat(profile.format);
    setNetCebraspe(profile.negative);
    setPreview([]);
  };

  const prepareEdital = async () => {
    setPreview([]);
    const rows =
      edital.data?.rows?.filter((row) => !row.isHeader && row.topic?.trim()) ??
      [];
    const anyExplicitWeight = rows.some((row) => Number(row.incidencia) > 0);
    const links = settingsData?.settings?.studyContinuity?.links;
    try {
      const available = (await loadAllBankQuestions()).filter(
        (q) => !editalFormat || q.formato === editalFormat,
      );
      const index = indexBankStudyScopes(available, { banca: editalBanca });
      const scopes = new Map<
        string,
        { discipline: string; topic: string; weight: number }
      >();
      for (const row of rows) {
        const link =
          links?.[JSON.stringify([edital.data?.activeExamId ?? null, row.id])]
            ?.value;
        const discipline = link?.discipline ?? row.discipline;
        const topic = link?.topic ?? row.topic;
        const key = bankScopeKey(discipline, topic);
        if (!scopes.has(key)) scopes.set(key, { discipline, topic, weight: 0 });
        scopes.get(key)!.weight += anyExplicitWeight
          ? Math.max(0, Number(row.incidencia) || 0)
          : 1;
      }
      const assigned = new Set<string>();
      const quotaPlan = weightedQuotas([...scopes.values()], desired)
        .filter((row) => row.quantity > 0)
        .map((row) => {
          const pool = (
            index.get(bankScopeKey(row.discipline, row.topic)) ?? []
          ).filter((q) => !assigned.has(q.id));
          for (let i = pool.length - 1; i > 0; i--) {
            const swap = Math.floor(Math.random() * (i + 1));
            [pool[i], pool[swap]] = [pool[swap], pool[i]];
          }
          const allocated = pool.slice(0, row.quantity);
          for (const q of allocated) assigned.add(q.id);
          return {
            disciplina: "",
            banca: editalBanca,
            formato: editalFormat,
            anoMin: "",
            anoMax: "",
            quantidade: row.quantity,
            editalTopic: row.discipline + " · " + row.topic,
            available: pool.length,
            onlyIds: allocated.length
              ? allocated.map((q) => q.id)
              : ["__soe_empty_topic__"],
          };
        });
      setPreview(quotaPlan);
      if (!quotaPlan.length)
        setWarning("O edital ativo ainda não tem tópicos para distribuir.");
    } catch {
      setWarning("Não foi possível consultar a disponibilidade da Base SOE.");
    }
  };

  const build = async () => {
    setBuilding(true);
    setWarning("");
    try {
      let questions: BankQuestion[] = [];
      if (mode === "recorte") {
        if (
          !recorte.orgao.trim() &&
          !recorte.cargo.trim() &&
          !recorte.concurso.trim()
        ) {
          setWarning(
            "Informe órgão, cargo e/ou concurso para montar o recorte.",
          );
          return;
        }
        // I6: base inteira, sem truncar. Órgão/cargo casam por substring
        // normalizada, mas o recorte é de UMA prova:
        // concurso+órgão+cargo+banca+ano.
        // Se a busca mistura concursos, cargos ou anos, recusa com as
        // contagens pedindo refino em vez de montar uma prova
        // Frankenstein com questões de provas diferentes.
        const orgaoNeedle = normalizeName(recorte.orgao);
        const cargoNeedle = normalizeName(recorte.cargo);
        const concursoExact = normalizeName(recorte.concurso);
        const ano = recorte.ano ? Number(recorte.ano) : null;
        const all = await loadAllBankQuestions();
        const matched = all.filter(
          (q) =>
            (!q.atualidade || q.atualidade === "ok") &&
            (!orgaoNeedle ||
              normalizeName(q.orgao ?? "").includes(orgaoNeedle)) &&
            (!cargoNeedle ||
              normalizeName(q.cargo ?? "").includes(cargoNeedle)) &&
            (ano == null || q.ano === ano) &&
            (!concursoExact ||
              normalizeName(q.concurso ?? "") === concursoExact),
        );
        if (matched.length === 0) {
          setWarning("Nenhuma questão da base casa com esse recorte.");
          return;
        }
        const recorteGroups = groupRecorteQuestions(matched);
        if (recorteGroups.length > 1) {
          const groups = recorteGroups.map(
            (group) => `${group.label}: ${group.questions.length} questões`,
          );
          setWarning(
            `Esse recorte mistura ${recorteGroups.length} provas (concurso · órgão · cargo · banca · ano): ${groups.slice(0, 8).join("; ")}${groups.length > 8 ? "; …" : ""}. Refine concurso, órgão, cargo e/ou ano até sobrar uma só prova — nada foi misturado.`,
          );
          return;
        }
        const concursoName = recorteGroups[0].label;
        questions = [...recorteGroups[0].questions].sort(
          (a, b) =>
            (a.numeroNaProva ?? Number.MAX_SAFE_INTEGER) -
            (b.numeroNaProva ?? Number.MAX_SAFE_INTEGER),
        );
        toast.info(
          `Recorte montado com todas as ${questions.length} questões de "${concursoName}" que estão na base (disciplinas do SOE), ordenadas pelo número na prova.`,
        );
      } else {
        // Confere cada fatia antes de sortear: insuficiente avisa, não completa.
        const shortages: string[] = [];
        for (const q of quotas) {
          const { total } = await queryBank(quotaFilter(q), userState, {
            limit: 1,
            offset: 0,
          });
          if (total < q.quantidade) {
            shortages.push(
              `${q.disciplina || "qualquer disciplina"}${q.banca ? ` · ${q.banca}` : ""}: ${total} disponíveis para ${q.quantidade} pedidas`,
            );
          }
        }
        if (shortages.length) {
          setWarning(
            `Fatia insuficiente — nada foi completado com outra banca/disciplina. ${shortages.join("; ")}. Reduza a quantidade ou relaxe o filtro.`,
          );
          return;
        }
        const used = new Set<string>();
        for (const q of quotas) {
          const drawn = await drawBank(quotaFilter(q), q.quantidade, {
            excludeIds: [...used],
            userState,
          });
          for (const question of drawn) {
            if (!used.has(question.id)) {
              used.add(question.id);
              questions.push(question);
            }
          }
        }
        if (questions.length < totalQuota) {
          setWarning(
            `O sorteio devolveu ${questions.length} de ${totalQuota} questões (possível sobreposição entre quotas). Ajuste as quotas e tente de novo.`,
          );
          return;
        }
      }
      setExam(
        shuffleOptions
          ? questions.map((question) => {
              if (
                isCertoErrado(question) ||
                question.alternativas.some(({ texto }) =>
                  /(?:acima|anteriores|abaixo|seguintes|a primeira|a última)/i.test(
                    texto,
                  ),
                )
              )
                return question;
              const alternatives = [...question.alternativas];
              for (let i = alternatives.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [alternatives[i], alternatives[j]] = [
                  alternatives[j],
                  alternatives[i],
                ];
              }
              return { ...question, alternativas: alternatives };
            })
          : questions,
      );
      setConfirmBlank(false);
      setAnswers({});
      setCurrent(0);
      setSubmitted(null);
      submittedRef.current = false;
      startedAt.current = Date.now();
      submissionId.current = nanoid();
      examVersion.current = bankVersion;
      mockResolutions.current = undefined;
      mockCleared.current.clear();
      setSaved(false);
      setSaveFailed(false);
      setRemaining(durationMinutes * 60);
    } catch (err: any) {
      toast.error(err?.message || "Falha ao montar o simulado da base.");
    } finally {
      setBuilding(false);
    }
  };

  const saveSubmission = async (result: BankMockResult) => {
    setSaving(true);
    setSaveFailed(false);
    try {
      await onFinish(result);
      setSaved(true);
    } catch {
      setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  };

  const submit = async () => {
    if (!exam || submittedRef.current) return;
    submittedRef.current = true;
    let correct = 0;
    let wrong = 0;
    let blank = 0;
    let wrongCertoErrado = 0;
    for (const q of exam) {
      const chosen = answers[q.id];
      if (!chosen) {
        blank++;
        continue;
      }
      if (isCorrectAnswer(q, chosen)) {
        correct++;
      } else {
        wrong++;
        if (isCertoErrado(q)) wrongCertoErrado++;
      }
    }
    const bankScoring = { negativeMarking: netCebraspe, wrongCertoErrado };
    const result: BankMockResult = {
      name:
        mode === "recorte"
          ? `Recorte da prova (disciplinas do SOE) · ${[recorte.concurso, recorte.orgao, recorte.cargo, recorte.ano].filter(Boolean).join(" · ")}`
          : "Simulado da base",
      questions: exam,
      answers,
      correct,
      wrong,
      blank,
      netScore: mockExamScore({ correct, wrong, bankScoring }),
      bankScoring,
      submissionId: submissionId.current,
      completedAt: new Date().toISOString(),
      bankVersion: examVersion.current,
      durationMinutes,
      recorte: mode === "recorte",
    };
    setSubmitted(result);
    await saveSubmission(result);
  };

  // Trocar de questão (grade, Anterior/Próxima) e entregar voltam ao topo:
  // sem isso a próxima questão nasce no meio da rolagem da anterior.
  useEffect(() => {
    if (exam) scrollQuestionBankToTop();
  }, [current, exam]);
  useEffect(() => {
    if (submitted) scrollQuestionBankToTop();
  }, [submitted]);

  const answeredCount = useMemo(
    () => (exam ? exam.filter((q) => answers[q.id]).length : 0),
    [exam, answers],
  );

  const printResult = (result: BankMockResult) => {
    const preview = window.open("", "_blank");
    if (!preview) {
      toast.info("Permita abrir uma janela para imprimir o simulado.");
      return;
    }
    preview.opener = null;
    preview.document.title = result.name;
    const add = (tag: string, value: string) => {
      const element = preview.document.createElement(tag);
      element.textContent = value;
      preview.document.body.append(element);
    };
    add("h1", result.name);
    add(
      "p",
      `${result.correct} acertos, ${result.wrong} erros e ${result.blank} em branco. Nota: ${result.netScore}.`,
    );
    result.questions.forEach((question, index) => {
      add("h2", `Questão ${index + 1}`);
      if (question.textoApoio) add("p", question.textoApoio);
      add("p", question.enunciado);
      for (const item of question.alternativas)
        add("p", `${item.letra}) ${item.texto}`);
      if (question.imagem)
        add("p", "A figura está disponível na revisão da prova no SOE.");
      add(
        "p",
        `Gabarito: ${question.gabarito}. Marcada: ${result.answers[question.id] ?? "em branco"}.`,
      );
    });
    preview.focus();
    preview.print();
  };

  if (submitted) {
    return (
      <div className={cn("space-y-4", BANK_FOCUS_CLS)}>
        <Card className="p-4 sm:p-5">
          <h3 className="text-[15px] font-semibold text-foreground">
            {submitted.name}
          </h3>
          <p
            role="status"
            aria-live="polite"
            className="mt-1 text-[13px] leading-6 text-muted-foreground"
          >
            {submitted.correct} acertos · {submitted.wrong} erros ·{" "}
            {submitted.blank} em branco de {submitted.questions.length}.
            {submitted.bankScoring.negativeMarking &&
              ` Nota líquida (Cebraspe, −1 por erro Certo/Errado): ${submitted.netScore}.`}
          </p>
          {saving && <p role="status">Salvando simulado…</p>}
          {saveFailed && (
            <button
              type="button"
              className="underline"
              onClick={() => void saveSubmission(submitted)}
            >
              Tentar salvar novamente
            </button>
          )}
          <button
            type="button"
            disabled={saving || saveFailed}
            onClick={() => {
              setExam(null);
              setSubmitted(null);
            }}
            className="mt-3 flex h-11 items-center rounded-[10px] border border-border px-4 text-[12.5px] font-medium text-foreground hover:bg-secondary/60 md:h-9"
          >
            Montar outro simulado
          </button>
          <button
            type="button"
            className="mt-2 min-h-11 rounded-md border px-3 text-sm"
            onClick={() => printResult(submitted)}
          >
            Imprimir revisão
          </button>
        </Card>
        {saved && onRecovery && submitted.wrong + submitted.blank > 0 && (
          <Card className="space-y-2 p-4">
            <h2 className="font-semibold">Treinar os pontos fracos</h2>
            <p className="text-sm text-muted-foreground">
              Questões inéditas dos assuntos com mais pontos perdidos e questões
              erradas para refazer. Os resultados aparecem separados.
            </p>
            <button
              type="button"
              disabled={openingRecovery}
              className="min-h-11 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-50"
              onClick={async () => {
                setOpeningRecovery(true);
                try {
                  await onRecovery(submitted);
                } finally {
                  setOpeningRecovery(false);
                }
              }}
            >
              {openingRecovery
                ? "Preparando treino…"
                : "Iniciar treino de recuperação"}
            </button>
          </Card>
        )}
        <SectionLabel>Revisão pós-prova</SectionLabel>
        {submitted.questions.map((q, i) => (
          <div key={q.id} className="space-y-1.5">
            <p className="text-[12px] font-medium text-muted-foreground">
              Questão {i + 1} de {submitted.questions.length} · {bankLabel(q)}
              {submitted.answers[q.id]
                ? ` · você marcou ${submitted.answers[q.id]}`
                : " · em branco"}
            </p>
            <BankQuestionCard
              question={q}
              favorite={favoriteIds.has(q.id)}
              onToggleFavorite={onToggleFavorite}
              hideConfidence
              revealAnswer
              chosenAnswer={submitted.answers[q.id] ?? null}
            />
          </div>
        ))}
      </div>
    );
  }

  if (exam && currentSyncedConflict) {
    return (
      <PortableDraftResume
        draft={currentSyncedConflict}
        onResume={resumeSyncedMock}
      />
    );
  }

  if (exam) {
    const q = exam[current];
    const blankCount = exam.length - answeredCount;
    return (
      <div className={cn("space-y-3", BANK_FOCUS_CLS)}>
        <div className="sticky top-2 z-20 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border bg-background/95 px-3 py-2 backdrop-blur">
          <p className="text-[13px] font-medium text-foreground">
            Questão {current + 1} de {exam.length} · {answeredCount} respondidas
          </p>
          <p
            className={cn(
              "flex items-center gap-1.5 text-[13px] font-semibold tabular-nums",
              remaining < 300 ? "text-[var(--accent-red)]" : "text-foreground",
            )}
          >
            <Clock size={14} /> {formatClock(remaining)}
          </p>
        </div>
        <div
          className="flex flex-wrap gap-1"
          role="navigation"
          aria-label="Navegação das questões da prova"
        >
          {exam.map((item, i) => (
            <button
              key={item.id}
              type="button"
              aria-label={`Questão ${i + 1}${answers[item.id] ? ", respondida" : ", em branco"}`}
              aria-current={i === current ? "true" : undefined}
              onClick={() => setCurrent(i)}
              className={cn(
                "grid h-11 w-11 place-items-center rounded-[7px] border text-[11px] font-medium tabular-nums",
                i === current
                  ? "border-primary bg-primary/10 text-foreground"
                  : answers[item.id]
                    ? "border-border bg-secondary text-foreground"
                    : "border-border text-muted-foreground",
              )}
            >
              {i + 1}
            </button>
          ))}
        </div>
        <p className="text-[11.5px] text-muted-foreground">
          Toque de novo na alternativa marcada para desmarcar e deixar a questão
          em branco.
        </p>
        {/* Sem feedback até entregar: o cartão de treino mostraria gabarito,
            então a prova usa seleção simples e só revela na revisão. */}
        <ExamQuestion
          key={q.id}
          question={q}
          chosen={answers[q.id] ?? null}
          onChoose={(letra) => {
            const next = { ...answers };
            if (next[q.id] === letra) {
              delete next[q.id];
              mockCleared.current.add(q.id);
              if (mockResolutions.current) delete mockResolutions.current[q.id];
            } else {
              next[q.id] = letra;
              mockCleared.current.delete(q.id);
              if (mockResolutions.current?.[q.id]) {
                mockResolutions.current[q.id] = {
                  answer: { chosen: letra },
                  at: new Date().toISOString(),
                };
              }
            }
            setAnswers(next);
          }}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-2">
            <button
              type="button"
              disabled={current === 0}
              onClick={() => setCurrent((c) => Math.max(0, c - 1))}
              className="h-11 rounded-[10px] border border-border px-4 text-[12.5px] font-medium text-foreground disabled:opacity-40 md:h-9"
            >
              Anterior
            </button>
            <button
              type="button"
              disabled={current >= exam.length - 1}
              onClick={() =>
                setCurrent((c) => Math.min(exam.length - 1, c + 1))
              }
              className="h-11 rounded-[10px] border border-border px-4 text-[12.5px] font-medium text-foreground disabled:opacity-40 md:h-9"
            >
              Próxima
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              if (blankCount > 0) setConfirmBlank(true);
              else void submit();
            }}
            className="flex h-11 items-center gap-1.5 rounded-[10px] bg-primary px-4 text-[12.5px] font-medium text-primary-foreground hover:opacity-90 md:h-9"
          >
            <Flag size={14} /> Entregar ({answeredCount}/{exam.length})
          </button>
        </div>
        {confirmBlank && blankCount > 0 && (
          <div
            role="alertdialog"
            aria-label="Confirmar entrega com questões em branco"
            className="rounded-[10px] border border-amber-500/50 bg-amber-500/10 px-3.5 py-3"
          >
            <p className="text-[13px] font-medium text-foreground">
              {blankCount}{" "}
              {blankCount === 1
                ? "questão está em branco"
                : "questões estão em branco"}
              . Entregar mesmo assim?
            </p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <button
                type="button"
                autoFocus
                onClick={() => setConfirmBlank(false)}
                className="flex h-11 items-center rounded-[10px] border border-border bg-card px-4 text-[12.5px] font-medium text-foreground hover:bg-secondary/60 md:h-9"
              >
                Continuar respondendo
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmBlank(false);
                  void submit();
                }}
                className="flex h-11 items-center rounded-[10px] bg-primary px-4 text-[12.5px] font-medium text-primary-foreground hover:opacity-90 md:h-9"
              >
                Entregar mesmo assim
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={cn("space-y-4", BANK_FOCUS_CLS)}>
      {syncedExam && (
        <PortableDraftResume
          key={syncedExam.id}
          draft={syncedExam}
          onResume={resumeSyncedMock}
        />
      )}
      <details
        className="apple-card space-y-3 p-4"
        onToggle={(event) => openEdital(event.currentTarget.open)}
      >
        <summary className="cursor-pointer font-semibold">
          Montar pelo concurso ativo
        </summary>
        <p className="text-sm text-muted-foreground">
          Distribuição por incidência do edital. Se os pesos estiverem vazios,
          cada linha recebe o mesmo peso.
        </p>
        <div className="flex flex-wrap gap-2 text-sm">
          <label className="grid gap-1">
            Total de questões
            <input
              type="number"
              min={1}
              max={200}
              value={desired}
              className={inputCls}
              onChange={(e) => {
                setDesired(Number(e.target.value));
                setPreview([]);
              }}
            />
          </label>
          <label className="grid gap-1">
            Banca do concurso
            <select
              value={editalBanca}
              className={inputCls}
              onChange={(e) => {
                setEditalBanca(e.target.value);
                setPreview([]);
              }}
            >
              <option value="">Qualquer</option>
              {bancas.map((b) => (
                <option key={b.value} value={b.value}>
                  {b.value}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1">
            Formato do concurso
            <select
              value={editalFormat}
              className={inputCls}
              onChange={(e) => {
                setEditalFormat(e.target.value);
                setPreview([]);
              }}
            >
              <option value="">Qualquer</option>
              <option value="certo_errado">Certo/Errado</option>
              <option value="multipla_escolha">Múltipla escolha</option>
            </select>
          </label>
        </div>
        <div className="flex flex-wrap items-end gap-2 text-sm">
          <label className="grid gap-1">
            Duração da prova (min)
            <input
              type="number"
              min={1}
              max={1440}
              value={durationMinutes}
              className={inputCls}
              onChange={(e) =>
                setDurationMinutes(
                  Math.min(1440, Math.max(1, Number(e.target.value))),
                )
              }
            />
          </label>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={netCebraspe}
              onChange={(e) => setNetCebraspe(e.target.checked)}
            />{" "}
            −1 por erro em Certo/Errado
          </label>
          {profile && (
            <button
              type="button"
              className="min-h-11 px-2 text-primary"
              onClick={restoreExamProfile}
            >
              Carregar configuração salva
            </button>
          )}
          <button
            type="button"
            disabled={saveExamProfile.isPending || desired < 1 || desired > 200}
            className="min-h-11 px-2 text-primary"
            onClick={() => {
              saveExamProfile.mutate({
                type: "exam",
                key: examKey,
                entry: {
                  changed: new Date().toISOString(),
                  value: {
                    total: desired,
                    minutes: durationMinutes,
                    banca: editalBanca,
                    format: editalFormat as
                      | ""
                      | "certo_errado"
                      | "multipla_escolha",
                    negative: netCebraspe,
                  },
                },
              });
            }}
          >
            Salvar configuração do concurso
          </button>
        </div>
        <button
          type="button"
          disabled={edital.isPending || desired < 1 || desired > 200}
          onClick={() => void prepareEdital()}
          className="min-h-11 rounded-md border border-border px-3 text-sm"
        >
          Conferir disponibilidade
        </button>
        {preview.length > 0 && (
          <>
            <table className="w-full text-left text-sm">
              <thead>
                <tr>
                  <th>Tema</th>
                  <th>Pedidas</th>
                  <th>Disponíveis</th>
                </tr>
              </thead>
              <tbody>
                {preview.map((q) => (
                  <tr className="border-t border-border" key={q.editalTopic}>
                    <th className="py-2 font-normal">{q.editalTopic}</th>
                    <td>{q.quantidade}</td>
                    <td>{q.available}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {preview.some((q) => q.available < q.quantidade) ? (
              <p role="status" className="text-sm">
                Algumas quotas estão incompletas. Ajuste o total, a banca ou o
                formato e confira de novo.
              </p>
            ) : (
              <button
                type="button"
                className="min-h-11 rounded-md bg-primary px-3 text-sm text-primary-foreground"
                onClick={() => {
                  setMode("quotas");
                  setQuotas(preview);
                  setWarning("");
                }}
              >
                Usar estas quotas
              </button>
            )}
          </>
        )}
      </details>
      <div
        className="flex gap-1.5"
        role="tablist"
        aria-label="Tipo de simulado"
      >
        {(
          [
            ["quotas", "Por quotas"],
            ["recorte", "Recorte de prova"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={mode === id}
            onClick={() => setMode(id)}
            className={cn(
              "flex min-h-11 items-center rounded-full border px-3.5 py-1.5 text-[12.5px] font-medium md:min-h-9",
              mode === id
                ? "border-primary bg-primary/10 text-foreground"
                : "border-border text-muted-foreground hover:bg-secondary/60",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {mode === "quotas" ? (
        <div className="space-y-2.5">
          {quotas.map((q, i) => (
            <Card key={i} className="p-3.5">
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
                <label className="space-y-1">
                  <span className={labelCls}>
                    {q.editalTopic || "Disciplina"}
                  </span>
                  <select
                    className={inputCls}
                    value={q.disciplina}
                    onChange={(e) =>
                      setQuotas((prev) =>
                        prev.map((item, j) =>
                          j === i
                            ? {
                                ...item,
                                disciplina: e.target.value,
                                assunto: "",
                                onlyIds: undefined,
                                editalTopic: undefined,
                              }
                            : item,
                        ),
                      )
                    }
                  >
                    <option value="">Qualquer</option>
                    {disciplinas.map((d) => (
                      <option key={d.value} value={d.value}>
                        {d.value} ({d.count})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className={labelCls}>Tema</span>
                  <select
                    className={inputCls}
                    disabled={!q.disciplina}
                    value={q.assunto ?? ""}
                    onChange={(e) =>
                      setQuotas((prev) =>
                        prev.map((item, j) =>
                          j === i
                            ? {
                                ...item,
                                assunto: e.target.value,
                                onlyIds: undefined,
                                editalTopic: undefined,
                              }
                            : item,
                        ),
                      )
                    }
                  >
                    <option value="">
                      {q.disciplina ? "Todos os temas" : "Escolha a disciplina"}
                    </option>
                    {(topicGroups[q.disciplina] ?? []).map((t) => (
                      <option key={t.value} value={t.value}>
                        {topicLabel(t.value)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className={labelCls}>Banca</span>
                  <select
                    className={inputCls}
                    value={q.banca}
                    onChange={(e) =>
                      setQuotas((prev) =>
                        prev.map((item, j) =>
                          j === i ? { ...item, banca: e.target.value } : item,
                        ),
                      )
                    }
                  >
                    <option value="">Qualquer</option>
                    {bancas.map((b) => (
                      <option key={b.value} value={b.value}>
                        {b.value} ({b.count})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className={labelCls}>Ano de</span>
                  <input
                    className={inputCls}
                    inputMode="numeric"
                    placeholder="2020"
                    value={q.anoMin}
                    onChange={(e) =>
                      setQuotas((prev) =>
                        prev.map((item, j) =>
                          j === i ? { ...item, anoMin: e.target.value } : item,
                        ),
                      )
                    }
                  />
                </label>
                <label className="space-y-1">
                  <span className={labelCls}>Ano até</span>
                  <input
                    className={inputCls}
                    inputMode="numeric"
                    placeholder="2026"
                    value={q.anoMax}
                    onChange={(e) =>
                      setQuotas((prev) =>
                        prev.map((item, j) =>
                          j === i ? { ...item, anoMax: e.target.value } : item,
                        ),
                      )
                    }
                  />
                </label>
                <label className="space-y-1">
                  <span className={labelCls}>Formato</span>
                  <select
                    className={inputCls}
                    value={q.formato}
                    onChange={(e) =>
                      setQuotas((prev) =>
                        prev.map((item, j) =>
                          j === i ? { ...item, formato: e.target.value } : item,
                        ),
                      )
                    }
                  >
                    <option value="">Qualquer</option>
                    <option value="multipla_escolha">Múltipla escolha</option>
                    <option value="certo_errado">Certo/Errado</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className={labelCls}>Quantidade</span>
                  <input
                    className={inputCls}
                    type="number"
                    min={1}
                    max={200}
                    value={q.quantidade}
                    onChange={(e) =>
                      setQuotas((prev) =>
                        prev.map((item, j) =>
                          j === i
                            ? {
                                ...item,
                                quantidade: Number(e.target.value) || 0,
                              }
                            : item,
                        ),
                      )
                    }
                  />
                </label>
              </div>
              {quotas.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setQuotas((prev) => prev.filter((_, j) => j !== i))
                  }
                  className="mt-2 flex min-h-11 items-center gap-1 py-2 text-[12px] font-medium text-[var(--accent-red)] hover:underline md:min-h-9"
                >
                  <Trash2 size={13} /> Remover quota
                </button>
              )}
            </Card>
          ))}
          <button
            type="button"
            onClick={() =>
              setQuotas((prev) => [
                ...prev,
                {
                  disciplina: "",
                  banca: "",
                  anoMin: "",
                  anoMax: "",
                  formato: "",
                  quantidade: 10,
                },
              ])
            }
            className="flex min-h-11 items-center gap-1.5 rounded-[10px] border border-border px-3.5 py-2 text-[12.5px] font-medium text-foreground hover:bg-secondary/60 md:min-h-9"
          >
            <Plus size={14} /> Adicionar quota
          </button>
        </div>
      ) : (
        <Card className="p-3.5">
          <p className="text-[12.5px] leading-5 text-muted-foreground">
            Recorte da prova (disciplinas do SOE): só as questões dessa prova
            que estão na base, ordenadas pelo número na prova — não é a prova
            completa.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            <label className="space-y-1">
              <span className={labelCls}>Órgão</span>
              <input
                className={inputCls}
                list="bank-recorte-orgaos"
                value={recorte.orgao}
                onChange={(e) =>
                  setRecorte({ ...recorte, orgao: e.target.value })
                }
                placeholder="Ex.: TCU"
              />
              <datalist id="bank-recorte-orgaos">
                {orgaos.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.count} questões
                  </option>
                ))}
              </datalist>
            </label>
            <label className="space-y-1">
              <span className={labelCls}>Cargo</span>
              <input
                className={inputCls}
                list="bank-recorte-cargos"
                value={recorte.cargo}
                onChange={(e) =>
                  setRecorte({ ...recorte, cargo: e.target.value })
                }
              />
              <datalist id="bank-recorte-cargos">
                {cargos.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.count} questões
                  </option>
                ))}
              </datalist>
            </label>
            <label className="space-y-1">
              <span className={labelCls}>Concurso (exato)</span>
              <input
                className={inputCls}
                list="bank-recorte-concursos"
                value={recorte.concurso}
                onChange={(e) =>
                  setRecorte({ ...recorte, concurso: e.target.value })
                }
                placeholder="Nome exato do concurso"
              />
              <datalist id="bank-recorte-concursos">
                {concursos.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.count} questões
                  </option>
                ))}
              </datalist>
            </label>
            <label className="space-y-1">
              <span className={labelCls}>Ano</span>
              <input
                className={inputCls}
                inputMode="numeric"
                value={recorte.ano}
                onChange={(e) =>
                  setRecorte({ ...recorte, ano: e.target.value })
                }
                placeholder="2024"
              />
            </label>
          </div>
        </Card>
      )}

      <div className="flex flex-wrap items-end gap-4">
        <label className="space-y-1">
          <span className={labelCls}>Tempo total (min)</span>
          <input
            className={cn(inputCls, "w-28")}
            type="number"
            min={1}
            max={600}
            value={durationMinutes}
            onChange={(e) => setDurationMinutes(Number(e.target.value) || 60)}
          />
        </label>
        <label className="flex items-center gap-2 py-2.5 text-[12.5px] text-foreground">
          <input
            type="checkbox"
            checked={netCebraspe}
            onChange={(e) => setNetCebraspe(e.target.checked)}
            className="h-4 w-4 accent-primary"
          />
          Nota líquida Cebraspe (−1 por erro Certo/Errado)
        </label>
      </div>

      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={shuffleOptions}
          onChange={(event) => setShuffleOptions(event.target.checked)}
        />
        Embaralhar alternativas elegíveis
      </label>

      {warning && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-[10px] border border-amber-500/50 bg-amber-500/10 px-3.5 py-3 text-[12.5px] leading-5 text-foreground"
        >
          <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-500" />
          {warning}
        </p>
      )}

      <button
        type="button"
        disabled={building || (mode === "quotas" && totalQuota === 0)}
        onClick={() => void build()}
        className="flex h-11 items-center rounded-[10px] bg-primary px-5 text-[13px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40 md:h-10"
      >
        {building
          ? "Montando…"
          : mode === "quotas"
            ? `Montar simulado (${totalQuota} questões)`
            : "Montar recorte"}
      </button>
    </div>
  );
}

function ExamQuestion({
  question,
  chosen,
  onChoose,
}: {
  question: BankQuestion;
  chosen: string | null;
  onChoose: (letra: string) => void;
}) {
  const [apoioOpen, setApoioOpen] = useState(false);
  const alternatives = isCertoErrado(question)
    ? [
        { letra: "C", texto: "Certo" },
        { letra: "E", texto: "Errado" },
      ]
    : question.alternativas;
  return (
    <Card className="p-4 sm:p-5">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-primary">
        {bankLabel(question)}
      </p>
      <p className="mt-0.5 text-[12px] text-muted-foreground">
        {[question.orgao, question.cargo].filter(Boolean).join(" · ")}
        {question.numeroNaProva != null &&
          ` · Questão ${question.numeroNaProva}`}
        {` · ${question.disciplina}`}
      </p>
      {question.textoApoio && (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => setApoioOpen((v) => !v)}
            aria-expanded={apoioOpen}
            className="flex min-h-11 items-center py-2 text-[12.5px] font-medium text-primary hover:underline md:min-h-9"
          >
            {apoioOpen ? "Ocultar texto de apoio" : "Mostrar texto de apoio"}
          </button>
          {apoioOpen && (
            <p className="mt-2 whitespace-pre-wrap rounded-[10px] border border-border bg-secondary/30 px-3 py-2.5 text-[13px] leading-6 text-foreground">
              {question.textoApoio}
            </p>
          )}
        </div>
      )}
      <p className="mt-3 whitespace-pre-wrap text-[14px] leading-6 text-foreground">
        {question.enunciado}
      </p>
      {question.imagem && <BankQuestionImage imageName={question.imagem} />}
      <div
        className="mt-4 space-y-2"
        role="radiogroup"
        aria-label="Alternativas"
        onKeyDown={(event) => moveBankRadioFocus(event, onChoose)}
      >
        {alternatives.map((alt, index) => (
          <button
            key={alt.letra}
            type="button"
            role="radio"
            aria-checked={chosen === alt.letra}
            data-letter={alt.letra}
            tabIndex={chosen === alt.letra || (!chosen && index === 0) ? 0 : -1}
            onClick={() => onChoose(alt.letra)}
            className={cn(
              "flex min-h-11 w-full items-start gap-2.5 rounded-[10px] border px-3 py-2.5 text-left text-[13.5px] leading-5",
              chosen === alt.letra
                ? "border-primary bg-primary/10 text-foreground"
                : "border-border text-foreground hover:bg-secondary/50",
            )}
          >
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-secondary text-[11px] font-semibold">
              {alt.letra}
            </span>
            <span className="whitespace-pre-wrap">{alt.texto}</span>
          </button>
        ))}
      </div>
      <ReportQuestionButton question={question} />
    </Card>
  );
}
