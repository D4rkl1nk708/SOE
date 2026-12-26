import { nanoid } from "nanoid";
import { useCallback, useEffect, useRef } from "react";
import { trpc } from "@/lib/trpc";
import { bankKey } from "@/lib/bankOwner";
import { readJson, writeJson } from "@/lib/safeStorage";
import {
  applyContinuityUpdate,
  type ContinuityUpdate,
  type PortableDraft,
} from "@shared/studyContinuity";

type PendingDraft = Extract<ContinuityUpdate, { type: "draft" }>;
const STORAGE_KEY = "soe-portable-draft-pending";
const read = (userId: number) =>
  readJson<PendingDraft[]>(bankKey(STORAGE_KEY, userId), []);

const instance = nanoid();
function draftDevice(userId: number) {
  const key = bankKey("soe-portable-draft-device", userId);
  const existing = readJson<string>(key, "");
  if (existing) return existing;
  writeJson(key, instance);
  return instance;
}

export function includePendingDrafts(json: string, userId: number | undefined) {
  if (!userId) return json;
  const pending = read(userId);
  if (!pending.length) return json;
  const snapshot = JSON.parse(json);
  const user = snapshot.users?.find(
    (entry: { id: number }) => entry.id === userId,
  );
  if (!user) return json;
  user.settings ||= {};
  user.settings.studyContinuity = pending.reduce(
    (data, update) => applyContinuityUpdate(data, update),
    user.settings.studyContinuity,
  );
  return JSON.stringify(snapshot);
}

export function usePortableDrafts(mode: "train" | "mock") {
  const utils = trpc.useUtils();
  const userId = trpc.auth.me.useQuery().data?.id;
  const { data } = trpc.dashboard.getStats.useQuery();
  const lastRequested = useRef<string | undefined>(undefined);
  const inFlight = useRef<Promise<unknown>>(Promise.resolve());
  const envelope = data?.settings?.studyContinuity?.drafts?.[mode];
  const flush = useCallback(
    (direct?: PendingDraft) => {
      if (!userId) return;
      inFlight.current = inFlight.current.then(async () => {
        const entry =
          read(userId).find((pending) => pending.key === mode) ?? direct;
        if (!entry) return;
        try {
          const studyContinuity =
            await utils.client.study.updateContinuity.mutate(entry);
          writeJson(
            bankKey(STORAGE_KEY, userId),
            read(userId).filter(
              (pending) =>
                pending.key !== mode ||
                pending.entry.changed !== entry.entry.changed,
            ),
          );
          utils.dashboard.getStats.setData(undefined, (old) =>
            old
              ? {
                  ...old,
                  settings: { ...old.settings, studyContinuity },
                }
              : old,
          );
        } catch {
          lastRequested.current = undefined;
        }
      });
    },
    [mode, userId, utils],
  );

  useEffect(() => {
    const retry = () => flush();
    retry();
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [flush]);

  const save = useCallback(
    (value: PortableDraft | null, closedId?: string) => {
      if (!userId) return;
      const fingerprint = JSON.stringify([value, closedId]);
      if (fingerprint === lastRequested.current) return;
      lastRequested.current = fingerprint;
      const entry: PendingDraft = {
        type: "draft",
        key: mode,
        entry: {
          changed: new Date().toISOString(),
          value,
          closedId,
          device: draftDevice(userId),
        },
      };
      const pending = [
        ...read(userId).filter((value) => value.key !== mode),
        entry,
      ];
      const queued = writeJson(bankKey(STORAGE_KEY, userId), pending);
      flush(queued ? undefined : entry);
    },
    [flush, mode, userId],
  );
  return { draft: envelope?.value, save };
}
