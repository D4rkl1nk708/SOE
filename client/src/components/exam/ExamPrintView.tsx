/**
 * v6.9.17 — Caderno de prova e folha de respostas no padrão de banca.
 *
 * Este componente é o que vira PDF (botão de impressão do Simulado): folha de
 * rosto com instruções numeradas e ficha técnica, caderno dividido por área de
 * conhecimento com numeração contínua, e folha de respostas destacável em duas
 * variantes — A–E (Cesgranrio) e C/E com EM BRANCO (Cebraspe).
 *
 * Regras que valem para o arquivo inteiro:
 * - o HTML exportado (Electron `examPdf.save` e o WebView do Android) não
 *   carrega o `index.css`: por isso o CSS de impressão viaja dentro do próprio
 *   componente, em `EXAM_PRINT_CSS`. O `index.css` repete as regras que valem
 *   para a pré-visualização e para o `window.print()` do navegador.
 * - a numeração impressa é a posição no caderno (1..N), nunca `question.number`
 *   — a geração numera por disciplina e o caderno não pode reiniciar a contagem.
 * - nada aqui usa estado nem tRPC: o componente é puro de propósito, para poder
 *   ser renderizado no servidor (tests/examPrint.test.tsx).
 */

import {
  EXAM_AREA_LABELS,
  groupByExamArea,
  type ExamArea,
} from "@shared/examAreas";

export type ExamPrintMode = "multiple" | "cebraspe";

export type ExamPrintAlternative = { letter: string; text: string };

export type ExamPrintQuestion = {
  id: string;
  /** Número vindo da geração — usado só como fallback; o caderno renumera. */
  number?: number;
  disciplineId: number;
  disciplineName: string;
  topicName?: string;
  statement: string;
  alternatives: ExamPrintAlternative[];
  correctAnswer: string;
  explanation?: string;
};

export type ExamPrintBlueprintItem = {
  disciplineId: number;
  disciplineName: string;
  count: number;
};

export type ExamPrintViewProps = {
  title: string;
  mode: ExamPrintMode;
  questions: ExamPrintQuestion[];
  blueprint: ExamPrintBlueprintItem[];
  includeKey?: boolean;
  orgao?: string;
  cargo?: string;
  banca?: string;
  edital?: string;
  examDate?: string;
  year?: number;
  /** Id do simulado: a ficha e o rodapé mostram o hash curto dele. */
  examId?: string;
};

const LETTERS = ["A", "B", "C", "D", "E"] as const;
const SHEET_BLOCK_SIZE = 25;

/**
 * Código curto de conferência do simulado: dois hashes de 32 bits do id em
 * base 36-alike, no formato ABCD-1234. Determinístico, sem dependência.
 */
export function examCode(seed: string): string {
  const input = String(seed || "soe");
  const alphabet = "0123456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  let first = 0x811c9dc5;
  let second = 0x1f2e3d4c;

  for (let index = 0; index < input.length; index += 1) {
    const charCode = input.charCodeAt(index);
    first = ((first ^ charCode) * 16777619) >>> 0;
    second = ((second + charCode * (index + 7)) ^ (second >>> 3)) >>> 0;
  }

  const encode = (value: number) => {
    let rest = value >>> 0;
    let out = "";
    for (let index = 0; index < 4; index += 1) {
      out = alphabet[rest % alphabet.length] + out;
      rest = Math.floor(rest / alphabet.length);
    }
    return out;
  };

  return `${encode(first)}-${encode(second)}`;
}

function pad(value: number, size = 2) {
  return String(value).padStart(size, "0");
}

function modeLabel(mode: ExamPrintMode) {
  return mode === "cebraspe" ? "CERTO/ERRADO (C/E)" : "MÚLTIPLA ESCOLHA (A–E)";
}

function formatDate(value?: string) {
  if (value && value.trim()) return value.trim();
  return new Date().toLocaleDateString("pt-BR");
}

/** Instruções da folha de rosto, numeradas de 01 a 13 como no caderno da banca. */
export function examInstructions(mode: ExamPrintMode, total: number): string[] {
  const common = [
    `Este caderno contém ${total} ${total === 1 ? "item" : "itens"} e uma folha de respostas destacável. Confira se todas as páginas estão presentes e legíveis.`,
    "Não destaque as folhas deste caderno: a folha de respostas é a última página e só deve ser separada na entrega.",
    "O tempo total de prova inclui a marcação da folha de respostas; reserve os últimos minutos para preenchê-la.",
    "Ao terminar, entregue o caderno e a folha de respostas ao fiscal da sala.",
    "Assine a lista de presença e a folha de respostas com caneta esferográfica de tinta preta.",
    "É proibido o uso de qualquer equipamento eletrônico durante a prova; mantenha-os desligados e guardados.",
    "É vedada a comunicação entre candidatos, bem como a consulta a material não autorizado.",
    "Não é permitido consultar o gabarito nem levar o caderno antes do tempo mínimo de permanência.",
    "Em caso de dúvida sobre o comando do item, ele prevalece sobre qualquer outra orientação deste caderno.",
  ];

  const specific =
    mode === "cebraspe"
      ? [
          "Para cada item, marque C se julgar o item CERTO e E se julgar o item ERRADO.",
          "Um erro anula um acerto: o resultado é o número de acertos menos o de erros.",
          "Item deixado EM BRANCO não penaliza, mas também não soma ponto algum.",
          "Marque apenas um campo por item; assinalar C e E no mesmo item anula o item.",
        ]
      : [
          "Cada item tem cinco alternativas — (A), (B), (C), (D) e (E) — e apenas uma delas está correta.",
          "Marque somente uma alternativa por item; marcação dupla anula o item.",
          "Cubra toda a bolha da alternativa escolhida na folha de respostas; rasura invalida a marcação.",
          "Respostas assinaladas fora dos círculos, ou a lápis, não são consideradas pela leitura óptica.",
        ];

  return [...common, ...specific];
}

export const EXAM_PRINT_CSS = `
@page {
  size: A4 portrait;
  margin: 12mm;
  /* Rodapé com contador de páginas: motores que implementam caixas de margem
     (WeasyPrint/Prince) imprimem aqui. O Chromium ignora esta caixa e recebe as
     mesmas páginas pelo rodapé nativo do PDF (displayHeaderFooter no Electron). */
  @bottom-center {
    content: "Página " counter(page) " de " counter(pages);
    font-family: Arial, Helvetica, sans-serif;
    font-size: 7pt;
    color: #333;
  }
}

.exam-print {
  font-family: Arial, Helvetica, sans-serif;
  font-size: 10pt;
  line-height: 1.35;
  color: #111;
  background: #fff;
}

.exam-print * { box-sizing: border-box; }

/* Cabeçalho e rodapé correntes: position fixed repete em toda página impressa. */
/* Cabeçalho e rodapé correntes: um elemento com position fixed é repetido pelo
   Chromium em toda página, mas ancorado na caixa de conteúdo — ele cai em cima
   do primeiro bloco de cada página e não aceita deslocamento para dentro da
   margem. A estrutura que repete de verdade (Chromium, WebView do Android e
   qualquer motor de impressão) é a tabela: o thead de uma tabela paginada se
   repete no alto de cada página e o tfoot, no pé, ambos dentro do fluxo — sem
   sobreposição. Por isso o caderno, o gabarito e a folha de respostas são cada
   um uma table.exam-flow. */
.exam-flow {
  width: 100%;
  border-collapse: collapse;
}

.exam-flow > thead > tr > td,
.exam-flow > tbody > tr > td,
.exam-flow > tfoot > tr > td {
  padding: 0;
  vertical-align: top;
}

.exam-flow > thead > tr > td {
  padding-bottom: 2.5mm;
  border-bottom: 0.6pt solid #111;
}

.exam-flow > tfoot > tr > td {
  padding-top: 1.5mm;
  border-top: 0.6pt solid #111;
}

.exam-run-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8mm;
  font-size: 7.5pt;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.exam-run-foot {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8mm;
  font-size: 7pt;
  color: #333;
}

.exam-section { padding-top: 0; padding-bottom: 0; }
.exam-cover { page-break-after: always; }
.exam-key, .exam-answer-sheet { page-break-before: always; }

/* ── Folha de rosto ─────────────────────────────────────────────────────── */
.exam-cover-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10mm;
  border-top: 3pt solid #111;
  padding-top: 4mm;
}

.exam-kicker {
  margin: 0;
  font-size: 7.5pt;
  letter-spacing: 0.18em;
  text-transform: uppercase;
}

.exam-title {
  margin: 3mm 0 1.5mm;
  font-size: 23pt;
  line-height: 1.1;
  letter-spacing: -0.01em;
}

.exam-subtitle {
  margin: 0;
  font-size: 12.5pt;
  font-weight: 700;
}

.exam-cover-simulado {
  margin: 2mm 0 0;
  font-size: 10pt;
  letter-spacing: 0.02em;
  color: #333;
}

.exam-cover-meta {
  display: flex;
  flex-direction: column;
  gap: 1.2mm;
  min-width: 55mm;
  text-align: right;
  font-size: 8.5pt;
  line-height: 1.4;
}

.exam-cover-meta b { text-transform: uppercase; letter-spacing: 0.04em; }

.exam-rules {
  margin-top: 7mm;
  padding: 4mm 6mm 5mm;
  border: 1pt solid #111;
}

.exam-rules-title {
  margin: 0 0 3mm;
  font-size: 10.5pt;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-align: center;
}

.exam-rules-list { margin: 0; padding: 0; list-style: none; }

.exam-rule {
  display: flex;
  gap: 3mm;
  margin: 0 0 1.6mm;
  font-size: 9pt;
  line-height: 1.4;
  break-inside: avoid;
}

.exam-rule-num { flex: 0 0 7mm; font-weight: 700; }

.exam-rule-text { flex: 1 1 auto; }

.exam-ficha {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 8mm;
  margin-top: 6mm;
  padding: 4mm 6mm;
  border: 0.8pt solid #111;
}

.exam-ficha-heading {
  grid-column: 1 / -1;
  margin: 0 0 1mm;
  font-size: 8pt;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

.exam-ficha-row {
  display: flex;
  gap: 3mm;
  justify-content: space-between;
  padding: 1mm 0;
  border-bottom: 0.4pt dotted #8a8a8a;
  font-size: 8.5pt;
}

.exam-ficha-label {
  flex: 0 0 auto;
  color: #333;
  font-size: 7.5pt;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.exam-ficha-value {
  flex: 1 1 auto;
  text-align: right;
  font-weight: 700;
}

.exam-summary {
  margin-top: 6mm;
  padding: 4mm 6mm;
  border: 0.8pt solid #111;
}

.exam-summary-heading {
  margin: 0 0 2mm;
  font-size: 8pt;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

.exam-summary-row {
  display: flex;
  gap: 4mm;
  align-items: baseline;
  padding: 1.2mm 0;
  border-bottom: 0.4pt dotted #8a8a8a;
  font-size: 8.5pt;
  break-inside: avoid;
}

.exam-summary-row:last-child { border-bottom: none; }

.exam-summary-area {
  flex: 0 0 42mm;
  font-weight: 700;
  letter-spacing: 0.04em;
}

.exam-summary-list { flex: 1 1 auto; color: #333; }

.exam-summary-count {
  flex: 0 0 16mm;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.exam-summary-total {
  border-top: 0.8pt solid #111;
  border-bottom: none;
  font-weight: 700;
}

.exam-cover-foot {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6mm;
  margin-top: 7mm;
  font-size: 8pt;
  color: #333;
}

.exam-cover-foot code { font-family: "Courier New", monospace; font-size: 8.5pt; }

/* ── Caderno ────────────────────────────────────────────────────────────── */
.exam-area-title {
  margin: 0 0 3mm;
  padding-bottom: 1.5mm;
  border-bottom: 1.2pt solid #111;
  font-size: 11.5pt;
  letter-spacing: 0.06em;
  break-after: avoid;
}

.exam-discipline {
  margin: 6mm 0 2.5mm;
  font-size: 9.5pt;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  break-after: avoid;
}

.exam-discipline-count {
  font-weight: 400;
  font-size: 8.5pt;
  letter-spacing: 0.02em;
  color: #333;
  text-transform: none;
}

/*
 * Duas colunas como no caderno de banca (Gran/Cesgranrio): o cabeçalho da
 * disciplina atravessa as duas colunas e as questões correm embaixo, uma
 * coluna depois da outra. Questão nunca é cortada entre colunas ou páginas.
 */
.exam-discipline-block { display: block; }

.exam-columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  column-gap: 8mm;
  align-items: start;
}

.exam-col { min-width: 0; }

.exam-col-right {
  border-left: 0.25pt solid #d4d4d4;
  padding-left: 4mm;
}

.exam-question {
  margin: 0 0 3.4mm;
  font-size: 9pt;
  line-height: 1.32;
  break-inside: avoid;
  page-break-inside: avoid;
}

.exam-q-head { display: flex; gap: 2mm; margin: 0 0 1.2mm; }

.exam-q-num { flex: 0 0 7mm; font-weight: 700; }

.exam-q-topic {
  margin: 0 0 1mm 9mm;
  font-size: 7.5pt;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #555;
}

.exam-q-statement { flex: 1 1 auto; margin: 0; text-align: left; hyphens: auto; }

.exam-alts { margin: 0; padding: 0 0 0 7mm; list-style: none; }

.exam-alt {
  display: flex;
  gap: 2mm;
  margin: 0 0 0.6mm;
  break-inside: avoid;
}

.exam-alt-letter { flex: 0 0 6mm; font-weight: 700; }

.exam-key-title {
  margin: 0 0 3mm;
  padding-bottom: 1.5mm;
  border-bottom: 1.2pt solid #111;
  font-size: 11.5pt;
  letter-spacing: 0.06em;
}

.exam-key-item {
  margin: 0 0 1.6mm;
  font-size: 8.5pt;
  line-height: 1.4;
  break-inside: avoid;
}

.exam-key-answer { font-weight: 700; }

/* ── Folha de respostas ─────────────────────────────────────────────────── */
.exam-sheet-cut {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  padding-top: 1.5mm;
  border-top: 1pt dashed #333;
  font-size: 7pt;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: #333;
}

.exam-sheet-title {
  margin: 7mm 0 4mm;
  font-size: 15pt;
  letter-spacing: 0.1em;
  text-align: center;
}

.exam-sheet-id {
  display: grid;
  grid-template-columns: 1.6fr 1fr;
  gap: 2.5mm 8mm;
  margin-bottom: 3mm;
  font-size: 8.5pt;
}

.exam-sheet-field {
  display: flex;
  gap: 2mm;
  align-items: baseline;
  padding-bottom: 1.4mm;
  border-bottom: 0.6pt solid #111;
}

.exam-sheet-field b {
  font-size: 7.5pt;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.exam-sheet-field-wide { grid-column: 1 / -1; }

.exam-sheet-note {
  margin: 0 0 2mm;
  font-size: 8.5pt;
  line-height: 1.4;
}

.exam-sheet-rule {
  margin: 0 0 4mm;
  padding: 2mm 3mm;
  border: 0.8pt solid #111;
  font-size: 8.5pt;
  line-height: 1.4;
}

.exam-sheet-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 5mm 7mm;
  align-items: start;
  margin-top: 4mm;
}

.exam-sheet-block { break-inside: avoid; }

.exam-sheet-row {
  display: flex;
  gap: 2.5mm;
  align-items: center;
  height: 4.8mm;
  font-size: 8pt;
  line-height: 1;
}

.exam-sheet-num {
  flex: 0 0 8mm;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  color: #333;
}

.exam-bubble {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  border: 1px solid #333;
  border-radius: 999px;
  font-size: 7.5px;
  line-height: 1;
}

/* A terceira opção do C/E não cabe em 14px: mesma bolha, alongada. */
.exam-bubble-wide {
  width: auto;
  min-width: 14px;
  padding: 0 4px;
  border-radius: 7px;
  font-size: 6.5px;
  letter-spacing: 0.02em;
}

.exam-sheet-foot {
  display: flex;
  justify-content: space-between;
  gap: 6mm;
  margin-top: 6mm;
  font-size: 7.5pt;
  color: #333;
}

@media print {
  /* O index.css aplica padding de 1cm em "main > div"; o caderno ja tem as
     margens da @page e nao pode somar as duas. */
  .exam-print {
    margin: 0 !important;
    padding: 0 !important;
    max-width: none !important;
  }
}
`;

type OrderedQuestion = { question: ExamPrintQuestion; ordinal: number };

/**
 * Divide a lista em duas colunas na ordem de leitura: a primeira metade (por
 * volume de texto) vai para a coluna da esquerda e a segunda para a direita,
 * como no caderno da banca — quem lê desce a coluna inteira e continua na outra.
 */
function splitInTwoColumns(
  items: OrderedQuestion[],
): [OrderedQuestion[], OrderedQuestion[]] {
  const weight = (item: OrderedQuestion) =>
    item.question.statement.length +
    (item.question.alternatives || []).reduce(
      (sum, alt) => sum + String(alt.text || "").length,
      0,
    );
  const total = items.reduce((sum, item) => sum + weight(item), 0);
  const half = total / 2;
  const left: OrderedQuestion[] = [];
  const right: OrderedQuestion[] = [];
  let acc = 0;
  for (const item of items) {
    if (acc < half || right.length === 0) {
      left.push(item);
      acc += weight(item);
    } else {
      right.push(item);
    }
  }
  // Nunca deixa a coluna da direita vazia quando há 2+ itens.
  if (right.length === 0 && left.length > 1) {
    right.push(left.pop()!);
  }
  return [left, right];
}

function AreaSection({
  area,
  disciplines,
  mode,
}: {
  area: ExamArea;
  disciplines: { name: string; items: OrderedQuestion[] }[];
  mode: ExamPrintMode;
}) {
  return (
    <section className="exam-area" data-area={area}>
      <h2 className="exam-area-title">{EXAM_AREA_LABELS[area]}</h2>
      {disciplines.map((discipline) => (
        <div className="exam-discipline-block" key={discipline.name}>
          <h3 className="exam-discipline" data-discipline={discipline.name}>
            {discipline.name.toUpperCase()}
            <span className="exam-discipline-count">
              {` · ${discipline.items.length} ${
                discipline.items.length === 1 ? "item" : "itens"
              }`}
            </span>
          </h3>
          {(() => {
            const [left, right] = splitInTwoColumns(discipline.items);
            const renderItem = (item: OrderedQuestion) => {
              const { question, ordinal } = item;
              return (
                <article
                  className="exam-question"
                  data-qnum={ordinal}
                  key={question.id}
                >
                  <div className="exam-q-head">
                    <span className="exam-q-num">{ordinal}.</span>
                    <p className="exam-q-statement">{question.statement}</p>
                  </div>
                  {question.topicName ? (
                    <p className="exam-q-topic">{question.topicName}</p>
                  ) : null}
                  <ul className="exam-alts">
                    {(mode === "cebraspe"
                      ? [
                          { letter: "C", text: "Certo." },
                          { letter: "E", text: "Errado." },
                        ]
                      : question.alternatives
                    ).map((alternative) => (
                      <li
                        className="exam-alt"
                        data-alt={alternative.letter}
                        key={`${question.id}-${alternative.letter}`}
                      >
                        <span className="exam-alt-letter">
                          ({alternative.letter})
                        </span>
                        <span className="exam-alt-text">
                          {alternative.text}
                        </span>
                      </li>
                    ))}
                  </ul>
                </article>
              );
            };
            return (
              <div className="exam-columns">
                <div className="exam-col">{left.map(renderItem)}</div>
                <div className="exam-col exam-col-right">
                  {right.map(renderItem)}
                </div>
              </div>
            );
          })()}
        </div>
      ))}
    </section>
  );
}

type ExamFlowTableProps = {
  title: string;
  modeText: string;
  code: string;
  children: React.ReactNode;
};

/** Tabela de uma página lógica: `thead`/`tfoot` repetem em toda página impressa. */
function ExamFlowTable({
  title,
  modeText,
  code,
  children,
}: ExamFlowTableProps) {
  return (
    <table className="exam-flow">
      <thead>
        <tr>
          <td>
            <div className="exam-run-head">
              <span className="exam-run-head-title">{title}</span>
              <span className="exam-run-head-mode">{modeText}</span>
            </div>
          </td>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>{children}</td>
        </tr>
      </tbody>
      <tfoot>
        <tr>
          <td>
            <div className="exam-run-foot">
              <span>Gerado pelo SOE</span>
              <span>
                Simulado <code>{code}</code>
              </span>
            </div>
          </td>
        </tr>
      </tfoot>
    </table>
  );
}

export function ExamPrintView({
  title,
  mode,
  questions,
  blueprint,
  includeKey = false,
  orgao,
  cargo,
  banca,
  edital,
  examDate,
  year,
  examId,
}: ExamPrintViewProps) {
  const total = questions.length;
  const code = examCode(examId || title || "simulado-soe");
  const resolvedOrgao = orgao?.trim() || title || "Simulado SOE";
  const resolvedCargo =
    cargo?.trim() ||
    blueprint.map((item) => item.disciplineName).join(" · ") ||
    "—";
  const resolvedBanca =
    banca?.trim() || (mode === "cebraspe" ? "Cebraspe" : "Padrão Cesgranrio");
  const resolvedEdital = edital?.trim() || "—";
  const resolvedYear = year ?? new Date().getFullYear();
  const resolvedDate = formatDate(examDate);
  const modeText = modeLabel(mode);

  // Numeração contínua: a posição no caderno impresso, nunca o número da geração.
  let ordinal = 0;
  const groups = groupByExamArea(questions).map((group) => ({
    ...group,
    disciplines: group.disciplines.map((discipline) => ({
      name: discipline.name,
      items: discipline.items.map((question) => {
        ordinal += 1;
        return { question, ordinal };
      }),
    })),
  }));

  const ordered = groups.flatMap((group) =>
    group.disciplines.flatMap((discipline) => discipline.items),
  );

  const sheetBlocks: OrderedQuestion[][] = [];
  for (let index = 0; index < ordered.length; index += SHEET_BLOCK_SIZE) {
    sheetBlocks.push(ordered.slice(index, index + SHEET_BLOCK_SIZE));
  }

  const sheetOptions =
    mode === "cebraspe"
      ? [
          { key: "C", label: "C", wide: false },
          { key: "E", label: "E", wide: false },
          { key: "BRANCO", label: "EM BRANCO", wide: true },
        ]
      : LETTERS.map((letter) => ({ key: letter, label: letter, wide: false }));

  const instructions = examInstructions(mode, total);

  return (
    <div className="exam-print">
      <style dangerouslySetInnerHTML={{ __html: EXAM_PRINT_CSS }} />

      <section className="exam-section exam-cover" data-exam="cover">
        <div className="exam-cover-top">
          <div>
            <p className="exam-kicker">
              SOE · CADERNO DE PROVAS OBJETIVAS · {resolvedYear}
            </p>
            <h1 className="exam-title">CADERNO DE PROVAS</h1>
            <p className="exam-subtitle">{resolvedOrgao}</p>
            <p className="exam-cover-simulado">{title || "Simulado SOE"}</p>
          </div>
          <div className="exam-cover-meta">
            <span>
              <b>Banca:</b> {resolvedBanca}
            </span>
            <span>
              <b>Modo:</b> {modeText}
            </span>
            <span>
              <b>Itens:</b> {total}
            </span>
            <span>
              <b>Ano:</b> {resolvedYear}
            </span>
          </div>
        </div>

        <div className="exam-rules">
          <p className="exam-rules-title">
            LEIA ATENTAMENTE AS INSTRUÇÕES ABAIXO
          </p>
          <ol className="exam-rules-list">
            {instructions.map((instruction, index) => (
              <li
                className="exam-rule"
                data-instruction={pad(index + 1)}
                key={`rule-${index}`}
              >
                <span className="exam-rule-num">{pad(index + 1)}</span>
                <span className="exam-rule-text">{instruction}</span>
              </li>
            ))}
          </ol>
        </div>

        <div className="exam-ficha">
          <p className="exam-ficha-heading">Ficha técnica</p>
          <div className="exam-ficha-row">
            <span className="exam-ficha-label">Tipo de material</span>
            <span className="exam-ficha-value">
              Caderno de provas objetivas
            </span>
          </div>
          <div className="exam-ficha-row">
            <span className="exam-ficha-label">Numeração do simulado</span>
            <span className="exam-ficha-value">{code}</span>
          </div>
          <div className="exam-ficha-row">
            <span className="exam-ficha-label">Órgão</span>
            <span className="exam-ficha-value">{resolvedOrgao}</span>
          </div>
          <div className="exam-ficha-row">
            <span className="exam-ficha-label">Cargo</span>
            <span className="exam-ficha-value">{resolvedCargo}</span>
          </div>
          <div className="exam-ficha-row">
            <span className="exam-ficha-label">Banca</span>
            <span className="exam-ficha-value">{resolvedBanca}</span>
          </div>
          <div className="exam-ficha-row">
            <span className="exam-ficha-label">Edital</span>
            <span className="exam-ficha-value">{resolvedEdital}</span>
          </div>
          <div className="exam-ficha-row">
            <span className="exam-ficha-label">Data</span>
            <span className="exam-ficha-value">{resolvedDate}</span>
          </div>
          <div className="exam-ficha-row">
            <span className="exam-ficha-label">Itens</span>
            <span className="exam-ficha-value">
              {total} · {modeText}
            </span>
          </div>
        </div>

        <div className="exam-summary">
          <p className="exam-summary-heading">Sumário do caderno</p>
          {groups.map((group) => (
            <div className="exam-summary-row" key={`summary-${group.area}`}>
              <span className="exam-summary-area">{group.label}</span>
              <span className="exam-summary-list">
                {group.disciplines
                  .map(
                    (discipline) =>
                      `${discipline.name} (${discipline.items.length})`,
                  )
                  .join(" · ")}
              </span>
              <span className="exam-summary-count">
                {group.disciplines.reduce(
                  (accumulator, discipline) =>
                    accumulator + discipline.items.length,
                  0,
                )}{" "}
                itens
              </span>
            </div>
          ))}
          <div className="exam-summary-row exam-summary-total">
            <span className="exam-summary-area">Total do caderno</span>
            <span className="exam-summary-list" />
            <span className="exam-summary-count">{total} itens</span>
          </div>
        </div>

        <div className="exam-cover-foot">
          <span>Gerado pelo SOE — Sistema de Otimização de Estudos.</span>
          <span>
            Código do simulado: <code>{code}</code>
          </span>
        </div>
      </section>

      <section className="exam-section exam-notebook" data-exam="notebook">
        <ExamFlowTable
          title={title || "Simulado SOE"}
          modeText={modeText}
          code={code}
        >
          {groups.length === 0 ? (
            <p className="exam-q-statement">
              Nenhum item neste caderno: gere o simulado antes de imprimir.
            </p>
          ) : (
            groups.map((group) => (
              <AreaSection
                key={group.area}
                area={group.area}
                disciplines={group.disciplines}
                mode={mode}
              />
            ))
          )}
        </ExamFlowTable>
      </section>

      {includeKey ? (
        <section className="exam-section exam-key" data-exam="key">
          <ExamFlowTable
            title={title || "Simulado SOE"}
            modeText={`GABARITO · ${modeText}`}
            code={code}
          >
            <h2 className="exam-key-title">GABARITO E COMENTÁRIOS</h2>
            {ordered.map(({ question, ordinal: itemNumber }) => (
              <p className="exam-key-item" key={`key-${question.id}`}>
                <span className="exam-key-answer">
                  {itemNumber}. ({question.correctAnswer})
                </span>{" "}
                {question.explanation || ""}
              </p>
            ))}
          </ExamFlowTable>
        </section>
      ) : null}

      <section
        className="exam-section exam-answer-sheet"
        data-exam="answer-sheet"
      >
        <ExamFlowTable
          title={title || "Simulado SOE"}
          modeText={`FOLHA DE RESPOSTAS · ${modeText}`}
          code={code}
        >
          <div className="exam-sheet-cut">
            <span>DESTAQUE AQUI</span>
            <span>SOE · {code}</span>
          </div>

          <h2 className="exam-sheet-title">FOLHA DE RESPOSTAS</h2>

          <div className="exam-sheet-id">
            <div className="exam-sheet-field">
              <b>Nome:</b>
              <span>&nbsp;</span>
            </div>
            <div className="exam-sheet-field">
              <b>Inscrição:</b>
              <span>&nbsp;</span>
            </div>
            <div className="exam-sheet-field">
              <b>Cargo:</b> {resolvedCargo}
            </div>
            <div className="exam-sheet-field">
              <b>Data:</b> {resolvedDate}
            </div>
            <div className="exam-sheet-field exam-sheet-field-wide">
              <b>Assinatura:</b>
              <span>&nbsp;</span>
            </div>
          </div>

          <p className="exam-sheet-note">
            <b>Como preencher:</b> cubra inteiramente a bolha da resposta
            escolhida com caneta esferográfica de tinta preta. Rasura, marcação
            parcial ou mais de um campo no mesmo item invalidam a marcação.
          </p>

          {mode === "cebraspe" ? (
            <p className="exam-sheet-rule">
              <b>Certo/Errado:</b> uma resposta errada anula uma resposta certa
              — o resultado do item é acertos menos erros. Item EM BRANCO não
              penaliza.
            </p>
          ) : (
            <p className="exam-sheet-rule">
              <b>Múltipla escolha:</b> apenas uma alternativa por item; marcar
              duas ou mais anula o item.
            </p>
          )}

          <div className="exam-sheet-grid">
            {sheetBlocks.map((block, blockIndex) => (
              <div
                className="exam-sheet-block"
                data-block={blockIndex + 1}
                key={`block-${blockIndex}`}
              >
                {block.map(({ ordinal: itemNumber }) => (
                  <div
                    className="exam-sheet-row"
                    data-sheet-item={String(itemNumber)}
                    key={`sheet-${itemNumber}`}
                  >
                    <span className="exam-sheet-num">{pad(itemNumber, 3)}</span>
                    {sheetOptions.map((option) => (
                      <span
                        className={
                          option.wide
                            ? "exam-bubble exam-bubble-wide"
                            : "exam-bubble"
                        }
                        data-option={option.key}
                        key={`${itemNumber}-${option.key}`}
                      >
                        {option.label}
                      </span>
                    ))}
                  </div>
                ))}
              </div>
            ))}
          </div>

          <div className="exam-sheet-foot">
            <span>
              {total} {total === 1 ? "item" : "itens"} · {modeText}
            </span>
            <span>{resolvedOrgao}</span>
          </div>
        </ExamFlowTable>
      </section>
    </div>
  );
}

export default ExamPrintView;
