import { describe, expect, it } from "vitest";
import { sanitizeRichTextHtml } from "../client/src/lib/sanitize";

describe("sanitizeRichTextHtml (Notas)", () => {
  it("nota com script/evento/URL executável não executa", () => {
    const dirty =
      '<p onclick="alert(1)">texto</p>' +
      "<script>alert(2)</script>" +
      '<img src="x" onerror="alert(3)">' +
      '<a href="javascript:alert(4)">link</a>' +
      '<iframe src="https://evil.com"></iframe>' +
      '<svg onload="alert(5)"></svg>' +
      '<div style="background-color: red; position: fixed; top: 0">ok</div>';
    const clean = sanitizeRichTextHtml(dirty);

    const host = document.createElement("div");
    host.innerHTML = clean;
    expect(host.querySelector("script")).toBeNull();
    expect(host.querySelector("iframe")).toBeNull();
    expect(host.querySelector("svg")).toBeNull();
    expect(host.querySelector("[onclick]")).toBeNull();
    expect(host.querySelector("[onerror]")).toBeNull();
    expect(clean).not.toContain("javascript:");
    expect(clean).not.toContain("alert(");
    expect(host.textContent).toContain("texto");
    expect(host.textContent).toContain("ok");
  });

  it("preserva a formatação que o editor gera", () => {
    const note =
      "<h2>Título</h2><p><b>negrito</b> <i>itálico</i> <u>sublinhado</u></p>" +
      "<ul><li>um</li><li>dois</li></ul>" +
      '<span style="background-color: rgb(254, 240, 138);">destaque</span>' +
      '<div style="text-align: center;">centro</div>' +
      '<img src="data:image/png;base64,iVBORw0KGgo=" alt="figura">' +
      '<a href="https://example.com">site</a>' +
      "<blockquote>citação</blockquote>";
    const clean = sanitizeRichTextHtml(note);
    expect(clean).toContain("<h2>Título</h2>");
    expect(clean).toContain("<b>negrito</b>");
    expect(clean).toContain("<li>um</li>");
    expect(clean).toContain("background-color");
    expect(clean).toContain("text-align: center");
    expect(clean).toContain("data:image/png;base64,");
    expect(clean).toContain('href="https://example.com"');
    expect(clean).toContain('rel="noopener noreferrer"');
    expect(clean).toContain("<blockquote>citação</blockquote>");
  });

  it("desembrulha tag desconhecida e remove style perigoso", () => {
    const clean = sanitizeRichTextHtml(
      '<marquee>oi</marquee><span style="color: expression(alert(1))">x</span>',
    );
    expect(clean).toContain("oi");
    expect(clean).not.toContain("marquee");
    expect(clean).not.toContain("expression");
  });

  it("vazio e nulo viram string vazia", () => {
    expect(sanitizeRichTextHtml("")).toBe("");
    expect(sanitizeRichTextHtml(null)).toBe("");
    expect(sanitizeRichTextHtml(undefined)).toBe("");
  });
});
