package com.soe.estudos;

import android.net.Uri;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;

/**
 * Decisao fresca no aparelho, com o app fechado/morto.
 *
 * Port fiel de shared/mentorNativeSnapshot.ts (buildMentorNativeSignals +
 * decideMentorNative): mesmos sinais, fingerprints, forcas, novidade de
 * 48h, pausa, teto do dia, espacamento e troca por sinal mais forte.
 * Paridade coberta pelos mesmos casos em tests/mentorNativeDecision.test.ts
 * (lado TS) e revisao manual deste arquivo (sem JDK local no ambiente).
 *
 * Nao le Dexie, nao chama IA, nao usa API nova: so o snapshot JSON que o JS
 * gravou nas SharedPreferences a cada escrita relevante e abertura/retorno.
 * Limite: estudo em outro aparelho sem sincronizar nao e visto; snapshot
 * com mais de 7 dias nao autoriza notificacao periodica nova.
 */
final class MentorDecision {

    static final long PERIOD_MS = 30L * 60L * 1000L;
    static final long SNAPSHOT_MAX_AGE_MS = 7L * 24L * 60L * 60L * 1000L;
    static final long MIN_GAP_MS = 4L * 60L * 60L * 1000L;
    static final long NOVELTY_WINDOW_MS = 48L * 60L * 60L * 1000L;

    private MentorDecision() {}

    static final class Signal {
        String intent;
        String fingerprint;
        double strength;
        String fact;
        String route;
        String label;
    }

    private static String slug(String value) {
        if (value == null) return "";
        String normalized = Normalizer.normalize(value, Normalizer.Form.NFD)
                .replaceAll("\\p{M}", "")
                .toLowerCase(Locale.US)
                .replaceAll("[^a-z0-9]+", "-")
                .replaceAll("^-+|-+$", "");
        return normalized.length() > 48 ? normalized.substring(0, 48) : normalized;
    }

    private static String plural(int count, String one, String many) {
        return count + " " + (count == 1 ? one : many);
    }

    static String localDay(long epochMs) {
        Calendar calendar = Calendar.getInstance();
        calendar.setTimeInMillis(epochMs);
        return String.format(Locale.US, "%04d-%02d-%02d",
                calendar.get(Calendar.YEAR),
                calendar.get(Calendar.MONTH) + 1,
                calendar.get(Calendar.DAY_OF_MONTH));
    }

    /** Dias entre dois dias locais YYYY-MM-DD (to - from). */
    private static int dayDiff(String from, String to) {
        return (int) Math.round((dayMs(to) - dayMs(from)) / 86400000.0);
    }

    private static long dayMs(String day) {
        try {
            int year = Integer.parseInt(day.substring(0, 4));
            int month = Integer.parseInt(day.substring(5, 7));
            int date = Integer.parseInt(day.substring(8, 10));
            Calendar calendar = Calendar.getInstance();
            calendar.clear();
            calendar.set(year, month - 1, date, 12, 0, 0);
            return calendar.getTimeInMillis();
        } catch (Exception error) {
            return 0L;
        }
    }

    private static String clean(JSONObject row, String key) {
        if (row == null || row.isNull(key)) return "";
        String value = row.optString(key, "");
        return "null".equals(value) ? "" : value;
    }

    private static Signal signal(String intent, String fingerprint, double strength,
                                 String fact, String route, String label) {
        Signal signal = new Signal();
        signal.intent = intent;
        signal.fingerprint = fingerprint;
        signal.strength = strength;
        signal.fact = fact;
        signal.route = route;
        signal.label = label;
        return signal;
    }

    /** Sinais recalculados na hora, com o relogio de agora sobre o snapshot. */
    static List<Signal> buildSignals(JSONObject snapshot, long now) {
        List<Signal> signals = new ArrayList<>();
        if (snapshot == null) return signals;
        String today = localDay(now);

        JSONArray revisionDays = snapshot.optJSONArray("revisionDueDays");
        int pending = 0;
        JSONObject oldestRevision = null;
        int dueTomorrow = 0;
        JSONObject tomorrowRow = null;
        if (revisionDays != null) {
            for (int i = 0; i < revisionDays.length(); i++) {
                JSONObject row = revisionDays.optJSONObject(i);
                if (row == null) continue;
                String day = clean(row, "day");
                if (day.isEmpty()) continue;
                if (day.compareTo(today) <= 0) {
                    pending += row.optInt("count", 0);
                    if (oldestRevision == null) oldestRevision = row;
                } else if (dayDiff(today, day) == 1) {
                    dueTomorrow += row.optInt("count", 0);
                    if (tomorrowRow == null) tomorrowRow = row;
                }
            }
        }
        if (pending > 0 && oldestRevision != null) {
            String topic = clean(oldestRevision, "topic");
            int topicId = oldestRevision.optInt("topicId", 0);
            int overdueDays = Math.max(0, dayDiff(clean(oldestRevision, "day"), today));
            String fact = !topic.isEmpty()
                    ? plural(pending, "revisão vencida", "revisões vencidas")
                            + ", a mais antiga é " + topic
                            + (overdueDays > 0
                                    ? ", há " + plural(overdueDays, "dia", "dias")
                                    : "")
                            + "."
                    : plural(pending, "revisão vencida", "revisões vencidas") + " na fila.";
            signals.add(signal(
                    "revisao_vencida",
                    "revisao_vencida|" + slug(topic.isEmpty() ? "fila" : topic)
                            + "|" + pending + "|" + overdueDays,
                    Math.min(1.0, 0.55 + pending / 40.0 + overdueDays / 30.0),
                    fact,
                    topicId > 0 ? "/revisions?topicId=" + topicId : "/revisions",
                    "Abrir revisões"));
        }
        if (dueTomorrow > 0 && tomorrowRow != null) {
            String topic = clean(tomorrowRow, "topic");
            int topicId = tomorrowRow.optInt("topicId", 0);
            String fact = !topic.isEmpty()
                    ? topic + " vence amanhã ("
                            + plural(dueTomorrow, "revisão", "revisões")
                            + " no total). Revisar hoje segura a retenção."
                    : plural(dueTomorrow, "revisão vence", "revisões vencem") + " amanhã.";
            signals.add(signal(
                    "revisao_vencendo",
                    "revisao_vencendo|" + slug(topic.isEmpty() ? "fila" : topic)
                            + "|" + dueTomorrow + "|1",
                    0.5,
                    fact,
                    topicId > 0 ? "/revisions?topicId=" + topicId : "/revisions",
                    "Revisar agora"));
        }

        String examDay = clean(snapshot, "examDay");
        if (!examDay.isEmpty()) {
            int daysToExam = dayDiff(today, examDay);
            if (daysToExam >= 0 && daysToExam <= 60) {
                JSONObject weak = snapshot.optJSONObject("weakDiscipline");
                String weakName = weak == null ? "" : clean(weak, "name");
                boolean hasAccuracy = weak != null && weak.has("accuracy")
                        && !weak.isNull("accuracy");
                String fact = !weakName.isEmpty() && hasAccuracy
                        ? "Faltam " + plural(daysToExam, "dia", "dias")
                                + " para a prova. " + weakName
                                + " é o ponto mais fraco, com "
                                + weak.optInt("accuracy", 0) + "% de acerto."
                        : "Faltam " + plural(daysToExam, "dia", "dias") + " para a prova.";
                signals.add(signal(
                        "prova_proxima",
                        "prova_proxima|" + daysToExam + "|" + slug(weakName),
                        daysToExam <= 7 ? 0.95 : daysToExam <= 30 ? 0.75 : 0.55,
                        fact,
                        "/revisions",
                        "Revisar o vencido"));
            }
        }

        JSONArray retestDays = snapshot.optJSONArray("retestDueDays");
        int retestDue = 0;
        JSONObject oldestRetest = null;
        if (retestDays != null) {
            for (int i = 0; i < retestDays.length(); i++) {
                JSONObject row = retestDays.optJSONObject(i);
                if (row == null) continue;
                String day = clean(row, "day");
                if (!day.isEmpty() && day.compareTo(today) <= 0) {
                    retestDue += row.optInt("count", 0);
                    if (oldestRetest == null) oldestRetest = row;
                }
            }
        }
        if (retestDue > 0 && oldestRetest != null) {
            String topic = clean(oldestRetest, "topic");
            int errorId = oldestRetest.optInt("errorId", 0);
            int overdueDays = Math.max(0, dayDiff(clean(oldestRetest, "day"), today));
            String fact = !topic.isEmpty()
                    ? plural(retestDue, "re-teste de erro vencido", "re-testes de erro vencidos")
                            + ", o mais antigo é de " + topic
                            + ". Refaça essa questão e marque se acertou."
                    : plural(retestDue, "re-teste de erro vencido", "re-testes de erro vencidos")
                            + " no caderno. Refaça o mais antigo e marque se acertou.";
            signals.add(signal(
                    "erro_reteste",
                    "erro_reteste|" + slug(topic.isEmpty() ? "caderno" : topic)
                            + "|" + retestDue + "|" + (errorId > 0 ? errorId : ""),
                    Math.min(0.9, 0.55 + retestDue / 20.0 + overdueDays / 60.0),
                    fact,
                    errorId > 0 ? "/question-errors?errorId=" + errorId : "/question-errors",
                    "Refazer o erro"));
        }

        JSONObject pattern = snapshot.optJSONObject("errorPattern");
        String patternPlace = "";
        if (pattern != null) {
            String topic = clean(pattern, "topic");
            String discipline = clean(pattern, "discipline");
            patternPlace = !topic.isEmpty() ? topic : discipline;
            int count = pattern.optInt("count", 0);
            int topicId = pattern.optInt("topicId", 0);
            if (count >= 2 && !patternPlace.isEmpty()) {
                signals.add(signal(
                        "erro_recorrente",
                        "erro_recorrente|" + slug(patternPlace) + "|" + count,
                        Math.min(0.9, 0.45 + count / 12.0),
                        patternPlace + " de novo: "
                                + plural(count, "erro", "erros")
                                + " recentes no mesmo ponto.",
                        topicId > 0
                                ? "/question-session?topicId=" + topicId
                                        + "&topicName=" + Uri.encode(patternPlace)
                                : "/question-errors",
                        "Treinar esse tópico"));
            }
        }

        String lastStudyDay = clean(snapshot, "lastStudyDay");
        boolean studiedToday = today.equals(lastStudyDay);
        int streakCurrent = snapshot.optInt("streakCurrent", 0);
        boolean streakAlive = !lastStudyDay.isEmpty()
                && (studiedToday || dayDiff(lastStudyDay, today) == 1);
        if (streakAlive && streakCurrent >= 3 && !studiedToday) {
            signals.add(signal(
                    "sequencia_risco",
                    "sequencia_risco|" + streakCurrent,
                    Math.min(0.85, 0.5 + streakCurrent / 40.0),
                    "Sua sequência está em " + plural(streakCurrent, "dia", "dias")
                            + " e hoje ainda não entrou estudo. Uma revisão curta mantém ela viva.",
                    "/revisions",
                    "Manter a sequência"));
        }
        if (!lastStudyDay.isEmpty() && !studiedToday) {
            int daysWithout = dayDiff(lastStudyDay, today);
            if (daysWithout > 0) {
                String where = oldestRevision != null
                        ? clean(oldestRevision, "topic")
                        : "";
                if (where.isEmpty()) where = patternPlace;
                String fact = !where.isEmpty()
                        ? "Fora há " + plural(daysWithout, "dia", "dias")
                                + " e " + where + " segue esperando."
                        : "Fora há " + plural(daysWithout, "dia", "dias")
                                + ". Uma revisão curta hoje já recoloca o ritmo.";
                signals.add(signal(
                        "dias_parado",
                        "dias_parado|" + daysWithout + "|" + slug(where),
                        Math.min(0.9, 0.4 + daysWithout / 14.0),
                        fact,
                        "/revisions",
                        "Voltar com uma revisão"));
            }
        }

        Collections.sort(signals, new Comparator<Signal>() {
            @Override
            public int compare(Signal a, Signal b) {
                return Double.compare(b.strength, a.strength);
            }
        });
        return signals;
    }

    private static boolean isNovel(String fingerprint, JSONArray history, long now) {
        if (history == null) return true;
        for (int i = 0; i < history.length(); i++) {
            JSONObject row = history.optJSONObject(i);
            if (row == null) continue;
            if (!fingerprint.equals(clean(row, "fingerprint"))) continue;
            long at = row.optLong("at", 0L);
            if (now - at > -NOVELTY_WINDOW_MS && now - at < NOVELTY_WINDOW_MS) {
                return false;
            }
        }
        return true;
    }

    private static JSONObject decision(long now, String action, String reason,
                                       Signal signal) {
        JSONObject result = new JSONObject();
        try {
            result.put("at", now);
            result.put("action", action);
            result.put("reason", reason);
            result.put("intent", signal == null ? JSONObject.NULL : signal.intent);
            result.put("fingerprint",
                    signal == null ? JSONObject.NULL : signal.fingerprint);
            result.put("fact", signal == null ? JSONObject.NULL : signal.fact);
            result.put("route", signal == null ? JSONObject.NULL : signal.route);
            result.put("label", signal == null ? JSONObject.NULL : signal.label);
        } catch (JSONException ignored) {
            // Decisao vazia e tratada como skip por quem chama.
        }
        return result;
    }

    /**
     * mode "periodic": worker de 30 em 30 min. mode "scheduled": revalida o
     * recado agendado que ia disparar (motivo morto cala, fato mais forte
     * troca, motivo vivo entrega).
     */
    static JSONObject decide(JSONObject snapshot, long now, String mode,
                             String scheduledIntent, String scheduledFingerprint) {
        if (snapshot == null) return decision(now, "skip", "sem_snapshot", null);
        long pausedUntil = snapshot.optLong("pausedUntil", 0L);
        if (pausedUntil > now) return decision(now, "skip", "pausado", null);
        long updatedAt = snapshot.optLong("updatedAt", 0L);
        if (updatedAt <= 0 || now - updatedAt > SNAPSHOT_MAX_AGE_MS) {
            return decision(now, "skip", "snapshot_velho", null);
        }

        List<Signal> signals = buildSignals(snapshot, now);
        JSONArray history = snapshot.optJSONArray("history");
        String today = localDay(now);
        int deliveredToday = today.equals(clean(snapshot, "deliveredDay"))
                ? snapshot.optInt("deliveredToday", 0)
                : 0;

        if ("scheduled".equals(mode)) {
            Signal current = null;
            for (Signal signal : signals) {
                if (signal.intent.equals(scheduledIntent)) {
                    current = signal;
                    break;
                }
            }
            if (current == null) return decision(now, "skip", "motivo_morto", null);
            if (scheduledFingerprint != null
                    && scheduledFingerprint.equals(current.fingerprint)
                    && !isNovel(current.fingerprint, history, now)) {
                return decision(now, "skip", "sem_novidade_fato", current);
            }
            Signal strongest = signals.isEmpty() ? null : signals.get(0);
            if (strongest != null
                    && !strongest.intent.equals(current.intent)
                    && strongest.strength >= current.strength + 0.25
                    && isNovel(strongest.fingerprint, history, now)) {
                return decision(now, "swap", "sinal_mais_forte", strongest);
            }
            return decision(now, "deliver", "motivo_vivo", current);
        }

        JSONArray scheduled = snapshot.optJSONArray("scheduled");
        if (scheduled != null) {
            for (int i = 0; i < scheduled.length(); i++) {
                JSONObject row = scheduled.optJSONObject(i);
                if (row == null) continue;
                long at = row.optLong("at", 0L);
                if (at > now && at - now <= PERIOD_MS) {
                    return decision(now, "skip", "recado_agendado_iminente", null);
                }
            }
        }
        int dailyCap = snapshot.optInt("dailyCap", 0);
        if (dailyCap <= 0 || deliveredToday >= dailyCap) {
            return decision(now, "skip", "teto_atingido", null);
        }
        long lastNotifyAt = snapshot.optLong("lastNotifyAt", 0L);
        if (lastNotifyAt > 0 && now - lastNotifyAt < MIN_GAP_MS) {
            return decision(now, "skip", "espacamento", null);
        }
        for (Signal signal : signals) {
            if (isNovel(signal.fingerprint, history, now)) {
                return decision(now, "notify", "fato_novo", signal);
            }
        }
        return decision(now, "skip",
                signals.isEmpty() ? "sem_sinal" : "sem_novidade_fato", null);
    }
}
