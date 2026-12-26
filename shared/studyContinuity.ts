import { z } from "zod";

const MAX_CONFLICT_CHOICES = 10;
const choice = z.string().min(1).max(2);
const answer = z.object({
  chosen: choice,
  correct: z.boolean().optional(),
  attemptId: z.string().max(100).optional(),
});
export const portableDraftSchema = z.object({
  id: z.string().min(1).max(100),
  mode: z.enum(["train", "mock"]),
  ids: z.array(z.string().min(1).max(300)).min(1).max(1000),
  index: z.number().int().min(0).max(999),
  answers: z.record(z.string().max(300), answer),
  skipped: z.array(z.string().max(300)).max(1000).optional(),
  retryIds: z.array(z.string().max(300)).max(1000).optional(),
  kind: z
    .enum(["treino", "revisao", "avulsa", "caderno", "recuperacao"])
    .optional(),
  version: z.string().max(100).optional(),
  startedAt: z.number().int().positive().optional(),
  duration: z.number().int().positive().max(1440).optional(),
  negative: z.boolean().optional(),
  cleared: z.array(z.string().max(300)).max(1000).optional(),
  choiceOrder: z
    .record(z.string().max(300), z.array(choice).max(12))
    .optional(),
  keyHashes: z.record(z.string().max(300), z.string().max(128)).optional(),
  recorte: z
    .object({
      orgao: z.string(),
      cargo: z.string(),
      ano: z.string(),
      concurso: z.string(),
    })
    .optional(),
  resolutions: z
    .record(z.string().max(300), z.object({ answer, at: z.iso.datetime() }))
    .optional(),
  conflicts: z
    .record(
      z.string().max(300),
      z.array(answer).min(2).max(MAX_CONFLICT_CHOICES),
    )
    .optional(),
});
export type PortableDraft = z.infer<typeof portableDraftSchema>;

export const bankLinkSchema = z.object({
  discipline: z.string().min(1).max(255),
  topic: z.string().min(1).max(500),
});
export type BankEditalLink = z.infer<typeof bankLinkSchema>;

const stamp = z.iso.datetime();
const draftEnvelope = z.object({
  changed: stamp,
  value: portableDraftSchema.nullable(),
  closedId: z.string().max(100).optional(),
  device: z.string().max(100).optional(),
});
const linkEnvelope = z.object({
  changed: stamp,
  value: bankLinkSchema.nullable(),
});
const examEnvelope = z.object({
  changed: stamp,
  value: z.object({
    total: z.number().int().min(1).max(200),
    minutes: z.number().int().min(1).max(1440),
    format: z.enum(["", "certo_errado", "multipla_escolha"]),
    banca: z.string().max(100),
    negative: z.boolean(),
  }),
});
export const continuityUpdateSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("draft"),
    key: z.enum(["train", "mock"]),
    entry: draftEnvelope,
  }),
  z.object({
    type: z.literal("link"),
    key: z.string().min(1).max(500),
    entry: linkEnvelope,
  }),
  z.object({
    type: z.literal("exam"),
    key: z.string().min(1).max(500),
    entry: examEnvelope,
  }),
]);
export type ContinuityUpdate = z.infer<typeof continuityUpdateSchema>;

export type StudyContinuity = {
  drafts?: Partial<Record<"train" | "mock", z.infer<typeof draftEnvelope>>>;
  links?: Record<string, z.infer<typeof linkEnvelope>>;
  exams?: Record<string, z.infer<typeof examEnvelope>>;
};

function mergeDraft(
  current: PortableDraft,
  next: PortableDraft,
  sameDevice: boolean,
): PortableDraft {
  const answers = { ...current.answers, ...next.answers };
  const conflicts = { ...current.conflicts, ...next.conflicts };
  const resolutions = { ...current.resolutions };
  for (const [id, resolution] of Object.entries(next.resolutions ?? {})) {
    if (!resolutions[id] || resolutions[id].at <= resolution.at)
      resolutions[id] = resolution;
  }
  const cleared = new Set(next.cleared);
  for (const id of next.ids) {
    if (sameDevice && cleared.has(id)) {
      delete answers[id];
      delete conflicts[id];
      delete resolutions[id];
      continue;
    }
    const resolved = resolutions[id];
    const left = current.answers[id],
      right = next.answers[id];
    if (resolved) {
      answers[id] = resolved.answer;
      delete conflicts[id];
    } else if (!sameDevice && left && right && left.chosen !== right.chosen) {
      const choices = new Map(
        (conflicts[id] ?? []).map((item) => [item.chosen, item]),
      );
      choices.set(left.chosen, left);
      choices.set(right.chosen, right);
      conflicts[id] = [...choices.values()].slice(0, MAX_CONFLICT_CHOICES);
    }
  }
  return { ...next, answers, conflicts, resolutions };
}

export function mergeStudyContinuity(
  left: StudyContinuity = {},
  right: StudyContinuity = {},
): StudyContinuity {
  const drafts = { ...left.drafts };
  const links = { ...left.links };
  for (const key of ["train", "mock"] as const) {
    const a = drafts[key];
    const parsed = draftEnvelope.safeParse(right.drafts?.[key]);
    if (!parsed.success) continue;
    const b = parsed.data;
    if (!a) {
      drafts[key] = b;
      continue;
    }
    const [older, newer] = a.changed <= b.changed ? [a, b] : [b, a];
    if (!older.value && older.closedId && older.closedId === newer.value?.id) {
      drafts[key] = older;
    } else if (
      older.value &&
      newer.value &&
      older.value.id === newer.value.id
    ) {
      drafts[key] = {
        ...newer,
        value: mergeDraft(
          older.value,
          newer.value,
          Boolean(older.device && older.device === newer.device),
        ),
      };
    } else drafts[key] = newer;
  }
  for (const [key, raw] of Object.entries(right.links ?? {})) {
    const parsed = linkEnvelope.safeParse(raw);
    if (!parsed.success) continue;
    const entry = parsed.data;
    if (Object.hasOwn(links, key) && links[key].changed > entry.changed)
      continue;
    Object.defineProperty(links, key, {
      value: entry,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  const exams = { ...left.exams };
  for (const [id, raw] of Object.entries(right.exams ?? {})) {
    const checked = examEnvelope.safeParse(raw);
    if (
      checked.success &&
      (!Object.hasOwn(exams, id) || exams[id].changed <= checked.data.changed)
    ) {
      Object.defineProperty(exams, id, {
        value: checked.data,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return { drafts, links, exams };
}

export function applyContinuityUpdate(
  current: StudyContinuity | undefined,
  update: ContinuityUpdate,
) {
  return mergeStudyContinuity(
    current,
    update.type === "draft"
      ? { drafts: { [update.key]: update.entry } }
      : update.type === "link"
        ? { links: { [update.key]: update.entry } }
        : { exams: { [update.key]: update.entry } },
  );
}
