import {
  markNoticeRead,
  recordNotices,
  type Notice,
} from "./notificationInbox";

const KEY = "soe-scheduled-notice-metadata";
type ScheduledNotice = Notice & { systemId: number };

function readScheduled(): ScheduledNotice[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function trackScheduled(rows: ScheduledNotice[]) {
  try {
    const tracked = new Map(readScheduled().map((row) => [row.id, row]));
    rows.forEach((row) => tracked.set(row.id, row));
    localStorage.setItem(
      KEY,
      JSON.stringify([...tracked.values()].slice(-200)),
    );
  } catch {
    // Preserva o lembrete do sistema se o log local falhar.
  }
}

export function observeLocalNotices() {
  let stopped = false;
  const listeners: Array<{ remove(): Promise<void> }> = [];
  let readDelivered: (() => void) | undefined;
  const refresh = () => {
    if (document.visibilityState !== "hidden") readDelivered?.();
  };

  void import("@capacitor/local-notifications")
    .then(async ({ LocalNotifications }) => {
      if (stopped) return;
      const recordDelivered = (
        notification: { id: number; title: string; body: string },
        read = false,
      ) => {
        if (stopped) return;
        const matches = readScheduled().filter(
          (row) =>
            row.systemId === notification.id &&
            row.title === notification.title &&
            row.body === notification.body &&
            row.at <= Date.now() + 30_000,
        );
        const match = matches.sort((a, b) => b.at - a.at)[0];
        if (match) {
          recordNotices([{ ...match, read }]);
          if (read) markNoticeRead(match.id);
        }
      };
      readDelivered = () => {
        void LocalNotifications.getDeliveredNotifications()
          .then((result) =>
            result.notifications.forEach((row) => recordDelivered(row)),
          )
          .catch(() => undefined);
      };
      const onReceive = await LocalNotifications.addListener(
        "localNotificationReceived",
        recordDelivered,
      );
      if (stopped) {
        void onReceive.remove();
        return;
      }
      listeners.push(onReceive);
      const onTap = await LocalNotifications.addListener(
        "localNotificationActionPerformed",
        ({ notification }) => recordDelivered(notification, true),
      );
      if (stopped) {
        void onTap.remove();
        return;
      }
      listeners.push(onTap);
      refresh();
    })
    .catch(() => undefined);

  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", refresh);
  const timer = setInterval(refresh, 30_000);
  return () => {
    stopped = true;
    clearInterval(timer);
    window.removeEventListener("focus", refresh);
    document.removeEventListener("visibilitychange", refresh);
    listeners.forEach((listener) => void listener.remove());
  };
}
