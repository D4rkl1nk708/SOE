/**
 * Altura do painel do Mentor, medida e não calculada.
 *
 * No celular, o painel termina no topo da barra inferior (que muda com a
 * fonte do sistema). No desktop não existe barra inferior: o painel termina
 * 1px antes do fim da janela, qualquer que seja a altura real do cabeçalho.
 */
export function mentorScreenHeight(input: {
  viewportHeight: number;
  panelTop: number;
  navTop?: number | null;
}): number {
  const { viewportHeight, panelTop, navTop } = input;
  const mobile =
    navTop != null &&
    navTop > 0 &&
    Math.round((navTop - panelTop) * 10) / 10 > 0
      ? navTop - panelTop
      : viewportHeight - panelTop - 1;
  return Math.round(mobile * 10) / 10;
}
