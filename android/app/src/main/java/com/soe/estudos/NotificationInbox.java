package com.soe.estudos;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Registro privado e limitado dos avisos que o Mentor entregou ao Android. */
final class NotificationInbox {
    private static final String PREFERENCES = "soe_notification_inbox";
    private static final String KEY = "mentor";
    private static final int LIMIT = 100;

    private NotificationInbox() {}

    static JSONArray read(Context context) {
        try {
            return new JSONArray(preferences(context).getString(KEY, "[]"));
        } catch (JSONException ignored) {
            return new JSONArray();
        }
    }

    static synchronized void record(
            Context context, int notificationId, long messageId,
            String title, String body
    ) {
        try {
            long at = System.currentTimeMillis();
            String id = "native-mentor:" + (messageId > 0 ? messageId : notificationId);
            JSONObject entry = new JSONObject()
                    .put("id", id)
                    .put("source", "mentor")
                    .put("title", title)
                    .put("body", body)
                    .put("at", at);
            entry.put("messageId", messageId > 0 ? Long.toString(messageId) : "n-" + notificationId);
            JSONArray rows = new JSONArray().put(entry);
            JSONArray existing = read(context);
            for (int index = 0; index < existing.length() && rows.length() < LIMIT; index++) {
                JSONObject row = existing.optJSONObject(index);
                if (row != null && !id.equals(row.optString("id"))) rows.put(row);
            }
            preferences(context).edit().putString(KEY, rows.toString()).apply();
        } catch (JSONException ignored) {
            // O aviso do Android já foi entregue.
        }
    }

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
    }
}
