import { beforeEach, describe, expect, it } from "vitest";
import {
  markNoticeRead,
  noticeRoute,
  readInbox,
  recordNotices,
  type Notice,
} from "@/lib/notificationInbox";

const mentor: Notice = {
  id: "native-mentor:42",
  source: "mentor",
  title: "Mentor SOE",
  body: "Revise suas respostas.",
  at: 10,
  messageId: "42",
};
describe("central de avisos", () => {
  beforeEach(() => localStorage.clear());

  it("mantém a leitura quando o Android devolve o mesmo recado", () => {
    recordNotices([mentor]);
    markNoticeRead(mentor.id);
    recordNotices([mentor, { ...mentor, id: "dou:11", source: "dou", at: 11 }]);
    expect(readInbox().map((row) => [row.id, Boolean(row.read)])).toEqual([
      ["dou:11", false],
      [mentor.id, true],
    ]);
    markNoticeRead();
    expect(readInbox().every((row) => row.read)).toBe(true);
  });

  it("abre somente rotas internas e ignora registros inválidos", () => {
    recordNotices([null, { ...mentor, source: "externo" }, mentor]);
    expect(readInbox()).toEqual([mentor]);
    expect(noticeRoute(mentor)).toBe("/mentor?m=42");
    expect(noticeRoute({ ...mentor, source: "review" })).toBe("/revisions");
    expect(noticeRoute({ ...mentor, source: "dou" })).toBe("/profile#dou");
  });
});
