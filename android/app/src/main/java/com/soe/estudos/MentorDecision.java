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
 * decideMentorNative) sobre o nucleo shared/mentorProactiveV2.ts: os 12
 * intents com os mesmos gates, fingerprint unico intent|assunto|faixa,
 * cooldown de 72h do mesmo fato (dias_parado nao fura pelo relogio),
 * orcamento unico entre worker, fila agendada e JS (teto com reserva dos
 * slots de hoje, gap, hora preferida, cooldown de ignore por intent),
 * pausa, silencio noturno (padrao 22h-7h), passthrough de intent
 * desconhecido/snapshot v1/velho (desconhecimento nunca e "motivo_morto",
 * mas teto/gap/novidade valem) e tom/forma de tratamento do snapshot
 * (sem apelido inventado).
 * Constantes espelham mentorProactiveV2.ts; paridade travada em
 * tests/mentorCaminhoFechado.test.ts e revisao manual deste arquivo.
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
    static final long SCHEDULED_MIN_GAP_MS = 30L * 60L * 1000L;
    static final long FACT_COOLDOWN_MS = 72L * 60L * 60L * 1000L;
    static final int DEFAULT_QUIET_START_HOUR = 22;
    static final int DEFAULT_QUIET_END_HOUR = 7;
    static final long DELIVERY_WINDOW_GRACE_MS = 45L * 60L * 1000L;
    static final long LESS_MIN_INTERVAL_MS = 7L * 24L * 60L * 60L * 1000L;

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
        String subject;
        String severityBand;
        double value;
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

    private static Signal signal(String intent, String subjectRaw, String severityBand,
                                 double value, double strength,
                                 String fact, String route, String label) {
        Signal signal = new Signal();
        signal.intent = intent;
        signal.subject = slug(subjectRaw);
        if (signal.subject.isEmpty()) signal.subject = "geral";
        signal.severityBand = severityBand;
        signal.fingerprint = intent + "|" + signal.subject + "|" + severityBand;
        signal.value = value;
        signal.strength = strength;
        signal.fact = fact;
        signal.route = route;
        signal.label = label;
        return signal;
    }

    // Faixas de severidade: mesmos limiares das funcoes mentor*Band do TS.
    private static String revisaoVencidaBand(int pending, int overdueDays) {
        return pending >= 10 || overdueDays >= 14 ? "critica"
                : pending >= 5 || overdueDays >= 7 ? "alta"
                : pending >= 2 || overdueDays >= 3 ? "media" : "baixa";
    }

    private static String revisaoVencendoBand(int count) {
        return count >= 5 ? "alta" : count >= 2 ? "media" : "baixa";
    }

    private static String provaProximaBand(int days) {
        return days <= 7 ? "critica" : days <= 14 ? "alta"
                : days <= 30 ? "media" : "baixa";
    }

    private static String erroRecorrenteBand(int count) {
        return count >= 6 ? "critica" : count >= 4 ? "alta"
                : count >= 3 ? "media" : "baixa";
    }

    private static String erroRetesteBand(int due, int overdueDays) {
        return due >= 8 || overdueDays >= 14 ? "critica"
                : due >= 4 || overdueDays >= 7 ? "alta"
                : due >= 2 ? "media" : "baixa";
    }

    private static String sequenciaRiscoBand(int current) {
        return current >= 30 ? "alta" : current >= 14 ? "media" : "baixa";
    }

    private static String diasParadoBand(int days) {
        return days >= 14 ? "critica" : days >= 7 ? "alta"
                : days >= 4 ? "media" : "baixa";
    }

    private static String tempoMateriaBand(double accuracy) {
        return accuracy <= 40 ? "alta" : accuracy <= 50 ? "media" : "baixa";
    }

    private static String simuladoBand(boolean below, double gap,
                                       boolean hasWeakestAccuracy,
                                       double weakestAccuracy) {
        if (below) {
            return gap >= 20 ? "critica" : gap >= 10 ? "alta"
                    : gap >= 0.01 ? "media" : "baixa";
        }
        return (hasWeakestAccuracy ? weakestAccuracy : 100) <= 35
                ? "alta" : "media";
    }

    private static String discursivaBand(boolean falling, int count,
                                         Integer daysSinceLast) {
        if (falling) return "alta";
        if (count == 0) return "media";
        int days = daysSinceLast == null ? 0 : daysSinceLast;
        return days >= 30 ? "alta" : days >= 14 ? "media" : "baixa";
    }

    private static String redacaoBand(int daysToExam) {
        return daysToExam <= 14 ? "alta" : daysToExam <= 30 ? "media" : "baixa";
    }

    private static String editalCoberturaBand(double coveragePercent) {
        return coveragePercent < 25 ? "critica"
                : coveragePercent < 40 ? "alta" : "media";
    }

    private static int bandRank(String band) {
        if ("critica".equals(band)) return 3;
        if ("alta".equals(band)) return 2;
        if ("media".equals(band)) return 1;
        if ("baixa".equals(band)) return 0;
        return -1;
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
            String discipline = clean(oldestRevision, "discipline");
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
                    !topic.isEmpty() ? topic
                            : !discipline.isEmpty() ? discipline : "fila",
                    revisaoVencidaBand(pending, overdueDays),
                    pending,
                    Math.min(1.0, 0.55 + pending / 40.0 + overdueDays / 30.0),
                    fact,
                    topicId > 0 ? "/revisions?topicId=" + topicId : "/revisions",
                    "Abrir revisões"));
        }
        if (dueTomorrow > 0 && tomorrowRow != null) {
            String topic = clean(tomorrowRow, "topic");
            String discipline = clean(tomorrowRow, "discipline");
            int topicId = tomorrowRow.optInt("topicId", 0);
            String fact = !topic.isEmpty()
                    ? topic + " vence amanhã ("
                            + plural(dueTomorrow, "revisão", "revisões")
                            + " no total). Revisar hoje segura a retenção."
                    : plural(dueTomorrow, "revisão vence", "revisões vencem") + " amanhã.";
            signals.add(signal(
                    "revisao_vencendo",
                    !topic.isEmpty() ? topic
                            : !discipline.isEmpty() ? discipline : "fila",
                    revisaoVencendoBand(dueTomorrow),
                    dueTomorrow,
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
                    weakName.isEmpty() ? "prova" : weakName,
                    provaProximaBand(daysToExam),
                    daysToExam,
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
            String discipline = clean(oldestRetest, "discipline");
            String place = !topic.isEmpty() ? topic : discipline;
            int errorId = oldestRetest.optInt("errorId", 0);
            int overdueDays = Math.max(0, dayDiff(clean(oldestRetest, "day"), today));
            String fact = !place.isEmpty()
                    ? plural(retestDue, "re-teste de erro vencido", "re-testes de erro vencidos")
                            + ", o mais antigo é de " + place
                            + ". Refaça essa questão e marque se acertou."
                    : plural(retestDue, "re-teste de erro vencido", "re-testes de erro vencidos")
                            + " no caderno. Refaça o mais antigo e marque se acertou.";
            signals.add(signal(
                    "erro_reteste",
                    place.isEmpty() ? "caderno" : place,
                    erroRetesteBand(retestDue, overdueDays),
                    retestDue,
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
                        patternPlace,
                        erroRecorrenteBand(count),
                        count,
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
                    "sequencia",
                    sequenciaRiscoBand(streakCurrent),
                    streakCurrent,
                    Math.min(0.85, 0.5 + streakCurrent / 40.0),
                    "Sua sequência está em " + plural(streakCurrent, "dia", "dias")
                            + " e hoje ainda não entrou estudo. Uma revisão curta mantém ela viva.",
                    "/revisions",
                    "Manter a sequência"));
        }
        if (!lastStudyDay.isEmpty() && !studiedToday) {
            int daysWithout = dayDiff(lastStudyDay, today);
            if (daysWithout >= 2) {
                String where = clean(snapshot, "diasParadoSubject");
                String fact = !where.isEmpty()
                        ? "Fora há " + plural(daysWithout, "dia", "dias")
                                + " e " + where + " segue esperando."
                        : "Fora há " + plural(daysWithout, "dia", "dias")
                                + ". Uma revisão curta hoje já recoloca o ritmo.";
                signals.add(signal(
                        "dias_parado",
                        where.isEmpty() ? "ritmo" : where,
                        diasParadoBand(daysWithout),
                        daysWithout,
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
                        weakest.isEmpty() ? "simulado" : weakest,
                        simuladoBand(below,
                                below ? cutoffPct - scorePct : 0,
                                hasWeakestAccuracy, weakestAccuracy),
                        scorePct,
                        below ? Math.min(0.92, 0.65 + (cutoffPct - scorePct) / 60.0) : 0.6,
                        fact,
                        "/mock-exams",
                        "Abrir simulados"));
            }
        }

        // Discursiva sem treino recente, ou nota em queda.
        boolean discursivaApplies = false;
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
            discursivaApplies = falling || stale;
            if (discursivaApplies) {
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
                            criterion.isEmpty() ? "discursiva" : criterion,
                            discursivaBand(falling, count, daysSinceLast),
                            daysSinceLast != null ? daysSinceLast : count,
                            falling ? 0.68 : 0.58,
                            fact,
                            "/question-session",
                            "Treinar discursiva"));
                } else {
                    discursivaApplies = false;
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
                    where.isEmpty() ? "edital" : where,
                    editalCoberturaBand(coverage),
                    coverage,
                    daysToExam <= 14 ? 0.9 : daysToExam <= 30 ? 0.78 : 0.62,
                    "Cobertura do edital em " + formatNumber(coverage) + "% a "
                            + plural(daysToExam, "dia", "dias") + " da prova."
                            + (!where.isEmpty() ? " Comece por " + where + "." : ""),
                    "/edital",
                    "Abrir o edital"));
        }

        // Tempo por materia: mesmo gate do nucleo v2 (muito tempo e
        // acerto baixo conhecido); tempo sozinho nao acusa nada.
        JSONObject tempo = snapshot.optJSONObject("tempoMateria");
        if (tempo != null) {
            String name = clean(tempo, "name");
            int minutes = tempo.optInt("minutes", 0);
            boolean hasAccuracy = hasNumber(tempo, "accuracy");
            double accuracy = hasAccuracy ? tempo.optDouble("accuracy", 0) : 0;
            if (!name.isEmpty() && minutes >= 90
                    && hasAccuracy && accuracy <= 60) {
                String fact = name + " levou " + plural(minutes, "minuto", "minutos")
                        + " e o acerto está em " + formatNumber(accuracy)
                        + "%. Tempo ali não é o gargalo; revisar onde o erro se repete rende mais.";
                signals.add(signal(
                        "tempo_materia",
                        name,
                        tempoMateriaBand(accuracy),
                        minutes,
                        Math.min(0.68, 0.48 + minutes / 1200.0
                                + (60 - accuracy) / 200.0),
                        fact,
                        "/question-errors",
                        "Revisar os erros"));
            }
        }

        // Redacao: mesmo gate do nucleo v2 (sem discursiva ativa, prova
        // dentro de 60 dias); nao duplica a discursiva.
        int essays = Math.max(0, snapshot.optInt("essays", 0));
        if (!discursivaApplies && essays > 0
                && daysToExam != null && daysToExam >= 0 && daysToExam <= 60) {
            String fact = plural(essays, "redação entregue", "redações entregues")
                    + " e faltam " + plural(daysToExam, "dia", "dias")
                    + " para a prova. A reescrita da última ensina mais que uma nova.";
            signals.add(signal(
                    "redacao",
                    "redacao",
                    redacaoBand(daysToExam),
                    essays,
                    daysToExam <= 14 ? 0.66 : daysToExam <= 30 ? 0.56 : 0.46,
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

    /** Fato entregue lido do ledger/historico (novo e legado). */
    private static final class DeliveredFact {
        String intent = "";
        String subject = "geral";
        String severityBand;
        Double value;
        long at;
    }

    /** Le fingerprint novo e legado (espelho de parseMentorFingerprint). */
    private static DeliveredFact parseFingerprint(String fingerprint) {
        DeliveredFact fact = new DeliveredFact();
        String[] parts = (fingerprint == null ? "" : fingerprint).split("\\|", -1);
        fact.intent = parts.length > 0 ? parts[0] : "";
        if (parts.length == 3 && bandRank(parts[2]) >= 0) {
            fact.subject = parts[1].isEmpty() ? "geral" : parts[1];
            fact.severityBand = parts[2];
            return fact;
        }
        String subject;
        switch (fact.intent) {
            case "prova_proxima":
            case "dias_parado":
                subject = parts.length > 2 ? parts[2] : "";
                break;
            case "sequencia_risco":
                subject = "sequencia";
                break;
            case "simulado":
            case "discursiva":
                subject = parts.length > 4 ? parts[4] : "";
                break;
            case "edital_cobertura":
                subject = parts.length > 3 ? parts[3] : "";
                break;
            case "redacao":
                subject = "redacao";
                break;
            default:
                subject = parts.length > 1 ? parts[1] : "";
        }
        if (subject.isEmpty()) {
            switch (fact.intent) {
                case "prova_proxima": subject = "prova"; break;
                case "dias_parado": subject = "ritmo"; break;
                case "simulado": subject = "simulado"; break;
                case "discursiva": subject = "discursiva"; break;
                case "edital_cobertura": subject = "edital"; break;
                case "revisao_vencida":
                case "revisao_vencendo": subject = "fila"; break;
                case "erro_reteste": subject = "caderno"; break;
                case "redacao": subject = "redacao"; break;
                case "tempo_materia": subject = "tempo"; break;
                default: subject = "geral";
            }
        }
        fact.subject = subject;
        return fact;
    }

    private static DeliveredFact deliveredFact(JSONObject row) {
        DeliveredFact fact = parseFingerprint(clean(row, "fingerprint"));
        String intent = clean(row, "intent");
        if (!intent.isEmpty()) fact.intent = intent;
        String subject = clean(row, "subject");
        if (!subject.isEmpty()) fact.subject = slug(subject);
        String band = clean(row, "severityBand");
        if (bandRank(band) >= 0) fact.severityBand = band;
        if (hasNumber(row, "value")) fact.value = row.optDouble("value", 0);
        fact.at = row.optLong("at", 0L);
        return fact;
    }

    /** Historico de novidade: ledger (fonte unica) + espelho, com dedupe. */
    private static List<DeliveredFact> effectiveHistory(JSONObject snapshot) {
        List<DeliveredFact> history = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        JSONObject ledger = snapshot == null ? null : snapshot.optJSONObject("ledger");
        JSONArray deliveries = ledger == null ? null : ledger.optJSONArray("deliveries");
        JSONArray legacy = snapshot == null ? null : snapshot.optJSONArray("history");
        for (JSONArray rows : new JSONArray[]{deliveries, legacy}) {
            if (rows == null) continue;
            for (int i = 0; i < rows.length(); i++) {
                JSONObject row = rows.optJSONObject(i);
                if (row == null) continue;
                String fingerprint = clean(row, "fingerprint");
                long at = row.optLong("at", 0L);
                if (fingerprint.isEmpty() || at <= 0) continue;
                if (!seen.add(fingerprint + "|" + at)) continue;
                history.add(deliveredFact(row));
            }
        }
        return history;
    }

    private static boolean valueJumped(Double previous, Double next) {
        if (previous == null || next == null) return false;
        double diff = Math.abs(next - previous);
        return diff >= 2 && diff >= 0.5 * Math.max(1, Math.abs(previous));
    }

    /**
     * Piora material que fura o cooldown (espelho de
     * isMentorMaterialWorsening): faixa pior ou salto de valor na direcao
     * que piora. dias_parado nunca fura pelo relogio.
     */
    private static boolean materialWorsening(DeliveredFact previous, Signal next) {
        if (!previous.intent.equals(next.intent)
                || !previous.subject.equals(next.subject)) return true;
        if ("dias_parado".equals(next.intent)) return false;
        if (previous.severityBand != null
                && bandRank(next.severityBand) > bandRank(previous.severityBand)) {
            return true;
        }
        if (!valueJumped(previous.value, next.value)) return false;
        if ("prova_proxima".equals(next.intent)
                || "edital_cobertura".equals(next.intent)) {
            return next.value < previous.value;
        }
        return next.value > previous.value;
    }

    private static long intentCooldownMs(JSONObject snapshot, String intent) {
        JSONObject record = snapshot == null
                ? null : snapshot.optJSONObject("intentCooldownMs");
        long learned = record == null ? 0L : record.optLong(intent, 0L);
        return Math.max(FACT_COOLDOWN_MS, learned);
    }

    /** Mesmo fato em cooldown de 72h (ou aprendido maior), sem piora material? */
    private static boolean signalIsNovel(JSONObject snapshot, Signal signal,
                                         List<DeliveredFact> history, long now) {
        DeliveredFact previous = null;
        for (DeliveredFact row : history) {
            if (!row.intent.equals(signal.intent)
                    || !row.subject.equals(signal.subject)) continue;
            if (previous == null || row.at > previous.at) previous = row;
        }
        if (previous == null) return true;
        if (now - previous.at >= intentCooldownMs(snapshot, signal.intent)) {
            return true;
        }
        return materialWorsening(previous, signal);
    }

    /** Fingerprint solto (passthrough) ainda em cooldown? */
    private static boolean fingerprintIsNovel(JSONObject snapshot, String fingerprint,
                                              List<DeliveredFact> history, long now) {
        DeliveredFact parsed = parseFingerprint(fingerprint);
        Signal signal = new Signal();
        signal.intent = parsed.intent;
        signal.subject = parsed.subject;
        signal.severityBand = parsed.severityBand;
        signal.value = 0;
        DeliveredFact previous = null;
        for (DeliveredFact row : history) {
            if (!row.intent.equals(signal.intent)
                    || !row.subject.equals(signal.subject)) continue;
            if (previous == null || row.at > previous.at) previous = row;
        }
        if (previous == null) return true;
        if (now - previous.at >= intentCooldownMs(snapshot, signal.intent)) {
            return true;
        }
        if (signal.severityBand != null && previous.severityBand != null
                && !"dias_parado".equals(signal.intent)
                && bandRank(signal.severityBand) > bandRank(previous.severityBand)) {
            return true;
        }
        return false;
    }

    /** Ignore aprendido calando este intent agora? */
    private static boolean intentInCooldown(JSONObject snapshot, String intent,
                                            List<DeliveredFact> history, long now) {
        JSONObject until = snapshot == null
                ? null : snapshot.optJSONObject("intentCooldownUntil");
        if (until != null && until.optLong(intent, 0L) > now) return true;
        long cooldownMs = intentCooldownMs(snapshot, intent);
        if (cooldownMs > FACT_COOLDOWN_MS) {
            long last = 0L;
            for (DeliveredFact row : history) {
                if (row.intent.equals(intent)) last = Math.max(last, row.at);
            }
            if (last > 0 && now - last < cooldownMs) return true;
        }
        return false;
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

    private static int deliveredToday(JSONObject snapshot, long now) {
        String today = localDay(now);
        return Math.max(
                today.equals(clean(snapshot, "deliveredDay"))
                        ? snapshot.optInt("deliveredToday", 0)
                        : 0,
                ledgerDeliveredOn(snapshot, today));
    }

    private static long lastNotifyAt(JSONObject snapshot,
                                     List<DeliveredFact> history) {
        long last = snapshot == null ? 0L : snapshot.optLong("lastNotifyAt", 0L);
        JSONObject ledger = snapshot == null ? null : snapshot.optJSONObject("ledger");
        if (ledger != null) last = Math.max(last, ledger.optLong("lastNotifyAt", 0L));
        for (DeliveredFact row : history) last = Math.max(last, row.at);
        return last;
    }


    private static long lastDeliveredForIntent(List<DeliveredFact> history,
                                               String intent) {
        long last = 0L;
        for (DeliveredFact row : history) {
            if (intent.equals(row.intent)) last = Math.max(last, row.at);
        }
        return last;
    }

    private static String intentControlBlock(JSONObject snapshot, String intent,
                                             List<DeliveredFact> history,
                                             long now) {
        if (snapshot == null || intent == null) return null;
        long last = lastDeliveredForIntent(history, intent);
        JSONObject controls = snapshot.optJSONObject("intentControls");
        JSONObject control = controls == null ? null : controls.optJSONObject(intent);
        if (control != null) {
            String mode = clean(control, "mode");
            if ("pausado".equals(mode)) return "intencao_pausada";
            if ("menos".equals(mode)) {
                long lessUntil = control.optLong("lessUntil", 0L);
                if (lessUntil <= 0 || lessUntil > now) {
                    if (last > 0 && now - last < LESS_MIN_INTERVAL_MS) {
                        return "menos_disso";
                    }
                }
            }
        }
        JSONObject fades = snapshot.optJSONObject("intentFade");
        JSONObject fade = fades == null ? null : fades.optJSONObject(intent);
        if (fade != null && !fade.optBoolean("routineBroken", false)) {
            int level = fade.optInt("level", 0);
            long minIntervalDays = fade.optLong("minIntervalDays", 0L);
            if (level > 0 && minIntervalDays > 0 && last > 0
                    && now - last < minIntervalDays * 86400000L) {
                return "rotina_estabilizada";
            }
        }
        return null;
    }

    private static String windowBlock(JSONObject snapshot, long now) {
        if (snapshot == null || !snapshot.has("deliveryWindows")
                || snapshot.isNull("deliveryWindows")) {
            return null;
        }
        JSONArray windows = snapshot.optJSONArray("deliveryWindows");
        if (windows == null) return null;
        Calendar day = Calendar.getInstance();
        day.setTimeInMillis(now);
        day.set(Calendar.HOUR_OF_DAY, 0);
        day.set(Calendar.MINUTE, 0);
        day.set(Calendar.SECOND, 0);
        day.set(Calendar.MILLISECOND, 0);
        long currentStart = -1L;
        for (int i = 0; i < windows.length() && i < 3; i++) {
            JSONObject window = windows.optJSONObject(i);
            if (window == null || !hasNumber(window, "hour")) continue;
            int hour = ((int) Math.round(window.optDouble("hour")) % 24 + 24) % 24;
            int minute = hasNumber(window, "minute")
                    ? (int) Math.round(window.optDouble("minute")) : 0;
            if (minute < 0 || minute > 59) continue;
            long start = day.getTimeInMillis()
                    + (hour * 60L + minute) * 60000L;
            if (now >= start && now < start + DELIVERY_WINDOW_GRACE_MS) {
                currentStart = start;
                break;
            }
        }
        if (currentStart < 0) return "fora_da_janela";
        for (DeliveredFact row : effectiveHistory(snapshot)) {
            if (row.at >= currentStart
                    && row.at < currentStart + DELIVERY_WINDOW_GRACE_MS) {
                return "janela_ja_usada";
            }
        }
        JSONObject ledger = snapshot.optJSONObject("ledger");
        JSONArray deliveries = ledger == null ? null : ledger.optJSONArray("deliveries");
        if (deliveries != null) {
            for (int i = 0; i < deliveries.length(); i++) {
                JSONObject row = deliveries.optJSONObject(i);
                if (row == null) continue;
                long at = row.optLong("at", 0L);
                if (at >= currentStart
                        && at < currentStart + DELIVERY_WINDOW_GRACE_MS) {
                    return "janela_ja_usada";
                }
            }
        }
        return null;
    }

    private static String intentSource(String intent) {
        if (intent == null) return "dados de estudo registrados";
        switch (intent) {
            case "revisao_vencida": return "fila de revisões vencidas";
            case "revisao_vencendo": return "revisões com vencimento próximo";
            case "sequencia_risco": return "registro de estudo dos últimos dias";
            case "erro_recorrente": return "caderno de erros";
            case "erro_reteste": return "re-testes vencidos do caderno de erros";
            case "tempo_materia": return "tempo de estudo e acerto por matéria";
            case "dias_parado": return "último dia com estudo registrado";
            case "redacao": return "redações entregues e data da prova";
            case "simulado": return "último simulado concluído";
            case "discursiva": return "treino de discursiva registrado";
            case "edital_cobertura": return "cobertura do edital ativo";
            case "prova_proxima": return "data da prova e acerto por matéria";
            case "checkin_semanal":
                return "estudo registrado na semana e plano que você definiu";
            default: return "dados de estudo registrados";
        }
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
            result.put("subject", signal == null ? JSONObject.NULL : signal.subject);
            result.put("severityBand",
                    signal == null ? JSONObject.NULL : signal.severityBand);
            result.put("value", signal == null ? JSONObject.NULL : signal.value);
            result.put("whyNow", signal == null ? JSONObject.NULL
                    : "Sinal de " + signal.intent.replace('_', ' ')
                    + " passou no portão nesta janela. O fato atual é: "
                    + signal.fact);
            result.put("source", signal == null ? JSONObject.NULL
                    : intentSource(signal.intent));
            result.put("delivered", false);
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
            DeliveredFact parsed = scheduledFingerprint == null
                    ? null : parseFingerprint(scheduledFingerprint);
            result.put("subject",
                    parsed == null ? JSONObject.NULL : parsed.subject);
            result.put("severityBand",
                    parsed == null || parsed.severityBand == null
                            ? JSONObject.NULL : parsed.severityBand);
            result.put("value", JSONObject.NULL);
            result.put("delivered", false);
        } catch (JSONException ignored) {
            // Decisao vazia e tratada como skip por quem chama.
        }
        return result;
    }

    /** Teto/gap/novidade do orcamento unico; null quando pode entregar. */
    private static JSONObject budgetBlock(JSONObject snapshot, long now,
                                          String scheduledFingerprint,
                                          boolean checkNovelty) {
        if (snapshot == null) return null;
        int dailyCap = snapshot.optInt("dailyCap", 0);
        if (dailyCap > 0 && deliveredToday(snapshot, now) >= dailyCap) {
            return decision(now, "skip", "teto_atingido", null, snapshot);
        }
        List<DeliveredFact> history = effectiveHistory(snapshot);
        long last = lastNotifyAt(snapshot, history);
        if (last > 0 && now - last < SCHEDULED_MIN_GAP_MS) {
            return decision(now, "skip", "espacamento", null, snapshot);
        }
        if (checkNovelty && scheduledFingerprint != null
                && !scheduledFingerprint.isEmpty()
                && !fingerprintIsNovel(snapshot, scheduledFingerprint, history, now)) {
            return decision(now, "skip", "sem_novidade_fato", null, snapshot);
        }
        return null;
    }

    /**
     * mode "periodic": worker de 30 em 30 min sob o orcamento unico (teto
     * menos reserva dos slots de hoje, gap, hora preferida, cooldown de
     * ignore, novidade de 72h). mode "scheduled": revalida o recado
     * agendado (motivo morto cala, fato mais forte troca, motivo vivo
     * entrega, intent desconhecido/snapshot v1/ausente/velho fazem
     * passthrough). Pausa, silencio, teto, gap e novidade valem nos dois.
     */
    static JSONObject decide(JSONObject snapshot, long now, String mode,
                             String scheduledIntent, String scheduledFingerprint) {
        return decide(snapshot, now, mode, scheduledIntent,
                scheduledFingerprint, 0L);
    }

    static JSONObject decide(JSONObject snapshot, long now, String mode,
                             String scheduledIntent, String scheduledFingerprint,
                             long scheduledAt) {
        if ("scheduled".equals(mode)) {
            long pausedUntil = snapshot == null ? 0L : snapshot.optLong("pausedUntil", 0L);
            if (pausedUntil > now) return decision(now, "skip", "pausado", null, snapshot);
            if (inQuietWindow(snapshot, now)) {
                return decision(now, "skip", "silencio_noturno", null, snapshot);
            }
            if (scheduledAt > 0 && now - scheduledAt > DELIVERY_WINDOW_GRACE_MS) {
                return decision(now, "skip", "expirado_suprimido", null, snapshot);
            }
            if (snapshot != null && scheduledIntent != null) {
                String controlBlock = intentControlBlock(snapshot,
                        scheduledIntent, effectiveHistory(snapshot), now);
                if (controlBlock != null) {
                    return decision(now, "skip", controlBlock, null, snapshot);
                }
                String blockedByWindow = windowBlock(snapshot, now);
                if (blockedByWindow != null) {
                    return decision(now, "skip", blockedByWindow, null, snapshot);
                }
            }
            if (snapshot == null) {
                return passthrough(now, "sem_snapshot_passthrough",
                        scheduledIntent, scheduledFingerprint);
            }
            if (snapshot.optInt("version", 0) == 1) {
                JSONObject block = budgetBlock(snapshot, now, scheduledFingerprint, true);
                return block != null ? block
                        : passthrough(now, "snapshot_v1_passthrough",
                                scheduledIntent, scheduledFingerprint);
            }
            long updatedAt = snapshot.optLong("updatedAt", 0L);
            if (updatedAt <= 0 || now - updatedAt > SNAPSHOT_MAX_AGE_MS) {
                JSONObject block = budgetBlock(snapshot, now, scheduledFingerprint, true);
                return block != null ? block
                        : passthrough(now, "snapshot_velho_passthrough",
                                scheduledIntent, scheduledFingerprint);
            }
            if (scheduledIntent == null || !KNOWN_INTENTS.contains(scheduledIntent)) {
                JSONObject block = budgetBlock(snapshot, now, scheduledFingerprint, true);
                return block != null ? block
                        : passthrough(now, "intent_desconhecido_passthrough",
                                scheduledIntent, scheduledFingerprint);
            }

            List<Signal> signals = buildSignals(snapshot, now);
            List<DeliveredFact> history = effectiveHistory(snapshot);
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
            if (intentInCooldown(snapshot, current.intent, history, now)) {
                return decision(now, "skip", "cooldown_intent", current, snapshot);
            }
            boolean sameSubject = true;
            if (scheduledFingerprint != null && !scheduledFingerprint.isEmpty()) {
                DeliveredFact parsed = parseFingerprint(scheduledFingerprint);
                sameSubject = parsed.intent.equals(current.intent)
                        && parsed.subject.equals(current.subject);
            }
            if (sameSubject && !signalIsNovel(snapshot, current, history, now)) {
                return decision(now, "skip", "sem_novidade_fato", current, snapshot);
            }
            JSONObject block = budgetBlock(snapshot, now, scheduledFingerprint, false);
            if (block != null) {
                try {
                    block.put("intent", current.intent);
                } catch (JSONException ignored) {
                    // Motivo ja esta no log; intent e detalhe.
                }
                return block;
            }
            Signal strongest = null;
            for (Signal signal : signals) {
                if (signal.intent.equals(current.intent)) continue;
                if (intentInCooldown(snapshot, signal.intent, history, now)) continue;
                if (intentControlBlock(snapshot, signal.intent, history, now)
                        != null) continue;
                if (!signalIsNovel(snapshot, signal, history, now)) continue;
                strongest = signal;
                break;
            }
            if (strongest != null) {
                double margin = "revisao_vencida".equals(strongest.intent)
                        ? 0.4 : 0.25;
                if (strongest.strength >= current.strength + margin) {
                    return decision(now, "swap", "sinal_mais_forte", strongest, snapshot);
                }
            }
            return decision(now, "deliver", "motivo_vivo", current, snapshot);
        }

        // Periodic.
        if (snapshot == null) return decision(now, "skip", "sem_snapshot", null, null);
        long pausedUntil = snapshot.optLong("pausedUntil", 0L);
        if (pausedUntil > now) return decision(now, "skip", "pausado", null, snapshot);
        if (snapshot.optInt("version", 0) == 1) {
            return decision(now, "skip", "snapshot_v1", null, snapshot);
        }
        long updatedAt = snapshot.optLong("updatedAt", 0L);
        if (updatedAt <= 0 || now - updatedAt > SNAPSHOT_MAX_AGE_MS) {
            return decision(now, "skip", "snapshot_velho", null, snapshot);
        }
        if (inQuietWindow(snapshot, now)) {
            return decision(now, "skip", "silencio_noturno", null, snapshot);
        }
        String blockedByWindow = windowBlock(snapshot, now);
        if (blockedByWindow != null) {
            return decision(now, "skip", blockedByWindow, null, snapshot);
        }

        List<Signal> signals = buildSignals(snapshot, now);
        List<DeliveredFact> history = effectiveHistory(snapshot);
        String today = localDay(now);
        int delivered = deliveredToday(snapshot, now);
        long last = lastNotifyAt(snapshot, history);

        JSONArray scheduled = snapshot.optJSONArray("scheduled");
        int reservedToday = 0;
        if (scheduled != null) {
            for (int i = 0; i < scheduled.length(); i++) {
                JSONObject row = scheduled.optJSONObject(i);
                if (row == null) continue;
                long at = row.optLong("at", 0L);
                if (at > now && at - now <= PERIOD_MS) {
                    return decision(now, "skip", "recado_agendado_iminente", null, snapshot);
                }
                if (at > now && today.equals(localDay(at))) reservedToday++;
            }
        }
        int dailyCap = snapshot.optInt("dailyCap", 0);
        if (dailyCap <= 0 || delivered >= dailyCap) {
            return decision(now, "skip", "teto_atingido", null, snapshot);
        }
        if (delivered + reservedToday >= dailyCap) {
            return decision(now, "skip", "reserva_agendado", null, snapshot);
        }
        if (last > 0 && now - last < MIN_GAP_MS) {
            return decision(now, "skip", "espacamento", null, snapshot);
        }
        // Fato ja agendado para hoje e do slot planejado: o worker nao
        // entrega antes o mesmo fato e mata o slot por novidade.
        Set<String> reservedFacts = new HashSet<>();
        if (scheduled != null) {
            for (int i = 0; i < scheduled.length(); i++) {
                JSONObject row = scheduled.optJSONObject(i);
                if (row == null) continue;
                long at = row.optLong("at", 0L);
                if (at > now && today.equals(localDay(at))) {
                    String fingerprint = clean(row, "fingerprint");
                    reservedFacts.add(fingerprint.isEmpty()
                            ? clean(row, "intent") : fingerprint);
                    reservedFacts.add(clean(row, "intent"));
                }
            }
        }
        List<Signal> novel = new ArrayList<>();
        boolean cooled = false;
        String controlBlock = null;
        for (Signal signal : signals) {
            if (reservedFacts.contains(signal.fingerprint)
                    || reservedFacts.contains(signal.intent)) continue;
            if (intentInCooldown(snapshot, signal.intent, history, now)) {
                cooled = true;
                continue;
            }
            String blocked = intentControlBlock(snapshot, signal.intent,
                    history, now);
            if (blocked != null) {
                if (controlBlock == null) controlBlock = blocked;
                continue;
            }
            if (signalIsNovel(snapshot, signal, history, now)) novel.add(signal);
        }
        if (novel.isEmpty()) {
            return decision(now, "skip",
                    controlBlock != null ? controlBlock
                            : cooled ? "cooldown_intent"
                            : signals.isEmpty() ? "sem_sinal" : "sem_novidade_fato",
                    null, snapshot);
        }
        if (hasNumber(snapshot, "preferredHour")) {
            int preferredHour = (int) Math.round(snapshot.optDouble("preferredHour", 0));
            Calendar calendar = Calendar.getInstance();
            calendar.setTimeInMillis(now);
            if (calendar.get(Calendar.HOUR_OF_DAY) < preferredHour) {
                for (Signal signal : novel) {
                    if ("critica".equals(signal.severityBand)) {
                        return decision(now, "notify", "fato_novo", signal, snapshot);
                    }
                }
                return decision(now, "skip", "aguardando_hora_preferida",
                        novel.get(0), snapshot);
            }
        }
        return decision(now, "notify", "fato_novo", novel.get(0), snapshot);
    }
}
