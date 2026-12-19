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
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Decisao fresca no aparelho, com o app fechado/morto.
 *
 * Port fiel de shared/mentorNativeSnapshot.ts (buildMentorNativeSignals +
 * decideMentorNative): os 12 intents, fingerprints estaveis sem relogio,
 * forcas, novidade de 48h, pausa, silencio noturno (padrao 22h-7h,
 * configuravel no snapshot), teto/espacamento pelo ledger unico,
 * passthrough de intent desconhecido (desconhecimento nunca e
 * "motivo_morto"), troca por sinal mais forte e tom/forma de tratamento
 * do snapshot (sem apelido inventado).
 * Paridade coberta pelos casos em tests/mentorNativeV21.test.ts (lado TS)
 * e revisao manual deste arquivo (sem JDK local no ambiente).
 *
 * Nao le Dexie, nao chama IA, nao usa API nova: so o snapshot JSON que o JS
 * gravou nas SharedPreferences a cada escrita relevante e abertura/retorno.
 * Limite: estudo em outro aparelho sem sincronizar nao e visto; snapshot
 * com mais de 7 dias nao autoriza notificacao periodica nova (mas nao cala
 * recado ja agendado: velho nao prova motivo morto).
 */
final class MentorDecision {

    static final long PERIOD_MS = 30L * 60L * 1000L;
    static final long SNAPSHOT_MAX_AGE_MS = 7L * 24L * 60L * 60L * 1000L;
    static final long MIN_GAP_MS = 4L * 60L * 60L * 1000L;
    static final long NOVELTY_WINDOW_MS = 48L * 60L * 60L * 1000L;
    static final int DEFAULT_QUIET_START_HOUR = 22;
    static final int DEFAULT_QUIET_END_HOUR = 7;

    /** Os 12 intents que o snapshot sabe revalidar (espelho do TS). */
    private static final Set<String> KNOWN_INTENTS = new HashSet<>();
    static {
        KNOWN_INTENTS.add("revisao_vencida");
        KNOWN_INTENTS.add("edital_cobertura");
        KNOWN_INTENTS.add("simulado");
        KNOWN_INTENTS.add("prova_proxima");
        KNOWN_INTENTS.add("sequencia_risco");
        KNOWN_INTENTS.add("erro_reteste");
        KNOWN_INTENTS.add("erro_recorrente");
        KNOWN_INTENTS.add("revisao_vencendo");
        KNOWN_INTENTS.add("dias_parado");
        KNOWN_INTENTS.add("tempo_materia");
        KNOWN_INTENTS.add("discursiva");
        KNOWN_INTENTS.add("redacao");
    }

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

    /** Numero como o template do TS imprime: 55 -> "55", 55.5 -> "55.5". */
    private static String formatNumber(double value) {
        if (value == Math.rint(value) && Math.abs(value) < 1e15) {
            return String.valueOf((long) value);
        }
        return String.valueOf(value);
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

    private static boolean hasNumber(JSONObject row, String key) {
        return row != null && row.has(key) && !row.isNull(key)
                && !Double.isNaN(row.optDouble(key, Double.NaN));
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

    // ─── Silencio noturno (espelho de sanitizeMentorNativeQuietWindow) ───

    /**
     * Janela [startHour, endHour) do snapshot. Retorna null se desligada
     * (quietWindow null explicito ou start == end). Ausente/invalida
     * (snapshot v1) cai no padrao 22h-7h.
     */
    private static int[] quietWindow(JSONObject snapshot) {
        if (snapshot != null && snapshot.has("quietWindow")) {
            if (snapshot.isNull("quietWindow")) return null;
            JSONObject quiet = snapshot.optJSONObject("quietWindow");
            if (quiet != null
                    && hasNumber(quiet, "startHour")
                    && hasNumber(quiet, "endHour")) {
                int start = ((int) Math.round(quiet.optDouble("startHour")) % 24 + 24) % 24;
                int end = ((int) Math.round(quiet.optDouble("endHour")) % 24 + 24) % 24;
                if (start == end) return null;
                return new int[]{start, end};
            }
        }
        return new int[]{DEFAULT_QUIET_START_HOUR, DEFAULT_QUIET_END_HOUR};
    }

    static boolean inQuietWindow(JSONObject snapshot, long now) {
        int[] window = quietWindow(snapshot);
        if (window == null) return false;
        Calendar calendar = Calendar.getInstance();
        calendar.setTimeInMillis(now);
        int hour = calendar.get(Calendar.HOUR_OF_DAY);
        return window[0] < window[1]
                ? hour >= window[0] && hour < window[1]
                : hour >= window[0] || hour < window[1];
    }

    /** Quando a janela atual termina (epoch ms), ou 0 fora dela. */
    static long quietEndsAt(JSONObject snapshot, long now) {
        int[] window = quietWindow(snapshot);
        if (window == null || !inQuietWindow(snapshot, now)) return 0L;
        Calendar end = Calendar.getInstance();
        end.setTimeInMillis(now);
        end.set(Calendar.MINUTE, 0);
        end.set(Calendar.SECOND, 0);
        end.set(Calendar.MILLISECOND, 0);
        end.set(Calendar.HOUR_OF_DAY, window[1]);
        if (end.getTimeInMillis() <= now) end.add(Calendar.DAY_OF_MONTH, 1);
        return end.getTimeInMillis();
    }

    // ─── Tom/tratamento (espelho de applyMentorNativeTone) ───

    private static final String[] DECAPITALIZE_STARTERS = {
            "Faltam ", "Sua ", "Fora ", "Nenhuma ", "Faz ", "Cobertura ",
            "Último ", "A nota ", "Quando puder: "
    };

    private static String decapitalizeKnownStart(String text) {
        for (String starter : DECAPITALIZE_STARTERS) {
            if (text.startsWith(starter)) {
                return Character.toLowerCase(text.charAt(0)) + text.substring(1);
            }
        }
        return text;
    }

    /** Sem address no snapshot, nenhum vocativo; apelido nunca e inventado. */
    private static String applyTone(String fact, JSONObject snapshot) {
        String text = fact;
        if ("acolhedor".equals(clean(snapshot, "tone"))) {
            text = "Quando puder: " + decapitalizeKnownStart(text);
        }
        String address = clean(snapshot, "address").trim();
        if (!address.isEmpty()) {
            text = address + ", " + decapitalizeKnownStart(text);
        }
        return text;
    }

    /** Sinais recalculados na hora, com o relogio de agora sobre o snapshot. */
    static List<Signal> buildSignals(JSONObject snapshot, long now) {
        List<Signal> signals = new ArrayList<>();
        if (snapshot == null) return signals;
        String today = localDay(now);
        String examDay = clean(snapshot, "examDay");
        Integer daysToExam = examDay.isEmpty() ? null : dayDiff(today, examDay);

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
                    // Sem overdueDays: atraso gira com o relogio e resetava a novidade.
                    "revisao_vencida|" + slug(topic.isEmpty() ? "fila" : topic)
                            + "|" + pending,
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

        if (daysToExam != null && daysToExam >= 0 && daysToExam <= 60) {
            JSONObject weak = snapshot.optJSONObject("weakDiscipline");
            String weakName = weak == null ? "" : clean(weak, "name");
            boolean hasAccuracy = hasNumber(weak, "accuracy");
            String fact = !weakName.isEmpty() && hasAccuracy
                    ? "Faltam " + plural(daysToExam, "dia", "dias")
                            + " para a prova. " + weakName
                            + " é o ponto mais fraco, com "
                            + formatNumber(weak.optDouble("accuracy", 0)) + "% de acerto."
                    : "Faltam " + plural(daysToExam, "dia", "dias") + " para a prova.";
            signals.add(signal(
                    "prova_proxima",
                    // examDay (dia do fato), nao daysToExam (relogio).
                    "prova_proxima|" + examDay + "|" + slug(weakName),
                    daysToExam <= 7 ? 0.95 : daysToExam <= 30 ? 0.75 : 0.55,
                    fact,
                    "/revisions",
                    "Revisar o vencido"));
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
                        // lastStudyDay (dia do fato), nao daysWithout (relogio).
                        "dias_parado|" + lastStudyDay + "|" + slug(where),
                        Math.min(0.9, 0.4 + daysWithout / 14.0),
                        fact,
                        "/revisions",
                        "Voltar com uma revisão"));
            }
        }

        // Simulado abaixo da meta/corte, ou bloco fraco dentro dele.
        JSONObject mock = snapshot.optJSONObject("mockExam");
        if (mock != null && hasNumber(mock, "scorePct")) {
            double scorePct = mock.optDouble("scorePct", 0);
            boolean hasCutoff = hasNumber(mock, "cutoffPct");
            double cutoffPct = hasCutoff ? mock.optDouble("cutoffPct", 0) : 0;
            String weakest = clean(mock, "weakestDiscipline");
            boolean hasWeakestAccuracy = hasNumber(mock, "weakestAccuracy");
            double weakestAccuracy = hasWeakestAccuracy
                    ? mock.optDouble("weakestAccuracy", 0) : 0;
            boolean below = hasCutoff && scorePct < cutoffPct;
            boolean weakBlock = !weakest.isEmpty() && hasWeakestAccuracy
                    && weakestAccuracy <= 50;
            if (below || weakBlock) {
                String fact = below
                        ? "Último simulado em " + formatNumber(scorePct)
                                + "%, abaixo da meta de " + formatNumber(cutoffPct) + "%."
                                + (!weakest.isEmpty()
                                        ? " " + weakest + " foi o bloco mais fraco."
                                        : "")
                        : weakest + " foi o bloco mais fraco do último simulado, com "
                                + formatNumber(weakestAccuracy) + "% de acerto.";
                signals.add(signal(
                        "simulado",
                        "simulado|" + clean(mock, "date") + "|"
                                + formatNumber(scorePct) + "|"
                                + (hasCutoff ? formatNumber(cutoffPct) : "") + "|"
                                + slug(weakest),
                        below ? Math.min(0.92, 0.65 + (cutoffPct - scorePct) / 60.0) : 0.6,
                        fact,
                        "/mock-exams",
                        "Abrir simulados"));
            }
        }

        // Discursiva sem treino recente, ou nota em queda.
        JSONObject essay = snapshot.optJSONObject("essayTraining");
        if (essay != null) {
            int count = Math.max(0, essay.optInt("count", 0));
            String lastDay = clean(essay, "lastDay");
            Integer daysSinceLast = lastDay.isEmpty()
                    ? null : Math.max(0, dayDiff(lastDay, today));
            boolean hasTrend = hasNumber(essay, "trendDelta");
            double trendDelta = hasTrend ? essay.optDouble("trendDelta", 0) : 0;
            boolean falling = hasTrend && trendDelta <= -0.5;
            boolean relevant = essay.optBoolean("editalHasDiscursiva", false)
                    || (daysToExam != null && daysToExam >= 0 && daysToExam <= 90);
            boolean stale = relevant
                    && (count == 0 || (daysSinceLast != null && daysSinceLast >= 14));
            if (falling || stale) {
                String criterion = clean(essay, "weakestCriterion");
                String fact = null;
                if (falling) {
                    fact = "A nota da discursiva caiu na última correção."
                            + (!criterion.isEmpty()
                                    ? " " + criterion + " é o critério mais fraco."
                                    : "");
                } else if (count == 0) {
                    fact = "Nenhuma discursiva treinada ainda e ela está no seu caminho.";
                } else if (daysSinceLast != null) {
                    fact = "Faz " + plural(daysSinceLast, "dia", "dias") + " sem discursiva.";
                }
                // Sem dado para alegar, sem sinal: fato inventado e pior que silencio.
                if (fact != null) {
                    signals.add(signal(
                            "discursiva",
                            // lastDay (dia do fato), nao daysSinceLast (relogio).
                            "discursiva|" + count + "|" + lastDay + "|"
                                    + (hasTrend ? formatNumber(trendDelta) : "") + "|"
                                    + slug(criterion),
                            falling ? 0.68 : 0.58,
                            fact,
                            "/question-session",
                            "Treinar discursiva"));
                }
            }
        }

        // Cobertura do edital baixa com a prova perto.
        JSONObject edital = snapshot.optJSONObject("editalCoverage");
        if (edital != null && hasNumber(edital, "coveragePercent")
                && daysToExam != null && daysToExam >= 0 && daysToExam <= 60
                && edital.optDouble("coveragePercent", 100) < 60) {
            double coverage = edital.optDouble("coveragePercent", 0);
            String where = clean(edital, "emptyBlock");
            if (where.isEmpty()) where = clean(edital, "topPriority");
            signals.add(signal(
                    "edital_cobertura",
                    // examDay (dia do fato), nao daysToExam (relogio).
                    "edital_cobertura|" + formatNumber(coverage) + "|" + examDay
                            + "|" + slug(where),
                    daysToExam <= 14 ? 0.9 : daysToExam <= 30 ? 0.78 : 0.62,
                    "Cobertura do edital em " + formatNumber(coverage) + "% a "
                            + plural(daysToExam, "dia", "dias") + " da prova."
                            + (!where.isEmpty() ? " Comece por " + where + "." : ""),
                    "/edital",
                    "Abrir o edital"));
        }

        // Tempo por materia: so alega o tempo registrado no snapshot.
        JSONObject tempo = snapshot.optJSONObject("tempoMateria");
        if (tempo != null) {
            String name = clean(tempo, "name");
            int minutes = tempo.optInt("minutes", 0);
            int totalMinutes = tempo.optInt("totalMinutes", 0);
            if (!name.isEmpty() && minutes > 0) {
                String fact = totalMinutes > minutes
                        ? name + " levou " + plural(minutes, "minuto", "minutos")
                                + " dos " + plural(totalMinutes, "minuto registrado", "minutos registrados")
                                + " de estudo."
                        : name + " levou " + plural(minutes, "minuto", "minutos")
                                + " de estudo registrados.";
                signals.add(signal(
                        "tempo_materia",
                        "tempo_materia|" + slug(name) + "|" + minutes,
                        0.4,
                        fact,
                        "/statistics",
                        "Ver tempo por matéria"));
            }
        }

        // Redacao: contagem entregue (+ dias para a prova so com examDay).
        int essays = Math.max(0, snapshot.optInt("essays", 0));
        if (essays > 0) {
            String fact = daysToExam != null && daysToExam >= 0
                    ? plural(essays, "redação entregue", "redações entregues")
                            + " e faltam " + plural(daysToExam, "dia", "dias")
                            + " para a prova. A reescrita da última ensina mais que uma nova."
                    : plural(essays, "redação entregue", "redações entregues")
                            + ". A reescrita da última ensina mais que uma nova.";
            signals.add(signal(
                    "redacao",
                    "redacao|" + essays + "|" + examDay,
                    0.5,
                    fact,
                    "/question-session",
                    "Reescrever a última"));
        }

        Collections.sort(signals, new Comparator<Signal>() {
            @Override
            public int compare(Signal a, Signal b) {
                return Double.compare(b.strength, a.strength);
            }
        });
        return signals;
    }

    /**
     * Mesmo fato ja entregue dentro da janela? Casa fingerprint exato e
     * formato legado com sufixo de relogio (prefixo em fronteira de "|").
     */
    private static boolean isNovel(String fingerprint, JSONArray history, long now) {
        if (history == null) return true;
        for (int i = 0; i < history.length(); i++) {
            JSONObject row = history.optJSONObject(i);
            if (row == null) continue;
            String delivered = clean(row, "fingerprint");
            if (delivered.isEmpty()) continue;
            boolean sameFact = delivered.equals(fingerprint)
                    || delivered.startsWith(fingerprint + "|")
                    || fingerprint.startsWith(delivered + "|");
            if (!sameFact) continue;
            long at = row.optLong("at", 0L);
            if (at > 0 && now - at > -NOVELTY_WINDOW_MS
                    && now - at < NOVELTY_WINDOW_MS) {
                return false;
            }
        }
        return true;
    }

    /** Historico de novidade: ledger (fonte unica) + espelho legado. */
    private static JSONArray effectiveHistory(JSONObject snapshot) {
        JSONArray history = new JSONArray();
        JSONObject ledger = snapshot == null ? null : snapshot.optJSONObject("ledger");
        JSONArray deliveries = ledger == null ? null : ledger.optJSONArray("deliveries");
        if (deliveries != null) {
            for (int i = 0; i < deliveries.length(); i++) {
                JSONObject row = deliveries.optJSONObject(i);
                if (row != null && !clean(row, "fingerprint").isEmpty()) {
                    history.put(row);
                }
            }
        }
        JSONArray legacy = snapshot == null ? null : snapshot.optJSONArray("history");
        if (legacy != null) {
            for (int i = 0; i < legacy.length(); i++) {
                JSONObject row = legacy.optJSONObject(i);
                if (row != null) history.put(row);
            }
        }
        return history;
    }

    /** Entregas do ledger num dia local (conta do teto compartilhada). */
    private static int ledgerDeliveredOn(JSONObject snapshot, String day) {
        JSONObject ledger = snapshot == null ? null : snapshot.optJSONObject("ledger");
        JSONArray deliveries = ledger == null ? null : ledger.optJSONArray("deliveries");
        if (deliveries == null) return 0;
        int count = 0;
        for (int i = 0; i < deliveries.length(); i++) {
            JSONObject row = deliveries.optJSONObject(i);
            if (row == null) continue;
            long at = row.optLong("at", 0L);
            if (at > 0 && day.equals(localDay(at))) count++;
        }
        return count;
    }

    private static long ledgerLastNotifyAt(JSONObject snapshot) {
        JSONObject ledger = snapshot == null ? null : snapshot.optJSONObject("ledger");
        if (ledger == null) return 0L;
        long last = ledger.optLong("lastNotifyAt", 0L);
        JSONArray deliveries = ledger.optJSONArray("deliveries");
        if (deliveries != null) {
            for (int i = 0; i < deliveries.length(); i++) {
                JSONObject row = deliveries.optJSONObject(i);
                if (row != null) last = Math.max(last, row.optLong("at", 0L));
            }
        }
        return last;
    }

    private static JSONObject decision(long now, String action, String reason,
                                       Signal signal, JSONObject snapshot) {
        JSONObject result = new JSONObject();
        try {
            result.put("at", now);
            result.put("action", action);
            result.put("reason", reason);
            result.put("intent", signal == null ? JSONObject.NULL : signal.intent);
            result.put("fingerprint",
                    signal == null ? JSONObject.NULL : signal.fingerprint);
            result.put("fact", signal == null
                    ? JSONObject.NULL
                    : applyTone(signal.fact, snapshot));
            result.put("route", signal == null ? JSONObject.NULL : signal.route);
            result.put("label", signal == null ? JSONObject.NULL : signal.label);
        } catch (JSONException ignored) {
            // Decisao vazia e tratada como skip por quem chama.
        }
        return result;
    }

    /** Passthrough: entrega o original (fact null), nunca "motivo_morto". */
    private static JSONObject passthrough(long now, String reason,
                                          String scheduledIntent,
                                          String scheduledFingerprint) {
        JSONObject result = new JSONObject();
        try {
            result.put("at", now);
            result.put("action", "deliver");
            result.put("reason", reason);
            result.put("intent",
                    scheduledIntent == null ? JSONObject.NULL : scheduledIntent);
            result.put("fingerprint",
                    scheduledFingerprint == null ? JSONObject.NULL : scheduledFingerprint);
            result.put("fact", JSONObject.NULL);
            result.put("route", JSONObject.NULL);
            result.put("label", JSONObject.NULL);
        } catch (JSONException ignored) {
            // Decisao vazia e tratada como skip por quem chama.
        }
        return result;
    }

    /**
     * mode "periodic": worker de 30 em 30 min. mode "scheduled": revalida o
     * recado agendado que ia disparar (motivo morto cala, fato mais forte
     * troca, motivo vivo entrega, intent desconhecido/snapshot ausente ou
     * velho fazem passthrough). Pausa e silencio noturno valem nos dois.
     */
    static JSONObject decide(JSONObject snapshot, long now, String mode,
                             String scheduledIntent, String scheduledFingerprint) {
        if ("scheduled".equals(mode)) {
            long pausedUntil = snapshot == null ? 0L : snapshot.optLong("pausedUntil", 0L);
            if (pausedUntil > now) return decision(now, "skip", "pausado", null, snapshot);
            if (inQuietWindow(snapshot, now)) {
                return decision(now, "skip", "silencio_noturno", null, snapshot);
            }
            if (snapshot == null) {
                return passthrough(now, "sem_snapshot_passthrough",
                        scheduledIntent, scheduledFingerprint);
            }
            long updatedAt = snapshot.optLong("updatedAt", 0L);
            if (updatedAt <= 0 || now - updatedAt > SNAPSHOT_MAX_AGE_MS) {
                return passthrough(now, "snapshot_velho_passthrough",
                        scheduledIntent, scheduledFingerprint);
            }
            if (scheduledIntent == null || !KNOWN_INTENTS.contains(scheduledIntent)) {
                return passthrough(now, "intent_desconhecido_passthrough",
                        scheduledIntent, scheduledFingerprint);
            }

            List<Signal> signals = buildSignals(snapshot, now);
            JSONArray history = effectiveHistory(snapshot);
            Signal current = null;
            for (Signal signal : signals) {
                if (signal.intent.equals(scheduledIntent)) {
                    current = signal;
                    break;
                }
            }
            if (current == null) {
                return decision(now, "skip", "motivo_morto", null, snapshot);
            }
            boolean sameFactDelivered = !isNovel(current.fingerprint, history, now)
                    || (scheduledFingerprint != null
                            && !isNovel(scheduledFingerprint, history, now));
            if (sameFactDelivered) {
                return decision(now, "skip", "sem_novidade_fato", current, snapshot);
            }
            Signal strongest = signals.isEmpty() ? null : signals.get(0);
            if (strongest != null
                    && !strongest.intent.equals(current.intent)
                    && strongest.strength >= current.strength + 0.25
                    && isNovel(strongest.fingerprint, history, now)) {
                return decision(now, "swap", "sinal_mais_forte", strongest, snapshot);
            }
            return decision(now, "deliver", "motivo_vivo", current, snapshot);
        }

        // Periodic.
        if (snapshot == null) return decision(now, "skip", "sem_snapshot", null, null);
        long pausedUntil = snapshot.optLong("pausedUntil", 0L);
        if (pausedUntil > now) return decision(now, "skip", "pausado", null, snapshot);
        long updatedAt = snapshot.optLong("updatedAt", 0L);
        if (updatedAt <= 0 || now - updatedAt > SNAPSHOT_MAX_AGE_MS) {
            return decision(now, "skip", "snapshot_velho", null, snapshot);
        }
        if (inQuietWindow(snapshot, now)) {
            return decision(now, "skip", "silencio_noturno", null, snapshot);
        }

        List<Signal> signals = buildSignals(snapshot, now);
        JSONArray history = effectiveHistory(snapshot);
        String today = localDay(now);
        // Teto/gap do ledger compartilhado, espelhos legados como piso.
        int deliveredToday = Math.max(
                today.equals(clean(snapshot, "deliveredDay"))
                        ? snapshot.optInt("deliveredToday", 0)
                        : 0,
                ledgerDeliveredOn(snapshot, today));
        long lastNotifyAt = Math.max(
                snapshot.optLong("lastNotifyAt", 0L),
                ledgerLastNotifyAt(snapshot));

        JSONArray scheduled = snapshot.optJSONArray("scheduled");
        if (scheduled != null) {
            for (int i = 0; i < scheduled.length(); i++) {
                JSONObject row = scheduled.optJSONObject(i);
                if (row == null) continue;
                long at = row.optLong("at", 0L);
                if (at > now && at - now <= PERIOD_MS) {
                    return decision(now, "skip", "recado_agendado_iminente", null, snapshot);
                }
            }
        }
        int dailyCap = snapshot.optInt("dailyCap", 0);
        if (dailyCap <= 0 || deliveredToday >= dailyCap) {
            return decision(now, "skip", "teto_atingido", null, snapshot);
        }
        if (lastNotifyAt > 0 && now - lastNotifyAt < MIN_GAP_MS) {
            return decision(now, "skip", "espacamento", null, snapshot);
        }
        for (Signal signal : signals) {
            if (isNovel(signal.fingerprint, history, now)) {
                return decision(now, "notify", "fato_novo", signal, snapshot);
            }
        }
        return decision(now, "skip",
                signals.isEmpty() ? "sem_sinal" : "sem_novidade_fato", null, snapshot);
    }
}
