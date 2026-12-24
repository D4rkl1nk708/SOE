package com.soe.estudos;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import org.json.JSONObject;

/**
 * Worker de decisao fresca: acorda de 30 em 30 min com o app fechado/morto
 * (force-stop continua sendo do sistema), le o snapshot persistido que o JS
 * atualiza a cada escrita relevante e abertura/retorno, decide na hora com
 * as regras de MentorDecision e so entao notifica ou cala. Toda decisao vai
 * para o log persistido, visivel no status ao abrir o app.
 *
 * Sem silencio noturno, cooldown, teto ou gap: o worker notifica a
 * qualquer hora, inclusive de madrugada. Entrega do worker so entra no
 * ledger unico (registro/feedback) se a notificacao foi postada de
 * fato: sem permissao nao registra entregue, e o log diz isso.
 *
 * Tambem recebe o deleteIntent da notificacao proativa: dispensar e
 * feedback "dismissed" no ledger, sem reagendar o worker.
 *
 * Sem servidor novo e sem IA: o texto e o fato deterministico do snapshot.
 * Estudo em outro aparelho sem sincronizar nao e visto.
 */
public class MentorDecisionReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        long now = System.currentTimeMillis();
        if (intent != null
                && (MentorScheduler.ACTION_SNOOZE.equals(intent.getAction())
                || MentorScheduler.ACTION_PAUSE_INTENT.equals(intent.getAction()))) {
            String mentorIntent = intent.getStringExtra(
                    MentorScheduler.EXTRA_INTENT);
            boolean snooze = MentorScheduler.ACTION_SNOOZE.equals(
                    intent.getAction());
            MentorScheduler.recordFeedback(
                    context,
                    snooze ? "snoozed" : "dismissed",
                    mentorIntent,
                    intent.getStringExtra(MentorScheduler.EXTRA_FINGERPRINT),
                    intent.getIntExtra(MentorScheduler.EXTRA_ID, 0),
                    now
            );
            if (MentorScheduler.ACTION_PAUSE_INTENT.equals(intent.getAction())) {
                MentorScheduler.applyIntentControl(
                        context, mentorIntent, "pausado", now);
            }
            MentorScheduler.cancelNotification(
                    context, intent.getIntExtra(MentorScheduler.EXTRA_ID, 0));
            return;
        }
        if (intent != null
                && MentorScheduler.ACTION_DISMISSED.equals(intent.getAction())) {
            MentorScheduler.recordFeedback(
                    context,
                    "dismissed",
                    intent.getStringExtra(MentorScheduler.EXTRA_INTENT),
                    intent.getStringExtra(MentorScheduler.EXTRA_FINGERPRINT),
                    intent.getIntExtra(MentorScheduler.EXTRA_ID, 0),
                    now
            );
            return;
        }
        long nextAt = now + MentorDecision.PERIOD_MS;
        try {
            JSONObject snapshot = MentorScheduler.storedSnapshot(context);
            JSONObject decision = MentorDecision.decide(
                    snapshot, now, "periodic", null, null);
            String action = decision.optString("action", "skip");
            if ("notify".equals(action)) {
                String fact = decision.optString("fact", "");
                String whyNow = decision.optString("whyNow", "");
                String source = decision.optString("source", "");
                if (!fact.isEmpty() && !whyNow.isEmpty()) {
                    fact = fact + "\n\nPor que agora? " + whyNow
                            + (source.isEmpty() ? "" : "\nFonte: " + source + ".");
                }
                String route = decision.optString("route", "");
                String mentorIntent = decision.optString("intent", "");
                String fingerprint = decision.optString("fingerprint", "");
                boolean posted = false;
                int notificationId =
                        MentorScheduler.decisionNotificationIdFor(fingerprint + ":" + now);
                if (!fact.isEmpty()) {
                    posted = MentorScheduler.notifyNow(
                            context,
                            notificationId,
                            0L,
                            "Mentor SOE",
                            fact,
                            "",
                            route.isEmpty() ? null : route,
                            now + 6L * 60L * 60L * 1000L,
                            mentorIntent,
                            fingerprint
                    );
                    if (posted) {
                        Double value = decision.has("value")
                                && !decision.isNull("value")
                                ? decision.optDouble("value", 0) : null;
                        MentorScheduler.markNativeDelivered(
                                context, fingerprint, mentorIntent, "worker", now,
                                decision.optString("subject", ""),
                                decision.optString("severityBand", ""),
                                value, fact, route,
                                decision.optString("label", ""),
                                notificationId);
                    }
                }
                try {
                    decision.put("delivered", posted);
                    if (!posted) {
                        decision.put("action", "skip");
                        decision.put("reason", "sem_permissao_notificacao");
                    }
                } catch (org.json.JSONException ignored) {
                    // Log parcial nao pode quebrar o worker.
                }
            }
            MentorScheduler.recordDecision(context, decision);
        } catch (Exception ignored) {
            // Decisao que falha cala e reagenda; nunca derruba o processo.
        } finally {
            MentorScheduler.scheduleDecisionAlarm(context, nextAt);
        }
    }
}
