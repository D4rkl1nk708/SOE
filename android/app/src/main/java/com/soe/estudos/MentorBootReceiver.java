package com.soe.estudos;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Alarmes do AlarmManager nao sobrevivem a um reboot. Ao ligar o aparelho,
 * reagenda os recados futuros que o JS deixou gravados.
 */
public class MentorBootReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || "android.intent.action.QUICKBOOT_POWERON".equals(action)
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            MentorScheduler.rescheduleStored(context);
        }
    }
}
