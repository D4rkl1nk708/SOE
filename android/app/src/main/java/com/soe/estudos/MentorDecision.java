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
 * intents, fingerprint unico intent|assunto|faixa e tom/forma de
 * tratamento do snapshot (sem apelido inventado).
 *
 * Ordem do dono: sem cooldown, sem silencio noturno, sem teto diario,
 * sem gap, sem janela de entrega, sem fade e sem menos-disso por
 * intervalo. O Mentor fala a hora que quiser e quanto quiser (recado
 * das 3h entrega; o aluno le de manha). O unico portao de vontade e a
 * pausa explicita do aluno (pausedUntil e intent pausado). Fora isso,
 * so cala motivo morto no recado agendado e snapshot ausente/v1/velho
 * no worker periodico; intent desconhecido/snapshot v1/velho no
 * agendado fazem passthrough (desconhecimento nunca e "motivo_morto").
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

    /** Intent/assunto/faixa lidos de um fingerprint (novo ou legado). */
    private static final class DeliveredFact {
        String intent = "";
        String subject = "geral";
        String severityBand;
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

    /**
     * Pausa explicita do aluno para este intent: unico controle que cala.
     * "menos", fade e qualquer aprendizado de ignore nao sao portao.
     */
    private static boolean intentPaused(JSONObject snapshot, String intent) {
        if (snapshot == null || intent == null) return false;
        JSONObject controls = snapshot.optJSONObject("intentControls");
        JSONObject control = controls == null ? null : controls.optJSONObject(intent);
        return control != null && "pausado".equals(clean(control, "mode"));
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
                    + " ativo agora. O fato atual é: "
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

    /**
     * mode "periodic": worker de 30 em 30 min; havendo sinal nao pausado,
     * notifica o mais forte, a qualquer hora e sem limite de quantidade
     * (o mesmo fato pode repetir no proximo despertar). mode "scheduled":
     * revalida o recado agendado (motivo morto cala, fato mais forte
     * troca, motivo vivo entrega, intent desconhecido/snapshot
     * v1/ausente/velho fazem passthrough). So a pausa explicita do aluno
     * (geral ou do intent) cala nos dois modos.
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
            if (intentPaused(snapshot, scheduledIntent)) {
                return decision(now, "skip", "intencao_pausada", null, snapshot);
            }
            if (snapshot == null) {
                return passthrough(now, "sem_snapshot_passthrough",
                        scheduledIntent, scheduledFingerprint);
            }
            if (snapshot.optInt("version", 0) == 1) {
                return passthrough(now, "snapshot_v1_passthrough",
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
            Signal strongest = null;
            for (Signal signal : signals) {
                if (signal.intent.equals(current.intent)) continue;
                if (intentPaused(snapshot, signal.intent)) continue;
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

        List<Signal> signals = buildSignals(snapshot, now);
        for (Signal signal : signals) {
            if (!intentPaused(snapshot, signal.intent)) {
                return decision(now, "notify", "fato_novo", signal, snapshot);
            }
        }
        return decision(now, "skip",
                signals.isEmpty() ? "sem_sinal" : "intencao_pausada",
                null, snapshot);
    }
}
