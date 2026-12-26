import { readFile } from "node:fs/promises";

const files = process.argv.slice(2);
if (!files.length) {
  console.error(
    "Uso: node scripts/group-question-reports.mjs relato1.json relato2.json",
  );
  process.exit(1);
}
const grouped = new Map();
for (const file of files) {
  const document = JSON.parse(await readFile(file, "utf8"));
  if (
    document.format !== "soe-question-maintenance" ||
    !Array.isArray(document.reports)
  ) {
    throw new Error("Exporte os relatos pelo painel de manutenção do SOE.");
  }
  for (const row of document.reports) {
    if (
      typeof row.questionId !== "string" ||
      !["quebrada", "gabarito", "outro"].includes(row.reason)
    )
      continue;
    const key = JSON.stringify([row.questionId, row.bankVersion, row.reason]);
    const previous = grouped.get(key);
    const summary = previous ?? {
      questionId: row.questionId,
      bankVersion: row.bankVersion ?? null,
      reason: row.reason,
      fonteProvaUrl: row.fonteProvaUrl ?? null,
      fonteGabaritoUrl: row.fonteGabaritoUrl ?? null,
      reports: 0,
    };
    summary.reports++;
    summary.fonteProvaUrl ??= row.fonteProvaUrl;
    summary.fonteGabaritoUrl ??= row.fonteGabaritoUrl;
    grouped.set(key, summary);
  }
}
console.log(
  JSON.stringify(
    [...grouped.values()].sort((a, b) => b.reports - a.reports),
    null,
    2,
  ),
);
