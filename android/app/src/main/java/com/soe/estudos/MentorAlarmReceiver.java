package com.soe.estudos;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Dispara o recado do Mentor no horario agendado. Nao abre o app, nao carrega
 * o WebView: apenas posta a notificacao com o texto que ja veio pronto do JS.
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
        if (notificationId == 0 || body == null || body.isEmpty()) return;
        MentorScheduler.removeStored(context, notificationId);
        MentorScheduler.notifyNow(
                context,
                notificationId,
                messageId,
                title == null ? "Mentor SOE" : title,
                body,
                kind == null ? "" : kind
        );
    }
}
