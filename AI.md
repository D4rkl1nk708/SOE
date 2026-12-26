# AI.md — catálogo técnico do SOE

Use este arquivo como ponto de partida para uma nova conversa ou manutenção.
Consulte a arquitetura antes de alterar fluxos compartilhados, siga as decisões de
produto da seção 3 e atualize o estado e as pendências na mesma mudança que alterar
o comportamento. Os caminhos no catálogo são relativos à raiz do repositório.

**Versão do checkout:** 6.21.0. **Última release publicada
verificada:** 6.20.1, com APK, instalador Windows, AppImage, metadados
de atualização e pacote da base.
As seções 1 a 3 descrevem o produto e seus contratos, a seção 4 registra o histórico,
a seção 5 lista o estado validado e a seção 6 concentra as pendências.
Para a próxima rodada de correções e integração, siga o [plano da seção 10](#10-consolidação-do-soe).
O código é a referência quando houver divergência.

## 1. O que é o SOE

O SOE é uma plataforma de estudos adaptativos para concursos públicos,
voltada a alunos em geral. O método é questions-first: teoria guiada por
erro, revisão espaçada e simulados.

O requisito principal é um **Mentor de estudos genuinamente proativo** — um Mentor que
enxerga os dados reais do aluno (edital, gabaritos, questões, discursivas,
simulados, revisões, erros), decide sozinho o que vale dizer e chama o
aluno mesmo com o app fechado, sem esperar prompt.

Plataformas: **Android** (Capacitor, canal principal no celular),
**desktop** (Electron: Windows NSIS, Linux AppImage; mac existe no build mas
não entra na release), **web/PWA** (mesma UI servida pelo servidor local).
iOS não é plataforma ativa (scripts existem, pasta `ios/` não).

Estado atual da implementação: sem autenticação de fato — o servidor força
modo local com um usuário admin e os dados ficam no aparelho/servidor local
de cada aluno. OAuth/Supabase são legado desativado (sync em nuvem não
existe; sync é LAN + backup JSON). Isso descreve a implementação de hoje,
não uma premissa de produto.

## 2. Arquitetura do sistema inteiro

Monorepo TypeScript único, sem workspaces. Três camadas:

- **`client/src/`** — React 19 + Vite + Tailwind 4 + Radix/shadcn, wouter
  (rotas), TanStack Query + tRPC client, Dexie 4.
- **`server/`** — Express 4 + tRPC 11 + Zod. Entrypoints em
  `server/_core/` (`index.ts` dev, `index.prod.ts` bundle esbuild →
  `dist/index.cjs`, app em `appFactory.ts`). Lógica de domínio em
  `server/jsonStorage.ts` (~7 mil linhas, nome legado) e routers por área
  (`mentorRouter.ts`, `studyRouter.ts`, `editalRouter.ts`,
  `browserRouter.ts`, `essayRouter.ts`, `officialExamRouter.ts`,
  `learningRouter.ts`…).
- **`shared/`** — lógica pura compartilhada cliente/servidor (tipos,
  agendamento, merge, Mentor, base de questões). **É a camada mais
  importante**: a mesma regra roda no servidor e no Android. Decisão do
  Mentor é determinística e pura aqui (zero LLM, zero I/O); LLM só escreve
  conversa/análises.

A decisão de plataforma fica em `client/src/main.tsx`:
`Capacitor.isNativePlatform()` → link tRPC **local**
(`client/src/lib/localLink.ts` despacha para `client/src/lib/localDb.ts`,
~10,2 mil linhas, espelho local das procedures sobre Dexie); senão, HTTP
para `/api/trpc`. Ou seja: **a mesma UI fala tRPC nas duas pontas; no
Android não há servidor, a "API" é o Dexie local.** Consequência prática:
toda procedure nova precisa de espelho em `localDb.ts` (e vice-versa);
`shared/` é o contrato. Arquivos gigantes (`localDb.ts`, `jsonStorage.ts`,
`mentorRouter.ts`, `mentorQuestionBank.ts`) concentram o risco de
divergência servidor×Android.

- **Electron** (`electron/main.cjs`): janela, tray ("minimizar para
  bandeja"), single-instance, electron-updater (check a cada 6h), sobe o
  Express como processo filho com `DATA_DIR=<userData>/data` e
  `HOST=0.0.0.0` (para sync LAN), janela do Browser com preload de captura,
  IPC de PDF de prova.
- **Android** (Capacitor 8, `appId com.soe.estudos`): plugins próprios em
  Java (`android/app/src/main/java/com/soe/estudos/`): `BrowserPlugin`
  (WebView + bridge), `MentorBeatPlugin`/`MentorScheduler`/
  `MentorAlarmReceiver`/`MentorDecisionReceiver`/`MentorDecision`/
  `MentorBootReceiver` (proatividade com app fechado), `ExamPdfPlugin`.
  Permissões: `POST_NOTIFICATIONS`, `SCHEDULE_EXACT_ALARM` (nunca
  `USE_EXACT_ALARM`), `RECEIVE_BOOT_COMPLETED`. `allowBackup=false` —
  backup é o export do app.

### Telas/rotas principais (`client/src/App.tsx`)

`/` Dashboard · `/study` StudyHub · `/plan` Plano · `/guided` sessão guiada ·
`/disciplines` · `/topics` · `/revisions` Revisões · `/statistics` ·
`/calendar` · `/mock-exams` simulados registrados · `/notes` ·
`/flashcards` (acervo + lei seca) · `/simulado-inteligente` ·
`/edital` (edital/ciclos) · `/history` · `/sync` ·
`/question-session` Treinos (Browser/Erros/Subjetivas/Redações) ·
`/question-errors` caderno de erros · **`/questoes` base própria** ·
`/ler` Caderno Vivo · `/sessions` · `/profile` configurações ·
`/ciencia-dos-estudos` · `/intercalacao` · `/mentor`.

Legados mantidos e rotulados: `/lab` (banner "Lab é legado", fora do fluxo)
e `/simulado` (redireciona para `/questoes`; tela antiga só via
`?legado=1`).

### Banco do usuário (onde vive cada dado)

- Modelo canônico `Database` em `shared/types.ts`; lista canônica de
  coleções em `shared/databaseCollections.ts` (27 coleções + `counters`).
  **Coleção nova entra nessa lista** e passa a viajar em backup/merge/SQLite
  automaticamente. Coleções incluem disciplinas, tópicos, revisões,
  simulados, notas, flashcards, erros, redações, tentativas de questões
  (`questionAttempts`, teto 100.000), favoritos/revisão/cadernos da base
  (`questionBookmarks`, `questionReviewState`, `questionSets`), coleções do
  Mentor (thread/mensagens/fatos/agenda/oportunidades/findings…),
  `aiKeyStat` (só fingerprint de chave, nunca a chave).
- **`users[0].settings` é um blob grande** e guarda muito além de
  preferência: concursos/editais (`exams[]` com `editalRows`,
  `activeExamId`), streak, estado do Mentor (pausa, cap, janelas, plano do
  beat, feedback), logs, aliases do Browser, `pushToken`,
  `aiApiKey`/`aiProvider`, `questionBankMeta` e legados
  (`questionAttempts`/`studyEvents` em settings). **[Não confirmado]** qual
  caminho cada leitor usa hoje para tentativas no Android (coleção vs
  settings) — área de risco conhecida.
- **Desktop/servidor**: `server/storage/` com dois motores — SQLite
  (`node:sqlite`, `soe.sqlite`) quando disponível (padrão no Electron),
  senão JSON único (`database.json`); `SOE_STORAGE=json|sqlite` força.
  Diretório `DATA_DIR` ou `./data` (Electron: `<userData>/data`).
  Banco corrompido **nunca** vira vazio: preserva cópia `.corrupt-<ts>` e
  falha alto; migrações/reparos com backup prévio em `data/backups/`.
- **Android**: Dexie `SOE_Local` (IndexedDB da WebView), schema versionado
  v1→v16 em `localDb.ts`, tabelas espelham as coleções.
- **Backup/sync**: export/import JSON do banco inteiro (segredos removidos
  do backup — `aiApiKey`/`pushToken` não viajam; na importação os segredos
  locais são preservados). Merge PC↔celular em `shared/merge.ts`
  (`smartMergeDatabases`: dedupe canônico, remapeamento de ids, volume de
  questões preservado por fonte). Sync LAN por QR (IP+token; fronteira em
  `server/_core/lanSecurity.ts`: loopback livre, rede só com
  `X-SOE-Token`). Auto-backup desktop na abertura. Feed iCal de revisões.
  **Não há sync em nuvem.**

### Base de questões própria — Dexie `SOE_Questoes` (separada, sempre)

- **Separação total do banco do usuário** (decisão de arquitetura do
  projeto): banco Dexie próprio (`client/src/lib/questionBankStore.ts`),
  nas duas plataformas (renderer Electron e WebView Android). Nunca entra
  em backup/merge/export do usuário; pode ser apagado e reimportado sem
  tocar tentativas/favoritos/revisão, que vivem no banco do usuário
  referenciando `base:<id>`.
- **Pacote**: `.zip` somente-leitura e versionado (`manifest.json` +
  `questoes.ndjson` + `imagens/*.png`), gerado fora do app por
  `scripts/build-question-package.mjs`. Contrato em
  `shared/questionBank.ts` (`BankQuestion`, `BankManifest` com
  formatVersion/schemaVersion/minAppVersion, counts por
  disciplina/banca/ano/assunto, sha256 por parte, audit, tombstones, diff).
  Disciplinas: TI, Português, Matemática, Raciocínio Lógico, Direito
  Administrativo, Direito Constitucional, Inglês. Bancas: Cebraspe,
  Cesgranrio, FCC, FGV, IBFC, Quadrix, Vunesp.
- **Instalação automática** quando o app é gerado com o pacote
  `soe-question-bank.zip` na raiz do checkout. O Vite copia o ZIP para
  `dist/public`, que já é empacotado pelo Electron e pelo Capacitor.
  Na primeira abertura, o app instala a base do próprio instalador,
  inclusive offline, se o aparelho ainda estiver sem versão ativa.
  Instalações sem ZIP informam isso na aba Questões e oferecem importação
  manual por arquivo ou URL em **Opções de importação**.
- **Importador compartilhado** com staging por versão (`_v`),
  conferência de contagens/hash, troca atômica por ponteiro
  `meta.activeVersion`, rollback mantendo ativa + anterior, recusa de
  pacote corrompido/zip-slip, checagem de espaço, `storage.persist()`
  pedido após importar. A instalação automática preserva uma base já
  ativa e a versão anterior. O ZIP da base é versionado na raiz desde o SOE 6.14.1. Ver §7
  para distribuição.
- **Leitura/filtros**: versão ativa carregada em memória e filtrada pela
  camada pura `shared/questionBank.ts` (`filterQuestions`, `facetCounts`,
  `drawQuestions` com seed). Filtros: disciplinas, assuntos, bancas, faixa
  de ano, formatos (certo/errado, múltipla escolha), órgão/cargo/concurso,
  somente atualizadas (padrão), com imagem/apoio, busca textual, status
  (todas/não respondidas/respondidas/erradas/favoritas) e "só inéditas"
  cruzando assinatura de enunciado com o que já foi respondido no Browser.
- **UI**: `client/src/pages/QuestionBank.tsx` (treino no topo com
  disciplina/quantidade/Iniciar, Continuar prioritário para treino
  persistido em `localStorage` e rascunho de simulado, atalhos com
  contagem, filtros à esquerda + lista como corpo no desktop e botão
  Filtros com contagem no celular, Gerenciar base discreto no rodapé;
  abas questões/simulado/favoritas/revisão/estatísticas),
  `components/question-bank/QuestionRunner.tsx` (texto de apoio, imagem com
  zoom, confiança antes do gabarito, gabarito só após responder),
  `bankApi.ts` (filas locais de tentativas/revisões pendentes com dedupe),
  reportar questão com lista local exportável.
- **Estado do usuário na base**: favoritos, revisão espaçada por questão
  (SM-2 em `shared/questionReview.ts`, nasce em **toda** resposta da base),
  cadernos próprios (snapshot de ids ou filtro serializado), tentativas com
  `bankRef` (versão do pacote + hashes, para o selo "gabarito corrigido
  desde sua resposta"). Erro na base alimenta o caderno de erros.
- **Simulado da base sem LLM** (`BankSimulado.tsx`): quotas por
  disciplina/banca/ano/formato ou recorte de prova real
  (órgão+cargo+concurso+ano, ordenado por número na prova), cronômetro, sem
  feedback até entregar, nota líquida estilo Cebraspe opcional, aviso quando
  a fatia é insuficiente (nunca completa com outra banca em silêncio).
  Questão adaptativa sorteia da base antes de caderno/LLM.

### Mentor (o coração do app)

Maior subsistema (~54 mil linhas somando server/shared/client).
**Decisão é determinística e pura em `shared/` — zero LLM, zero I/O. LLM só
escreve conversa/análises.** Zero chamadas LLM novas no caminho padrão.

- **Contexto**: `shared/mentorContext.ts` monta uma fotografia única dos
  dados reais (edital/cobertura, revisões, tentativas por fonte, erros,
  simulados, discursivas, flashcards, base de questões, memória), igual no
  servidor e no celular; **sem dado, declara ausência** — nunca inventa.
  Alimenta o prompt do chat, o painel visível **"O que o Mentor vê"** e os
  sinais proativos. Bloco da base em `shared/mentorQuestionBank.ts`: meta
  vem de `settings.questionBankMeta` com validade de 24h; meta velho =
  ausência declarada. Questão aberta no contexto tem gabarito redigido
  (`shared/tutorPolicy.ts`).
- **Chat e memória**: `server/mentorRouter.ts` + espelho `localMentorChat`
  no Android. Memória durável em coleções + regras puras
  (`shared/mentorMemory.ts`, reflexão offline determinística). Voz opcional
  via Web Speech API. **O Mentor não apelida o aluno** (ver §3).
- **Proatividade (motor)**: catálogo de sinais → fatos → candidatos →
  veredito puro (`shared/mentorCatalog.ts`, `mentorFacts.ts`,
  `mentorCycle.ts`, `mentorDecision.ts`, `mentorVerdict.ts`,
  `mentorProactiveV2.ts`, `mentorPolicy.ts`). Orquestradores:
  `server/mentorProactive.ts` e `client/src/lib/mentorProactiveLocal.ts`,
  mesma sequência. Itens viram `mentorOpportunity` (evidência, decisão
  auditável, texto determinístico); feedback/reações aprendem timing;
  planejamento em `shared/mentorBeat.ts` (plano persistente com aging);
  agenda/follow-ups próprios.
- **Ações preparadas e micro-sessões**: trabalho já montado (revisões,
  questões de erros, bloco guiado) com rota. Da base:
  `planBankMicroSession` e `parseMentorQuestionRequest` — pedido no chat
  ("manda 10 de crase") vira filtro+rota `/questoes?...`
  deterministicamente, zero LLM, usando a taxonomia real do manifesto.
- **App aberto**: `MentorBeatBoot` roda o ciclo na abertura, no retorno ao
  primeiro plano e em tick de 5 min; ignição diagnosticável persiste o
  motivo de cada silêncio. Comportamento com janela na bandeja
  **[não confirmado]**.
- **App fechado/morto (Android)**: snapshot persistido (SharedPreferences,
  gravado a cada escrita relevante com debounce) + worker nativo. Regras em
  `shared/mentorNativeSnapshot.ts` (12 intents) portadas para
  `MentorDecision.java`. Alarme periódico de 30 min acorda com app
  fechado/morto e **decide na hora** (notifica ou silencia com razão
  registrada; motivo morto cala, fato mais forte troca). Reagenda a si
  mesmo e no boot. Entregas/feedback voltam por ledger único importado no
  JS. Force-stop do Android cancela alarmes por design do sistema — limite
  da plataforma, não bug. **[Não confirmado em aparelho]** — só código.
- **Sem freios impostos**: sem teto/cooldown/silêncio padrão. Limite só se
  o aluno configurar (cap, pausa, janelas em settings). Ver §3 — isso já
  foi implementado uma vez e removido por ordem direta; não reintroduzir.
- **Modelos LLM baratos, sempre**: provedores `gemini` (default), `openai`,
  `claude` — chave do próprio usuário em settings, rodízio/cooldown por
  chave+modelo. Gemini com cadeia de fallback de modelos flash/lite;
  OpenAI `gpt-4o-mini`; "claude" mapeia sempre para
  `claude-3-5-haiku-20241022` (**veto a modelo caro em qualquer caminho**,
  decisão D8; na UI o provider é gemini/openai, claude só sobrevive como
  compatibilidade de settings antigos). Implementação duplicada por
  necessidade: `server/aiProviders.ts` e `client/src/lib/aiHelpers.ts` —
  mexeu num, confira o outro.

### Browser (integração externa de questões)

- **Nome na UI: sempre "Browser"** ("Treino Browser", "Abrir Browser",
  extensão "SOE — Sync Browser"). O nome real do serviço (TEC) **nunca**
  aparece na interface; só em código interno (domínio, allowlists, aliases
  legados, tabela antiga `tecSnapshots`). Rotas legadas `/api/tec*` são
  reescritas para `/api/browser*`.
- **A integração fica como está** por decisão do projeto: não auditar, não
  generalizar e não remover sem decisão de produto expressa.
  Ela é útil e coexiste com a base própria, com origem rotulada e dedup por
  assinatura entre fontes.
- Canais: Electron = janela nativa com preload de captura; Android =
  `BrowserPlugin.java` (WebView + bridge); web = iframe via proxy com
  allowlist estrita anti-SSRF; extensão Chrome em `chrome-extension/`.
  Núcleo de captura em `shared/browserCaptureCore.ts`, sincronizado para
  Electron/Android/extensão por `scripts/sync-browser-core.mjs` — **bloco
  gerado, não editar à mão**; mexeu no core, rode o sync e commite os 4
  alvos juntos (há teste que falha se divergir).
- Captura de acerto/erro classificada por disciplina/tópico (ambiguidade
  vira classificação pendente para o usuário resolver); modos
  manual/assisted/import em settings; importação de relatório XLSX/HTML;
  tentativas do Browser e da base convivem com volume por fonte.

### Demais módulos

- **Flashcards**: SM-2, acervo + **lei seca** (deck de texto legal, cap
  diário configurável), geração por IA a partir de texto/erros.
- **Discursivas**: redações (`essays`: OCR de manuscrito por IA, correção,
  itens acionáveis) e respostas subjetivas (`subjectiveAnswers`), ambas em
  Treinos; sinal entra no Mentor e no edital.
- **Edital/plano/concursos**: concursos em `settings.exams[]` com edital
  próprio por concurso; cobertura em `shared/editalCoverage.ts`; plano do
  dia por lente (rotina/edital/revisão). Revisões: método 25/50 dias +
  testes, camada de retenção com alvo — **explicitamente não é FSRS
  completo** (existe prévia `fsrsPreview`); backlog/coalescência de dívida
  de revisão com prévia/backup/undo.
- **Estatísticas**: visão geral/por tema/análise, heatmap, calibração,
  retenção, mastery, matriz de confusão, platô.
- **Caderno Vivo (`/ler`)**: leitura de PDF/documentos com
  micro-recuperações por seção e lições geradas por IA com jobs.
- **Simulados registrados** (`/mock-exams`, inclusive importação de prova
  oficial PDF+gabarito com prévia e confirmação) e
  `/simulado-inteligente` — distintos do simulado da base e do legado
  `/simulado`.
- **Configurações** (`/profile`): aparência, IA (provider/chaves), estudo
  (meta, intervalos, captura, pausa/janelas do Mentor), dados & sync.

## 3. Regras invioláveis do projeto

Estas regras são requisitos do projeto, derivados de decisões de produto e
de erros já cometidos. Não são preferências de estilo; violá-las já gerou
retrabalho.

1. **"Fazer tudo" = tudo, na mesma rodada, até commit/release.** Cada item
   ligado no caminho real: chamador + dado real + persistência + efeito
   visível. Módulo testado mas órfão/sem dado/invisível é **parcial**, e
   parcial com plano para "próxima rodada" **não é entrega** quando o
   escopo pedido era tudo. (Origem: v6.11.0, §4.)
2. **Sem freios impostos ao Mentor.** Nada de cooldown, silêncio noturno,
   cap diário ou janelas que calem. O Mentor pode falar quando e quanto
   houver fato relevante. Limite só se o aluno configurar; pausa pedida
   pelo aluno continua valendo. Só evitar rajada de texto idêntico no mesmo
   ciclo. Não reintroduzir nem defender freio "da literatura".
3. **Sem modelo alto no SOE.** Nada de Sonnet/Opus-class em nenhum caminho
   (default, opção de UI ou fallback). Chamadas LLM ficam baratas; custo adicional de tokens
   deve ser medido e declarado, com teto configurável pelo aluno; prefira
   zero LLM novo no caminho padrão.
4. **Compreensão geral, sem frases prontas.** Nada de patch para a string
   exata de um pedido de teste, nem exceção por frase. Corrigir a regra
   composicional (tempo incl. segundos/extenso/abreviações, conteúdo
   literal em qualquer posição natural, negação, anáfora, ambiguidade →
   perguntar) e provar em **variantes nunca usadas nos testes originais**.
5. **Testes verdes não provam pronto.** Mudança do Mentor se testa em
   conversa real (transcrição) antes de declarar pronta; comportamento em
   aparelho (app fechado/morto, notificação, layout real, volume real) só
   o aparelho real prova — dizer isso plainamente, com checklist curto, e
   **não ficar cobrando teste**.
6. **Dado de aluno jamais sobe.** Banco/dados de estudo de qualquer aluno
   são só validação local isolada: nunca GitHub/produção, commits, testes ou
   logs. Fixtures de regressão são **sintéticas**; relatórios só com
   agregados. Confira a árvore antes de qualquer push.
7. **TEC nunca na UI; integração fica.** Nome visível é "Browser". A
   conexão subjacente permanece como está até decisão expressa em contrário.
8. **Mentor não apelida aluno.** Nada de vocativo inventado. Segunda
   pessoa direta; nome/forma de tratamento só se o aluno
   pedir explicitamente.
9. **Mentor vê tudo, visivelmente.** Edital, gabarito, questões,
   discursivas, simulados etc. entram no contexto e no painel "O que o
   Mentor vê". Sem dado, declara ausência — nunca inventa número, nome de
   concurso ou meta.
10. **Apresentar gaps proativamente.** Plano ordenado do que falta vem
    junto da proposta/entrega, sem precisar ser perguntado. Roadmap privado
    lê como esconder o que falta.
11. **Pré-requisitos antes da decisão.** Hospedagem, endereço público,
    conta, custo, permissão e limite de plataforma entram na oferta, não
    depois da aprovação. (Origem: uma proposta de PWA iOS foi cancelada ao
    se constatar que exigia hospedagem HTTPS pública — não reviver sem
    decisão expressa.)
12. **Estimativa não é ordem.** Pergunta de estimativa/planejamento não
    autoriza executar. E fronteiras de staging definidas para uma entrega
    (ex.: coletar sem integrar) são respeitadas mesmo dentro de um escopo
    amplo.
13. **Nada que mude direção de produto, custo, hospedagem ou conta nova**
    sem decisão de produto expressa — isso vai como proposta, não como código.
14. **Comentários/emoji com cara de IA fora do código** (reações de chat e
    emoji de UI são feature e ficam). README bem resumido.
15. **Base de questões: fontes limpas.** PDFs oficiais de prova; PDF de
    cursinho só quando a banca não tem o arquivo; **nunca** banco de
    questões de terceiros. Pacote de distribuição em `soe-question-bank.zip`. Incluir em uma
    distribuição pública depende de autorização para redistribuir o
    conteúdo. O carregamento automático usa o pacote incluído no instalador.
16. **Aprovações pré-limpas.** Antes de trabalho sem supervisão,
    percorrer a cadeia inteira e dizer o que pode parar em cartão de
    aprovação. Nunca prometer "sem permissão" sem essa volta. Cartão
    aprovado sozinho pode não executar — conferir o head remoto antes de
    repetir o passo.

## 4. Histórico de desenvolvimento

Contexto: dossiês de proatividade foram entregues em 2026-12-10/12 e uma
primeira implementação existia, mas no Android o Mentor não
agendava/chamava. Em **2026-12-17** começou a rodada de correção completa
do Mentor (partindo de v6.10.15). Daí em diante:

| Versão  | Data  | O que foi                                                                                                                                                                                                                                        |
| ------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 6.10.16 | 17/12 | Diagnóstico da ignição one-shot silenciosa do Mentor; ignição repetível, status/motivos persistidos, diagnósticos no Perfil. PR #6.                                                                                                              |
| 6.10.17 | 17/12 | Follow-ups literais/lembrete (palavra literal era ignorada), reações de chat, layout de chat redesenhado. PR #7, suíte 1.505.                                                                                                                    |
| 6.10.18 | 17/12 | Extrator literal robusto, follow-ups em fila de alarme nativa própria (sobrevive a boot), proatividade sem chave de IA/permissão, composer livre da barra inferior. PR #8, 1.523 testes.                                                         |
| 6.10.19 | 18/12 | Mentor proativo v2: decisão fresca no dispatch, sinais mais ricos, aprendizado por feedback, recados acionáveis, fingerprints. **TEC → Browser** em tudo que é visível. PR #9, 1.556 testes. Java não compilado localmente.                      |
| 6.10.20 | 18/12 | Decisão nativa em background a cada 30 min com app fechado/morto (snapshot de sinais), compreensão composicional geral, painel "O que o Mentor vê", sem apelidos, caderno de erros vivo, voz, importador de prova oficial. PR #10, 1.646 testes. |
| 6.10.21 | 19/12 | Simulação de 14 dias expôs três motores sem vocabulário comum; vocabulário unificado de 12 intents, ledger único, plano ancorado, intents positivos, fixes gerais (crash, XSS, UTC-vs-local). PR #11, 1.720 testes.                              |
| 6.10.22 | 20/12 | O caminho real com app fechado tinha furos que a simulação não media: segurança LAN (token, proxy/SSRF, CORS, XSS), orçamento/fingerprint únicos, compreensão de 39% → bateria 245/245. PR #12, 1.781 testes.                                    |
| 6.10.23 | 20/12 | Varredura científica de proatividade/estudo implementada (FSRS completo explicitamente fora). PR #13; build Android do CI quebrou (Java), corrigido no PR #14. 1.865 testes.                                                                     |
| 6.10.24 | 20/12 | **Remoção de todos os freios impostos** (cooldown, silêncio, cap, janelas) em JS/server/Dexie/desktop/Android, por ordem direta. Bugs de dados reais corrigidos. PR #15, 1.881 testes.                                                           |
| 6.10.25 | 20/12 | No aparelho só chegava calendário: backlog de revisões saturava o sinal. Força dessaturada, rotação com memória do já dito, notificação também no chat, coalescer dívida com prévia/backup/undo. PR #16.                                         |
| 6.11.0  | 22/12 | Big release dos **48 estudos novos** de proatividade + limpeza de ~568 comentários com cara de IA (118 arquivos, sem tocar lógica). **Só 13 itens no caminho real; 31 parciais** com plano para depois. PR #17, 2.047 testes. Ver §4.1.          |
| 6.12.0  | 22/12 | Parciais rejeitados; os 31 itens ligados no caminho real na mesma sessão. **Todos os 48 estudos com destino real**, zero LLM novo, zero freio, zero modelo alto. PR #18, 2.174 testes, verificador aprovou na 3ª passada.                        |
| 6.13.0  | 23/12 | **Banco de questões fases 0–7 + auditoria de completude/UI-UX** (§4.2). PR #19 mergeado, release publicada com APK/exe/AppImage conferidos.                                                                                                      |
| 6.14.0  | 23/12 | Consolidação da base e confiabilidade (§4.3): treino misto, simulado com rascunho/retomada, explicação pós-erro, estatísticas por assunto/formato/tempo, `MUSE.md` → `AI.md`. Direto na main. |
| 6.14.1  | 23/12 | Base incluída no instalador: `soe-question-bank.zip` na raiz, instalação automática na primeira abertura, inclusive offline. Direto na main. |
| 6.15.0  | 23/12 | Redesign da aba Questões: treino no topo, Continuar prioritário (sessão persistida + rascunho de simulado), atalhos com contagem, filtros à esquerda/lista como corpo, Gerenciar base discreto, runner em coluna de leitura. |

### 4.1 O erro da 6.11.0 (lição permanente)

A ordem era implementar **todos** os 48 estudos naquela noite. A 6.11.0
saiu com 13 no caminho real, ~31 parciais/órfãos e um plano para a próxima
rodada — reportado com honestidade, mas mesmo assim **não era o que foi
ordenado**. Os parciais foram rejeitados no mesmo dia, tudo foi ligado na mesma
sessão e a 6.12.0 fechou os 48. Daí a regra nº 1 do §3 e o verificador
independente item a item traçando cada item do gatilho ao efeito — contar
arquivo/teste/mecanismo não prova nada.

Outras lições registradas: declarar pronto por teste verde falhou
repetidamente (6.10.16–6.10.25, cada uma reprovada no uso real de um jeito
novo); simulação ≠ caminho real com app fechado; freios "da literatura"
foram removidos e não voltam; push/PR travando em cartão de aprovação com
sem supervisão aconteceu mais de uma vez (regra nº 16); merge sem bump
não gera release (o workflow pula build se a tag já existe).

### 4.2 Base de questões e integração (6.13.0)

**Coleta** (2026-12-22, primeiro só estimativa/planejamento, execução só
após autorização expressa): base própria de PDFs oficiais de prova
2020–2026, fatiada por banca/ano/disciplina/tema; PDF de cursinho autorizado
quando a banca não tem o arquivo; nunca banco de terceiros. A coleta foi
mantida separada da integração até decisão expressa, preservando tudo o que
foi coletado e recuperando as disciplinas fracas. **v1.5.5 aprovada em re-auditoria independente (2026-12-22):**

- **12.863 questões** — TI 4.970, Português 2.417, Direito Administrativo
  1.690, Direito Constitucional 1.326, Inglês 984, Matemática 932,
  Raciocínio Lógico 544 (RL 500+ aceito por ora, sem mais coleta de RL).
- Por banca: Cebraspe 9.846, FCC 1.001, FGV 640, Quadrix 595, IBFC 513,
  Cesgranrio 244, Vunesp 24.
- Auditoria: **quebradas 1,5%** (meta <2%), **disciplina 99,5%**,
  **gabarito 0 erro**, **assunto específico 78,9% — fraco, usar com
  cautela** (a UI diz isso, não vende precisão).
- Pacote local de ~36 MB (12.863 questões, 363 imagens), **fora do repo e
  da release pública**, importação manual.

**Integração** (fases 0 a 7, 2026-12-22; arquitetura definida: banco
constantemente atualizado, totalmente separado do banco do usuário, app
recebe/lê, Browser fica, filtros facetados + aba Questões para resolver a
qualquer hora):

- Desvio justificado do plano: **Dexie `SOE_Questoes` separado nas duas
  plataformas** em vez de SQLite desktop + leitura Android duplicada —
  paridade real, zero dependência nativa; desempenho no aparelho só o
  aparelho prova.
- Defaults adotados: importação manual v1 sem hospedagem
  pública, confirmação em atualização mobile, Lab legado, opção de modelo
  caro removida, sem seed embutido, sem explicação por LLM na v1.
- **F0** decisões + remover defaults de modelo alto. **F1** pacote
  (manifest/sha256/tombstones/changelog), importação validada, staging,
  troca atômica, rollback. **F2** mesmo store no Android, offline, file
  picker. **F3** aba Questões completa + registro desde o 1º uso + teto de
  tentativas 3.000→100.000 + contador por fonte. **F4** favoritos, revisão
  SM-2, histórico, cadernos. **F5** simulado da base sem LLM; adaptativo
  prefere a base. **F6** Mentor enxerga/usa a base, zero LLM padrão.
  **F7** atualização por fonte configurável com confirmação, sem publicar o
  pacote.
- **Auditoria de completude + UI/UX** (2026-12-23: verificar o que ficou
  de fora / o que daria para adicionar de bom **e fazer**; interface
  agradável ou aprimorar): entraram dedup Browser×base, selo de
  gabarito corrigido, reportar questão, `storage.persist()` com aviso,
  toque de 44px no mobile, chips de filtro, estados
  loading/erro/vazio distintos, progresso de importação, contraste e
  acessibilidade. Descartado com motivo: explicação por LLM (v1 sem),
  assinatura criptográfica (sha256 basta na importação manual), hospedagem
  pública (decisão pendente), seed/SQLite nativo/FTS, apagar o Lab de vez.

**Verificação:** verificador independente item a item, **22 passadas**. A 1ª
reprovou com 3 bloqueios reais (toda questão certo/errado corrigida como
errada; Mentor órfão sem enxergar a base; revisão SM-2 nunca nascia) —
corrigidos e reconfirmados. O gargalo virou a compreensão do chat,
fechando classe a classe (negação, recusa, cleft, aversão, relato…) até a
intervenção de escopo: corrigir a classe atual, **uma** re-verificação
realista, resíduo exótico vira limite conhecido, seguir para
suíte/commit/ship — lição: teto no perfeccionismo do verificador para não
comer a entrega. Bateria realista: **119/124** pedidos coloquiais. Suíte:
**260 arquivos, 2.420 testes, 2.417 verdes** (2 falhas corrigidas depois;
1 timeout sob carga tratado como flaky — atribuição **[não confirmada]** por
re-execução limpa). O e2e do PR #19 falhou porque o teste ainda esperava a
tela antiga em `/simulado`; corrigido para provar o comportamento novo,
checks verdes, merge e release publicados.

### 4.3 Consolidação da base e confiabilidade (6.14.0)

Implementada a partir das duas auditorias da 6.13.0 nesta branch:

- **Dados.** Importação Excel em Edital com verificação de tópicos, prévia de
  substituição e versão anterior gravada junto da importação. Anotações com
  rascunho por ID, gravação serial por anotação, recuperação depois de falha,
  edição de título e corpo juntas e importação local de TXT/PDF selecionável
  com prévia. O destino da cópia automática pertence ao aparelho. Restauração
  preserva a configuração local e o motor JSON exige caminho absoluto.
- **Base de Questões.** Tentativa usa ID estável e hora original. Ao falhar,
  a fila conserva novas entradas durante o reenvio e remove a confirmada
  por ID. Questões sem tópico compatível ficam no histórico da base com
  disciplina e assunto originais. O treino misto combina revisões, erros
  e inéditas respeitando o recorte. A explicação pós-erro fica ligada
  à tentativa. Estatísticas incluem assunto, formato, amostra e tempo.
- **Simulados da base.** O rascunho local guarda ordem, respostas, versão
  da base, prazo e regra da nota. A pontuação desconta só erros C/E quando
  marcada essa opção. Resultado e histórico usam a mesma regra. A revisão
  permite imprimir e abrir provas concluídas pelo Histórico de Simulados.
  As alternativas podem ser embaralhadas quando a questão admite.
- **Treino no fluxo existente.** Diagnóstico usa questões da base primeiro
  quando há correspondência com o tópico e grava linha de base. A
  micro-sessão pós-erro também pode usar questões da base. O runner
  permite navegar pelas alternativas com setas do teclado.
- **Mentor.** Conversa, histórico, lembretes e pedidos determinísticos da
  base ficam disponíveis sem chave. O parser trata data civil, dia da
  semana, horários compostos em orações e relatos sobre ações de terceiros.
  O aviso de versão é uma notificação com botão para abrir as novidades.
- **Desempenho e métricas.** Histórico e Revisões entregam páginas e totais
  com contratos compartilhados entre servidor e Android. A exportação do
  Histórico carrega sob demanda. A meta diária usa o log de sessões e
  o dia local. O gráfico de simulados preserva a data civil, e o
  Caderno de Erros cabe na largura móvel.

### Resolvedor de questões (6.15.2)

O mapa do treino indica a questão atual, as respondidas e as puladas.
Voltar à lista mantém a posição e as respostas da sessão. Encerrar fica
no menu do mapa. As setas no grupo de alternativas somente selecionam a
opção, enquanto os botões do resolvedor navegam entre questões.

Os filtros da exploração têm controles de disciplina, banca e assunto.
Os demais ficam em Mais filtros. Em telas estreitas, o painel dedicado
mostra o total enquanto o recorte é ajustado. Chips no treino rápido
mostram os critérios aplicados e permitem removê-los.

### Central de avisos e revisão das artes (6.16.2)

- O sino do layout Novo abre um histórico local com indicador de não lidas.
  `NotificationInbox.java` guarda os novos avisos do Mentor entregues pelo
  Android. A interface importa esses avisos ao abrir ou voltar ao app.
  Revisões e DOU entram quando o Capacitor informa o recebimento ou o toque,
  ou enquanto o aviso aparece na lista de entregues do sistema. A central
  não importa avisos antigos que já foram descartados. Limite de 100 entradas.
- Revisões cancelam apenas seus próprios agendamentos. O marcador diário
  é gravado depois de consultar os dados e confirmar o agendamento.
- A tela Aparência ganhou prévias de tema, modo Sistema, zoom por tamanho e
  os controles Reduzir animações e Leitura focada. Em Ler, é possível sair
  do modo focado pelo cabeçalho do leitor.
- O calendário guarda eventos no perfil local. Sessões ganhou registro
  manual e período personalizado. Estatísticas usa os dois períodos para
  comparar desempenho e guarda a meta escolhida neste aparelho.
- A publicação da 6.16.1 foi bloqueada por asserções com títulos antigos.
  Os testes esperam Plano de estudos e Sincronizar na aparência Novo.

### Questões e histórico pessoal (6.16.1)

- O pacote compartilhado contém apenas o conteúdo das provas. Respostas,
  favoritos, cadernos e revisões pertencem ao usuário do banco local.
  Desktop e web usam o ID do contexto do servidor. No Android as tentativas
  ficam em `settings.questionAttempts` do usuário no Dexie. O app continua
  com **um perfil local por instalação**, sem autenticação multiusuário.
- A aba usa `auth.me` para separar rascunhos, reportes, log local e filas
  por ID. O usuário 1 preserva as chaves anteriores. Tentativas e revisões
  usam IDs estáveis no reenvio. Mutações imperativas usam `utils.client.study`.
- `shared/bankActivity.ts` inclui respostas sem tópico nos totais de Início
  e Estatísticas. As já vinculadas entram pelo contador do tópico, uma vez.
  Sessões agrupa por dia local e `bankSessionId`. Registros antigos sem ID
  formam um resumo diário por modalidade. Não há gravação de tempo em dobro.
- `TopicFilter.tsx` mostra os temas do pacote agrupados por disciplina,
  com busca e contagens. `assuntosPorDisciplina` vale na lista, no sorteio
  e nos cadernos. O treino rápido e cada cota do simulado têm seletor de tema.
  Assuntos homônimos permanecem separados nas estatísticas.
- No celular, o layout Novo segue as artes no cabeçalho, na barra inferior,
  no painel Mais e na grade Estudar. O painel usa diálogo acessível. A aba
  Estudar segue indicada durante a navegação pelas suas ferramentas.
- A visão geral de Estatísticas tem período selecionável, gráfico de área por
  dia e barras por disciplina, com base nos registros. Dias sem respostas
  deixam lacunas. Sessões antigas com totais suprem dias sem tentativas.
  Relatórios detalhados, impressão e análise permanecem acessíveis.
- O padrão visual também foi revisto nas telas de Plano, Calendário, Ler,
  Mentor, Sessões, Sincronizar, Perfil e Simulados em desktop e celular.
- O backup pode ser feito mesmo para quem só usa a Base SOE. A restauração
  no Android separa as tentativas pelo dono, independentemente da ordem dos
  usuários no arquivo.

### Aparência do aplicativo (6.16.0)

O Layout lê `soe_appearance_layout_v1` localmente por dispositivo. `modern`
é o padrão e `previous` preserva o desenho anterior. Essa escolha não muda
`settings.uiMode` (navegação focada/completa), `settings.layoutMode`
(HomeV2/ClassicDashboard), `soe_dark`, `soe_color` nem o zoom. O seletor
fica em Perfil → Aparência. Layout define `data-soe-layout` na raiz. As
cores modernas são escopadas por atributo e o CSS anterior segue separado.
O Mentor compara a acurácia dos dois últimos relatórios do Browser nos alertas de queda. A prática abre a Base SOE filtrada, e a ação de teoria prepara um rascunho para envio manual.
O Android mantém a barra inferior no fluxo flex. O mapa local tRPC também
expõe `study.recentSessions` a partir de `studySessionLog`.

No visual Novo, Hoje, Estudar e Simulados leem os rascunhos existentes
em `questionDrafts.ts`. Os links de retomada levam à Base SOE, que
consome o parâmetro `retomar` após a instalação da base e reutiliza o
fluxo original. Plano abre a data correspondente na agenda por `dia`.
No móvel, as ferramentas de Ler abrem num painel sobre o leitor.
Sessões filtra por data no servidor e no Dexie, busca por tópico e
apresenta acurácia ponderada quando há contagens. Sync informa quando
o diagnóstico completo só está disponível no computador. Uma cópia
de segurança só é anunciada quando consta na lista local.

Os conceitos em `/workspace/soe-conceitos` guiaram a aparência. As
capturas da implementação em `/workspace/soe-616-prints` usam dados
sintéticos. A revisão visual do Android no Chromium cobre o tamanho
móvel. O APK debug 6.16.0 foi compilado com Gradle 8.14.3, JDK 21 e
SDK 36. A assinatura de debug e a presença da Base SOE foram verificadas.
A validação de teclado, gesto Voltar e câmera ainda requer um aparelho
com o aplicativo nativo.

## 5. Estado atual verificado

- **v6.13.0 publicada** (2026-12-23): PR #19 mergeado, `build-and-test` e
  `e2e` verdes, release com `Android-SOE-v6.13.0.apk`,
  `Windows-SOE-v6.13.0.exe`, `Linux-SOE-v6.13.0.AppImage` + metadados de
  auto-update conferidos. Pacote de questões fora da release.
- Funciona (provado em código/teste/conversa simulada): Mentor com contexto
  real e decisão determinística, proatividade com app aberto, snapshot +
  worker Android de 30 min, aba Questões completa com filtros/treino/
  favoritos/revisão/cadernos/simulado da base, Mentor usando a base sem
  LLM, Browser coexistindo com dedup, backup/merge/sync LAN, flashcards,
  discursivas, edital/plano, estatísticas, Caderno Vivo.
- **Limites conhecidos:** assunto específico da base ~78,9%; questões
  antigas de Direito/TI podem estar desatualizadas (flag de atualidade,
  fora do padrão de simulado sério); compreensão do chat falha em
  construções exóticas de aversão/anáfora (cai para conversa, sem treino
  errado); force-stop do Android cancela alarmes (plataforma); decisão
  fresca perfeita com dado de outro aparelho não sincronizado exigiria
  servidor/push.
- **Só o aparelho real prova** (pendente, não declarar pronto):
  importar os 36 MB no celular e no desktop, persistência/evicção do
  IndexedDB, uso offline, imagem na tela, confirmação de atualização,
  micro-sessão da base e proatividade com app fechado/morto, volume e
  variedade reais de mensagens, notificação aparecendo no chat, layout
  real (composer, safe-area, Concursos no Plano), voz no WebView.

## 6. Próximas validações e decisões

1. **Android e Electron com o pacote completo.** Instalação automática dos
   aproximadamente 36 MB, funcionamento offline, imagens e textos de apoio,
   reabertura, atualização confirmada e recuperação da versão anterior.
   No Android, testar notificações em aparelho com o app em segundo plano
   e fechado, retorno ao chat, safe-area e teclado. Respeitar o comportamento
   do Android após force-stop. Testar com o pacote autorizado separado.
2. **Base v1.5.6+.** Priorizar precisão de assunto, atualidade e cobertura
   das bancas e disciplinas com pouca amostra. Só usar as fontes
   autorizadas da seção 3. Hospedagem e verificação periódica de atualização
   dependem de decisão de produto, permissões de redistribuição e custo.
3. **Medir cobertura do edital na base.** O treino misto e os treinos
   por assunto já mostram insuficiência do recorte. Ainda falta uma
   visão por tópico do edital indicando grupos bem ou pouco cobertos.
4. **Exportação e continuidade.** A revisão do simulado pode ser impressa.
   Definir os formatos adicionais para exportar recortes e figuras.
   Acompanhamento do Mentor em tempo real com outro dispositivo depende
   dos dados sincronizados e da plataforma.
5. **Manutenção.** Confirmar no caminho real os relatos ainda sem
   reprodução. Manter casos sintéticos de perda de dados, viradas de
   fuso, agendamento, retorno ao simulado e grandes filas. Publicação
   de release segue a cadeia da seção 7.

## 7. Como trabalhar neste repo

Ambiente: Node ≥ 22.12 (`.nvmrc`), npm ≥ 10, único lockfile.

```bash
npm ci                  # instala exatamente o lockfile
npm run dev             # servidor dev em http://127.0.0.1:3000
npm run desktop:dev     # dev + janela Electron
npm run check           # tsc do app + tsc dos testes
npm run lint            # eslint
npm run test            # vitest (suíte principal)
npm run test:journeys   # jornadas + tz (portão do release, não do PR)
npx playwright test     # e2e (2 specs; sobe dev server se preciso)
npm run build           # vite + esbuild → dist/ (com seed de exemplo)
npm run build:clean     # idem, seed limpo (é o que o release usa)
npm run format          # prettier
npm run audit:mentor    # auditoria do Mentor
```

- **Testes**: Vitest principal (`tests/**/*.test.*` + `server/**/*.test.*`,
  happy-dom, timeout 20s); jornadas em node com SQLite e
  `TZ=America/Sao_Paulo`; Playwright e2e (Chromium). Husky pre-commit roda
  lint-staged **e a suíte inteira** — commit local é lento por desenho.
  Fixtures sintéticas em `tests/fixtures/`; dado de aluno nunca entra.
- **Versão**: fonte única é `package.json` → `version` (Android e Electron
  derivam). Notas em `client/src/constants/changelog.ts` (mais recente
  primeiro) — **bump sem entrada no changelog quebra a suíte**
  (`tests/changelogVersion.test.ts`). Feature grande = minor, correção =
  patch. Bump + changelog entram **antes** do merge, no mesmo pacote.
- **Branch/commit**: `feat/<slug>` ou `fix/<slug>` a partir de `main`;
  commits em português, conventional (`feat(questoes): … (6.13.0)`).
  Merge via PR com merge commit (não squash). Conferir o head remoto antes
  de trabalhar — clone local pode estar atrás.
- **Cadeia de ship**: branch → commits → bump/changelog → push → PR com
  descrição honesta (ligado no caminho real × parcial) → checks verdes
  (`build-and-test`: check+lint+test+build+scan de segredos+smoke;
  `e2e`: produção + Playwright) → merge na `main` → workflow
  `release.yml` automático (portão `quality` incl. jornadas; **se a tag
  `v<versão>` já existe, builds são pulados** — merge sem bump não gera
  release) → builds Android (Java 21, keystore via secrets; sem secret o
  APK sai debug com warning) / Linux AppImage / Windows NSIS → publica só
  com os 5 arquivos obrigatórios (APK, exe, AppImage, `latest.yml`,
  `latest-linux.yml`) → **conferir a release publicada e os assets**.
  Documento puro não cria release nova.
- **Push via API do GitHub**: lote grande pode tomar 403 na criação
  da árvore; o que funciona é **lotes de ~15 arquivos**. Cartão de
  aprovação aprovado não executa sozinho — conferir o head remoto e
  reenviar se não mudou. Bloqueio de aprovação = checkpoint commitado +
  passo exato reportado, sem loop.
- **Distribuição da base**: a versão 1.5.5 está em `soe-question-bank.zip`
  na raiz, com 12.863 questões e 363 imagens. O Vite disponibiliza esse
  arquivo em desenvolvimento e o copia para os builds. A release inclui
  o ZIP avulso e a base dentro dos instaladores. Para atualizar o pacote,
  substitua o ZIP pelo gerado com o novo manifesto. Aparelhos com base
  ativa podem atualizar em Questões → Gerenciar.
- **Cuidados**: `data/` e backups ignorados, nunca
  commitar banco; `.env*` ignorado (exceto `.env.example`), CI varre o
  bundle por segredo; bloco `SOE_BROWSER_CORE` é gerado — rodar
  `scripts/sync-browser-core.mjs` e commitar os 4 alvos juntos; toda
  procedure nova precisa de espelho servidor×Android via `shared/`.
- **Fora do repo**: checklists, logs de rodadas de manutenção e os
  artefatos intermediários de coleta/extração/relatórios da base de questões são
  material de trabalho não versionado e não devem ser commitados.


## 8. Plano de evolução — Mentor como núcleo do SOE e aparência Monocromática

**Estado:** implementação da seção 8 sobre a branch
`feat/mentor-agente-implementacao`. O plano entrou na main pelo PR #26.
O PR #27, já fechado, deixou a aparência e partes do Mentor no caminho real.
Os checkpoints abaixo preservam essa trilha e a validação da 6.17.0.
A entrega atual é um PR para revisão. Merge e release seguem a seção 7.

### 8.1. Resultado de produto e invariantes

O aluno abre o SOE e entende o que fazer agora, por que, quanto tempo levará
e como começar. O Mentor acompanha objetivos, identifica oportunidades,
prepara trabalho, conversa espontaneamente e verifica o efeito das suas
intervenções. Não é apenas chatbot, nem notificador periódico, nem substitui
a decisão do estudante. Preservar ferramentas e rotas; revelar detalhes
sob demanda. Muse/Dots são referências comportamentais, não dependências.
Manter todas as regras da seção 3: em particular, não impor cap, cooldown
ou horário silencioso; respeitar preferências explícitas; não inventar dados;
não subir dados pessoais; zero LLM adicional no fluxo padrão, modelos baratos
e nenhuma nova infraestrutura. Autonomia não equivale a modificar dados
do aluno sem autorização.

### 8.2. Fase A — auditoria e contratos

- Inventariar chamadores reais, gatilhos, estado, persistência e resultados
  de mentorContext, mentorFacts, mentorSignals, mentorCatalog, mentorCycle,
  mentorDecision, mentorVerdict, mentorPolicy, mentorProactiveV2, mentorBeat,
  mentorBeatV21, mentorPresence, mentorOpportunity, mentorDelivery,
  mentorAgenda, mentorFollowUp, mentorReflection, mentorMemory e mentorEfficacy.
  Conferir os orquestradores server/mentorProactive.ts, mentorRouter.ts,
  client/src/lib/mentorProactiveLocal.ts, mentorBeat*, localDb.ts e worker
  Android; localizar divergências e caminhos órfãos. Não duplicar motor.
- Mapear cada dado (edital, provas, acertos/erros, revisões, sessões, metas,
  flashcards, redação, conversas e agenda) da origem até o contexto; indicar
  ausência, idade, unidade e procedência. Verificar dedup e dados atrasados.
- Registrar baseline de casos sintéticos e métricas: oportunidades reais,
  razões de silêncio, entrega, ações iniciadas/concluídas, duplicatas,
  latência, chamadas/tokens, falhas e paridade. Não usar volume de avisos
  como proxy de inteligência. Identificar o que já existe antes de criar.

### 8.3. Fase B — ciclo agêntico compartilhado

- Evoluir contrato puro existente: observar eventos e snapshot → extrair
  evidências → gerar candidatos → avaliar benefício, urgência, confiança,
  frescor, objetivo e esforço → escolher comunicar, preparar ação, perguntar
  ou silenciar com razão → entregar → observar resultado → atualizar memória.
  Separar inferência estimada de fato medido; explicar incerteza.
- Tratar oportunidades de prevenção (esquecimento), recuperação (erros,
  atraso), progresso (melhora com amostra suficiente), planejamento
  (mudança de disponibilidade), acompanhamento de compromissos e lacunas
  de dados. Não disparar apenas por relógio ou congratular sem evidência.
  Reavaliar oportunidade quando evidência muda; deduplicar por fato/episódio,
  não por intervalo temporal global. Nenhum freio imposto.
- Identidade estável da intervenção e ledger com estados elegível,
  preparada, entregue, vista, aceita/adiada/dispensada, iniciada,
  concluída, avaliada, expirada; adaptar estados já existentes em vez de
  criar tabela paralela. Idempotência em reprocessamento, reinício, sync e
  notificação simultânea. Persistir motivo e referência verificável.
- Gatilhos: abertura/retorno, escrita relevante, conclusão de sessão,
  virada de data, compromisso vencido e beat existente. Coalescer escritas
  técnicas redundantes sem suprimir fatos relevantes. Android nativo
  mantém decisão com app fechado: snapshot atualizado, contrato equivalente
  Java/TS, ledger importado, deep link e tratamento de permissões/boot.
  Electron em bandeja: verificar execução; web fechado e force-stop
  Android têm limites de plataforma, não prometer execução permanente.
- Sem LLM obrigatório novo: decisão e preparação verificáveis em shared;
  conversa/análise usa provedor barato BYOK já existente. Se chave ausente,
  ações e avisos úteis continuam. Conteúdo externo é dado, não instrução.
  Nenhuma ferramenta invocada por texto não validado do modelo.

### 8.4. Fase C — ações e aprendizagem longitudinal

- Reusar catálogo de capacidades e rotas: revisão, micro-sessão de questões
  com recorte real, caderno de erros, teoria guiada, flashcards, redação,
  plano e análise. Cada ação tem pré-condição, alvo, justificativa,
  duração estimada quando fundamentada, resultado esperado e fallback.
  Não oferecer questões inexistentes nem confundir plano com execução.
- Ações de leitura/preparação podem ser automáticas; iniciar estudo ou
  alterar planejamento, metas ou registros requer ação explícita ou
  delegação configurada, escopo limitado e reversibilidade quando possível.
  Exibir preview/diff antes de confirmar; revalidar dados; impedir execução
  dupla; informar sucesso só após persistir. Nada de excluir dados em
  automático. Manter histórico e opção de desfazer onde seguro.
- Memória: preferências declaradas, objetivos, compromissos, dificuldades
  e hipóteses com origem e confiança; distinguir inferência de declaração;
  permitir inspeção/correção e não transformar recusa isolada em preferência.
  Retomar conversa e compromisso com contexto, sem vocativo inventado.
- Eficácia: associar intervenção e sessão posterior; comparar antes/depois
  por tópico com amostra e janela apropriadas; distinguir correlação de
  causalidade; aprender formato/estratégia preferidos e rever recomendações
  improdutivas. Sem penalizar ausência, sem criar pressão artificial.
  Feedback positivo e negativo alimenta decisão; não impor cooldown.
- Paridade: toda procedure/persistência alterada tem contrato shared,
  servidor/SQLite/JSON e Android/Dexie; coleções novas só se indispensáveis,
  incluídas no catálogo, migração, backup e merge. Testar registros antigos.

### 8.5. Fase D — experiência integrada e comunicação

- Hoje: uma próxima ação principal com motivo, CTA funcional e alternativa;
  plano/retomada, progresso e próximas atividades em segundo plano.
  Sem dados: onboarding acionável (importar edital, definir objetivo ou
  iniciar estudo); sem oportunidade: mostrar estado honesto, não mensagem
  inventada. Não duplicar o mesmo insight em vários cards.
- Mentor: chat contínuo com mensagens espontâneas no mesmo histórico;
  cartões com ações reais, respostas rápidas contextualizadas, status de
  entrega e resultado, reação/adiamento configurável. Painel “O que o
  Mentor vê” preservado; diagnóstico técnico sob demanda.
- Central de avisos: unificar IDs de avisos e conversa, levar ao recado
  correspondente; evitar notificações órfãs ou repetidas entre canais;
  mostrar permissões e limitações reais; manter preferências atuais.
- Estudar: ferramentas agrupadas por objetivo, retomada de rascunho e
  links diretos do Mentor; Planejar: proposta editável e agenda; Evolução:
  métricas explicáveis e próximas ações, detalhes avançados disponíveis.
  Navegação Hoje/Estudar/Planejar/Evolução/Mentor como referência visual,
  preservar acesso às outras rotas via grupos/atalhos; validar desktop
  e mobile sem regressão de navegação focada/completa.
- Acessibilidade: linguagem cotidiana, foco visível, rótulos acessíveis,
  contraste WCAG AA, alvos de toque adequados, teclado, zoom, modo
  leitura focada, redução de movimento, safe-area e composer com teclado.

### 8.6. Fase E — aparência Monocromática opcional

- Terceira opção em Perfil → Aparência: Monocromático, identificador
  estável monocromático (usar `monochrome` no código). Persistir pela
  chave soe_appearance_layout_v1; aceitar valores antigos e fallback.
  Não substituir modern/previous nem mudar padrão. Modo claro/escuro/
  sistema, zoom, leitura e animação independentes. Preservar cor escolhida
  para outros layouts; Monocromático usa neutros enquanto ativo.
- Alterar ThemeContext.tsx, Profile.tsx, Layout.tsx, index.css e componentes
  que ramificam por appearanceLayout; inventariar seletores data-soe-layout
  e testes. Reutilizar estrutura moderna quando adequado, escopar tokens
  próprios; sem duplicar telas ou regras de negócio.
- Direção das artes aprovadas: escuro #0b0b0b, superfícies #171717/#222222,
  bordas #303030, texto #f5f5f5, secundário #b3b3b3, CTA branco com texto
  preto; claro #fafafa, superfícies brancas/cinza suave, texto #171717,
  CTA preto. Cores semânticas discretas apenas para estados necessários;
  não depender exclusivamente de cor. Tipografia simples, espaço,
  hierarquia e cards arredondados, sem gradientes decorativos pesados.
- Prévia no seletor, Hoje com ação principal, Mentor com mensagens e
  cartões, Evolução com gráficos legíveis; aplicar coerência em Plano,
  Estudar e demais telas. No desktop sidebar e painel contextual quando
  útil, no mobile barra inferior no fluxo flex, sem sobrepor teclado.
  Dados das artes são ilustrativos; jamais hardcode de métricas na UI.
- Validar claro/escuro/sistema, persistência após reabrir, troca entre
  três layouts, cores anteriores intactas, 360/390/768/1280 px, zoom,
  foco, menus, scroll, gráficos e estados vazio/carregando/erro.

### 8.7. Fase F — testes, publicação e registro

- Unitários: prioridade, incerteza, dedup, ausência de dados, mudança de
  objetivo, reavaliação, autorização, resultado, fuso/dia civil, regras
  de preferência; paridade Java/TS e servidor/Dexie.
- Integração: evento real sintético → contexto → decisão → oportunidade
  persistida → aviso/chat → CTA → execução → resultado/memória; reload,
  sync, erro de API, falta de chave, permissões negadas, offline.
- Conversas com variantes inéditas e transcrição sintética: atraso,
  melhora, dúvida ambígua, recusa, retomar compromisso, pedido de pausa,
  correção de memória, ausência de evidência e conflito de prioridades.
- Executar npm ci, check, lint, test, test:journeys, audit:mentor,
  Playwright, build:clean conforme §7; capturas responsivas. Comparar
  baseline de latência e chamadas LLM (zero novas no padrão).
- Checklist físico Android: aberto, segundo plano, morto pelo sistema,
  reinício, permissão negada/concedida, toque no aviso, retorno ao chat,
  ausência de duplicatas, teclado e safe-area; force-stop documentado.
  Desktop: bandeja, reabertura, offline e atualização. Não declarar
  validado em aparelho sem evidência.
- Cada fase tem commit rastreável e indicação de estado neste AI.md:
  planejado / implementado / testado / pendente de aparelho / bloqueado.
  Antes de merge: bump minor e changelog conforme §7, PR, checks verdes,
  merge commit e verificação da release e assets; documento puro não
  gera release. Se aprovação/ambiente bloquear, registrar checkpoint e
  comando/ação exata faltante. Não marcar escopo inteiro como concluído
  por implementação parcial.

### 8.8. Critérios de aceite e rastreabilidade

| Entrega | Critério observável | Estado |
| --- | --- | --- |
| Motor integrado | Evidência real até resultado persistido, sem duplicação | Ver checkpoint 8.10 |
| Proatividade | Iniciativa útil, silêncio justificado e seguimento contextual | Ver checkpoint 8.10 |
| Autonomia | Ação preparada e confirmação/delegação verificável | Aceite e recorte revalidados no storage |
| Memória e eficácia | Continuidade, correção e avaliação sem causalidade inventada | Ver checkpoint 8.10 |
| Hoje e ferramentas | Próximo passo executável e acesso preservado | Sugestão registrada em Hoje com abertura do material |
| Comunicação | Aviso e conversa ligados, preferências respeitadas | Ver checkpoint 8.10 |
| Monocromático | Terceira opção persistente, responsiva, claro/escuro | Terceira opção integrada com teste de troca e persistência |
| Paridade e qualidade | Suítes, conversa e build comprovados | Ver checkpoint 8.10 |
| Android/Electron | Validação em ambiente real registrada separadamente | Ver checkpoint 8.10 |
| Release | PR/checks/versão/assets conferidos | Ver checkpoint 8.10 |

Checkpoint inicial: arquivo de planejamento antes de qualquer mudança
funcional desta iniciativa. Auditoria de implementação e testes ainda
não executados; o catálogo existente é baseline documental, não prova
independente. Decisões de design (nome, paleta, organização progressiva)
são propostas de implementação dentro do escopo autorizado.

### 8.9. Checkpoint de implementação — PR #27

- Auditoria parcial: servidor e Android/Dexie chamam `planMentorCycle`; já existem seleção por necessidade/ganho, forma pedagógica, memória de resposta, auditoria e guardião. A decisão legada F1 não desconta janelas/dispensas no score efetivo. No veredito do catálogo existe ainda supressão por grupo após reação explícita; revisar granularidade junto com a identidade do ledger, sem introduzir cooldown. Worker Java, concorrência, sincronização e associação longitudinal ainda precisam de auditoria e validação.
- Fase E: 11 commits iniciais até `b9412b5` adicionaram `monochrome`, seletor, paleta e integração às telas modernas; CI build-and-test e e2e concluíram com sucesso nesse SHA. Isso não comprova fidelidade às artes nem acessibilidade/contraste em todos os componentes. Preservação das cores e persistência precisam de teste dedicado.
- Fase D: `e32c307` alinha título/motivo da missão ao bloco efetivamente executado em Hoje; elimina chamada automática à IA dessa tela, quantidade fictícia de questões e mínimo artificial de blocos; encaminha mapeamento ao edital. As demais funções de recomendação continuam disponíveis. Ainda falta integrar as oportunidades proativas à missão e concluir a hierarquia das telas.
- Fase B: `016c1cd` usa confiança das fontes citadas para prontidão e ganho esperado, sem novo portão de entrega; ausência de questões não equivale a domínio zero. A referência neutra é hipótese de ranking, não medida. Alteração compartilhada pelos dois orquestradores TS; paridade nativa não verificada.
- Fase C: `c2ab156`, `add5a2b` e `a1c99bf` confirmam a reação no storage antes de iniciar a ação ou exibir sucesso, impedem clique duplo no card e adicionam casos de teste de recusa e confirmação. O registro de aceite ainda não prova início/conclusão da sessão.
- Validação: checks do SHA `a1c99bf` estavam em execução/filas quando consultados. Não houve teste em dispositivo físico, release, bump de versão ou merge do PR #27. Fases B–D e F não concluídas. Não declarar entrega integral com base neste checkpoint.


### 8.10. Implementação e validação na 6.17.0

**Caminho de dados.** `mentorContext.ts` monta a visão exibida em “O que o
Mentor vê”. `mentorFacts.ts` transforma registros em atributos com janela,
unidade, instante de observação e confiança. O `mentorCatalog.ts` cruza
esses atributos com pré-condições de ação. `mentorCycle.ts`,
`mentorVerdict.ts`, `mentorDecision.ts` e `mentorDelivery.ts` ordenam,
explicam e validam a entrega. Os chamadores efetivos são
`server/mentorProactive.ts` e `client/src/lib/mentorProactiveLocal.ts`.
A agenda e os compromissos passam por `mentorAgendaDispatch.ts`,
`mentorAgendaStore.ts`, `mentorFollowUp*.ts` e, no Android, pelo agendador
nativo. `mentorBeat.ts`, `mentorBeatV21.ts` e `mentorNativeSnapshot.ts`
sustentam a proatividade em segundo plano. `mentorPresence.ts`,
`mentorReflection.ts`, `mentorMemory.ts` e `mentorEfficacy.ts` mantêm
apresentação, memória e medidas separadas da escolha.

| Origem | Uso e verificação |
| --- | --- |
| Edital ativo, objetivos e concursos | `settings` e tópicos entram no contexto, nos prazos e na cobertura. Sem edital mapeado, Hoje oferece configuração e plano. |
| Tentativas, erros e revisões | Tentativas pertencem ao perfil e têm fonte e data. Preteste fica fora da comparação. Revisões usam dia civil e IDs existentes. Os erros do caderno são identificados por ID e o re-teste pelo instante gravado. |
| Sessões, metas e disponibilidade | Log de sessões e configurações alimentam planejamento e medições, preservando ausência de dados. Fim de sessão, retorno, abertura e escritas do estudo acionam reavaliação. |
| Flashcards, provas e discursivas | As coleções alimentam os fatos e a fotografia do Mentor. Seleção só oferece material disponível e cita a fonte. |
| Conversas, memória e compromissos | Histórico e agenda se mantêm no banco do aluno. Preferência declarada pode ser registrada sem IA e corrigida no mesmo cartão. Fatos declarados e observados recebem rótulos próprios. |
| Base SOE | Meta conhecida e recente sustenta ação de questões. O catálogo tenta uma disciplina verificável quando o cruzamento de assunto tem tamanho desconhecido. |

**Ações e resultado.** `mentorEpisode.ts` distingue a identidade do episódio
da chave do candidato. Leva em conta assunto, recorte e valores observados.
Os dois motores serializam ciclos e gravam oferta e mensagem juntas. Uma
reação usa o aluno do storage e confirma o material vigente antes de abrir.
O aceite é registrado no próprio item. Conclusões de revisões e re-testes
são ligadas por IDs. Tentativas sem ajuda no tópico podem mostrar uma
comparação de sete dias antes/depois, com pelo menos cinco de cada lado.
A comparação descreve o histórico e modula levemente a ordenação quando
há mais de uma observação mensurável. A memória de resposta usa também as
reações. O backup e o merge conservam os registros da mesma coleção e
remapeiam os IDs do material.

**Comunicação.** Hoje usa a sugestão oferecida com maior prioridade e
oferece plano como alternativa. A ação abre as revisões ou os erros que
foram preparados, ou o treino da base. Na conversa, o aluno aceita, adia
por uma hora, até amanhã ou três dias, ou dispensa. Ao vencer o
adiamento, o motor revalida o material e a mesma mensagem volta a poder
ser aberta. O sino e o chat compartilham a identidade da mensagem e
preservam a leitura. Avisos do worker importados voltam ao histórico no
retorno, com o identificador do aviso disponível para o link do Android.
O sino consulta a permissão real e oferece o pedido de permissão no Android.

**Aparência.** Monocromático é uma terceira opção local. Usa a estrutura
do Novo e mantém tema claro, escuro e sistema. A paleta escolhida para as
outras aparências permanece guardada. As áreas de Estudar, Plano,
Estatísticas, Perfil, Ler e Mentor continuam acessíveis.

**Validação de plataforma.** O fluxo local Android foi executado com
Dexie e os testes de decisão nativa continuam no repositório. Verificar
em aparelho aberto, em segundo plano, morto pelo sistema e após reboot,
permissões, toque, duplicidade, teclado e safe-area. Force-stop cancela
alarmes do Android. Conferir bandeja, offline e update em Electron com
a distribuição instalada. Um navegador fechado não executa o ciclo.
Recados de avisos antigos já descartados pelo sistema podem estar fora da
central. A 6.17.0 fica na branch de PR até revisão, merge e release.

**Resultados locais.** A suíte principal passou com 2.453 testes em 264
arquivos. As jornadas com SQLite e o fuso do Brasil passaram com 39
testes. O Chromium passou com 16 cenários e houve capturas em 360, 390,
768 e 1.280 px. `audit:mentor` foi executado em um SQLite sintético.
A conversa sem chave confirmou agendamento literal, cancelamento por
referência e memória de preferência. A decisão recorrente mantém zero
chamadas novas de LLM. `build:clean` passou na varredura de segredos.
O Gradle compilou e o APK 6.17.0 de depuração teve assinatura conferida.


### 8.11. Acompanhamento de atividades na 6.18.0

`shared/mentorActivities.ts` prepara ações a partir do log do aluno,
de cartões vencidos, de seções disponíveis e de rascunhos. O ciclo
compartilhado oferece uma atividade quando o catálogo principal não
entrega um recado. O aceite é persistido e revalida o material. A mesma
mensagem mostra o resultado e permite retomar uma atividade aceita.

| Atividade | Registro que confirma a conclusão |
| --- | --- |
| Sessão guiada | Sessão salva com início, fim, atividade observada e o identificador do bloco aceito. Outra sessão no mesmo tópico não conclui esse bloco. |
| Flashcard | Avaliação no cartão identificado. Edições do texto preservam a data da última avaliação. |
| Leitura | Recuperação autoavaliada no documento e na seção indicados. Quando o aluno marca que não lembrou, o Mentor pode preparar uma releitura da mesma seção. |
| Redação | Transição do rascunho para entrega com texto gravado na redação original. A correção é solicitada separadamente. |

O caminho é determinístico, usa os registros do SQLite/JSON ou Dexie e
preserva as preferências existentes de entrega. Receber ou abrir um recado
não completa a atividade. O merge conserva os registros de avaliação e
entrega, remapeia os IDs de destino e mantém as recuperações de texto por
documento e seção. O conteúdo dos PDFs continua local ao dispositivo
onde foi importado. Sincronizar uma recuperação não instala o PDF no
outro aparelho.

A validação física de alarme, reboot e bandeja do Electron continua no
checklist do §8.10.

A validação local passou com 2.460 testes da suíte, 39 testes de jornada e
17 cenários no Chromium. O cenário novo percorre Hoje, a avaliação do
flashcard e o recado de conclusão após recarga. O Gradle compilou o APK
de depuração e a assinatura de debug foi conferida.


### 8.12. Captura do Browser na sessão guiada

O aviso da tentativa determina o acerto ou o erro. O texto do gabarito
serve para identificar a resposta oficial. Em uma questão de Certo ou
Errado, “Você errou” seguido por “Gabarito: Certo” gera um erro. A mesma
regra é distribuída para Electron, Android e a extensão por
`scripts/sync-browser-core.mjs`.

Em uma sessão ligada a um tema, a tela separa as capturas por ID de
tópico. Questões de outro assunto ou sem classificação ficam no histórico
de questões. O relatório do bloco usa só respostas do tema selecionado.
Se todas as respostas observadas forem de fora, o log conserva o tempo
da sessão sem atribuí-lo ao tema escolhido. Um treino de questões do
Mentor exige pelo menos uma resposta do bloco para marcar conclusão.

Após as correções do Browser, a suíte principal passou com 2.467 testes e
o Chromium com 17 cenários. O APK de depuração foi recompilado.

### 8.13. Treino do edital e recuperação pós-simulado na 6.19.0

- Conteúdo Programático → Cobertura do edital → Questões da Base SOE por
  tema mostra disponibilidade por linha, com banca e intervalo de anos.
  A contagem usa a base local ativa e exclui questões marcadas para
  revisão de atualidade. O link de treino preserva o recorte.
- O índice cruza disciplina e assunto pela taxonomia da base e por
  equivalências explícitas de nome. Orientação a Objetos e Administração
  Indireta também usam listas iniciais de IDs revisados da versão 1.5.5.
  Uma menção no enunciado não vincula uma questão automaticamente. Cobertura
  ausente indica falta de classificação confirmada naquele recorte.
- Na sessão guiada com cobertura, o resolvedor da Base SOE abre no próprio
  bloco. As tentativas registradas trazem o ID da sessão e do tópico.
  O recibo soma as tentativas desse treino junto das capturas do Browser
  do tópico correto, incluindo envios pendentes sem duplicar os já
  confirmados. O contador do Browser e a ação de desfazer ficam separados
  das respostas da base. O rascunho da sessão pode ser retomado após
  recarregar a mesma aba. Recriar uma disciplina manualmente torna a nova
  disciplina visível de novo no plano e no treino.
- O resultado salvo do simulado oferece um bloco de recuperação com até
  oito inéditas dos assuntos em que se perderam pontos e até quatro questões
  erradas para refazer. A seleção exclui correspondências do histórico
  por ID e assinatura de enunciado. O resultado do treino mostra os dois
  grupos separadamente. Permanecem os registros normais de tentativa e
  revisão de cada questão.
- Os três caminhos são locais e determinísticos. A cobertura mais fina
  de outros tópicos depende de curadoria da taxonomia. A experiência no
  aparelho físico segue o checklist da seção 6.

## 9. Ideias de melhoria após a 6.19.0

Lista de propostas para próximas entregas. A seção 8.13 registra os fluxos
que já chegaram ao app. A prioridade abaixo considera perda de dados,
frequência de uso e quanto trabalho manual cada mudança poupa.

### 9.1. Corrigir registros e recuperar estudo

1. **Corrigir uma tentativa salva.** O Browser tem desfazer da última
   captura, e a Base SOE guarda o resultado por tentativa. Acrescentar ao
   histórico uma ação para ajustar acerto, erro ou tópico de uma tentativa
   específica, com indicação de edição e opção para desfazer. O gabarito
   oficial continua no pacote da base. **Aceite** — corrigir um erro antigo
   atualiza histórico, desempenho do tópico e o total da sessão vinculada.
   Exportar e mesclar o backup duas vezes preserva uma única correção.
   Pontos de partida: `server/browserCaptureService.ts`,
   `shared/bankActivity.ts`, `shared/merge.ts`.

2. **Mostrar onde cada resposta foi salva.** O resolvedor já mostra
   gravação e reenvio pendente por resposta. Reunir o estado do perfil na
   tela Sincronizar e dar acesso pelo fim de um treino, com quantidade
   pendente, última confirmação e ação para reenviar. **Aceite** — três
   respostas feitas sem conexão continuam visíveis ao reabrir. Após
   reconectar, cada tentativa é confirmada uma vez, e a tela explica o motivo
   de qualquer item ainda pendente. Pontos de partida:
   `client/src/components/question-bank/bankApi.ts`,
   `client/src/pages/QuestionBank.tsx`, `client/src/pages/Sync.tsx`.

3. **Dar prévia da restauração do backup.** Hoje a confirmação do JSON
   mostra contagens básicas. Usar as mesmas regras de mescla para mostrar
   inclusões, conflitos e o que já existe, agrupados por tipo de dado.
   Indicar se aquele arquivo carrega só referências de PDFs ou também
   arquivos. **Aceite** — a prévia é somente leitura, e repetir o mesmo
   arquivo indica zero inclusões novas. Os testes usam backups sintéticos
   com colisão de IDs, diferença de versão e importação parcial.
   Pontos de partida: `client/src/pages/Sync.tsx`, `shared/merge.ts`.

4. **Retomar entre Android e desktop.** Os rascunhos de treino e simulado
   vivem no armazenamento deste aparelho. Incluir no backup e na
   sincronização LAN um rascunho compacto por perfil, com IDs das
   questões, posição, respostas, versão da base e prazo do simulado.
   **Aceite** — responder no celular, sincronizar e abrir o mesmo bloco no
   PC preserva posição e prazo. Uma resposta diferente para a mesma
   questão nos dois aparelhos aparece para resolução no merge.
   Se a base mudou, o app lista as questões faltantes antes de continuar.
   Pontos de partida: `client/src/lib/questionDrafts.ts`,
   `client/src/components/question-bank/BankSimulado.tsx`,
   `client/src/components/home/StudyResume.tsx`.

### 9.2. Melhorar questões, simulados e revisão

5. **Permitir ajustar o vínculo entre edital e Base SOE.** A 6.19.0 usa
   equivalências explícitas e recortes revisados. Acrescentar um seletor
   por linha do edital para escolher os temas da base com prévia da
   amostra, incluindo a opção de manter apenas um recorte revisado.
   **Aceite** — um tópico com nome particular abre as questões do vínculo
   escolhido, com a mesma quantidade na tela do edital e no treino.
   Nomes iguais em disciplinas diferentes não compartilham o vínculo.
   Pontos de partida:
   `client/src/components/question-bank/bankStudyScope.ts`,
   `client/src/components/question-bank/EditalBankCoverage.tsx`.

6. **Montar simulado a partir do concurso ativo.** A montagem já tem
   quotas manuais e recorte de uma prova anterior. Preparar quotas a
   partir dos pesos, formato e tempo que o usuário informou no edital,
   com uma tabela do pedido versus disponibilidade antes de iniciar.
   **Aceite** — falta de questões em uma disciplina aparece antes do
   cronômetro e qualquer troca de banca ou tema pede uma escolha.
   A prova respeita a penalidade configurada e informa a regra na entrega.
   Pontos de partida: `client/src/components/question-bank/BankSimulado.tsx`,
   `shared/editalCoverage.ts`, `shared/mockExamStats.ts`.

7. **Transformar o caderno de erros em revisão por causa.** Já existem
   estado de revisão, reteste e explicação do erro. Adicionar marcação em
   um toque para conteúdo, leitura do enunciado, distração, tempo ou chute.
   Priorização usa erros que se repetem e permite filtrar por causa.
   **Aceite** — depois de registrar dois erros de interpretação, abrir
   um treino por essa causa traz os assuntos correspondentes e mostra o
   resultado posterior em questões inéditas do recorte. Filtros e
   marcações persistem offline. Pontos de partida:
   `client/src/pages/QuestionErrors.tsx`, `shared/errorNotebook.ts`.

8. **Usar os relatos de problema para manter a Base SOE.** Hoje o usuário
   guarda relatos localmente e os exporta em JSON. Criar uma entrada para
   a manutenção da base que recebe relatos já revisados pelo usuário e
   agrupa por ID, versão e categoria, com referência à prova e ao
   gabarito oficial. **Aceite** — um gabarito republicado sinaliza as
   tentativas antigas, que mantêm o resultado original até revisão do
   aluno. A exportação para manutenção oferece uma prévia dos campos e
   omite anotações pessoais por padrão.
   Pontos de partida: `client/src/components/question-bank/questionReports.ts`,
   `scripts/build-question-package.mjs`.

### 9.3. Melhorar decisões e uso diário

9. **Mostrar evolução com amostras comparáveis.** Estatísticas agrupa
   tentativas por disciplina, assunto, banca e formato. Acrescentar na
   evolução semanal filtros por origem e período, com séries separadas
   para primeira tentativa, questão refeita e simulado. Mostrar tamanho
   da amostra e oferecer o treino correspondente ao indicador.
   **Aceite** — refazer dez vezes a mesma questão melhora o indicador de
   revisão sem alterar o de primeira tentativa. As contagens fecham com
   o histórico filtrado, inclusive em recortes com poucas tentativas.
   Pontos de partida: `client/src/pages/QuestionBank.tsx`,
   `shared/attemptTrends.ts`, `shared/calibration.ts`.

10. **Planejar a semana com tempo real disponível.** O plano e o Mentor
    já sugerem o próximo bloco. Oferecer uma prévia de replanejamento
    depois de um dia perdido ou mudança na data da prova. Mostrar o que
    cabe no tempo informado, o que muda de dia e quais lacunas ficam
    abertas. **Aceite** — com 30 minutos disponíveis, a soma sugerida
    cabe em 30 minutos e respeita itens fixados. A mudança só é aplicada
    depois da revisão do aluno. O fluxo padrão funciona sem IA externa.
    Pontos de partida: `client/src/pages/StudyPlan.tsx`,
    `shared/mentorWeek.ts`, `shared/decisions.ts`.

11. **Reduzir a espera na primeira abertura de Questões e Edital.**
    Adiada a pedido do usuário. Hoje
    o app instala e carrega a versão ativa no IndexedDB, e o catálogo
    usa o conjunto carregado para facilitar a exploração. Medir em
    dispositivo físico o tempo até conseguir filtrar e responder
    no primeiro uso e na reabertura. A partir dessas medições, usar
    metadados e índices para listas, e ler questões completas ao abrir
    o resolvedor ou carregar um recorte específico. **Aceite** — registrar
    medições antes e depois no mesmo aparelho e pacote. Os testes
    mantêm os mesmos totais, o resultado dos filtros e a recuperação
    após interromper a instalação. Pontos de partida:
    `client/src/lib/questionBankStore.ts`,
    `client/src/components/question-bank/useBankStudyCatalogue.ts`.

**Ordem sugerida.** Começar pelo estado de gravação, pela prévia do backup
e pela correção de uma tentativa. São melhorias que reduzem trabalho
perdido e deixam verificável o que entra nas estatísticas. Depois, usar
o vínculo editável do edital como entrada para o simulado e ligar o
resultado ao caderno de erros. A migração dos rascunhos merece uma rodada
própria de mescla no Android e no desktop. A medição de desempenho foi
adiada no escopo da 6.20.0.

### 9.4. Implementação da 6.20.0

1. Histórico → Tentativas de questões edita resultado ou tópico e permite
   recuperar o valor original. A correção usa o mesmo ID da tentativa,
   altera contadores por fonte e acerta os recibos vinculados. No merge,
   a correção mais recente entra uma vez, sem somar a versão antiga.
2. Sincronizar → Gravação de respostas mostra a fila da Base SOE armazenada
   neste aparelho, última confirmação e reenvio. O resolvedor aponta para a
   fila ao voltar do treino e tenta reenviar na reconexão.
3. Sincronizar calcula a prévia de mescla em memória para arquivos do
   histórico, JSON do aparelho e links de importação. A confirmação mostra
   inclusões e atualizações por coleção. PDFs permanecem locais.
4. Os rascunhos de treino e simulado passam a viajar no backup e na LAN por
   perfil. A prévia para retomar resolve respostas diferentes explicitamente.
   O cronômetro mantém o prazo, e a retomada avisa se o pacote mudou e
   faltam questões. As pendências de rascunho entram no próximo backup.
5. A cobertura do edital aceita um vínculo editável por linha e concurso.
   A prévia de disponibilidade e o treino usam o mesmo recorte. Restaurar
   o automático recupera o recorte revisado quando disponível.
6. Questões → Simulado → Montar pelo concurso ativo distribui quotas pela
   incidência, mostra a disponibilidade e salva banca, formato, duração e
   penalidade por concurso. A prova começa depois da conferência e o
   app apresenta a nota pela regra selecionada na entrega.
7. O caderno mantém a causa por erro e por perfil no filtro. O atalho de
   inéditas usa os assuntos mais recorrentes da causa escolhida, e o
   treino mostra o resultado ao encerrar.
8. O exportador de relatos mostra a prévia com ID, versão, motivo e links de
   origem quando presentes. Observações ficam de fora por padrão.
   `node scripts/group-question-reports.mjs arquivo.json` agrupa relatos
   exportados para manutenção. Revisões no gabarito continuam usando
   hashes para sinalizar tentativas antigas.
9. A evolução semanal usa o histórico para distinguir primeiras tentativas,
   questões refeitas e simulados, com filtros por origem e período e
   indicação de amostra. A Base SOE abre o treino do assunto com mais erros.
10. Plano → Replanejar revisões da semana tem estimativa de duração,
    tempo por dia, prazo e revisões fixadas. A agenda só muda após a
    confirmação do aluno e recusa uma prévia desatualizada.

O item 11 não integra esta entrega. As verificações físicas de Android e
Electron continuam no checklist da seção 6.

### 9.5. Correções verificadas no QA da 6.20.0

Em **Questões erradas**, limpar filtros inclui a causa persistida. A lista
aplica os filtros antes da paginação tanto no servidor quanto no Dexie, inclui
erros sem vínculo com o plano quando o nome da disciplina coincide com a Base
SOE e diferencia consulta com falha de caderno vazio. Links de reteste e do
Mentor consultam os IDs solicitados, inclusive quando o erro ficou em uma
página antiga. No **Treino adaptativo**, a faixa de abas tem rolagem horizontal
em telas estreitas.

## 10. Consolidação do SOE

**Implementação registrada na versão 6.21.0.** O diagnóstico parte da
v6.20.1, commit `d46ef3b`. O plano foi enviado separadamente no commit
`b5b033b`. Os itens abaixo descrevem a entrega e seus critérios de aceite.
Veja a cobertura local e as lacunas por plataforma no §10.5.

**Objetivo.** Depois de responder, corrigir, refazer ou sincronizar uma
questão, o aluno deve conseguir reconhecer a mesma atividade em Questões,
Histórico, Caderno, Revisões, Estatísticas, Hoje, Plano e Mentor. Cada tela
deve respeitar o perfil, o assunto, a origem e o período da consulta.
O trabalho se limita a correções, integração e simplificação dos fluxos
existentes. As ideias de módulos novos e a coleta de logs ficam fora do escopo.

### 10.1. Contratos e ordem de execução

1. **Reproduzir.** Criar uma base sintética pequena e outra com mais de
   200 erros por perfil. Registrar os valores esperados antes e depois de
   cada operação. Para cada divergência, localizar quem grava, quem lê e
   quais telas mantêm dados em cache. Começar pelos itens 2 e 3.
2. **Garantir a gravação e a correção.** Tratar cada resposta pelo perfil e
   ID da tentativa. Um reenvio conserva o ID. Uma resposta deliberadamente
   nova à mesma questão recebe outro. Reservar a identidade da questão e a
   assinatura do enunciado para localizar material, histórico e equivalências.
3. **Alinhar as consultas.** Implementar os itens 4 a 8. Calcular totais,
   causas e prioridades sobre todo o universo elegível antes de paginar.
   Limitar a lista enviada à interface e os exemplos enviados à IA depois
   de calcular os indicadores. Evitar carregar enunciados e imagens de
   milhares de questões para obter uma contagem.
4. **Revisar as decisões.** Executar o item 1 e os itens 9 a 16 sobre os dados
   reconciliados. Ligar as mudanças aos chamadores do §8.10, ao Android e
   às telas do §10.4. Validar o comportamento antes de remover duplicações.
5. **Fechar a rodada.** Executar o §10.5 e atualizar este catálogo com o
   estado de cada item, testes executados, limitações e versão entregue.

Manter três significados distintos ao comparar números. O Histórico conta
**tentativas**. O Caderno conserva **questões que já tiveram erro** e o
estado do reteste. O filtro **Erradas** da Base SOE usa o último resultado
válido da questão. Exemplo: errar e depois acertar produz duas tentativas,
uma entrada histórica no caderno e nenhuma questão atualmente errada.
A revisão espaçada da questão, o reteste do erro e a revisão do tópico
têm agendas próprias. Uma ação só conclui o compromisso ao qual está vinculada.

### 10.2. Correções de dados, filtros e recomendações

- [x] **1. Corrigir a sequência de erros informada pelo Mentor.**
  `shared/mentorModel.ts` calcula `errorsLast30` a partir de registros do
  caderno. `shared/mentorCycle.ts` passa esse total como `errorStreak`
  e `shared/mentorIntervention.ts` pode citar “erros seguidos” e elevar a
  avaliação de bloqueio. Calcular a sequência a partir das tentativas
  respondidas do escopo da recomendação, da mais recente para a mais
  antiga, até o primeiro acerto. Excluir pré-testes, duplicatas e itens
  sem resposta. Separar a sequência do tópico da sequência da sessão.
  **Aceite.** Erro, acerto, erro no mesmo tópico implica sequência de um.
  Dois erros seguidos na mesma questão, com tentativas distintas, valem
  dois. Corrigir o último para acerto zera a sequência. Uma amostra
  truncada exige buscar o restante ou declarar apenas o mínimo conhecido.

- [x] **2. Recuperar gravações parciais de uma resposta.**
  Em `client/src/pages/QuestionBank.tsx`, `recordAnswer` grava tentativa,
  erro e revisão em operações separadas. A fila de tentativa pode ser
  confirmada antes de `questionError.save` falhar. Reutilizar a identidade
  da tentativa em `client/src/components/question-bank/bankApi.ts`,
  `server/studyRouter.ts`, `server/questionErrorRouter.ts` e
  `client/src/lib/localDb.ts`. Gravar em transação quando possível.
  Nos demais casos, persistir quais etapas faltam e retomar só essas
  etapas após falha, reconexão ou reabertura. Preservar as filas antigas.
  **Aceite.** Simular queda depois de cada escrita, inclusive após a
  gravação antes de receber a confirmação. Reenviar duas vezes. Conferir
  uma tentativa, um único efeito nos contadores e na revisão e, em caso
  de erro, uma entrada no caderno. A mensagem de gravação deve indicar
  as pendências reais. Reenvio tardio não pode reabrir erro já superado.

- [x] **3. Propagar edição e desfazer do Histórico.**
  Partir de `shared/attemptCorrections.ts`, `editQuestionAttempt` em
  `server/jsonStorage.ts`, `localEditQuestionAttempt` em
  `client/src/lib/localDb.ts` e `client/src/components/AttemptHistory.tsx`.
  Já há ajustes de contadores e recibos. Reconciliar também o caderno,
  a revisão da questão, o domínio do tópico, as consultas em cache e as
  recomendações. Ao mudar o assunto, recalcular origem e destino. Se uma
  tentativa antiga mudar, considerar as respostas e os retestes posteriores.
  Preservar explicações, anotações e outros erros válidos da mesma questão.
  Para dados legados sem vínculo inequívoco, preservar o histórico e evitar
  atribuições por semelhança fraca. Verificar a mescla em `shared/merge.ts`.
  **Aceite.** Testar acerto → erro → desfazer, erro → acerto, troca de
  tópico e correção da primeira de três tentativas. Reabrir e mesclar com
  uma cópia anterior. Conferir totais, estado e prazos nos dois aparelhos.

- [x] **4. Remover o corte de 200 dos indicadores globais.**
  `getQuestionErrorsByUser` e `localGetQuestionErrors` limitam cada página
  a 200. Rastrear os consumidores em `server/mentorRouter.ts`,
  `server/mentorProactive.ts`, `server/studyIntelligence.ts`,
  `server/studyLedger.ts` e no Android. Aplicar o período de cada indicador
  antes de agregar. Preservar listas intencionalmente curtas, como os
  exemplos recentes da conversa. Pedir 1.000 itens numa chamada ainda
  devolve no máximo 200. Usar agregação no armazenamento ou percorrer
  as páginas em ordem estável.
  **Aceite.** Com 205 erros do perfil A e 10 do B, deixar os únicos cinco
  retestes vencidos de A entre os mais antigos. O caderno, o contexto do
  Mentor e o resumo usado nas notificações de A devem encontrar os cinco.

- [x] **5. Respeitar os filtros ao tocar em Revisar erros.**
  Em `QuestionBank.tsx`, `startWrongReview` inicia com `emptyFilter()` e o
  contador usa todos os IDs errados. Compartilhar o recorte da lista com
  o contador e o sorteio. Cruzar os IDs elegíveis com disciplina, assunto,
  banca, ano, formato, caderno, busca e regras de atualidade. Explicar
  combinações incompatíveis, como erradas e “Só inéditas”, usando a
  interface atual. Manter o recorte ao voltar.
  **Aceite.** Com erros em TI e Direito, filtrar TI → Redes → uma banca.
  Conferir contador e IDs do treino. Se faltar material, informar a
  quantidade disponível e manter o filtro.

- [x] **6. Distinguir ausência de vínculo de referência quebrada.**
  Em `getDataHealth` de `server/studyIntelligence.ts`, o teste de
  `orphanErrors` inclui IDs zero. A Base SOE admite registros sem vínculo
  com o plano. Usar a mesma interpretação na verificação, na prévia de
  reparo e na sincronização. Verificar separadamente IDs positivos
  inexistentes, pertencentes a outro perfil ou incompatíveis entre si.
  **Aceite.** O registro válido com IDs 0/0 e matéria da base permanece
  utilizável. Uma referência positiva a tópico removido entra no diagnóstico.

- [x] **7. Unificar a classificação da disciplina e do assunto.**
  `getErrorCauseSummary` agrupa erros sem vínculo no ID zero. Reutilizar
  os nomes originais `bankDisciplina` e `bankAssunto` no resumo, seletores
  e filtros. Usar o vínculo explícito quando válido e as normalizações
  existentes para reunir nomes equivalentes. Restringir o assunto à
  disciplina. Conferir o equivalente local `localGetErrorCauses`.
  **Aceite.** TI e Direito sem vínculo aparecem separados. TI com e sem
  vínculo compõem o mesmo total quando a equivalência é segura. Assuntos
  homônimos de disciplinas diferentes permanecem separados.

- [x] **8. Desvincular treino por causa e fila de retestes da página aberta.**
  Em `client/src/pages/QuestionErrors.tsx`, `causeScopes` e
  `variantRetestQueue` recebem apenas a página atual. Reusar os critérios
  de `shared/errorNotebook.ts` no conjunto filtrado do perfil. Aplicar os
  limites de sugestões depois da ordenação global. O clique em uma
  sugestão deve localizar e abrir o registro mesmo em outra página.
  **Aceite.** Colocar o reteste prioritário e o assunto dominante além
  da posição 200. Alternar páginas conserva as sugestões. Alterar a
  causa recalcula a fila e o destino do treino.

### 10.3. Inteligência do Mentor

Partir dos fatos, preferências, histórico e mecanismos de comparação já
descritos nos §§8.10–8.13. Manter o cálculo local e determinístico,
sem chamadas adicionais de IA no fluxo padrão. Para cada mudança, testar
o dado de entrada, a prioridade resultante, a justificativa exibida e
o destino aberto. Respeitar as regras de comunicação do §3.

- [x] **9. Erros superados.** Em `shared/mentorCycle.ts` e
  `shared/mentorOpportunity.ts`, separar histórico de dificuldade e
  necessidade atual. Dois erros conceituais antigos já superados, seguidos
  de acertos recentes, devem perder prioridade diante de uma dificuldade
  ativa comparável. Preservar a revisão futura quando ela estiver agendada.
- [x] **10. Reincidência.** A deduplicação do caderno conserva `createdAt`.
  Usar a ocorrência real mais recente para calcular recência e reabertura.
  Testar uma questão criada há 60 dias, superada e errada hoje. Ela volta
  a pendente uma vez. Editar uma nota, classificar a causa ou importar o
  mesmo backup não equivale a errar novamente.
- [x] **11. Volume e dificuldade.** Confrontar erros com total respondido,
  janela, tamanho da amostra, primeiras tentativas e repetições.
  `shared/attemptEvolution.ts` ordena o foco pelo número bruto de falhas.
  Manter o significado dos totais exibidos e usar a taxa com amostra na
  recomendação. Em condições comparáveis, distinguir 20/500 erros (4%)
  de 10/15 (67%). Uma única resposta deve ter peso proporcional à incerteza.
- [x] **12. Confiança.** Reusar `shared/calibration.ts` e
  `shared/mentorIntervention.ts`. Testar erro com certeza, erro por chute,
  acerto inseguro e acerto consistente. Verificar se a ação adequada é
  reparar o conceito, pedir justificativa ou seguir o plano. Usar apenas
  confiança declarada antes do gabarito para medir calibração. Manter
  confiança ausente como desconhecida.
- [x] **13. Recuperação.** Ao encerrar o treino recomendado, vincular o
  resultado à oferta e ao tópico corretos. Reutilizar `shared/mentorEpisode.ts`,
  `shared/mentorEfficacy.ts` e o histórico de tentativas. Comparar inéditas
  e repetidas separadamente. Com melhora sustentada, reordenar o próximo
  bloco. Se houver só repetição imediata, manter a incerteza sobre retenção.
- [x] **14. Coerência entre Hoje, Plano e Mentor.** Conferir os consumidores
  de `study.overview`, a sugestão aceita e a agenda. Compartilhar fatos,
  prioridades e estado de conclusão. Uma tarefa fixada, um compromisso
  aceito ou uma diferença de período devem explicar divergências. Ao
  concluir uma revisão, as três telas deixam de cobrá-la na próxima leitura.
- [x] **15. Concurso ativo.** Reutilizar `shared/reviewQueue.ts`,
  `shared/editalCoverage.ts` e `shared/mentorExam.ts` para conciliar peso,
  incidência, prazo, desempenho e disponibilidade de questões. Trocar o
  concurso deve atualizar prioridade e destino do treino. Preservar
  ausência de medidas e vínculos manuais do edital.
- [x] **16. Eficácia das orientações.** Verificar a comparação de sete dias
  antes e depois e o mínimo de cinco tentativas elegíveis em cada janela
  do §8.10. Aproveitar comparações repetidas do mesmo tema e intervenção
  para ajustar a preferência entre estratégias disponíveis. Distinguir abrir,
  concluir e melhorar. Sem amostra, manter a decisão neutra. Um resultado
  ruim isolado não prova que a intervenção causou a piora.

### 10.4. Integrações e simplificação das telas

| Fluxo existente | O que compartilhar | Como verificar |
| --- | --- | --- |
| Questões ↔ Questões erradas | Identidade, classificação, favoritos, enunciado, alternativas e resultado. Reusar partes de `QuestionRunner.tsx` no reteste. | Refazer oculta o gabarito até a conferência. A confirmação atualiza o estado uma vez e preserva a tentativa original. |
| Questões ↔ Simulados | Regra de correção em `shared/questionBank.ts`, apresentação da questão e identificação da entrega. | Conferir C/E, múltipla escolha, branco, penalidade, retomada e reenvio. O simulado revela o gabarito só após a entrega e mantém sua regra de pontuação. |
| Browser ↔ Base SOE | Equivalência de questões, histórico e exclusão de inéditas pelas assinaturas existentes. | A mesma questão em duas fontes preserva duas respostas reais. Uma captura repetida do mesmo evento conta uma vez. “Você errou” com “Gabarito: Certo” continua sendo erro. |
| Flashcards ↔ Caderno | Vínculo com erro, tentativa ou tópico e avaliação já gravada. | Uma avaliação alimenta a análise da dificuldade. Editar o texto do cartão não registra estudo. Acertar um cartão por si só não encerra o reteste da questão. |
| Ler ↔ Plano | Recuperação registrada por documento, seção e tópico confirmado. | Abrir um PDF não conclui estudo. Uma recuperação avaliada pode mudar a prioridade. Em outro aparelho, verificar se o arquivo local existe antes de oferecer a leitura. |
| Mentor ↔ Sessão guiada | ID do bloco aceito, tópico e recibo final, incluindo pendências confirmadas depois. | Atividade de outra matéria permanece no Histórico. O Mentor só conclui o bloco com a evidência exigida no §8.12. |
| Calendário ↔ Revisões ↔ Plano | IDs, dia civil local, prazos, revisões fixadas e regra de conclusão. | Replanejar com a prévia existente, confirmar e reabrir as três telas. Preservar o método 25/50, a decisão do aluno e os compromissos fixados. |
| Estatísticas ↔ Histórico | Período, perfil, fontes, critérios de inclusão e correções. | Para o mesmo recorte, conferir acertos, erros, brancos, tentativas e denominadores. Uma questão de simulado da base conserva origem e modalidade sem somar outra tentativa. |
| Android ↔ desktop | Regras puras em `shared/`, com persistência Dexie e SQLite/JSON pelos adaptadores existentes. | Executar a mesma sequência offline, reconectar, sincronizar nos dois sentidos e repetir a mescla. Conferir IDs remapeados, datas, totais e próximas ações. |

Na interface, revisar os acessos a Questões → Simulado, simulados registrados
e Simulado Inteligente. Manter um caminho claro para cada finalidade e
preservar links antigos, rascunhos e resultados. Compartilhar filtros e
componentes de resolução onde as regras coincidirem. Remover cartões,
botões e caminhos redundantes só após provar equivalência funcional.
Ao voltar de uma questão ou material, restaurar filtros, posição de leitura,
aba e contexto do perfil. Padronizar confirmações, salvamento pendente,
falha com nova tentativa, lista vazia e recorte sem resultados. Conferir
teclado, toque, rolagem, foco e botões de retorno nos layouts disponíveis.

### 10.5. Jornada de aceite e registro da entrega

**Cenário integrado com dados sintéticos.** Usar um perfil com concurso
ativo e outro de controle. Fixar o relógio do teste e preparar questões
inéditas, material de leitura e cartões vinculados ao tópico.

1. Registrar pelo Browser 30 respostas de Administração Indireta, com
   18 acertos e 12 erros em questões distintas. Oito erros têm o mesmo
   conceito confirmado nos dados de teste. Conferir 60% de acerto e as
   12 entradas no caderno. Repetir uma captura e verificar os totais.
2. Corrigir uma tentativa e desfazer. Repetir após reiniciar o app.
   Durante uma sessão de Orientação a Objetos, capturar uma questão de
   Direito e conferir que o recibo do bloco de TI não a contabiliza.
3. Conferir a justificativa do Mentor, a prioridade no Plano e o destino
   da sugestão em Hoje. O agrupamento conceitual precisa de evidência
   observável. Oito erros de uma disciplina, por si sós, são insuficientes.
4. Concluir a atividade indicada e resolver dez inéditas do recorte,
   com nove acertos. Simular interrupção durante a gravação do erro,
   recuperar e sincronizar. O treino mostra 90% em dez inéditas.
   Preservar o resultado do bloco inicial e a origem de cada tentativa.
5. Avançar o relógio até a revisão. Comparar recuperação sustentada,
   recaída e ausência de treino em três execuções independentes.
   Verificar prioridade, texto, links e estado das revisões no perfil
   correto. Confirmar que o perfil de controle permaneceu isolado.

**Verificação técnica.** Estender as suítes de regressão existentes, em
especial `tests/questionBankDedupCaderno.test.ts`,
`tests/studyContinuityFeatures.test.ts`, `tests/mentorIntervention.test.ts`,
`tests/mentorEfficacyMeasurement.test.ts`, `tests/mentorProactiveParityBehavior.test.ts`,
`tests/continuity.spec.ts` e `tests/soe-features.spec.ts`. Cobrir bases
com 0, 1, 200, 201 e mais de 1.000 erros, dados legados, horários iguais,
virada do dia e falhas de gravação. Executar os comandos do §7 para tipos,
lint, testes, jornadas, build limpo e Playwright. Validar a conversa do
Mentor com variações inéditas, dados sintéticos e registro do resultado.

**Validação da 6.21.0.** Os testes de gravação provocaram falhas na tentativa,
no caderno e na revisão no SQLite e nas escritas equivalentes no Dexie.
A operação voltou ao estado anterior. Reabrir e reenviar o mesmo ID
preservou uma única tentativa e um único efeito por registro. A mescla
nos dois sentidos manteve a correção mais recente e o prazo da revisão.
A jornada sintética registrou 18 acertos em 30 respostas do Browser,
doze erros, correção e desfazer, e depois nove acertos em dez inéditas.
O perfil de controle permaneceu isolado. O caso de recuperação por oferta
também cobre repetição imediata, recaída, falta de amostra, ajuda e tentativa
de outro assunto ou fora da janela.

Os 23 testes Playwright passaram no build de produção em Chromium, em
resolução de desktop e de celular. Também passaram as 41 jornadas do
projeto e os 12 testes do armazenamento SQLite. No modo Android emulado, o Dexie
gravou tentativa, revisão e favorito sem RPC. A segunda página do
caderno e a recuperação de falha de consulta foram exercitadas com dados
sintéticos. Em Revisar erros, o contador e o treino devolveram a mesma
questão de TI, Redes e CEBRASPE no recorte de 2020. A opção Só inéditas
bloqueou o início desse treino. O teste de volume cobre 0, 1, 200, 201,
205 e 1.001 erros.

A confirmação da resposta usa ID da tentativa. O Browser atualizado envia
um ID de captura e os clientes antigos continuam usando a proteção por
tempo e identidade. A repetição na mesma tela com um banner que só
reaparece permanece indistinguível de um redesenho. O catálogo de
alternativas e o gabarito são conservados quando existe material
suficiente. Uma correção de dado legado pode ter apenas o trecho original
e não cria um gabarito por inferência. As comparações de evolução durante
a semana são provisórias. O Mentor só usa os resultados para reordenar
estratégias após a janela de sete dias e com amostras suficientes de
questões inéditas em mais de um episódio comparável.

**Cobertura de plataforma.** A validação desta rodada foi local, com
SQLite, Dexie, Chromium e as suítes de conversa com dados sintéticos.
APK em aparelho físico, Electron instalado, captura ao vivo no TEC e
chamada a um provedor de IA ficam fora do que foi verificado. Nenhuma
chave, backup pessoal ou dado de aluno integra os commits.
