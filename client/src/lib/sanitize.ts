/**
 * Segurança de HTML vindo de dados do usuário/IA.
 *
 * `dangerouslySetInnerHTML` com texto de card, redação ou enunciado raspado do
 * Browser abre XSS: um `<img onerror>` no conteúdo executaria código dentro do app
 * e poderia ler o localStorage (onde ficava a chave da IA).
 *
 * Aqui escapamos tudo primeiro e depois aplicamos só as marcas que o app gera.
 */

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ESCAPES[ch] || ch);
}

/** Escapa, converte `**negrito**` e quebras de linha — nada de HTML cru. */
export function formatPlainTextHtml(value: unknown): string {
  const safe = escapeHtml(value);
  return safe
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\r?\n/g, "<br/>");
}

// ── HTML rico das Notas ─────────────────────────────────────────────────────
// A nota é HTML de verdade (negrito, listas, imagem colada), então escapar
// tudo destruiria a formatação. Em vez disso, allowlist: só as tags que o
// editor gera sobrevivem, sem atributo de evento, sem URL executável e com
// style filtrado propriedade a propriedade. O conteúdo pode vir de sync,
// importação ou colagem — não é confiável só porque está no banco.

const RICH_TEXT_ALLOWED_TAGS = new Set([
  "b",
  "strong",
  "i",
  "em",
  "u",
  "s",
  "strike",
  "sub",
  "sup",
  "h2",
  "h3",
  "h4",
  "p",
  "div",
  "span",
  "br",
  "blockquote",
  "ul",
  "ol",
  "li",
  "a",
  "img",
  "font",
]);

const RICH_TEXT_DROP_WITH_CONTENT = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "link",
  "meta",
  "title",
  "noscript",
  "template",
  "svg",
  "math",
  "video",
  "audio",
  "source",
  "frame",
  "frameset",
  "base",
]);

const RICH_TEXT_ALLOWED_STYLE_PROPS = new Set([
  "background-color",
  "color",
  "text-align",
  "font-weight",
  "font-style",
  "text-decoration",
]);

function sanitizeStyleAttribute(style: string): string {
  const kept: string[] = [];
  for (const declaration of style.split(";")) {
    const separator = declaration.indexOf(":");
    if (separator < 0) continue;
    const prop = declaration.slice(0, separator).trim().toLowerCase();
    const val = declaration.slice(separator + 1).trim();
    if (!RICH_TEXT_ALLOWED_STYLE_PROPS.has(prop)) continue;
    if (/url\s*\(|expression\s*\(|[<>\\]/i.test(val)) continue;
    if (!/^[a-zA-Z0-9#(),.\s%-]+$/.test(val)) continue;
    kept.push(`${prop}: ${val}`);
  }
  return kept.join("; ");
}

function sanitizeRichTextElement(element: Element): void {
  const tag = element.tagName.toLowerCase();
  for (const attr of [...element.attributes]) {
    const name = attr.name.toLowerCase();
    const value = attr.value;
    let keep = false;
    if (name === "style") {
      const clean = sanitizeStyleAttribute(value);
      if (clean) {
        element.setAttribute("style", clean);
        keep = true;
      }
    } else if (tag === "a" && name === "href") {
      keep = /^(https?:|mailto:)/i.test(value.trim());
      if (keep) {
        element.setAttribute("rel", "noopener noreferrer");
        element.setAttribute("target", "_blank");
      }
    } else if (tag === "img" && name === "src") {
      keep =
        /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(value.trim()) ||
        /^https?:\/\//i.test(value.trim());
    } else if (tag === "img" && name === "alt") {
      keep = true;
    } else if (name === "align") {
      keep = /^(left|center|right|justify)$/i.test(value.trim());
    } else if (tag === "font" && name === "color") {
      keep = /^[a-zA-Z0-9#(),.\s%-]+$/.test(value.trim());
    }
    if (!keep) element.removeAttribute(attr.name);
  }
  if (tag === "img" && !element.getAttribute("src")) {
    element.remove();
  }
}

export function sanitizeRichTextHtml(value: unknown): string {
  const html = String(value ?? "");
  if (!html) return "";
  if (typeof DOMParser === "undefined") return escapeHtml(html);
  const doc = new DOMParser().parseFromString(html, "text/html");
  const walk = (node: Node): void => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType !== 1) continue;
      const element = child as Element;
      const tag = element.tagName.toLowerCase();
      if (RICH_TEXT_DROP_WITH_CONTENT.has(tag)) {
        element.remove();
        continue;
      }
      walk(element);
      if (!RICH_TEXT_ALLOWED_TAGS.has(tag)) {
        element.replaceWith(...element.childNodes);
        continue;
      }
      sanitizeRichTextElement(element);
    }
  };
  walk(doc.body);
  return doc.body.innerHTML;
}
