package com.soe.estudos;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import org.json.JSONObject;

/**
 * Dispara o recado do Mentor no horario agendado. Nao abre o app, nao carrega
 * o WebView: apenas posta a notificacao com o texto que ja veio pronto do JS.
 *
 * Recado proativo vencido (validUntil no passado, ex.: aparelho desligado
 * alem das 6h de validade) nao notifica e sai da fila guardada. Follow-up
 * pedido no chat nunca vence: canal audivel e toque para /mentor, como sempre.
 *
 * Decisao fresca no disparo: antes de notificar, revalida o motivo contra o
 * snapshot persistido (atualizado a cada escrita relevante e abertura).
 * Motivo morto cala com log, fato mais forte troca texto/rota, motivo vivo
 * entrega o original. Intent desconhecido, snapshot ausente ou velho fazem
 * passthrough (entrega o original): desconhecimento nunca e motivo morto.
 * Pausa, silencio noturno (padrao 22h-7h), teto, gap e novidade calam
 * mesmo no passthrough. Sem snapshot, vale o guard. Entrega so entra no
 * ledger unico se a notificacao foi postada de fato: sem permissao nao
 * registra entregue nem consome cooldown, e o log diz isso.
 */
public class MentorAlarmReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        int notificationId = intent.getIntExtra(MentorScheduler.EXTRA_ID, 0);
        long messageId = intent.getLongExtra(MentorScheduler.EXTRA_MESSAGE_ID, 0L);
        String title = intent.getStringExtra(MentorScheduler.EXTRA_TITLE);
        String body = intent.getStringExtra(MentorScheduler.EXTRA_BODY);
        String kind = intent.getStringExtra(MentorScheduler.EXTRA_KIND);
        String route = intent.getStringExtra(MentorScheduler.EXTRA_ROUTE);
        long validUntil = intent.getLongExtra(MentorScheduler.EXTRA_VALID_UNTIL, 0L);
        String mentorIntent = intent.getStringExtra(MentorScheduler.EXTRA_INTENT);
        if (notificationId == 0 || body == null || body.isEmpty()) return;
        long scheduledAt = MentorScheduler.storedAt(context, notificationId);
        String fingerprint = MentorScheduler.storedFingerprint(context, notificationId);
        if (fingerprint == null || fingerprint.isEmpty()) {
            fingerprint = intent.getStringExtra(MentorScheduler.EXTRA_FINGERPRINT);
        }
        // Sai da fila nos dois caminhos: entregue ou vencido, nao fica fantasma.
        MentorScheduler.removeStored(context, notificationId);
        long now = System.currentTimeMillis();
        if (MentorScheduler.recadoExpired(kind, validUntil, now)) {
            return;
        }
        boolean proactive = !MentorScheduler.KIND_FOLLOWUP.equals(kind)
                && !MentorScheduler.KIND_TEST.equals(kind)
                && mentorIntent != null && !mentorIntent.isEmpty();
        String deliveredFingerprint = fingerprint;
        JSONObject decision = null;
        if (proactive) {
            JSONObject snapshot = MentorScheduler.storedSnapshot(context);
            if (snapshot != null) {
                decision = MentorDecision.decide(
                        snapshot, now, "scheduled", mentorIntent, fingerprint,
                        scheduledAt);
                if ("skip".equals(decision.optString("action", "skip"))) {
                    MentorScheduler.recordDecision(context, decision);
                }
                String action = decision.optString("action", "skip");
                if ("skip".equals(action)) return;
                if ("swap".equals(action)) {
                    String fact = decision.optString("fact", "");
                    if (!fact.isEmpty()) body = fact;
                    String swappedRoute = decision.optString("route", "");
                    if (!swappedRoute.isEmpty()) route = swappedRoute;
                    mentorIntent = decision.optString("intent", mentorIntent);
                }
                String decidedFingerprint = decision.optString("fingerprint", "");
                if (!decidedFingerprint.isEmpty()) {
                    deliveredFingerprint = decidedFingerprint;
                }
            } else {
                String blockReason = MentorScheduler.guardBlockReason(
                        context, mentorIntent, kind, now);
                if (blockReason == null
                        && !MentorScheduler.hasGuard(context)
                        && MentorDecision.inQuietWindow(null, now)) {
                    // Sem snapshot e sem guard: silencio padrao ainda vale.
                    blockReason = "silencio_noturno";
                }
                if (blockReason != null) return;
            }
        }
        if (decision != null) {
            String whyNow = decision.optString("whyNow", "");
            String source = decision.optString("source", "");
            if (!whyNow.isEmpty() && !body.contains("Por que agora?")) {
                body = body + "\n\nPor que agora? " + whyNow
                        + (source.isEmpty() ? "" : "\nFonte: " + source + ".");
            }
        }
        boolean posted = MentorScheduler.notifyNow(
                context,
                notificationId,
                messageId,
                title == null ? "Mentor SOE" : title,
                body,
                kind == null ? "" : kind,
                route,
                validUntil,
                mentorIntent == null ? "" : mentorIntent,
                deliveredFingerprint
        );
        if (proactive && posted) {
            String subject = decision == null
                    ? null : decision.optString("subject", "");
            String severityBand = decision == null
                    ? null : decision.optString("severityBand", "");
            Double value = decision != null && decision.has("value")
                    && !decision.isNull("value")
                    ? decision.optDouble("value", 0) : null;
            MentorScheduler.markNativeDelivered(
                    context, deliveredFingerprint, mentorIntent, "scheduled", now,
                    subject, severityBand, value);
        }
        if (decision != null
                && !"skip".equals(decision.optString("action", "skip"))) {
            try {
                decision.put("delivered", posted);
                if (!posted) {
                    decision.put("action", "skip");
                    decision.put("reason", "sem_permissao_notificacao");
                }
            } catch (org.json.JSONException ignored) {
                // Log parcial nao pode quebrar o disparo.
            }
            MentorScheduler.recordDecision(context, decision);
        }
    }
}
