import { registerPlugin, Capacitor } from "@capacitor/core";
import { toast } from "sonner";
import { normalizeString } from "@shared/utils";
import { readBrowserStorage } from "@/lib/browserStorage";

export interface BrowserPluginInterface {
  open(options: { url: string }): Promise<void>;
  close(): Promise<void>;
  sync(): Promise<void>;
  addListener(
    eventName: "soeBrowserEvent",
    listenerFunc: (event: any) => void,
  ): Promise<any>;
  addListener(
    eventName: "browserClosed",
    listenerFunc: () => void,
  ): Promise<any>;
}

export const Browser =
  registerPlugin<BrowserPluginInterface>("Browser");

export async function handleBrowserEvent(eventData: any, pushToken?: string) {
  if (!eventData) return;
  const payload = eventData.payload ? { ...eventData.payload } : undefined;
  // Extensão antiga instalada emite o tipo anterior à renomeação.
  const type = String(eventData.type || "").replace("SOE_TEC_", "SOE_BROWSER_");
  if (type === "SOE_BROWSER_INCREMENT_STATS" && payload && !payload.captureId) {
    payload.captureId =
      "browser-" + Date.now() + "-" + Math.random().toString(36).slice(2);
  }
  try {
    localStorage.setItem(
      "soe_browser_last_event",
      JSON.stringify({ at: new Date().toISOString(), type }),
    );
  } catch {}

  // Modo de captura definido em Configurações > Estudo.
  // assisted = comportamento atual; manual = apenas local, sem push ao PC;
  // import = não captura automaticamente.
  let captureMode = "assisted";
  try {
    captureMode = readBrowserStorage("soe_browser_capture_mode") || "assisted";
  } catch {}
  if (captureMode === "import") {
    toast.info("Modo importação: captura automática desativada.");
    return;
  }

  // 1. Obter URL base do servidor configurado se houver (para sincronizar com PC se online)
  let serverUrl = "";
  try {
    serverUrl = (readBrowserStorage("soe_browser_server_url") || "")
      .trim()
      .replace(/\/$/, "");
  } catch {}
  // Fallback: no Electron/web o próprio app já é servido pelo backend local.
  // Antes, sem `soe_browser_server_url`, o evento ficava só no IndexedDB e o
  // dashboard/estatísticas não viam a questão.
  if (!serverUrl && !Capacitor.isNativePlatform()) {
    try {
      if (window.location.protocol.startsWith("http")) {
        serverUrl = window.location.origin;
      }
    } catch {}
  }

  if (serverUrl) {
    try {
      let endpoint = "";
      if (type === "SOE_BROWSER_INCREMENT_STATS") endpoint = "/api/browser/increment";
      else if (type === "SOE_BROWSER_WRONG_QUESTION")
        endpoint = "/api/browser/wrong-question";
      else if (type === "SOE_BROWSER_DATA") {
        // Só a importação explícita manda totais por tópico.
        if (payload?.mode !== "import") endpoint = "";
        else endpoint = "/api/browser/caderno-push";
      } else if (type === "SOE_BROWSER_BANCA_INCREMENT")
        endpoint = "/api/browser/banca-increment";
      else if (type === "SOE_BROWSER_CADERNOS_LIST")
        endpoint = "/api/browser/cadernos-list";

      if (endpoint) {
        fetch(`${serverUrl}${endpoint}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-SOE-Token": pushToken || "MOBILE_NATIVE",
          },
          body: JSON.stringify(payload),
        }).catch((err) => console.warn("[SOE Server Sync] PC Offline:", err));
      }
    } catch (e) {
      // Ignora falhas de rede com o PC
    }
  }

  // 2. Grava no banco de dados local do app (IndexedDB via localDb.ts)
  // para que o aluno não perca nenhuma questão, tempo ou erro mesmo offline.
  try {
    const {
      localDisciplineList,
      localDisciplineCreate,
      localTopicList,
      localTopicCreate,
      localTopicSetPerformance,
      localRecordQuestionAttempt,
      localTopicAddStudyTime,
      localSaveQuestionError,
    } = await import("./localDb");

    if (type === "SOE_BROWSER_INCREMENT_STATS" && payload?.assunto) {
      const discName = payload.disciplina || "Browser";
      const discList = await localDisciplineList();
      const foundDisc = discList.find(
        (d: any) => normalizeString(d.name) === normalizeString(discName),
      );
      const discId = foundDisc
        ? foundDisc.id
        : (
            await localDisciplineCreate({
              name: discName,
              color: "#6366f1",
              weight: 1,
            })
          ).id;

      if (discId) {
        const topicData = await localTopicList({ disciplineId: discId });
        const foundTopic = topicData.topics.find(
          (t: any) => t.name.toLowerCase() === payload.assunto.toLowerCase(),
        );
        const topicId = foundTopic
          ? foundTopic.id
          : (
              await localTopicCreate({
                name: payload.assunto,
                disciplineId: discId,
              })
            ).id;

        if (topicId) {
          const questionId =
            payload.questionSignature || payload.questionId || payload.dedupKey;
          const correct = Number(payload.correctAdd) > 0;
          const attempt = await localRecordQuestionAttempt({
            attemptId: payload.captureId,
            topicId,
            disciplineId: discId,
            questionId,
            answered: true,
            correct,
            seconds: payload.timeSpentSeconds,
            banca: payload.banca,
            source: "browser",
            context: "browser",
            statementSnippet: payload.questionStatement?.slice(0, 600),
            browserLabel: payload.questionLabel || payload.assunto,
            browserDiscipline: discName,
          });
          if (!attempt || attempt.id !== payload.captureId || attempt.duplicate)
            return;
          window.dispatchEvent(
            new CustomEvent("soe-browser-answer", {
              detail: {
                disciplina: discName,
                assunto: payload.assunto,
                correct,
                seconds: payload.timeSpentSeconds,
                questionId,
                banca: payload.banca,
              },
            }),
          );
          if (payload.timeSpentSeconds) {
            await localTopicAddStudyTime({
              topicId,
              seconds: payload.timeSpentSeconds,
            });
          }
          toast.success(
            payload.correctAdd > 0
              ? "✓ Acerto registrado no SOE!"
              : "✗ Erro registrado no SOE!",
            { position: "bottom-center" },
          );
        }
      }
    } else if (
      type === "SOE_BROWSER_WRONG_QUESTION" &&
      (payload?.statement || payload?.questionId)
    ) {
      const discName = payload.disciplina || "Browser";
      const discList = await localDisciplineList();
      const foundDisc = discList.find(
        (d: any) => normalizeString(d.name) === normalizeString(discName),
      );
      const discId = foundDisc
        ? foundDisc.id
        : (
            await localDisciplineCreate({
              name: discName,
              color: "#6366f1",
              weight: 1,
            })
          ).id;

      const topicData = discId
        ? await localTopicList({ disciplineId: discId })
        : { topics: [] };
      const foundTopic = topicData.topics.find(
        (t: any) =>
          normalizeString(t.name) === normalizeString(payload.assunto || ""),
      );
      const topicId = foundTopic
        ? foundTopic.id
        : (
            await localTopicCreate({
              name: payload.assunto || "Geral",
              disciplineId: discId || 1,
            })
          ).id;

      await localSaveQuestionError({
        source: "browser",
        ...(payload.captureId ? { attemptIds: [payload.captureId] } : {}),
        disciplineId: discId || 1,
        topicId: topicId || 1,
        questionId: payload.questionId,
        banca: payload.banca,
        year: payload.year,
        contest: payload.contest,
        statement:
          payload.statement ||
          (payload.questionId
            ? `Questão #${payload.questionId}`
            : "Questão Browser"),
        alternatives: payload.alternatives || [],
        correctAnswer: payload.correctAnswer,
        userAnswer: payload.userAnswer,
        // E3: resolução e racional do distrator capturados da fonte vão
        // para o caderno local — sem isto a correção só via a lacuna.
        // Vazios viram undefined: ausência declarada, nada inventado.
        resolution:
          typeof payload.resolution === "string" && payload.resolution.trim()
            ? payload.resolution
            : undefined,
        distractorRationale:
          typeof payload.distractorRationale === "string" &&
          payload.distractorRationale.trim()
            ? payload.distractorRationale
            : undefined,
      });
      console.log(
        "[SOE Browser Handler] Questão salva no Caderno de Erros com sucesso!",
      );
      toast.success("✗ Erro salvo no Caderno de Erros!", {
        position: "bottom-center",
      });
    } else if (
      type === "SOE_BROWSER_DATA" &&
      payload?.rows &&
      payload?.mode === "import"
    ) {
      for (const row of payload.rows) {
        if (!row.assunto) continue;
        const discName = row.disciplina || "Browser";
        const discList = await localDisciplineList();
        const foundDisc = discList.find(
          (d: any) => normalizeString(d.name) === normalizeString(discName),
        );
        const discId = foundDisc
          ? foundDisc.id
          : (
              await localDisciplineCreate({
                name: discName,
                color: "#6366f1",
                weight: 1,
              })
            ).id;

        if (discId) {
          const topicData = await localTopicList({ disciplineId: discId });
          const foundTopic = topicData.topics.find(
            (t: any) =>
              normalizeString(t.name) === normalizeString(row.assunto || ""),
          );
          const topicId = foundTopic
            ? foundTopic.id
            : (
                await localTopicCreate({
                  name: row.assunto,
                  disciplineId: discId,
                })
              ).id;

          if (topicId) {
            await localTopicSetPerformance({
              topicId,
              correctCount: row.acertos || 0,
              errorCount: row.erros || 0,
            });
          }
        }
      }
      toast.success(`${payload.rows.length} tópicos sincronizados no app!`);
    }
  } catch (err) {
    console.error("[SOE localDb Sync Error]", err);
  }
}

let isListenerActive = false;
let currentPushToken = "";

export function initBrowserListener(pushToken?: string) {
  // O token chega depois do primeiro render (query assíncrona). Antes, o
  // listener era criado com token vazio e nunca atualizava.
  if (pushToken) currentPushToken = pushToken;
  if (isListenerActive) return;
  isListenerActive = true;

  if (Capacitor.isNativePlatform()) {
    try {
      Browser.addListener("soeBrowserEvent", (event: any) => {
        void handleBrowserEvent(event, currentPushToken);
      });
    } catch (e) {
      console.warn("[Browser] Falha ao registrar addListener:", e);
    }
  }

  // Compatibilidade com eventos via postMessage (modo iframe/desktop)
  window.addEventListener("message", (e) => {
    if (e.data && e.data._soe_internal) {
      void handleBrowserEvent(e.data, currentPushToken);
    }
  });
}
