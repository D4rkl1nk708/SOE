import { useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import { Bell, CalendarClock, Newspaper, Sparkles } from "lucide-react";
import { Link } from "wouter";
import {
  MentorBeat,
  requestMentorNotificationPermission,
} from "@/lib/mentorBeat";
import {
  INBOX_EVENT,
  markNoticeRead,
  noticeRoute,
  readInbox,
  recordNotices,
} from "@/lib/notificationInbox";
import { observeLocalNotices } from "@/lib/observeLocalNotices";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog";

const icons = { mentor: Sparkles, review: CalendarClock, dou: Newspaper };
const labels = {
  mentor: "Mentor IA",
  review: "Revisões",
  dou: "Diário Oficial",
};

export function NotificationBell() {
  const [rows, setRows] = useState(readInbox);
  const unseen = rows.filter((row) => !row.read).length;
  const [permission, setPermission] = useState<"granted" | "disabled" | null>(
    null,
  );
  const native = Capacitor.isNativePlatform();
  const checkPermission = () => {
    if (native) {
      void LocalNotifications.checkPermissions()
        .then(({ display }) =>
          setPermission(display === "granted" ? "granted" : "disabled"),
        )
        .catch(() => setPermission(null));
    } else if (typeof Notification !== "undefined") {
      setPermission(
        Notification.permission === "granted" ? "granted" : "disabled",
      );
    }
  };

  useEffect(() => {
    const refresh = () => setRows(readInbox());
    window.addEventListener(INBOX_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(INBOX_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);

  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) checkPermission();
      }}
    >
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label={
            unseen ? `Notificações, ${unseen} não lidas` : "Notificações"
          }
          className="relative grid h-11 w-10 shrink-0 place-items-center rounded-xl text-muted-foreground hover:text-foreground md:h-8 md:w-8"
        >
          <Bell size={17} aria-hidden />
          {unseen > 0 && (
            <span
              aria-hidden
              className="absolute right-1 top-1 size-2 rounded-full bg-primary ring-2 ring-background md:right-1"
            />
          )}
        </button>
      </DialogTrigger>
      <DialogContent className="max-w-lg gap-0 overflow-hidden rounded-[18px] bg-card p-0">
        <header className="space-y-1 border-b border-border px-4 py-4 pr-14">
          <DialogTitle className="text-base">Notificações</DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            Avisos do SOE registrados neste aparelho.
          </DialogDescription>
          {permission === "disabled" && (
            <div className="mt-2 text-xs text-muted-foreground">
              <p>
                Os avisos no sistema estão desativados. Os recados do Mentor
                continuam na conversa.
              </p>
              {native && (
                <button
                  type="button"
                  onClick={() =>
                    void requestMentorNotificationPermission().then(
                      checkPermission,
                    )
                  }
                  className="min-h-11 text-sm text-primary underline"
                >
                  Permitir avisos no Android
                </button>
              )}
            </div>
          )}
        </header>
        <div className="max-h-[min(55dvh,450px)] overflow-y-auto px-2 py-2">
          {rows.length === 0 && (
            <p className="px-3 py-6 text-sm text-muted-foreground">
              Nenhum aviso registrado ainda.
            </p>
          )}
          {rows.map((row) => {
            const Icon = icons[row.source];
            return (
              <DialogClose asChild key={row.id}>
                <Link
                  href={noticeRoute(row)}
                  onClick={() => markNoticeRead(row.id)}
                  className="flex items-start gap-3 rounded-xl px-2.5 py-3 text-left hover:bg-secondary/70"
                >
                  <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                    <Icon size={17} aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-sm font-semibold">
                      {!row.read && (
                        <span
                          className="size-1.5 rounded-full bg-primary"
                          aria-label="Não lida"
                        />
                      )}
                      {row.title}
                    </span>
                    <span className="block break-words text-xs leading-relaxed text-muted-foreground">
                      {row.body}
                    </span>
                    <span className="mt-1 block text-[11px] text-muted-foreground">
                      {labels[row.source]} ·{" "}
                      {new Date(row.at).toLocaleString("pt-BR", {
                        dateStyle: "short",
                        timeStyle: "short",
                      })}
                    </span>
                  </span>
                </Link>
              </DialogClose>
            );
          })}
        </div>
        {unseen > 0 && (
          <button
            type="button"
            onClick={() => markNoticeRead()}
            className="min-h-11 border-t border-border px-4 text-left text-xs font-medium text-primary"
          >
            Marcar todas como lidas
          </button>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Uma assinatura por app, mesmo quando o CSS esconde um dos cabeçalhos. */
export function NotificationInboxSync() {
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let stopped = false;
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      void MentorBeat.getNotificationInbox()
        .then((result) => {
          if (!stopped) recordNotices(result.notices);
        })
        .catch(() => undefined);
    };
    const stopLocal = observeLocalNotices();
    refresh();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    const timer = setInterval(refresh, 30_000);
    return () => {
      stopped = true;
      stopLocal();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  return null;
}
