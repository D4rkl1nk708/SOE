/**
 * Auditoria local do Mentor: "por que ele calou neste dia?".
 *
 * Lê somente os turnos já gravados (sem rede, sem abrir o banco na mão) e
 * imprime:
 *   - contagem por sinal de `sem_fato` e `sem_acao`;
 *   - histograma de `skipReason`;
 *   - a trilha agregada, item por item.
 *
 * Uso:
 *   DATA_DIR=/caminho/da/base npm run audit:mentor -- 2026-12-10
 *
 * Sem argumento, usa o dia local de hoje. O caminho é somente leitura.
 */
import { buildMentorAuditDay } from "../server/mentorAuditBuild";
import { loadMentorAuditBase } from "../server/mentorAuditSource";
import { localDayFrom, localDayISO } from "../shared/localDay";

const dir = String(process.env.DATA_DIR || "").trim();
if (!dir) {
  // A base nunca é inventada: ela é a pasta de dados do próprio SOE, a que
  // guarda o soe.sqlite (ou o banco JSON legado). O comando sai pronto para
  // copiar, com o dia no fim.
  console.error(
    [
      "Falta DATA_DIR: aponte para a pasta de dados do SOE (onde fica o soe.sqlite).",
      "Exemplo no Linux/macOS:",
      '  DATA_DIR="$HOME/.config/soe" npm run audit:mentor -- 2026-12-10',
      "Exemplo no Windows (PowerShell):",
      '  $env:DATA_DIR="$env:APPDATA\\soe"; npm run audit:mentor -- 2026-12-10',
      "Sem o dia no fim, ele audita o dia local de hoje.",
    ].join("\n"),
  );
  process.exit(1);
}

const arg = String(process.argv[2] || "").trim();
const day = arg || localDayISO();
if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
  console.error(`Dia inválido: "${day}". Use YYYY-MM-DD.`);
  process.exit(1);
}

const requested = String(process.env.SOE_STORAGE || "").toLowerCase();
const driver =
  requested === "sqlite" || requested === "json" ? requested : "auto";
const { db, driver: usedDriver } = loadMentorAuditBase(dir, driver);
const user = db.users[0];
if (!user) {
  console.error("Base sem usuário: nada para auditar.");
  process.exit(1);
}
const turns = (db.mentorTurn ?? []).filter(
  (turn) => turn.userId === user.id && localDayFrom(turn.at) === day,
);
const audit = buildMentorAuditDay(turns, day);
console.log(
  JSON.stringify(
    {
      base: dir,
      driver: usedDriver,
      userId: user.id,
      ...audit,
    },
    null,
    2,
  ),
);
