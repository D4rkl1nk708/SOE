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
 * Nao existe janela de impedimento: qualquer hora marcada e entregue. Quem
 * segura barulho e o canal + o Nao Perturbe do sistema.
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
    static final String KIND_FOLLOWUP = "follow_up";
    static final String KEY_PENDING = "pendingTap";
    static final String KEY_TEST_ITEMS = "testItems";

    private MentorScheduler() {}

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /**
     * Guarda a fila proativa semanal e (re)agenda as entradas no futuro.
     * Nao toca na fila de follow-ups.
     * Item: { id (notificationId), messageId, at (epoch ms), title, body, kind }.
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

            try {
                item.put("kind", kind);
            } catch (JSONException ignored) {
                // kind e derivado da chave na entrega; nao bloqueia o alarme.
            }
            setAlarm(context, at, alarmIntent(context, id, messageId, title, body, kind));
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
        PendingIntent pi = alarmIntent(context, notificationId, 0L, "", "", KIND_FOLLOWUP);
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
                    context, id, messageId, "", "", item.optString("kind", ""));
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
                    ""
            ));
            futureTests.put(item);
        }
        prefs(context).edit().putString(KEY_TEST_ITEMS, futureTests.toString()).apply();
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
        if (delayMs <= 0) {
            notifyNow(context, id, 0L, title, body);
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
            setAlarm(context, at, alarmIntent(context, id, 0L, title, body, ""));
        }
        JSONObject result = new JSONObject();
        result.put("scheduled", canNotify(context));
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
            PendingIntent pi = alarmIntent(context, id, 0L, "", "", "");
            if (am != null && pi != null) am.cancel(pi);
            if (pi != null) pi.cancel();
        }
        prefs(context).edit().remove(KEY_TEST_ITEMS).apply();
    }

    static void cancelEverything(Context context) {
        cancelAll(context);
        cancelFollowUps(context);
        cancelTests(context);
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

    static void notifyNow(
            Context context,
            int notificationId,
            long messageId,
            String title,
            String body
    ) {
        notifyNow(context, notificationId, messageId, title, body, "");
    }

    static void notifyNow(
            Context context,
            int notificationId,
            long messageId,
            String title,
            String body,
            String kind
    ) {
        if (!canNotify(context)) return;
        boolean followUp = KIND_FOLLOWUP.equals(kind);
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
            open.putExtra(EXTRA_ROUTE, "/mentor");
            open.putExtra(EXTRA_KIND, kind == null ? "" : kind);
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

        try {
            NotificationManagerCompat.from(context).notify(notificationId, builder.build());
        } catch (SecurityException ignored) {
            // POST_NOTIFICATIONS negado: nada a fazer aqui.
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
            String kind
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
