package com.soe.estudos;

import android.app.AlarmManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginHandle;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Ponte JS <-> camada nativa dos recados do Mentor.
 *
 * O JS continua sendo o unico que pensa: chama a IA, decide o texto, grava a
 * mensagem na thread e so entao manda a fila pronta para o Android avisar.
 */
@CapacitorPlugin(name = "MentorBeat")
public class MentorBeatPlugin extends Plugin {

    /**
     * items: [{ id (notificationId), messageId, at (epochMillis), title, body,
     * kind, route (acao do recado), validUntil (epochMillis), intent }]
     * Substitui so a fila proativa semanal; follow-ups ficam.
     */
    @PluginMethod
    public void schedule(PluginCall call) {
        scheduleQueue(call, false);
    }

    /** Substitui so a fila de follow-ups do chat; a semana proativa fica. */
    @PluginMethod
    public void scheduleFollowUps(PluginCall call) {
        scheduleQueue(call, true);
    }

    private void scheduleQueue(PluginCall call, boolean followUps) {
        try {
            JSONArray raw = call.getArray("items");
            JSONArray items = new JSONArray();
            if (raw != null) {
                for (int i = 0; i < raw.length(); i++) {
                    JSONObject item = raw.optJSONObject(i);
                    if (item == null) continue;
                    items.put(item);
                }
            }

            int scheduled = followUps
                    ? MentorScheduler.scheduleFollowUps(getContext(), items)
                    : MentorScheduler.schedule(getContext(), items);

            JSObject result = new JSObject();
            result.put("scheduled", scheduled);
            result.put("canNotify", MentorScheduler.canNotify(getContext()));
            result.put("canScheduleExact", MentorScheduler.canScheduleExact(getContext()));
            JSONArray stored = followUps
                    ? MentorScheduler.storedFollowUpItems(getContext())
                    : MentorScheduler.storedItems(getContext());
            long nextAt = MentorScheduler.nextAt(stored);
            if (nextAt > 0) result.put("nextAt", nextAt);
            else result.put("nextAt", JSONObject.NULL);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Falha ao agendar recados do mentor: " + error.getMessage(), error);
        }
    }

    /**
     * Retrato fresco para revalidar o motivo no disparo com o app fechado.
     * O JS grava a cada beatPlan; o nativo so cala recado com motivo morto.
     */
    @PluginMethod
    public void setGuard(PluginCall call) {
        try {
            JSObject guard = call.getObject("guard");
            if (guard != null) {
                MentorScheduler.storeGuard(getContext(), guard);
            }
            JSObject result = new JSObject();
            result.put("stored", guard != null);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Falha ao guardar retrato do mentor: " + error.getMessage(), error);
        }
    }

    /**
     * Snapshot completo de sinais/fatos: o worker nativo decide com ele de
     * 30 em 30 min, com o app fechado/morto. Gravar garante o alarme e faz
     * merge do ledger unico (entrega do worker nao se perde). O retorno
     * traz o ledger ja fundido e o deliveredToday compartilhado para o JS
     * importar entregas/feedback do worker ao abrir.
     */
    @PluginMethod
    public void setSnapshot(PluginCall call) {
        try {
            JSObject snapshot = call.getObject("snapshot");
            long nextDecisionAt = snapshot == null
                    ? 0L
                    : MentorScheduler.storeSnapshot(getContext(), snapshot);
            JSObject result = new JSObject();
            result.put("stored", snapshot != null);
            if (nextDecisionAt > 0) result.put("nextDecisionAt", nextDecisionAt);
            else result.put("nextDecisionAt", JSONObject.NULL);
            result.put("ledger", MentorScheduler.storedLedger(getContext()));
            JSONObject stored = MentorScheduler.storedSnapshot(getContext());
            result.put("deliveredToday",
                    stored == null ? 0 : stored.optInt("deliveredToday", 0));
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Falha ao guardar snapshot do mentor: " + error.getMessage(), error);
        }
    }

    /**
     * Ledger unico de entregas/feedback (worker + agendado + JS), para o
     * JS importar ao abrir e enxergar o que o worker fez com o app
     * fechado. Registro apenas: nao e teto, gap nem cooldown.
     */
    @PluginMethod
    public void getLedger(PluginCall call) {
        JSObject result = new JSObject();
        result.put("ledger", MentorScheduler.storedLedger(getContext()));
        JSONObject stored = MentorScheduler.storedSnapshot(getContext());
        result.put("deliveredToday",
                stored == null ? 0 : stored.optInt("deliveredToday", 0));
        result.put("deliveredDay",
                stored == null ? JSONObject.NULL
                        : stored.optString("deliveredDay", ""));
        call.resolve(result);
    }

    @PluginMethod
    public void getNotificationInbox(PluginCall call) {
        JSObject result = new JSObject();
        result.put("notices", NotificationInbox.read(getContext()));
        call.resolve(result);
    }

    /** Ultimas decisoes do background, para o status ao abrir o app. */
    @PluginMethod
    public void getDecisionLog(PluginCall call) {
        JSObject result = new JSObject();
        result.put("decisions", MentorScheduler.decisionLog(getContext()));
        call.resolve(result);
    }

    /** Remove um follow-up da fila nativa (cancelamento no chat). */
    @PluginMethod
    public void cancelFollowUp(PluginCall call) {
        Integer notificationId = call.getInt("notificationId", 0);
        boolean cancelled = MentorScheduler.cancelFollowUp(
                getContext(),
                notificationId == null ? 0 : notificationId
        );
        JSObject result = new JSObject();
        result.put("cancelled", cancelled);
        call.resolve(result);
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        try {
            MentorScheduler.cancelEverything(getContext());
            JSObject result = new JSObject();
            result.put("cancelled", true);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Falha ao cancelar recados do mentor: " + error.getMessage(), error);
        }
    }

    @PluginMethod
    public void pending(PluginCall call) {
        JSObject result = new JSObject();
        JSONArray items = MentorScheduler.storedItems(getContext());
        result.put("count", MentorScheduler.futureCount(items));
        result.put("canNotify", MentorScheduler.canNotify(getContext()));
        result.put("canScheduleExact", MentorScheduler.canScheduleExact(getContext()));
        long nextAt = MentorScheduler.nextAt(items);
        if (nextAt > 0) result.put("nextAt", nextAt);
        else result.put("nextAt", JSONObject.NULL);
        JSONArray followUps = MentorScheduler.storedFollowUpItems(getContext());
        result.put("followUpCount", MentorScheduler.futureCount(followUps));
        long followUpNextAt = MentorScheduler.nextAt(followUps);
        if (followUpNextAt > 0) result.put("followUpNextAt", followUpNextAt);
        else result.put("followUpNextAt", JSONObject.NULL);
        long testNextAt = MentorScheduler.nextAt(MentorScheduler.storedTestItems(getContext()));
        if (testNextAt > 0) result.put("testNextAt", testNextAt);
        else result.put("testNextAt", JSONObject.NULL);
        call.resolve(result);
    }

    /** Teste agora ou em 1 minuto, sem apagar a fila real. */
    @PluginMethod
    public void scheduleTest(PluginCall call) {
        try {
            Long delayMs = call.getLong("delayMs", 0L);
            JSONObject scheduled = MentorScheduler.scheduleTest(
                    getContext(),
                    delayMs == null ? 0L : delayMs
            );
            call.resolve(new JSObject(scheduled.toString()));
        } catch (Exception error) {
            call.reject("Falha no teste do mentor: " + error.getMessage(), error);
        }
    }

    /** O JS chama quando o aluno abre o recado: tira a notificacao da gaveta. */
    @PluginMethod
    public void cancelNotification(PluginCall call) {
        Integer notificationId = call.getInt("notificationId", 0);
        MentorScheduler.cancelNotification(
                getContext(),
                notificationId == null ? 0 : notificationId
        );
        JSObject result = new JSObject();
        result.put("cancelled", true);
        call.resolve(result);
    }

    /**
     * Android 12+ exige permissao propria para alarme exato. O app pede com a
     * tela do sistema; se o aluno negar, o recado ainda chega (janela
     * tolerante), so nao necessariamente no minuto marcado.
     */
    @PluginMethod
    public void requestExactAlarmPermission(PluginCall call) {
        Context context = getContext();
        JSObject result = new JSObject();
        result.put("canScheduleExact", MentorScheduler.canScheduleExact(context));

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                && !MentorScheduler.canScheduleExact(context)) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM);
                intent.setData(Uri.parse("package:" + context.getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(intent);
                result.put("opened", true);
            } catch (Exception error) {
                result.put("opened", false);
            }
        } else {
            result.put("opened", false);
        }
        call.resolve(result);
    }

    /**
     * O JS chama ao abrir/retomar o app: devolve o recado que o aluno tocou na
     * notificacao (uma unica vez) e limpa a marca.
     */
    @PluginMethod
    public void consumePending(PluginCall call) {
        Context context = getContext();
        String raw = MentorScheduler.prefs(context).getString(MentorScheduler.KEY_PENDING, null);
        MentorScheduler.prefs(context).edit().remove(MentorScheduler.KEY_PENDING).apply();

        JSObject result = new JSObject();
        if (raw == null) {
            result.put("found", false);
            call.resolve(result);
            return;
        }
        try {
            result.put("found", true);
            result.put("recado", new JSObject(raw));
        } catch (JSONException error) {
            result.put("found", false);
        }
        call.resolve(result);
    }

    /**
     * Guarda o recado tocado. `live` = app ja estava aberto (onNewIntent),
     * entao alem de gravar avisamos a tela na hora.
     */
    static void captureTapIntent(Bridge bridge, Intent intent, boolean live) {
        if (intent == null) return;
        int notificationId = intent.getIntExtra(MentorScheduler.EXTRA_ID, 0);
        String body = intent.getStringExtra(MentorScheduler.EXTRA_BODY);
        if (notificationId == 0 && body == null) return;

        long messageId = intent.getLongExtra(MentorScheduler.EXTRA_MESSAGE_ID, 0L);
        String title = intent.getStringExtra(MentorScheduler.EXTRA_TITLE);
        String route = intent.getStringExtra(MentorScheduler.EXTRA_ROUTE);
        String kind = intent.getStringExtra(MentorScheduler.EXTRA_KIND);
        String mentorIntent = intent.getStringExtra(MentorScheduler.EXTRA_INTENT);
        intent.removeExtra(MentorScheduler.EXTRA_ID);
        intent.removeExtra(MentorScheduler.EXTRA_MESSAGE_ID);
        intent.removeExtra(MentorScheduler.EXTRA_TITLE);
        intent.removeExtra(MentorScheduler.EXTRA_BODY);
        intent.removeExtra(MentorScheduler.EXTRA_ROUTE);
        intent.removeExtra(MentorScheduler.EXTRA_KIND);
        intent.removeExtra(MentorScheduler.EXTRA_INTENT);
        if (bridge == null) return;

        JSONObject payload = new JSONObject();
        try {
            payload.put("notificationId", notificationId);
            payload.put("messageId", messageId > 0 ? messageId : notificationId);
            payload.put("recadoId", notificationId);
            payload.put("title", title == null ? "Mentor SOE" : title);
            payload.put("body", body == null ? "" : body);
            // Rota da acao ja validada na notificacao; o JS revalida e cai
            // em /mentor?m=<id> se algo nao casar a allowlist dele.
            payload.put("route", route == null || route.isEmpty()
                    ? "/mentor"
                    : route);
            payload.put("kind", kind == null ? "" : kind);
            if (mentorIntent != null && !mentorIntent.isEmpty()) {
                payload.put("intent", mentorIntent);
            }
            payload.put("at", System.currentTimeMillis());
        } catch (JSONException error) {
            return;
        }

        MentorScheduler.prefs(bridge.getContext())
                .edit()
                .putString(MentorScheduler.KEY_PENDING, payload.toString())
                .apply();

        // Abertura de recado proativo e feedback no ledger unico (o JS
        // importa via getLedger).
        if (mentorIntent != null && !mentorIntent.isEmpty()
                && !MentorScheduler.KIND_FOLLOWUP.equals(kind)
                && !MentorScheduler.KIND_TEST.equals(kind)) {
            MentorScheduler.recordFeedback(
                    bridge.getContext(),
                    "opened",
                    mentorIntent,
                    null,
                    notificationId,
                    System.currentTimeMillis()
            );
        }

        if (!live) return;
        PluginHandle handle = bridge.getPlugin("MentorBeat");
        if (handle != null && handle.getInstance() instanceof MentorBeatPlugin) {
            ((MentorBeatPlugin) handle.getInstance()).emitTap(payload);
            // Entregue na hora: não deixa sobra para reabrir a aba no próximo boot.
            MentorScheduler.prefs(bridge.getContext())
                    .edit()
                    .remove(MentorScheduler.KEY_PENDING)
                    .apply();
        }
    }

    private void emitTap(JSONObject payload) {
        try {
            notifyListeners("recadoTapped", new JSObject(payload.toString()));
        } catch (JSONException ignored) {
            // payload invalido: o JS ainda pega pelo consumePending no proximo boot
        }
    }
}
