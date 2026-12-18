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
 * Sem servidor novo e sem IA: o texto e o fato deterministico do snapshot.
 * Estudo em outro aparelho sem sincronizar nao e visto.
 */
public class MentorDecisionReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        long now = System.currentTimeMillis();
        try {
            JSONObject snapshot = MentorScheduler.storedSnapshot(context);
            JSONObject decision = MentorDecision.decide(
                    snapshot, now, "periodic", null, null);
            MentorScheduler.recordDecision(context, decision);
            String action = decision.optString("action", "skip");
            if ("notify".equals(action)) {
                String fact = decision.optString("fact", "");
                String route = decision.optString("route", "");
                String mentorIntent = decision.optString("intent", "");
                String fingerprint = decision.optString("fingerprint", "");
                if (!fact.isEmpty()) {
                    MentorScheduler.notifyNow(
                            context,
                            MentorScheduler.DECISION_NOTIFICATION_ID,
                            0L,
                            "Mentor SOE",
                            fact,
                            "",
                            route.isEmpty() ? null : route,
                            now + 6L * 60L * 60L * 1000L,
                            mentorIntent
                    );
                    MentorScheduler.markNativeDelivered(context, fingerprint, now);
                }
            }
        } catch (Exception ignored) {
            // Decisao que falha cala e reagenda; nunca derruba o processo.
        } finally {
            MentorScheduler.scheduleDecisionAlarm(
                    context, now + MentorDecision.PERIOD_MS);
        }
    }
}
