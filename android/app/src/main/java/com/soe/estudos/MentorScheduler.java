package com.soe.estudos;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.text.ParseException;
import java.util.Calendar;
import java.text.SimpleDateFormat;
import java.util.Locale;
import java.util.TimeZone;

/**
 * Camada nativa de entrega dos recados do Mentor (SOE).
 *
 * Nao pensa, nao chama IA, nao le banco: apenas guarda as filas que o JS ja
 * gerou (texto pronto) e entrega cada item no horario marcado, com o app
 * fechado. Custo: alguns milissegundos de CPU por disparo, sem processo vivo
 * entre um item e outro.
 *
 * Duas filas com donos diferentes, em chaves separadas: a proativa semanal
 * (recado silencioso) e a de follow-ups pedidos no chat (lembrete explicito,
 * canal audivel). Substituir uma nunca apaga a outra.
 *
 * Sem silencio noturno, cooldown, teto, gap ou janela de entrega:
 * recado proativo entrega a qualquer hora; so a pausa explicita do
 * aluno cala (ver MentorDecision e guardBlockReason).
 *
 * Ledger unico e duravel (chave "ledger", espelhado dentro do snapshot):
 * entregas do worker/agendado/JS e feedback (entregue/aberto/dispensado)
 * moram nele como registro, nunca como portao. Gravar snapshot novo faz
 * MERGE do ledger, entao abrir o app nao apaga entrega do worker.
 */
final class MentorScheduler {

    static final String CHANNEL_ID = "soe_mentor";
    /** Canal novo do follow-up explicito. Canal Android e imutavel: id novo, sem tocar no silencioso. */
    static final String CHANNEL_FOLLOWUP_ID = "soe_mentor_followup";
    static final String PREFS = "soe_mentor_beat";
    static final String KEY_ITEMS = "items";
    static final String KEY_FOLLOWUP_ITEMS = "followUpItems";
    static final String EXTRA_ID = "id";
    static final String EXTRA_MESSAGE_ID = "messageId";
    static final String EXTRA_TITLE = "title";
    static final String EXTRA_BODY = "body";
    static final String EXTRA_ROUTE = "soeRoute";
    static final String EXTRA_KIND = "kind";
    /** Epoch ms em que o recado vence (disparo + 6h); vencido nao notifica. */
    static final String EXTRA_VALID_UNTIL = "validUntil";
    /** Intencao do sinal proativo, devolvida no toque para o feedback. */
    static final String EXTRA_INTENT = "intent";
    static final String KIND_FOLLOWUP = "follow_up";
    /** Notificacao de diagnostico: toque nao vira feedback de recado. */
    static final String KIND_TEST = "test";

    /**
     * Prefixos de rota interna do app (espelho de MENTOR_ACTION_ROUTE_PREFIXES
     * em mentorNativeQueue.ts). Rota fora daqui nunca abre pelo toque.
     */
    private static final String[] ACTION_ROUTE_PREFIXES = {
            "/study", "/plan", "/guided", "/disciplines", "/topics",
            "/revisions", "/statistics", "/calendar", "/mock-exams", "/notes",
            "/flashcards", "/simulado-inteligente", "/simulado", "/topic-stats",
            "/edital", "/history", "/sync", "/question-session",
            "/question-errors", "/lab", "/ler", "/sessions", "/profile",
            "/ciencia-dos-estudos", "/intercalacao", "/mentor"
    };
    static final String KEY_PENDING = "pendingTap";
    /** Retrato fresco do JS para revalidar o motivo no disparo (guard). */
    static final String KEY_GUARD = "guard";
    /** Snapshot completo de sinais/fatos para o worker decidir fechado. */
    static final String KEY_SNAPSHOT = "snapshot";
    /** Log persistido das decisoes do background (status ao abrir). */
    static final String KEY_DECISIONS = "decisions";
    /** Ledger unico de entregas/feedback (sobrevive a snapshot novo). */
    static final String KEY_LEDGER = "ledger";
    /** Action do deleteIntent: aluno dispensou a notificacao proativa. */
    static final String ACTION_DISMISSED = "com.soe.estudos.MENTOR_DISMISSED";
    static final String ACTION_SNOOZE = "com.soe.estudos.MENTOR_SNOOZE";
    static final String ACTION_PAUSE_INTENT = "com.soe.estudos.MENTOR_PAUSE_INTENT";
    static final String EXTRA_FINGERPRINT = "fingerprint";
    static final int DECISION_NOTIFICATION_ID = 1900000001;

    /**
     * ID de notificacao do worker por intent: assuntos distintos nao se
     * sobrescrevem na gaveta (antes um ID fixo para todos). Ordem estavel
     * dos 13 intents + extras conhecidos.
     */
    static int decisionNotificationIdFor(String intent) {
        String[] intents = {
                "revisao_vencida", "edital_cobertura", "simulado",
                "prova_proxima", "sequencia_risco", "erro_reteste",
                "erro_recorrente", "revisao_vencendo", "dias_parado",
                "tempo_materia", "discursiva", "redacao", "sem_prova_edital",
                "progresso", "retorno_pausa", "vespera_prova", "dia_prova",
                "pos_simulado", "meta_semanal", "checkin_semanal"
        };
        for (int i = 0; i < intents.length; i++) {
            if (intents[i].equals(intent)) return DECISION_NOTIFICATION_ID + i;
        }
        return DECISION_NOTIFICATION_ID + intents.length;
    }
    private static final int DECISION_REQUEST_CODE = 1900000002;
    static final String KEY_TEST_ITEMS = "testItems";

    private MentorScheduler() {}

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /**
     * Rota da acao do recado, validada: so rota interna conhecida passa
     * (comeca com "/", sem esquema/host, caminho casa um prefixo da
     * allowlist numa fronteira). Invalida/ausente cai na conversa rolada
     * ate a mensagem: /mentor?m=<messageId>.
     */
    static String validateRoute(String route, long messageId) {
        String fallback = messageId > 0 ? "/mentor?m=" + messageId : "/mentor";
        if (route == null) return fallback;
        String clean = route.trim();
        if (!clean.startsWith("/") || clean.startsWith("//")) return fallback;
        if (clean.contains("://") || clean.contains("\\")) return fallback;
        for (int i = 0; i < clean.length(); i++) {
            char c = clean.charAt(i);
            if (c <= ' ' || c == 0x7f) return fallback;
        }
        String path = clean;
        int cut = path.length();
        int query = path.indexOf('?');
        int hash = path.indexOf('#');
        if (query >= 0) cut = Math.min(cut, query);
        if (hash >= 0) cut = Math.min(cut, hash);
        path = path.substring(0, cut);
        if (path.isEmpty() || path.contains("//")) return fallback;
        for (String segment : path.split("/")) {
            if ("..".equals(segment)) return fallback;
        }
        if ("/".equals(path)) return clean;
        for (String prefix : ACTION_ROUTE_PREFIXES) {
            if (path.equals(prefix) || path.startsWith(prefix + "/")) {
                return clean;
            }
        }
        return fallback;
    }

    /** validUntil do item: epoch ms (numero) ou ISO-8601 (string do plano). */
    static long parseValidUntil(JSONObject item) {
        if (item == null) return 0L;
        long numeric = item.optLong("validUntil", 0L);
        if (numeric > 0) return numeric;
        String raw = item.optString("validUntil", "");
        if (raw.isEmpty()) return 0L;
        try {
            return Long.parseLong(raw.trim());
        } catch (NumberFormatException ignored) {
            // Segue para o parse ISO abaixo.
        }
        String[] patterns = {
                "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",
                "yyyy-MM-dd'T'HH:mm:ss'Z'"
        };
        for (String pattern : patterns) {
            try {
                SimpleDateFormat format = new SimpleDateFormat(pattern, Locale.US);
                format.setTimeZone(TimeZone.getTimeZone("UTC"));
                format.setLenient(false);
                return format.parse(raw.trim()).getTime();
            } catch (ParseException | NullPointerException ignored) {
                // Tenta o proximo formato; sem validade legivel, 0 (sem vencimento).
            }
        }
        return 0L;
    }

    /** String do item sem o "null" textual que o JSON nulo vira no optString. */
    private static String optCleanString(JSONObject item, String key) {
        if (item == null || item.isNull(key)) return "";
        String value = item.optString(key, "");
        return "null".equals(value) ? "" : value;
    }

    /** Recado vencido no disparo? Follow-up explicito e legado nunca vencem. */
    static boolean recadoExpired(String kind, long validUntil, long now) {
        return !KIND_FOLLOWUP.equals(kind) && validUntil > 0 && now > validUntil;
    }

    /**
     * Guarda o retrato que o JS montou na ultima abertura/retorno ao app:
     * { updatedAt, pausedUntil, lastStudyDay, pendingRevisions,
     * errorRetestDue, streakCurrent }. E a unica "leitura de dados locais"
     * possivel com o app fechado: o nativo nao le o Dexie (IndexedDB do
     * WebView) nem roda o JS, entao nao recalcula sinal nem reescreve texto.
     * Limite honesto: estudo fora do app ou depois da ultima sincronizacao
     * nao e visto; por isso o guard so cala com evidencia positiva do mesmo
     * dia (espelho de shared/mentorNativeGuard.ts).
     */
    static void storeGuard(Context context, JSONObject guard) {
        if (guard == null) return;
        prefs(context).edit().putString(KEY_GUARD, guard.toString()).apply();
    }

    private static String localDay(long epochMs) {
        Calendar calendar = Calendar.getInstance();
        calendar.setTimeInMillis(epochMs);
        return String.format(Locale.US, "%04d-%02d-%02d",
                calendar.get(Calendar.YEAR),
                calendar.get(Calendar.MONTH) + 1,
                calendar.get(Calendar.DAY_OF_MONTH));
    }

    /**
     * Decisao fresca no disparo (fallback sem snapshot): o motivo morreu
     * segundo o retrato? Espelho de mentorGuardBlockReason
     * (shared/mentorNativeGuard.ts). Follow-up explicito e teste nunca sao
     * bloqueados. Retrato de outro dia nao cala nada (a pausa explicita
     * vale pelo proprio prazo). Intent desconhecido ou
     * campo ausente em guard antigo: passthrough, nunca bloqueio.
     * Retorna o codigo do motivo, ou null se pode entregar.
     */
    static String guardBlockReason(Context context, String intent, String kind, long now) {
        if (intent == null || intent.isEmpty()) return null;
        if (KIND_FOLLOWUP.equals(kind) || KIND_TEST.equals(kind)) return null;
        String raw = prefs(context).getString(KEY_GUARD, null);
        if (raw == null) return null;
        JSONObject guard;
        try {
            guard = new JSONObject(raw);
        } catch (JSONException error) {
            return null;
        }
        long pausedUntil = guard.optLong("pausedUntil", 0L);
        if (pausedUntil > now) return "pausado";
        long updatedAt = guard.optLong("updatedAt", 0L);
        if (updatedAt <= 0 || !localDay(updatedAt).equals(localDay(now))) {
            return null;
        }
        boolean studiedToday = localDay(now).equals(
                optCleanString(guard, "lastStudyDay"));
        if ("sequencia_risco".equals(intent)) {
            if (studiedToday) return "ja_estudou_hoje";
            return guard.optInt("streakCurrent", 0) < 3 ? "sequencia_curta" : null;
        }
        if ("dias_parado".equals(intent)) {
            return studiedToday ? "ja_estudou_hoje" : null;
        }
        if ("revisao_vencida".equals(intent)) {
            return guard.optInt("pendingRevisions", 0) <= 0
                    ? "sem_revisao_vencida" : null;
        }
        if ("erro_reteste".equals(intent)) {
            return guard.optInt("errorRetestDue", 0) <= 0
                    ? "sem_reteste_vencido" : null;
        }
        if ("simulado".equals(intent)) {
            return guard.has("simuladoAtivo") && !guard.optBoolean("simuladoAtivo", true)
                    ? "sem_simulado_abaixo_meta" : null;
        }
        if ("discursiva".equals(intent)) {
            return guard.has("discursivaAtiva") && !guard.optBoolean("discursivaAtiva", true)
                    ? "sem_discursiva_pendente" : null;
        }
        if ("edital_cobertura".equals(intent)) {
            return guard.has("editalAtivo") && !guard.optBoolean("editalAtivo", true)
                    ? "sem_cobertura_baixa" : null;
        }
        if ("tempo_materia".equals(intent)) {
            return guard.has("tempoMateriaMinutos")
                    && guard.optInt("tempoMateriaMinutos", 0) <= 0
                    ? "sem_tempo_materia" : null;
        }
        if ("redacao".equals(intent)) {
            return guard.has("redacoes") && guard.optInt("redacoes", 0) <= 0
                    ? "sem_redacao" : null;
        }
        return null;
    }

    static boolean guardBlocks(Context context, String intent, String kind, long now) {
        return guardBlockReason(context, intent, kind, now) != null;
    }

    // Ledger unico (espelho de mergeMentorNativeLedger no TS)

    private static JSONObject emptyLedger() {
        JSONObject ledger = new JSONObject();
        try {
            ledger.put("version", 1);
            ledger.put("deliveries", new JSONArray());
            ledger.put("feedback", new JSONArray());
            ledger.put("lastNotifyAt", JSONObject.NULL);
        } catch (JSONException ignored) {
            // Ledger vazio e seguro: decisao trata ausencia como zero.
        }
        return ledger;
    }

    /**
     * Ledger de um snapshot (v2) ou migrado dos espelhos legados v1
     * (history + lastNotifyAt viram entregas "js").
     */
    private static JSONObject ledgerFromSnapshot(JSONObject snapshot) {
        if (snapshot == null) return emptyLedger();
        JSONObject ledger = snapshot.optJSONObject("ledger");
        if (ledger != null) return ledger;
        JSONObject migrated = emptyLedger();
        try {
            JSONArray deliveries = new JSONArray();
            JSONArray history = snapshot.optJSONArray("history");
            if (history != null) {
                for (int i = 0; i < history.length(); i++) {
                    JSONObject row = history.optJSONObject(i);
                    if (row == null) continue;
                    String fingerprint = optCleanString(row, "fingerprint");
                    long at = row.optLong("at", 0L);
                    if (fingerprint.isEmpty() || at <= 0) continue;
                    JSONObject delivery = new JSONObject();
                    delivery.put("fingerprint", fingerprint);
                    String intent = fingerprint.split("\\|", 2)[0];
                    delivery.put("intent", intent.isEmpty()
                            ? JSONObject.NULL : intent);
                    delivery.put("at", at);
                    delivery.put("source", "js");
                    deliveries.put(delivery);
                }
            }
            migrated.put("deliveries", deliveries);
            long lastNotifyAt = snapshot.optLong("lastNotifyAt", 0L);
            migrated.put("lastNotifyAt",
                    lastNotifyAt > 0 ? lastNotifyAt : JSONObject.NULL);
        } catch (JSONException ignored) {
            // Migracao parcial nao pode quebrar a gravacao do snapshot.
        }
        return migrated;
    }

    private static JSONObject storedLedgerRaw(Context context) {
        String raw = prefs(context).getString(KEY_LEDGER, null);
        if (raw == null) return null;
        try {
            return new JSONObject(raw);
        } catch (JSONException error) {
            return null;
        }
    }

    /**
     * Merge de ledgers: uniao com dedupe (mesmo fingerprint+instante e a
     * mesma entrega vista dos dois lados), teto de 100 linhas por lista.
     */
    static JSONObject mergeLedgers(JSONObject a, JSONObject b) {
        JSONObject merged = emptyLedger();
        try {
            JSONArray deliveries = new JSONArray();
            java.util.Set<String> deliveryKeys = new java.util.HashSet<>();
            long lastNotifyAt = 0L;
            for (JSONObject source : new JSONObject[]{a, b}) {
                if (source == null) continue;
                lastNotifyAt = Math.max(lastNotifyAt,
                        source.optLong("lastNotifyAt", 0L));
                JSONArray rows = source.optJSONArray("deliveries");
                if (rows == null) continue;
                for (int i = 0; i < rows.length(); i++) {
                    JSONObject row = rows.optJSONObject(i);
                    if (row == null) continue;
                    long at = row.optLong("at", 0L);
                    if (at <= 0) continue;
                    String fingerprint = optCleanString(row, "fingerprint");
                    String intent = optCleanString(row, "intent");
                    String key = (fingerprint.isEmpty() ? intent : fingerprint)
                            + "|" + at;
                    if (!deliveryKeys.add(key)) continue;
                    deliveries.put(row);
                    lastNotifyAt = Math.max(lastNotifyAt, at);
                }
            }
            JSONArray feedback = new JSONArray();
            java.util.Set<String> feedbackKeys = new java.util.HashSet<>();
            for (JSONObject source : new JSONObject[]{a, b}) {
                if (source == null) continue;
                JSONArray rows = source.optJSONArray("feedback");
                if (rows == null) continue;
                for (int i = 0; i < rows.length(); i++) {
                    JSONObject row = rows.optJSONObject(i);
                    if (row == null) continue;
                    long at = row.optLong("at", 0L);
                    String type = optCleanString(row, "type");
                    if (at <= 0 || type.isEmpty()) continue;
                    String fingerprint = optCleanString(row, "fingerprint");
                    String intent = optCleanString(row, "intent");
                    String key = type + "|"
                            + (fingerprint.isEmpty() ? intent : fingerprint)
                            + "|" + at;
                    if (!feedbackKeys.add(key)) continue;
                    feedback.put(row);
                }
            }
            merged.put("deliveries", lastRows(deliveries, 100));
            merged.put("feedback", lastRows(feedback, 100));
            merged.put("lastNotifyAt",
                    lastNotifyAt > 0 ? lastNotifyAt : JSONObject.NULL);
        } catch (JSONException ignored) {
            // Ledger parcial ainda e melhor que apagar o anterior.
        }
        return merged;
    }

    private static JSONArray lastRows(JSONArray rows, int max) {
        if (rows.length() <= max) return rows;
        JSONArray kept = new JSONArray();
        for (int i = rows.length() - max; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row != null) kept.put(row);
        }
        return kept;
    }

    /** Ledger atual: chave duravel + espelho do snapshot, em merge. */
    static JSONObject storedLedger(Context context) {
        return mergeLedgers(storedLedgerRaw(context),
                ledgerFromSnapshot(storedSnapshot(context)));
    }

    private static int ledgerDeliveredOn(JSONObject ledger, String day) {
        JSONArray deliveries = ledger == null
                ? null : ledger.optJSONArray("deliveries");
        if (deliveries == null) return 0;
        int count = 0;
        for (int i = 0; i < deliveries.length(); i++) {
            JSONObject row = deliveries.optJSONObject(i);
            if (row == null) continue;
            long at = row.optLong("at", 0L);
            if (at > 0 && day.equals(localDay(at))) count++;
        }
        return count;
    }

    /**
     * Escreve o ledger na chave duravel e espelha dentro do snapshot
     * (history/deliveredToday/deliveredDay/lastNotifyAt), para o JS ler
     * o mesmo registro de entregas (contagem informativa, nao portao).
     */
    private static void persistLedger(Context context, JSONObject ledger, long now) {
        persistLedger(context, ledger, now, -1);
    }

    private static void persistLedger(Context context, JSONObject ledger,
                                      long now, int deliveredTodayFloor) {
        SharedPreferences.Editor editor = prefs(context).edit();
        editor.putString(KEY_LEDGER, ledger.toString());
        JSONObject snapshot = storedSnapshot(context);
        if (snapshot != null) {
            try {
                snapshot.put("ledger", ledger);
                JSONArray history = new JSONArray();
                JSONArray deliveries = ledger.optJSONArray("deliveries");
                if (deliveries != null) {
                    for (int i = 0; i < deliveries.length(); i++) {
                        JSONObject row = deliveries.optJSONObject(i);
                        if (row == null) continue;
                        String fingerprint = optCleanString(row, "fingerprint");
                        if (fingerprint.isEmpty()) continue;
                        JSONObject mirror = new JSONObject();
                        mirror.put("fingerprint", fingerprint);
                        mirror.put("at", row.optLong("at", 0L));
                        history.put(mirror);
                    }
                }
                snapshot.put("history", lastRows(history, 50));
                String today = localDay(now);
                int delivered = Math.max(
                        deliveredTodayFloor,
                        Math.max(
                                today.equals(optCleanString(snapshot, "deliveredDay"))
                                        ? snapshot.optInt("deliveredToday", 0)
                                        : 0,
                                ledgerDeliveredOn(ledger, today)));
                snapshot.put("deliveredToday", delivered);
                snapshot.put("deliveredDay", today);
                long lastNotifyAt = ledger.optLong("lastNotifyAt", 0L);
                snapshot.put("lastNotifyAt",
                        lastNotifyAt > 0 ? lastNotifyAt : JSONObject.NULL);
                editor.putString(KEY_SNAPSHOT, snapshot.toString());
            } catch (JSONException ignored) {
                // Chave duravel ja gravada; espelho se repara no proximo merge.
            }
        }
        editor.apply();
    }

    /**
     * Snapshot completo gravado pelo JS a cada escrita relevante e a cada
     * abertura/retorno. A gravacao faz MERGE do ledger (chave duravel +
     * snapshot anterior + snapshot novo): entrega do worker sobrevive ao
     * abrir. Guardar tambem garante o alarme periodico
     * de decisao: e ele que acorda com o app fechado/morto (force-stop e
     * do sistema e continua respeitado).
     */
    static long storeSnapshot(Context context, JSONObject snapshot) {
        if (snapshot == null) return 0L;
        long now = System.currentTimeMillis();
        JSONObject previous = storedSnapshot(context);
        JSONObject ledger = mergeLedgers(
                mergeLedgers(storedLedgerRaw(context),
                        ledgerFromSnapshot(previous)),
                ledgerFromSnapshot(snapshot));
        try {
            // JS antigo (v1) nao manda estes campos: preserva os do anterior
            // em vez de voltar ao padrao sem o dono pedir.
            for (String key : new String[]{
                    "tone", "address", "weeklyPlan",
                    "studyWithoutNotification",
                    "diasParadoSubject"}) {
                if (!snapshot.has(key) && previous != null && previous.has(key)) {
                    snapshot.put(key, previous.get(key));
                }
            }
            // Controles por intent gravados no aparelho (acoes da
            // notificacao) sobrevivem ao snapshot novo do JS: por intent,
            // vence o updatedAt maior.
            JSONObject previousControls = previous == null ? null
                    : previous.optJSONObject("intentControls");
            if (previousControls != null) {
                JSONObject controls = snapshot.optJSONObject("intentControls");
                if (controls == null) controls = new JSONObject();
                java.util.Iterator<String> keys = previousControls.keys();
                while (keys.hasNext()) {
                    String intent = keys.next();
                    JSONObject previousControl =
                            previousControls.optJSONObject(intent);
                    JSONObject currentControl = controls.optJSONObject(intent);
                    if (previousControl != null
                            && (currentControl == null
                            || previousControl.optLong("updatedAt", 0L)
                            > currentControl.optLong("updatedAt", 0L))) {
                        controls.put(intent, previousControl);
                    }
                }
                snapshot.put("intentControls", controls);
            }
            snapshot.put("ledger", ledger);
            String today = localDay(now);
            int delivered = Math.max(
                    today.equals(optCleanString(snapshot, "deliveredDay"))
                            ? snapshot.optInt("deliveredToday", 0)
                            : 0,
                    Math.max(ledgerDeliveredOn(ledger, today),
                            previous != null
                                    && today.equals(optCleanString(previous, "deliveredDay"))
                                    ? previous.optInt("deliveredToday", 0)
                                    : 0));
            snapshot.put("deliveredToday", delivered);
            snapshot.put("deliveredDay", today);
            long lastNotifyAt = ledger.optLong("lastNotifyAt", 0L);
            snapshot.put("lastNotifyAt",
                    lastNotifyAt > 0 ? lastNotifyAt : JSONObject.NULL);
            JSONArray history = new JSONArray();
            JSONArray deliveries = ledger.optJSONArray("deliveries");
            if (deliveries != null) {
                for (int i = 0; i < deliveries.length(); i++) {
                    JSONObject row = deliveries.optJSONObject(i);
                    if (row == null) continue;
                    String fingerprint = optCleanString(row, "fingerprint");
                    if (fingerprint.isEmpty()) continue;
                    JSONObject mirror = new JSONObject();
                    mirror.put("fingerprint", fingerprint);
                    mirror.put("at", row.optLong("at", 0L));
                    history.put(mirror);
                }
            }
            snapshot.put("history", lastRows(history, 50));
        } catch (JSONException ignored) {
            // Snapshot como veio ainda e melhor que nenhum snapshot.
        }
        prefs(context).edit()
                .putString(KEY_SNAPSHOT, snapshot.toString())
                .putString(KEY_LEDGER, ledger.toString())
                .apply();
        return scheduleDecisionAlarm(context, now + MentorDecision.PERIOD_MS);
    }

    static JSONObject storedSnapshot(Context context) {
        String raw = prefs(context).getString(KEY_SNAPSHOT, null);
        if (raw == null) return null;
        try {
            return new JSONObject(raw);
        } catch (JSONException error) {
            return null;
        }
    }

    /** Log de decisoes: quando, sinal, fato, resultado e motivo. Teto 50. */
    static void recordDecision(Context context, JSONObject decision) {
        if (decision == null) return;
        JSONArray log = decisionLog(context);
        log.put(decision);
        JSONArray kept = new JSONArray();
        for (int i = Math.max(0, log.length() - 50); i < log.length(); i++) {
            JSONObject row = log.optJSONObject(i);
            if (row != null) kept.put(row);
        }
        prefs(context).edit().putString(KEY_DECISIONS, kept.toString()).apply();
    }

    static JSONArray decisionLog(Context context) {
        try {
            return new JSONArray(prefs(context).getString(KEY_DECISIONS, "[]"));
        } catch (JSONException error) {
            return new JSONArray();
        }
    }

    /**
     * Marca entrega nativa no ledger unico (+ feedback "delivered"), como
     * registro para o JS importar ao abrir. Nao e portao: sem cooldown,
     * teto ou gap, registrar nao cala o proximo recado. Com ledger em
     * chave duravel, snapshot novo do JS nao apaga a entrega.
     */
    static void markNativeDelivered(Context context, String fingerprint,
                                    String intent, String source, long now) {
        markNativeDelivered(context, fingerprint, intent, source, now,
                null, null, null);
    }

    /**
     * So quem notificou de fato chama isto: sem permissao nao registra
     * entregue.
     */
    static void markNativeDelivered(Context context, String fingerprint,
                                    String intent, String source, long now,
                                    String subject, String severityBand,
                                    Double value) {
        markNativeDelivered(context, fingerprint, intent, source, now,
                subject, severityBand, value, null, null, null, 0);
    }

    /**
     * Com texto: a entrega do worker/agendado vira mensagem no chat na
     * abertura (JS materializa do ledger, com dedupe). Sem texto gravado
     * a notificacao nunca existia na conversa.
     */
    static void markNativeDelivered(Context context, String fingerprint,
                                    String intent, String source, long now,
                                    String subject, String severityBand,
                                    Double value, String text, String route,
                                    String label, int notificationId) {
        try {
            JSONObject delivery = new JSONObject();
            delivery.put("fingerprint",
                    fingerprint == null || fingerprint.isEmpty()
                            ? JSONObject.NULL : fingerprint);
            delivery.put("intent",
                    intent == null || intent.isEmpty()
                            ? JSONObject.NULL : intent);
            delivery.put("at", now);
            delivery.put("source", source == null ? "worker" : source);
            delivery.put("subject",
                    subject == null || subject.isEmpty()
                            ? JSONObject.NULL : subject);
            delivery.put("severityBand",
                    severityBand == null || severityBand.isEmpty()
                            ? JSONObject.NULL : severityBand);
            delivery.put("value",
                    value == null ? JSONObject.NULL : value.doubleValue());
            delivery.put("text",
                    text == null || text.trim().isEmpty()
                            ? JSONObject.NULL : text);
            delivery.put("route",
                    route == null || route.isEmpty() ? JSONObject.NULL : route);
            delivery.put("label",
                    label == null || label.isEmpty() ? JSONObject.NULL : label);
            delivery.put("notificationId",
                    notificationId > 0 ? notificationId : JSONObject.NULL);
            JSONObject addition = emptyLedger();
            addition.put("deliveries", new JSONArray().put(delivery));
            addition.put("feedback", new JSONArray().put(
                    feedbackRow("delivered", intent, fingerprint, 0, now)));
            addition.put("lastNotifyAt", now);
            // Conta do dia sobe 1 pela entrega nova (JS ainda nao a viu),
            // sem passar do que o ledger ja prova; duplicata nao sobe.
            JSONObject before = storedLedger(context);
            boolean alreadyRecorded = false;
            JSONArray rows = before.optJSONArray("deliveries");
            if (rows != null && fingerprint != null) {
                for (int i = 0; i < rows.length(); i++) {
                    JSONObject row = rows.optJSONObject(i);
                    if (row != null
                            && fingerprint.equals(optCleanString(row, "fingerprint"))
                            && row.optLong("at", 0L) == now) {
                        alreadyRecorded = true;
                        break;
                    }
                }
            }
            JSONObject snapshot = storedSnapshot(context);
            int snapshotCount = snapshot != null
                    && localDay(now).equals(optCleanString(snapshot, "deliveredDay"))
                    ? snapshot.optInt("deliveredToday", 0)
                    : 0;
            int floor = alreadyRecorded ? snapshotCount : snapshotCount + 1;
            persistLedger(context, mergeLedgers(before, addition), now, floor);
        } catch (JSONException ignored) {
            // Ledger ilegivel nao pode quebrar a entrega ja decidida.
        }
    }

    static void markNativeDelivered(Context context, String fingerprint, long now) {
        markNativeDelivered(context, fingerprint, null, "worker", now);
    }

    private static JSONObject feedbackRow(String type, String intent,
                                          String fingerprint,
                                          int notificationId, long now)
            throws JSONException {
        JSONObject row = new JSONObject();
        row.put("type", type);
        row.put("intent", intent == null || intent.isEmpty()
                ? JSONObject.NULL : intent);
        row.put("fingerprint", fingerprint == null || fingerprint.isEmpty()
                ? JSONObject.NULL : fingerprint);
        row.put("at", now);
        Calendar calendar = Calendar.getInstance();
        calendar.setTimeInMillis(now);
        row.put("hour", calendar.get(Calendar.HOUR_OF_DAY));
        row.put("notificationId",
                notificationId > 0 ? notificationId : JSONObject.NULL);
        return row;
    }

    /**
     * Feedback do caminho nativo no ledger: "opened" no toque,
     * "dismissed" ao dispensar a notificacao. O JS importa ao abrir
     * (getLedger) para enxergar o que o worker fez. Feedback nao vira
     * cooldown nem cala intent: so pausa explicita cala.
     */
    static void recordFeedback(Context context, String type, String intent,
                               String fingerprint, int notificationId, long now) {
        if (type == null || type.isEmpty()) return;
        try {
            JSONObject addition = emptyLedger();
            addition.put("feedback", new JSONArray().put(
                    feedbackRow(type, intent, fingerprint, notificationId, now)));
            persistLedger(context,
                    mergeLedgers(storedLedger(context), addition), now);
        } catch (JSONException ignored) {
            // Feedback perdido nao pode quebrar toque/dispensa.
        }
    }

    private static PendingIntent decisionPendingIntent(Context context) {
        Intent intent = new Intent(context, MentorDecisionReceiver.class);
        intent.setData(Uri.parse("soe://mentor/decision"));
        intent.setAction("com.soe.estudos.MENTOR_DECISION");
        return PendingIntent.getBroadcast(
                context,
                DECISION_REQUEST_CODE,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    /** Alarme periodico auto-reagendado (30 min, tolerante ao Doze). */
    static long scheduleDecisionAlarm(Context context, long at) {
        PendingIntent pending = decisionPendingIntent(context);
        if (pending == null) return 0L;
        setAlarm(context, at, pending);
        return at;
    }

    static void cancelDecisionAlarm(Context context) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        PendingIntent pending = decisionPendingIntent(context);
        if (am != null && pending != null) am.cancel(pending);
        if (pending != null) pending.cancel();
    }

    /**
     * Guarda a fila proativa semanal e (re)agenda as entradas no futuro.
     * Nao toca na fila de follow-ups.
     * Item: { id (notificationId), messageId, at (epoch ms), title, body,
     * kind, route (acao do recado), validUntil (epoch ms), intent }.
     */
    static int schedule(Context context, JSONArray items) {
        return scheduleInto(context, KEY_ITEMS, items);
    }

    /**
     * Guarda a fila de follow-ups pedidos no chat e (re)agenda o futuro.
     * Nao toca na fila proativa semanal. E assim que cancelar no chat remove
     * o alarme: o JS reenvia a fila sem o item cancelado.
     */
    static int scheduleFollowUps(Context context, JSONArray items) {
        return scheduleInto(context, KEY_FOLLOWUP_ITEMS, items);
    }

    private static int scheduleInto(Context context, String key, JSONArray items) {
        ensureChannel(context);
        ensureFollowUpChannel(context);
        // Alarme fantasma: cada reescrita cancela TODOS os alarmes anteriores
        // DAQUELA fila antes de marcar os novos, senao um item apagado
        // continua disparando na hora antiga. A outra fila fica intacta.
        cancelStored(context, key);
        JSONArray future = new JSONArray();
        int count = 0;
        long now = System.currentTimeMillis();

        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            int id = item.optInt("id", 0);
            long messageId = item.optLong("messageId", 0L);
            long at = item.optLong("at", 0L);
            String title = item.optString("title", "Mentor SOE");
            String body = item.optString("body", "");
            String kind = item.optString("kind", "");
            if (KEY_FOLLOWUP_ITEMS.equals(key)) kind = KIND_FOLLOWUP;
            if (id == 0 || at <= 0 || body.isEmpty()) continue;
            if (at <= now) continue;

            // Recado carrega rota da acao + validade + intencao ate o
            // disparo; follow-up explicito abre /mentor e nunca vence.
            boolean followUp = KIND_FOLLOWUP.equals(kind);
            String rawRoute = optCleanString(item, "route");
            String route = followUp || rawRoute.isEmpty()
                    ? null
                    : validateRoute(rawRoute, messageId);
            long validUntil = followUp ? 0L : parseValidUntil(item);
            String intent = followUp ? "" : optCleanString(item, "intent");
            String fingerprint = followUp
                    ? "" : optCleanString(item, "fingerprint");

            try {
                item.put("kind", kind);
                if (route == null) item.remove("route");
                else item.put("route", route);
                if (validUntil > 0) item.put("validUntil", validUntil);
                else item.remove("validUntil");
                if (intent.isEmpty()) item.remove("intent");
                else item.put("intent", intent);
                if (fingerprint.isEmpty()) item.remove("fingerprint");
                else item.put("fingerprint", fingerprint);
            } catch (JSONException ignored) {
                // Extras do alarme carregam os mesmos campos; nao bloqueia.
            }
            setAlarm(context, at, alarmIntent(
                    context, id, messageId, title, body, kind,
                    route, validUntil, intent, fingerprint));
            future.put(item);
            count++;
        }

        prefs(context).edit().putString(key, future.toString()).apply();
        return count;
    }

    /** Remove um follow-up da fila nativa (cancelamento pontual no chat). */
    static boolean cancelFollowUp(Context context, int notificationId) {
        if (notificationId == 0) return false;
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        PendingIntent pi = alarmIntent(
                context, notificationId, 0L, "", "", KIND_FOLLOWUP, null, 0L, "", "");
        if (am != null && pi != null) am.cancel(pi);
        if (pi != null) pi.cancel();
        removeStoredFrom(context, KEY_FOLLOWUP_ITEMS, notificationId);
        return true;
    }

    private static void cancelStored(Context context, String key) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        JSONArray items = storedItems(context, key);
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            int id = item.optInt("id", 0);
            long messageId = item.optLong("messageId", 0L);
            if (id == 0) continue;
            PendingIntent pi = alarmIntent(
                    context, id, messageId, "", "", item.optString("kind", ""),
                    null, 0L, "", "");
            if (am != null && pi != null) am.cancel(pi);
            if (pi != null) pi.cancel();
        }
        prefs(context).edit().remove(key).apply();
    }

    /** Cancela so a fila proativa semanal. */
    static void cancelAll(Context context) {
        cancelStored(context, KEY_ITEMS);
    }

    /** Cancela so a fila de follow-ups. */
    static void cancelFollowUps(Context context) {
        cancelStored(context, KEY_FOLLOWUP_ITEMS);
    }

    /** Cancela a notificacao ja entregue (o JS chama quando o aluno abre o recado). */
    static void cancelNotification(Context context, int notificationId) {
        if (notificationId == 0) return;
        try {
            NotificationManagerCompat.from(context).cancel(notificationId);
        } catch (SecurityException ignored) {
            // Sem permissao de notificacao nao ha o que cancelar.
        }
    }

    /**
     * Reagenda o que sobrou depois de reboot/package-replaced (alarmes nao
     * sobrevivem). As tres filas voltam: proativa, follow-ups e testes.
     */
    static int rescheduleStored(Context context) {
        int count = schedule(context, storedItems(context));
        count += scheduleFollowUps(context, storedFollowUpItems(context));
        JSONArray tests = storedTestItems(context);
        JSONArray futureTests = new JSONArray();
        long now = System.currentTimeMillis();
        for (int i = 0; i < tests.length(); i++) {
            JSONObject item = tests.optJSONObject(i);
            if (item == null) continue;
            long at = item.optLong("at", 0L);
            if (at <= now) continue;
            setAlarm(context, at, alarmIntent(
                    context,
                    item.optInt("id", 0),
                    item.optLong("messageId", 0L),
                    item.optString("title", "Mentor SOE"),
                    item.optString("body", ""),
                    KIND_TEST,
                    null,
                    0L,
                    "",
                    ""
            ));
            futureTests.put(item);
        }
        prefs(context).edit().putString(KEY_TEST_ITEMS, futureTests.toString()).apply();
        if (storedSnapshot(context) != null) {
            scheduleDecisionAlarm(context, now + MentorDecision.PERIOD_MS);
        }
        return count;
    }

    static JSONArray storedTestItems(Context context) {
        try {
            return new JSONArray(prefs(context).getString(KEY_TEST_ITEMS, "[]"));
        } catch (JSONException error) {
            return new JSONArray();
        }
    }

    static long nextAt(JSONArray items) {
        long now = System.currentTimeMillis();
        long next = 0L;
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            long at = item.optLong("at", 0L);
            if (at > now && (next == 0L || at < next)) next = at;
        }
        return next;
    }

    static int futureCount(JSONArray items) {
        long now = System.currentTimeMillis();
        int count = 0;
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null && item.optLong("at", 0L) > now) count++;
        }
        return count;
    }

    /**
     * Teste diagnosticavel sem substituir a fila real do Mentor.
     * delayMs <= 0 posta agora; > 0 agenda um alarme de teste separado.
     */
    static JSONObject scheduleTest(Context context, long delayMs) throws JSONException {
        ensureChannel(context);
        long at = System.currentTimeMillis() + Math.max(0L, delayMs);
        int id = 1000000000 + (int) (System.currentTimeMillis() % 900000000L);
        String title = "Mentor SOE";
        String body = "Teste do Mentor SOE: notificacoes funcionando.";
        boolean postedNow = false;
        if (delayMs <= 0) {
            postedNow = notifyNow(
                    context, id, 0L, title, body, KIND_TEST, null, 0L, "");
        } else {
            JSONObject item = new JSONObject();
            item.put("id", id);
            item.put("messageId", 0L);
            item.put("at", at);
            item.put("title", title);
            item.put("body", body);
            JSONArray tests = storedTestItems(context);
            tests.put(item);
            prefs(context).edit().putString(KEY_TEST_ITEMS, tests.toString()).apply();
            setAlarm(context, at, alarmIntent(
                    context, id, 0L, title, body, KIND_TEST, null, 0L, "", ""));
        }
        JSONObject result = new JSONObject();
        result.put("scheduled", delayMs <= 0 ? postedNow : canNotify(context));
        result.put("canNotify", canNotify(context));
        result.put("canScheduleExact", canScheduleExact(context));
        result.put("at", at);
        result.put("notificationId", id);
        return result;
    }

    static void cancelTests(Context context) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        JSONArray items = storedTestItems(context);
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            int id = item.optInt("id", 0);
            if (id == 0) continue;
            PendingIntent pi = alarmIntent(
                    context, id, 0L, "", "", "", null, 0L, "", "");
            if (am != null && pi != null) am.cancel(pi);
            if (pi != null) pi.cancel();
        }
        prefs(context).edit().remove(KEY_TEST_ITEMS).apply();
    }

    static void cancelEverything(Context context) {
        cancelAll(context);
        cancelFollowUps(context);
        cancelTests(context);
        cancelDecisionAlarm(context);
    }

    static long storedAt(Context context, int notificationId) {
        JSONArray items = storedItems(context);
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null && item.optInt("id", 0) == notificationId) {
                return item.optLong("at", 0L);
            }
        }
        return 0L;
    }

    static void applyIntentControl(Context context, String intent,
                                   String mode, long now) {
        if (intent == null || intent.isEmpty()) return;
        try {
            JSONObject snapshot = storedSnapshot(context);
            if (snapshot == null) snapshot = new JSONObject();
            JSONObject controls = snapshot.optJSONObject("intentControls");
            if (controls == null) controls = new JSONObject();
            JSONObject control = new JSONObject();
            control.put("mode", mode);
            control.put("updatedAt", now);
            controls.put(intent, control);
            snapshot.put("intentControls", controls);
            prefs(context).edit()
                    .putString(KEY_SNAPSHOT, snapshot.toString()).apply();
        } catch (JSONException ignored) {
        }
    }

    /** Fingerprint do recado guardado, para registrar a entrega no disparo. */
    static String storedFingerprint(Context context, int notificationId) {
        JSONArray items = storedItems(context);
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null && item.optInt("id", 0) == notificationId) {
                String fingerprint = optCleanString(item, "fingerprint");
                return fingerprint.isEmpty() ? null : fingerprint;
            }
        }
        return null;
    }

    /** Remove o item que acabou de disparar para o pending nao mentir. */
    static void removeStored(Context context, int notificationId) {
        removeStoredFrom(context, KEY_ITEMS, notificationId);
        removeStoredFrom(context, KEY_FOLLOWUP_ITEMS, notificationId);
        removeStoredFrom(context, KEY_TEST_ITEMS, notificationId);
    }

    private static void removeStoredFrom(Context context, String key, int notificationId) {
        JSONArray items;
        try {
            items = new JSONArray(prefs(context).getString(key, "[]"));
        } catch (JSONException error) {
            return;
        }
        JSONArray kept = new JSONArray();
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            if (item.optInt("id", 0) != notificationId) kept.put(item);
        }
        prefs(context).edit().putString(key, kept.toString()).apply();
    }

    static JSONArray storedItems(Context context) {
        return storedItems(context, KEY_ITEMS);
    }

    static JSONArray storedFollowUpItems(Context context) {
        return storedItems(context, KEY_FOLLOWUP_ITEMS);
    }

    private static JSONArray storedItems(Context context, String key) {
        try {
            return new JSONArray(prefs(context).getString(key, "[]"));
        } catch (JSONException error) {
            return new JSONArray();
        }
    }

    /**
     * Canal silencioso: sem som, sem vibracao, importancia baixa. Barulho e
     * decisao do sistema (Nao Perturbe), nao do app.
     */
    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager =
                (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;

        NotificationChannel existing = manager.getNotificationChannel(CHANNEL_ID);
        if (existing != null) {
            // Canal ja criado por versao anterior: corrige sem perder o historico.
            existing.setImportance(NotificationManager.IMPORTANCE_LOW);
            existing.setSound(null, null);
            existing.enableVibration(false);
            existing.setShowBadge(false);
            existing.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
            manager.createNotificationChannel(existing);
            return;
        }

        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Mentor SOE",
                NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription("Recados do seu mentor de estudos. Canal silencioso.");
        channel.setSound(null, null);
        channel.enableVibration(false);
        channel.setShowBadge(false);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        manager.createNotificationChannel(channel);
    }

    /**
     * Canal do follow-up pedido explicitamente no chat: importancia alta,
     * som padrao, vibracao e heads-up. Diferente do recado proativo
     * silencioso porque foi o aluno quem pediu para ser chamado.
     */
    static void ensureFollowUpChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager =
                (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        if (manager.getNotificationChannel(CHANNEL_FOLLOWUP_ID) != null) return;

        NotificationChannel channel = new NotificationChannel(
                CHANNEL_FOLLOWUP_ID,
                "Lembretes do Mentor SOE",
                NotificationManager.IMPORTANCE_HIGH
        );
        channel.setDescription("Lembretes que voce pediu no chat do Mentor.");
        channel.enableVibration(true);
        channel.setShowBadge(true);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        manager.createNotificationChannel(channel);
    }

    static boolean notifyNow(
            Context context,
            int notificationId,
            long messageId,
            String title,
            String body
    ) {
        return notifyNow(context, notificationId, messageId, title, body, "");
    }

    static boolean notifyNow(
            Context context,
            int notificationId,
            long messageId,
            String title,
            String body,
            String kind
    ) {
        return notifyNow(context, notificationId, messageId, title, body, kind,
                null, 0L, "");
    }

    static boolean notifyNow(
            Context context,
            int notificationId,
            long messageId,
            String title,
            String body,
            String kind,
            String route,
            long validUntil,
            String intent
    ) {
        return notifyNow(context, notificationId, messageId, title, body, kind,
                route, validUntil, intent, null);
    }

    static boolean notifyNow(
            Context context,
            int notificationId,
            long messageId,
            String title,
            String body,
            String kind,
            String route,
            long validUntil,
            String intent,
            String fingerprint
    ) {
        boolean followUp = KIND_FOLLOWUP.equals(kind);
        // Recado vencido (aparelho desligado alem da validade) nao notifica:
        // aviso velho como se fosse de agora seria mentira. Quem chamou ja
        // tirou o item da fila guardada.
        if (recadoExpired(kind, validUntil, System.currentTimeMillis())) {
            return false;
        }
        if (!canNotify(context)) return false;
        ensureChannel(context);
        ensureFollowUpChannel(context);

        Intent open = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        PendingIntent tap = null;
        if (open != null) {
            open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                    | Intent.FLAG_ACTIVITY_CLEAR_TOP
                    | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            // Data unica por recado: alguns fabricantes deduplicam intents iguais.
            open.setData(Uri.parse("soe://mentor/" + notificationId));
            open.putExtra(EXTRA_ID, notificationId);
            open.putExtra(EXTRA_MESSAGE_ID, messageId);
            open.putExtra(EXTRA_TITLE, title);
            open.putExtra(EXTRA_BODY, body);
            // Toque abre a rota da acao do recado (validada); follow-up e
            // recado sem rota valida abrem a conversa (/mentor?m=<id>).
            open.putExtra(EXTRA_ROUTE, followUp
                    ? "/mentor"
                    : validateRoute(route, messageId));
            open.putExtra(EXTRA_KIND, kind == null ? "" : kind);
            open.putExtra(EXTRA_INTENT, intent == null ? "" : intent);
            tap = PendingIntent.getActivity(
                    context,
                    notificationId,
                    open,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
        }

        int icon = context.getResources()
                .getIdentifier("ic_stat_icon", "drawable", context.getPackageName());
        if (icon == 0) icon = android.R.drawable.ic_dialog_info;

        NotificationCompat.Builder builder = new NotificationCompat.Builder(
                context, followUp ? CHANNEL_FOLLOWUP_ID : CHANNEL_ID)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setSmallIcon(icon)
                .setAutoCancel(true)
                .setSilent(!followUp)
                .setPriority(followUp
                        ? NotificationCompat.PRIORITY_HIGH
                        : NotificationCompat.PRIORITY_LOW)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setCategory(NotificationCompat.CATEGORY_REMINDER);
        if (followUp) {
            // Pre-Oreo nao tem canal: som/vibracao vem dos defaults.
            builder.setDefaults(NotificationCompat.DEFAULT_ALL);
        }

        if (tap != null) builder.setContentIntent(tap);

        // Dispensar recado proativo e feedback: deleteIntent registra
        // "dismissed" no ledger (MentorDecisionReceiver). Follow-up e
        // teste nao geram feedback de recado.
        if (!followUp && !KIND_TEST.equals(kind)
                && intent != null && !intent.isEmpty()) {
            Intent dismissed = new Intent(context, MentorDecisionReceiver.class);
            dismissed.setAction(ACTION_DISMISSED);
            dismissed.setData(Uri.parse("soe://mentor/dismissed/" + notificationId));
            dismissed.putExtra(EXTRA_ID, notificationId);
            dismissed.putExtra(EXTRA_INTENT, intent);
            dismissed.putExtra(EXTRA_FINGERPRINT,
                    fingerprint == null ? "" : fingerprint);
            PendingIntent delete = PendingIntent.getBroadcast(
                    context,
                    notificationId,
                    dismissed,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
            if (delete != null) builder.setDeleteIntent(delete);
        }

        if (!followUp && !KIND_TEST.equals(kind)
                && intent != null && !intent.isEmpty()) {
            String[][] actions = {
                    {ACTION_SNOOZE, "Adiar"},
                    {ACTION_PAUSE_INTENT, "Pausar intenção"},
            };
            for (int i = 0; i < actions.length; i++) {
                Intent actionIntent = new Intent(context,
                        MentorDecisionReceiver.class);
                actionIntent.setAction(actions[i][0]);
                actionIntent.setData(Uri.parse(
                        "soe://mentor/action/" + notificationId + "/" + i));
                actionIntent.putExtra(EXTRA_ID, notificationId);
                actionIntent.putExtra(EXTRA_INTENT, intent);
                actionIntent.putExtra(EXTRA_FINGERPRINT,
                        fingerprint == null ? "" : fingerprint);
                PendingIntent pending = PendingIntent.getBroadcast(
                        context,
                        notificationId * 10 + i + 1,
                        actionIntent,
                        PendingIntent.FLAG_UPDATE_CURRENT
                                | PendingIntent.FLAG_IMMUTABLE);
                if (pending != null) {
                    builder.addAction(0, actions[i][1], pending);
                }
            }
        }

        try {
            NotificationManagerCompat.from(context).notify(notificationId, builder.build());
            if (!KIND_TEST.equals(kind)) {
                NotificationInbox.record(context, notificationId, messageId, title, body);
            }
            return true;
        } catch (SecurityException ignored) {
            // POST_NOTIFICATIONS negado: nao entregou, nao registra.
            return false;
        }
    }

    static boolean canNotify(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
                    == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    static boolean canScheduleExact(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true;
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        return am != null && am.canScheduleExactAlarms();
    }

    private static PendingIntent alarmIntent(
            Context context,
            int notificationId,
            long messageId,
            String title,
            String body,
            String kind,
            String route,
            long validUntil,
            String mentorIntent,
            String fingerprint
    ) {
        Intent intent = new Intent(context, MentorAlarmReceiver.class);
        // data + action definem a identidade do PendingIntent (extras nao contam),
        // entao o cancelamento funciona com o mesmo id.
        intent.setData(Uri.parse("soe://mentor/" + notificationId));
        intent.setAction("com.soe.estudos.MENTOR_BEAT");
        intent.putExtra(EXTRA_ID, notificationId);
        intent.putExtra(EXTRA_MESSAGE_ID, messageId);
        intent.putExtra(EXTRA_TITLE, title);
        intent.putExtra(EXTRA_BODY, body);
        intent.putExtra(EXTRA_KIND, kind == null ? "" : kind);
        intent.putExtra(EXTRA_ROUTE, route == null ? "" : route);
        intent.putExtra(EXTRA_VALID_UNTIL, validUntil);
        intent.putExtra(EXTRA_INTENT, mentorIntent == null ? "" : mentorIntent);
        intent.putExtra(EXTRA_FINGERPRINT,
                fingerprint == null ? "" : fingerprint);
        return PendingIntent.getBroadcast(
                context,
                notificationId,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    private static void setAlarm(Context context, long at, PendingIntent pending) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null || pending == null) return;

        boolean exactAllowed = canScheduleExact(context);
        try {
            if (exactAllowed && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                // Sem permissao de alarme exato: janela tolerante, ainda acorda do Doze.
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending);
            } else {
                am.set(AlarmManager.RTC_WAKEUP, at, pending);
            }
        } catch (SecurityException error) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending);
        }
    }
}
