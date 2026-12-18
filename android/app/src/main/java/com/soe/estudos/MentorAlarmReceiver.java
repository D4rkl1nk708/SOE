package com.soe.estudos;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Dispara o recado do Mentor no horario agendado. Nao abre o app, nao carrega
 * o WebView: apenas posta a notificacao com o texto que ja veio pronto do JS.
 *
 * Recado proativo vencido (validUntil no passado, ex.: aparelho desligado
 * alem das 6h de validade) nao notifica e sai da fila guardada. Follow-up
 * pedido no chat nunca vence: canal audivel e toque para /mentor, como sempre.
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
        // Sai da fila nos dois caminhos: entregue ou vencido, nao fica fantasma.
        MentorScheduler.removeStored(context, notificationId);
        if (MentorScheduler.recadoExpired(
                kind, validUntil, System.currentTimeMillis())) {
            return;
        }
        MentorScheduler.notifyNow(
                context,
                notificationId,
                messageId,
                title == null ? "Mentor SOE" : title,
                body,
                kind == null ? "" : kind,
                route,
                validUntil,
                mentorIntent == null ? "" : mentorIntent
        );
    }
}
