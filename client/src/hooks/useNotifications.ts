import { recordNotices } from "@/lib/notificationInbox";
import { trackScheduled } from "@/lib/observeLocalNotices";
import { useEffect } from "react";
import { formatDateForDb } from "@shared/scheduling";
import { localDayISO, localDaysBetween } from "@shared/localDay";
import { Capacitor } from "@capacitor/core";
import { isRevisionDuePending } from "@shared/pendingCounts";
import { trpc } from "@/lib/trpc";

const isAndroid = Capacitor.isNativePlatform();
let scheduling = false;
const revisionChannel = "soe_revisions";
const revisionTitles = new Set(["Revisões pendentes", "Lembrete de revisão", "Disciplina esquecida"]);

export function useNotifications() {
  const { data: stats } = trpc.dashboard.getStats.useQuery(undefined, {
    enabled: isAndroid,
    staleTime: 1000 * 60 * 60, // 1 hour cache
  });

  const { data: revisions } = trpc.revision.list.useQuery(undefined, {
    enabled: isAndroid,
    staleTime: 1000 * 60 * 30,
  });

  useEffect(() => {
    if (!isAndroid || !stats || !revisions) return;
    scheduleRevisionNotifications(revisions, stats?.disciplineStats as any[]);
  }, [stats, revisions]);
}

async function scheduleRevisionNotifications(
  revisions: any,
  disciplineStats: any[],
) {
  if (scheduling) return;
  scheduling = true;
  try {
    const { LocalNotifications } =
      await import("@capacitor/local-notifications");

    const permResult = await LocalNotifications.requestPermissions();
    if (permResult.display !== "granted") return;

    const today = new Date();
    const todayStr = localDayISO(today);
    const notifKey = `notif_scheduled_${todayStr}`;

    // Only schedule once per day
    if (localStorage.getItem(notifKey)) return;

    // Cancel previous pending notifications to avoid duplicates
    const pending = await LocalNotifications.getPending();
    const oldRevisions = pending.notifications.filter(row =>
      row.extra?.source === "review" ||
      (row.id >= 1000 && row.id < 1100 && revisionTitles.has(row.title))
    );
    if (oldRevisions.length > 0) {
      await LocalNotifications.cancel({ notifications: oldRevisions });
    }

    const notifications: any[] = [];
    let id = 1000;

    // 1. Pending revisions today notification (at 8am)
    // Revisão não tem campo `status`: concluída/ignorada são os booleanos
    // `completed`/`ignored`. Filtrar por status contava também as já
    // feitas — a definição única mora em shared/pendingCounts.
    const pendingRevisions = Array.isArray(revisions)
      ? revisions.filter((r: any) => isRevisionDuePending(r, todayStr))
      : [];

    if (pendingRevisions.length > 0) {
      const scheduleAt = new Date(today);
      scheduleAt.setHours(8, 0, 0, 0);
      if (scheduleAt > today) {
        notifications.push({
          id: id++,
          title: "Revisões pendentes",
          body: `Você tem ${pendingRevisions.length} revisão(ões) para fazer hoje. Não deixe acumular!`,
          schedule: { at: scheduleAt },
          sound: "default",
          smallIcon: "ic_stat_icon",
          channelId: revisionChannel,
          extra: { source: "review" },
        });
      }

      // Evening reminder at 19h if still have pending
      const eveningAt = new Date(today);
      eveningAt.setHours(19, 0, 0, 0);
      if (eveningAt > today) {
        notifications.push({
          id: id++,
          title: "Lembrete de revisão",
          body: `Ainda tem ${pendingRevisions.length} revisão(ões) para hoje. Que tal revisar agora?`,
          schedule: { at: eveningAt },
          sound: "default",
          smallIcon: "ic_stat_icon",
          channelId: revisionChannel,
          extra: { source: "review" },
        });
      }
    }

    // 2. Discipline neglect reminders
    if (disciplineStats) {
      const neglected = disciplineStats
        .filter((disc: any) => {
          const topics = disc.topics || [];
          const latest = topics
            .map((t: any) => t.studyDate || "")
            .filter(Boolean)
            .sort()
            .reverse()[0];
          if (!latest) return false;
          // latest é YYYY-MM-DD (dia local); new Date() leria UTC e
          // adiantava a contagem em 1 dia no horário de Brasília.
          const days = localDaysBetween(latest, todayStr);
          return days >= 7;
        })
        .sort((a: any, b: any) => {
          const aLatest =
            (a.topics || [])
              .map((t: any) => t.studyDate || "")
              .filter(Boolean)
              .sort()
              .reverse()[0] || "";
          const bLatest =
            (b.topics || [])
              .map((t: any) => t.studyDate || "")
              .filter(Boolean)
              .sort()
              .reverse()[0] || "";
          return aLatest.localeCompare(bLatest);
        })
        .slice(0, 1)[0];

      if (neglected) {
        const topics = neglected.topics || [];
        const latest = topics
          .map((t: any) => t.studyDate || "")
          .filter(Boolean)
          .sort()
          .reverse()[0];
        const days = localDaysBetween(latest, todayStr);
        const notifAt = new Date(today);
        notifAt.setHours(10, 30, 0, 0);
        if (notifAt > today) {
          notifications.push({
            id: id++,
            title: "Disciplina esquecida",
            body: `Você não estuda ${neglected.name} há ${days} dias. Que tal revisar hoje?`,
            schedule: { at: notifAt },
            sound: "default",
            smallIcon: "ic_stat_icon",
            channelId: revisionChannel,
          extra: { source: "review" },
          });
        }
      }
    }

    if (notifications.length > 0) {
      // Ensure channel exists on Android
      try {
        await LocalNotifications.createChannel({
          id: "soe_revisions",
          name: "Revisões SOE",
          description: "Lembretes de revisão e estudo",
          importance: 4,
          visibility: 1,
          sound: "default",
          vibration: true,
        });
      } catch {
        /* channel may already exist */
      }

      trackScheduled(notifications.map(({ id, title, body, schedule }) => ({
        id: `review:${id}:${schedule.at.getTime()}`, systemId: id,
        source: "review", title, body, at: schedule.at.getTime(),
      })));
      await LocalNotifications.schedule({ notifications });
    }
    localStorage.setItem(notifKey, "1");
  } catch (e) {
    // Fallback: Web Notifications API
    try {
      if (!("Notification" in window)) return;
      const permission = await Notification.requestPermission();
      if (permission !== "granted") return;

      const today = new Date();
      const todayStr = localDayISO(today);
      const key = `notif_web_${todayStr}`;
      if (localStorage.getItem(key)) return;

      const pendingCount = Array.isArray(revisions)
        ? revisions.filter((r: any) => isRevisionDuePending(r, todayStr)).length
        : 0;

      if (pendingCount > 0) {
        new Notification("Revisões pendentes — SOE", {
          body: `Você tem ${pendingCount} revisão(ões) para fazer hoje!`,
          icon: "/favicon.ico",
          tag: "soe-revisions",
        });
        recordNotices([{ id: `review-web:${todayStr}`, source: "review",
          title: "Revisões pendentes — SOE",
          body: `Você tem ${pendingCount} revisão(ões) para fazer hoje!`, at: Date.now() }]);
        localStorage.setItem(key, "1");
      }
    } catch {
      /* silently fail */
    }
  } finally {
    scheduling = false;
  }
}
