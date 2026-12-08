#!/usr/bin/env node
/**
 * Varredura de segredos no que vai para o cliente (bundle web + assets do APK).
 *
 * Motivo: as chaves de IA do SOE sao digitadas pelo aluno e ficam no aparelho.
 * Se qualquer uma for embutida no bundle por acidente (uma constante, um
 * .env vazado no build, um fixture), ela e distribuida para todo mundo.
 *
 * Uso: node scripts/scan-secrets.mjs [dirs...]
 * Padrao: dist/public, android/app/src/main/assets/public, chrome-extension
 * Sai com codigo 1 se achar algo. Nunca imprime o segredo inteiro: so o
 * fingerprint do trecho, para o log do CI nao virar o proprio vazamento.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOTS = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ["dist/public", "android/app/src/main/assets/public", "chrome-extension"];

const EXT = new Set([".js", ".mjs", ".cjs", ".html", ".htm", ".css", ".json", ".map", ".txt", ".xml"]);
const SKIP_DIR = new Set(["node_modules", ".git", ".gradle", "build", "intermediates"]);

const PATTERNS = [
  ["openai/loja", /\bsk-[A-Za-z0-9_-]{20,}/g],
  ["anthropic", /\bsk-ant-[A-Za-z0-9_-]{20,}/g],
  ["openrouter", /\bsk-or-v1-[A-Za-z0-9]{20,}/g],
  ["groq", /\bgsk_[A-Za-z0-9]{40,}/g],
  ["google/gemini", /\bAIza[0-9A-Za-z_-]{30,}/g],
  ["deepseek", /\bsk-[0-9a-f]{32}\b/g],
  ["aws", /\bAKIA[0-9A-Z]{16}\b/g],
  ["github", /\bgh[pousr]_[A-Za-z0-9]{30,}/g],
  ["slack", /\bxox[baprs]-[A-Za-z0-9-]{10,}/g],
  ["chave privada", /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/g],
];

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIR.has(entry.name)) continue;
      walk(join(dir, entry.name), out);
    } else if (entry.isFile()) {
      const name = entry.name.toLowerCase();
      if ([...EXT].some((ext) => name.endsWith(ext))) out.push(join(dir, entry.name));
    }
  }
  return out;
}

function mask(match) {
  const head = match.slice(0, 4).replace(/[^\w-]/g, "");
  return `${head}…(${match.length} chars)`;
}

const findings = [];
let scanned = 0;
let bytes = 0;

for (const root of ROOTS) {
  let isDir = false;
  try {
    isDir = statSync(root).isDirectory();
  } catch {
    console.log(`- ${root}: ausente, ignorado`);
    continue;
  }
  if (!isDir) continue;
  const files = walk(root);
  console.log(`- ${root}: ${files.length} arquivo(s)`);
  for (const file of files) {
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    scanned++;
    bytes += text.length;
    for (const [label, pattern] of PATTERNS) {
      pattern.lastIndex = 0;
      const hit = pattern.exec(text);
      if (!hit) continue;
      findings.push({ label, file: relative(process.cwd(), file), sample: mask(hit[0]) });
    }
  }
}

console.log(`\nVarridos ${scanned} arquivo(s), ${(bytes / 1048576).toFixed(1)} MB de texto.`);

if (findings.length === 0) {
  console.log("Nenhum padrao de segredo encontrado no que vai para o cliente. OK.");
  process.exit(0);
}

console.log(`\n${findings.length} achado(s):`);
for (const f of findings) console.log(`  [${f.label}] ${f.file} -> ${f.sample}`);
console.log(
  "\nFalha: segredo no bundle do cliente. Remova a constante, o fixture ou o .env que vazou no build,",
);
console.log("e gere a chave de novo no provedor se ela ja tiver sido distribuida.");
process.exit(1);
