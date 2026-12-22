import { describe, expect, it } from "vitest";
import {
  addCandidateThought,
  applyInsightOp,
  createEpisodeNote,
  effectiveMotivation,
  episodeNotesForError,
  episodeNotesForTopic,
  evolveEpisodeNote,
  hashSnapshot,
  heatScore,
  invalidateIfSnapshotChanged,
  isInsightUsable,
  isReflectionCacheValid,
  makeReflectionCache,
  parseCandidateThoughts,
  rankCandidateThoughts,
  rankEpisodeNotesByHeat,
  rankInsights,
  recordEpisodeNoteAccess,
  serializeCandidateThoughts,
  setCandidateThoughtStatus,
  stableStringify,
  validateInsightOnHeldOut,
  type Insight,
} from "@shared/mentorReflection";

const NOW = new Date(2026, 11, 22, 10, 0, 0).getTime();
const DAY = 24 * 60 * 60 * 1000;

function addInsight(insights: Insight[] = []): Insight[] {
  const result = applyInsightOp(
    insights,
    {
      type: "ADD",
      id: "ins-1",
      text: "erra atos quando a questão mistura revogação e anulação",
      topic: "atos administrativos",
      sourceEpisodeIds: ["ep-1", "ep-2"],
    },
    NOW,
  );
  expect(result.applied).toBe(true);
  return result.insights;
}

describe("mentorReflection C5: insights votados com fonte", () => {
  it("insight sem episódio-fonte não nasce", () => {
    const result = applyInsightOp(
      [],
      { type: "ADD", id: "x", text: "achismo", sourceEpisodeIds: [] },
      NOW,
    );
    expect(result.applied).toBe(false);
    expect(result.reason).toBe("missing_source");
    expect(result.insights).toEqual([]);

    const unknown = applyInsightOp(
      [],
      { type: "ADD", id: "x", text: "achismo", sourceEpisodeIds: ["ep-9"] },
      NOW,
      new Set(["ep-1"]),
    );
    expect(unknown.applied).toBe(false);
    expect(unknown.reason).toBe("unknown_source");
  });

  it("UPVOTE com episódio sobe confiança e vincula a fonte", () => {
    const insights = addInsight();
    const before = insights[0].confidence;
    const result = applyInsightOp(
      insights,
      { type: "UPVOTE", id: "ins-1", episodeId: "ep-3" },
      NOW + DAY,
    );
    expect(result.applied).toBe(true);
    expect(result.insight!.confidence).toBeGreaterThan(before);
    expect(result.insight!.sourceEpisodeIds).toContain("ep-3");
    expect(result.insight!.history.map((event) => event.op)).toEqual([
      "ADD",
      "UPVOTE",
    ]);
  });

  it("evidência contrária derruba confiança e refuta sem apagar", () => {
    let insights = addInsight();
    const initial = insights[0].confidence;
    insights = applyInsightOp(
      insights,
      { type: "DOWNVOTE", id: "ins-1", episodeId: "ep-4" },
      NOW + DAY,
    ).insights;
    expect(insights[0].confidence).toBeLessThan(initial);
    expect(insights[0].status).toBe("candidate");

    insights = applyInsightOp(
      insights,
      { type: "DOWNVOTE", id: "ins-1", episodeId: "ep-5" },
      NOW + 2 * DAY,
    ).insights;
    expect(insights[0].status).toBe("refuted");
    // Refutado continua registrado e ordenável — não some nem é silenciado.
    expect(rankInsights(insights)).toHaveLength(1);
    expect(isInsightUsable(insights[0])).toBe(false);
  });

  it("EDIT exige episódio, guarda texto anterior e volta a candidato", () => {
    let insights = addInsight();
    insights = validateInsightOnHeldOut(
      insights,
      "ins-1",
      [{ id: "ep-h1", at: NOW, supports: ["ins-1"] }],
      NOW + DAY,
    ).insights;
    expect(insights[0].status).toBe("validated");

    const semFonte = applyInsightOp(
      insights,
      { type: "EDIT", id: "ins-1", text: "novo", episodeId: "" },
      NOW + 2 * DAY,
    );
    expect(semFonte.applied).toBe(false);

    const edited = applyInsightOp(
      insights,
      {
        type: "EDIT",
        id: "ins-1",
        text: "erra atos só sob pressão de tempo",
        episodeId: "ep-6",
      },
      NOW + 2 * DAY,
    );
    expect(edited.applied).toBe(true);
    expect(edited.insight!.status).toBe("candidate");
    expect(edited.insight!.validation).toBeNull();
    const editEvent = edited.insight!.history.at(-1)!;
    expect(editEvent.op).toBe("EDIT");
    expect(editEvent.previousText).toContain("revogação");
  });
});

describe("mentorReflection C6: validação em episódios retidos", () => {
  it("só vale depois de sustentação em episódio fora das fontes", () => {
    const insights = addInsight();
    expect(isInsightUsable(insights[0])).toBe(false);

    // Fonte não conta como retido: ep-1 é fonte, não validação.
    const soFonte = validateInsightOnHeldOut(
      insights,
      "ins-1",
      [{ id: "ep-1", at: NOW, supports: ["ins-1"] }],
      NOW + DAY,
    );
    expect(soFonte.applied).toBe(false);
    expect(soFonte.reason).toBe("no_held_out_evidence");
    expect(soFonte.insights[0].status).toBe("candidate");

    const validado = validateInsightOnHeldOut(
      insights,
      "ins-1",
      [
        { id: "ep-h1", at: NOW, supports: ["ins-1"] },
        { id: "ep-h2", at: NOW, supports: ["ins-1"] },
        { id: "ep-h3", at: NOW, contradicts: ["ins-1"] },
      ],
      NOW + DAY,
    );
    expect(validado.applied).toBe(true);
    expect(validado.supports).toBe(2);
    expect(validado.contradicts).toBe(1);
    expect(validado.insight!.status).toBe("validated");
    expect(isInsightUsable(validado.insight!)).toBe(true);
    expect(validado.insight!.validation!.heldOutEpisodeIds).toEqual([
      "ep-h1",
      "ep-h2",
      "ep-h3",
    ]);
  });

  it("contradição retida maior ou igual refuta o insight", () => {
    const insights = addInsight();
    const result = validateInsightOnHeldOut(
      insights,
      "ins-1",
      [
        { id: "ep-h1", at: NOW, supports: ["ins-1"] },
        { id: "ep-h2", at: NOW, contradicts: ["ins-1"] },
        { id: "ep-h3", at: NOW, contradicts: ["ins-1"] },
      ],
      NOW + DAY,
    );
    expect(result.insight!.status).toBe("refuted");
    expect(isInsightUsable(result.insight!)).toBe(false);
  });
});

describe("mentorReflection C7: hash de snapshot e invalidação", () => {
  it("hash é estável à ordem das chaves e muda com o conteúdo", () => {
    const a = { topics: [{ id: 1, mastery: 0.5 }], streak: 3 };
    const b = { streak: 3, topics: [{ mastery: 0.5, id: 1 }] };
    expect(hashSnapshot(a)).toBe(hashSnapshot(b));
    expect(stableStringify(a)).toBe(stableStringify(b));
    expect(hashSnapshot({ ...a, streak: 4 })).not.toBe(hashSnapshot(a));
  });

  it("cache vale no mesmo snapshot e invalida em mudança relevante", () => {
    const snapshot = { mastery: 0.5, clock: NOW };
    const cache = makeReflectionCache(snapshot, ["candidato"], NOW, [
      "mastery",
    ]);
    expect(isReflectionCacheValid(cache, snapshot, ["mastery"])).toBe(true);
    // Mudança fora das chaves relevantes não invalida.
    expect(
      isReflectionCacheValid(cache, { mastery: 0.5, clock: NOW + DAY }, [
        "mastery",
      ]),
    ).toBe(true);

    const changed = invalidateIfSnapshotChanged(
      cache,
      { mastery: 0.7, clock: NOW },
      ["mastery"],
    );
    expect(changed.valid).toBe(false);
    expect(changed.cache).toBeNull();
    expect(changed.reason).toBe("snapshot_changed");

    const kept = invalidateIfSnapshotChanged(cache, snapshot, ["mastery"]);
    expect(kept.valid).toBe(true);
    expect(kept.cache!.value).toEqual(["candidato"]);
  });
});

describe("mentorReflection C2: nota de episódio com bruto imutável", () => {
  it("liga a tópico/erro e só o derivado evolui", () => {
    const note = createEpisodeNote({
      id: "note-1",
      episodeId: "ep-1",
      rawText: "marcou B; gabarito D",
      at: NOW,
      topic: "atos administrativos",
      errorKind: "confusao-conceitual",
    });
    const evolved = evolveEpisodeNote(
      note,
      { tags: ["revogação"], linkedEpisodeIds: ["ep-2"] },
      NOW + DAY,
    );
    expect(evolved.applied).toBe(true);
    expect(evolved.note.raw).toBe(note.raw);
    expect(evolved.note.raw.text).toBe("marcou B; gabarito D");
    expect(evolved.note.derived.tags).toEqual(["revogação"]);
    expect(evolved.note.derived.revision).toBe(1);
    expect(Object.isFrozen(note.raw)).toBe(true);

    const attack = evolveEpisodeNote(
      note,
      { raw: { text: "reescrito" } } as never,
      NOW + DAY,
    );
    expect(attack.applied).toBe(false);
    expect(attack.reason).toBe("raw_immutable");
    expect(attack.note.raw.text).toBe("marcou B; gabarito D");

    expect(episodeNotesForTopic([note], "atos administrativos")).toHaveLength(
      1,
    );
    expect(episodeNotesForError([note], "confusao-conceitual")).toHaveLength(1);
    expect(episodeNotesForTopic([note], "licitações")).toHaveLength(0);
  });
});

describe("mentorReflection C4: heat ordena sem deletar/silenciar", () => {
  it("nota quente vem antes e a fria continua na lista", () => {
    const fria = createEpisodeNote({
      id: "fria",
      episodeId: "ep-fria",
      rawText: "antiga",
      at: NOW - 90 * DAY,
    });
    let quente = createEpisodeNote({
      id: "quente",
      episodeId: "ep-quente",
      rawText: "recente",
      at: NOW - DAY,
      linkedEpisodeIds: ["ep-1", "ep-2"],
    });
    quente = recordEpisodeNoteAccess(quente, NOW);
    quente = recordEpisodeNoteAccess(quente, NOW);

    const ranked = rankEpisodeNotesByHeat([fria, quente], NOW);
    expect(ranked).toHaveLength(2);
    expect(ranked[0].note.id).toBe("quente");
    expect(ranked[1].note.id).toBe("fria");
    expect(ranked[0].heat).toBeGreaterThan(ranked[1].heat);
    // Acesso mexe só no derivado; bruto intacto.
    expect(quente.raw.text).toBe("recente");
    expect(quente.derived.accessCount).toBe(2);
    expect(
      heatScore(
        {
          accessCount: 0,
          lastAccessedAt: null,
          linkedCount: 0,
          createdAt: NOW,
        },
        NOW,
      ),
    ).toBeGreaterThan(0);
  });
});

describe("mentorReflection A10: pensamentos candidatos persistentes", () => {
  it("ordena por motivação sem limiar de silêncio", () => {
    let thoughts = addCandidateThought(
      [],
      {
        id: "t-baixa",
        text: "revisar atos",
        evidenceIds: ["ep-1"],
        motivation: 0,
      },
      NOW,
    ).thoughts;
    thoughts = addCandidateThought(
      thoughts,
      {
        id: "t-alta",
        text: "simulado de atos",
        evidenceIds: ["ep-2"],
        motivation: 0.9,
      },
      NOW,
    ).thoughts;

    const ranked = rankCandidateThoughts(thoughts, NOW);
    // Motivação zero não some: fica por último, continua candidato.
    expect(ranked.map((entry) => entry.thought.id)).toEqual([
      "t-alta",
      "t-baixa",
    ]);
  });

  it("pensamento antigo sobe com o envelhecimento, sem morrer de fome", () => {
    const antigo = addCandidateThought(
      [],
      { id: "antigo", text: "x", evidenceIds: ["ep-1"], motivation: 0.1 },
      NOW - 60 * DAY,
    ).thought!;
    const novo = addCandidateThought(
      [],
      { id: "novo", text: "y", evidenceIds: ["ep-2"], motivation: 0.5 },
      NOW,
    ).thought!;
    expect(effectiveMotivation(antigo, NOW)).toBeGreaterThan(
      effectiveMotivation(novo, NOW),
    );
    expect(rankCandidateThoughts([novo, antigo], NOW)[0].thought.id).toBe(
      "antigo",
    );
  });

  it("sem evidência não nasce; persiste em JSON ida e volta", () => {
    const semEvidencia = addCandidateThought(
      [],
      { id: "z", text: "achismo", evidenceIds: [], motivation: 1 },
      NOW,
    );
    expect(semEvidencia.applied).toBe(false);
    expect(semEvidencia.reason).toBe("missing_evidence");

    let thoughts = addCandidateThought(
      [],
      {
        id: "t1",
        text: "revisar atos",
        topic: "atos administrativos",
        evidenceIds: ["ep-1"],
        motivation: 0.4,
      },
      NOW,
    ).thoughts;
    thoughts = setCandidateThoughtStatus(thoughts, "t1", "delivered");
    const restored = parseCandidateThoughts(
      serializeCandidateThoughts(thoughts),
    );
    expect(restored).toEqual(thoughts);
    // Entregue sai dos pendentes, mas continua no registro persistido.
    expect(rankCandidateThoughts(restored, NOW)).toHaveLength(0);
    expect(restored).toHaveLength(1);
    expect(parseCandidateThoughts("não é json")).toEqual([]);
  });
});
