export type NoticeSource = "mentor" | "review" | "dou";
export type Notice = {
  id: string;
  source: NoticeSource;
  title: string;
  body: string;
  at: number;
  read?: boolean;
  messageId?: string;
};

export const INBOX_EVENT = "soe:notifications";
const STORAGE_KEY = "soe-local-notifications-v1";
const LIMIT = 100;
const sources: NoticeSource[] = ["mentor", "review", "dou"];

function isNotice(value: unknown): value is Notice {
  if (!value || typeof value !== "object") return false;
  const row = value as Notice;
  return (
    typeof row.id === "string" &&
    sources.includes(row.source) &&
    typeof row.title === "string" &&
    typeof row.body === "string" &&
    Number.isFinite(row.at)
  );
}

export function readInbox(): Notice[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(rows) ? rows.filter(isNotice) : [];
  } catch {
    return [];
  }
}

function write(rows: Notice[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(rows.slice(0, LIMIT)));
    window.dispatchEvent(new Event(INBOX_EVENT));
  } catch {
    // A indisponibilidade da central não impede avisos do sistema.
  }
}

export function recordNotices(incoming: unknown[]) {
  const current = readInbox();
  const byId = new Map(current.map((row) => [row.id, row]));
  let changed = false;
  for (const row of incoming) {
    if (!isNotice(row)) continue;
    const saved = byId.get(row.id);
    if (!saved) {
      byId.set(row.id, row);
      changed = true;
    } else if (
      row.messageId &&
      row.messageId !== saved.messageId &&
      (!saved.messageId || saved.messageId.startsWith("n-"))
    ) {
      byId.set(row.id, { ...saved, messageId: row.messageId });
      changed = true;
    }
  }
  if (changed) write([...byId.values()].sort((a, b) => b.at - a.at));
}

export function markNoticeRead(id?: string) {
  write(
    readInbox().map((row) =>
      id == null || row.id === id ? { ...row, read: true } : row,
    ),
  );
}

export function noticeRoute(item: Notice) {
  if (item.source === "review") return "/revisions";
  if (item.source === "dou") return "/profile#dou";
  return item.messageId
    ? `/mentor?m=${encodeURIComponent(item.messageId)}`
    : "/mentor";
}
