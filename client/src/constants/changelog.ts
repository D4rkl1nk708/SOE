export interface ChangelogItem {
  version: string;
  date: string;
  title: string;
  categories: {
    title: string;
    items: string[];
    type: "feature" | "fix" | "improvement";
  }[];
}

export const CHANGELOG_DATA: ChangelogItem[] = [
  {
    version: "6.21.0",
    date: "26/12/2026",
    title: "Histórico, caderno e Mentor conectados",
    categories: [
      {
        title: "Gravação e revisão de questões",
        type: "fix",
        items: [
          "A Base SOE salva resposta, erro e revisão juntos. Reenvios da mesma resposta não duplicam o histórico.",
          "Corrigir ou desfazer uma tentativa atualiza os contadores, o caderno e a revisão da questão.",
          "Os filtros separam assuntos por disciplina, e a fila de retestes considera todo o recorte.",
        ],
      },
      {
        title: "Mentor e simulados",
        type: "improvement",
        items: [
          "O Mentor distingue erros seguidos de erros acumulados e considera a confiança registrada antes do gabarito.",
          "Os treinos distinguem questões inéditas de refeitas. Os simulados da base usam o mesmo registro de respostas.",
        ],
      },
    ],
  },
  {
    version: "6.20.1",
    date: "26/12/2026",
    title: "Correções no caderno de erros",
    categories: [
      {
        title: "Questões erradas e Treino adaptativo",
        type: "fix",
        items: [
          "Limpe todos os filtros e encontre erros da Base SOE mesmo antes de vinculá-los ao plano.",
          "Percorra todo o caderno, acesse erros antigos por link e tente novamente se o carregamento falhar.",
          "Deslize o menu do Treino adaptativo em telas estreitas para acessar todas as abas.",
        ],
      },
    ],
  },
  {
    version: "6.20.0",
    date: "26/12/2026",
    title: "Mais controle sobre o estudo",
    categories: [
      {
        title: "Histórico e continuidade",
        type: "feature",
        items: [
          "Edite uma tentativa pelo histórico e confira quais respostas aguardam confirmação.",
          "Veja a prévia da mescla do backup e retome rascunhos de treino e simulado após sincronizar.",
        ],
      },
      {
        title: "Questões e planejamento",
        type: "feature",
        items: [
          "Ajuste o vínculo de cada tema do edital e confira as quotas do simulado pelo concurso ativo.",
          "Filtre o caderno por causa do erro e pratique inéditas dos assuntos recorrentes.",
          "Revise o JSON de relatos antes de exportar, compare tentativas semana a semana e confirme o replanejamento das revisões.",
        ],
      },
    ],
  },
  {
    version: "6.19.0",
    date: "26/12/2026",
    title: "Do edital ao treino do tema",
    categories: [
      {
        title: "Treino conectado",
        type: "feature",
        items: [
          "Veja a disponibilidade da Base SOE por tema do edital, filtre por banca e ano e abra o treino desse recorte.",
          "Pratique o tema dentro da sessão guiada e confira as respostas no recibo da própria sessão.",
          "Depois do simulado, refaça questões erradas e pratique inéditas dos assuntos em que perdeu pontos. O resultado separa os dois grupos.",
        ],
      },
    ],
  },
  {
    version: "6.18.0",
    date: "25/12/2026",
    title: "O Mentor acompanha suas atividades",
    categories: [
      {
        title: "Mentor",
        type: "feature",
        items: [
          "Retome uma sessão guiada, um cartão, uma seção de leitura ou um rascunho diretamente pela sugestão do Mentor.",
          "A conversa mostra a conclusão após a atividade ser registrada e oferece nova prática quando você marca que não lembrou da seção.",
        ],
      },
      {
        title: "Captura do Browser",
        type: "fix",
        items: [
          "A captura usa o aviso de acerto ou erro para registrar a tentativa. Certo e Errado no gabarito indicam a resposta oficial.",
          "A sessão guiada separa as capturas de outros temas e mantém cada tentativa no seu tópico de origem.",
        ],
      },
      {
        title: "Continuidade",
        type: "improvement",
        items: [
          "Entregue o texto de uma redação pelo rascunho e solicite a correção quando quiser.",
          "A sessão e o recibo são atualizados depois que o estudo é salvo no histórico.",
        ],
      },
    ],
  },
  {
    version: "6.17.0",
    date: "24/12/2026",
    title: "O Mentor no centro do estudo",
    categories: [
      {
        title: "Mentor e aparência",
        type: "feature",
        items: [
          "Hoje traz a sugestão mais relevante que já está pronta para abrir.",
          "O Mentor acompanha ações aceitas e mostra atividade registrada, conclusão e comparação quando há amostra.",
          "Adie sugestões e volte ao recado pelo sino.",
          "Escolha Monocromático em Aparência, com tema claro, escuro ou do sistema.",
        ],
      },
    ],
  },
  {
    version: "6.16.2",
    date: "24/12/2026",
    title: "Notificações e detalhes da nova interface",
    categories: [
      {
        title: "Interface",
        type: "feature",
        items: [
          "Abra o sino para rever os avisos registrados no dispositivo e marcar as notificações como lidas.",
          "Escolha tema do sistema, tamanho do texto, leitura focada e animações reduzidas em Aparência.",
          "Registre sessões manuais, filtre por datas e crie eventos no Calendário.",
          "Estatísticas compara o período escolhido com o anterior e permite definir uma meta no gráfico.",
        ],
      },
      {
        title: "Correções",
        type: "fix",
        items: [
          "Reagendar revisões preserva os avisos agendados do Diário Oficial.",
          "Os testes de Plano e Sincronizar reconhecem os títulos da nova interface.",
        ],
      },
    ],
  },
  {
    version: "6.16.1",
    date: "24/12/2026",
    title: "Histórico de questões e filtros por tema",
    categories: [
      {
        title: "Questões",
        type: "fix",
        items: [
          "As respostas da Base SOE entram nos totais mesmo sem um tópico correspondente no edital. Acompanhe seus treinos também em Sessões.",
          "Corrigimos a gravação de favoritos, revisões e cadernos e a duplicação no histórico da questão.",
          "O treino informa quando a resposta foi salva ou ficou pendente de envio.",
        ],
      },
      {
        title: "Filtros",
        type: "improvement",
        items: [
          "Estatísticas tem gráfico diário de acertos, filtro de período e barras por disciplina.",
          "No celular, o layout Novo ganha cabeçalho com marca e perfil, destaque na barra inferior e o painel Mais com destinos em lista.",
          "Busque e combine temas de cada disciplina separadamente. Também é possível escolher o tema no treino rápido e no simulado por cotas.",
        ],
      },
    ],
  },
  {
    version: "6.16.0",
    date: "24/12/2026",
    title: "Nova aparência do SOE",
    categories: [
      {
        title: "Interface",
        type: "feature",
        items: [
          "A nova aparência é o padrão e pode ser alternada com a interface anterior em Configurações → Aparência.",
          "A preferência visual fica neste dispositivo e não altera o menu, a página inicial ou o modo claro e escuro.",
          "Retome treinos e simulados pela tela inicial. O menu Estudar coloca questões, revisões e materiais ao alcance.",
          "Abra a agenda de qualquer dia pela semana do Plano e use as ferramentas de leitura em um painel no celular.",
          "Sessões passou a ter busca, filtros por período e histórico offline no Android.",
          "Os alertas do Mentor comparam a acurácia entre relatórios do Browser e dão acesso a questões do tópico.",
        ],
      },
    ],
  },
  {
    version: "6.15.2",
    date: "23/12/2026",
    title: "Mapa e leitura no treino de questões",
    categories: [
      {
        title: "Questões",
        type: "improvement",
        items: [
          "Filtros com painel no celular e resumo do recorte antes de iniciar o treino.",
          "Volte à lista sem encerrar o treino e retome pelo mapa de questões.",
          "Use as setas nas alternativas sem pular a questão. O seletor mostra a quantidade solicitada pelo link.",
        ],
      },
    ],
  },
  {
    version: "6.15.1",
    date: "23/12/2026",
    title: "Pular questão e navegação no treino",
    categories: [
      {
        title: "Questões",
        type: "improvement",
        items: [
          "Dá para pular a questão sem responder: botão Pular sempre visível na barra de ações, junto de Anterior, Responder e Próxima questão. Questão pulada não conta como erro nem acerto e volta como inédita depois.",
          "Cabeçalho com banca, ano, órgão/cargo e disciplina/assunto; alternativas A–E com letra em círculo e gabarito destacado na própria alternativa após responder. Contador de acertos e erros da sessão sempre visível.",
          "Atalhos de teclado: A–E ou 1–5 seleciona, Enter responde ou avança, P ou seta direita pula, seta esquerda volta. Revisitar uma questão já respondida na sessão não duplica a tentativa.",
        ],
      },
    ],
  },
  {
    version: "6.15.0",
    date: "23/12/2026",
    title: "Questões abre pronta para estudar",
    categories: [
      {
        title: "Questões",
        type: "improvement",
        items: [
          "A aba abre com o treino no topo: disciplina, quantidade e Iniciar treino em um clique. Treino ou simulado em andamento ganha o botão Continuar com prioridade, e a sessão de treino sobrevive a fechar o app.",
          "Atalhos com contagem perto do treino: revisar erros, favoritas, revisão vencida e montar simulado. No computador os filtros ficam à esquerda e a lista de questões é o corpo da página; no celular, o botão Filtros mostra quantos estão ativos.",
          "Cada questão da lista mostra banca, ano, disciplina e seu estado: inédita, acertou ou errou. Gerenciar a base virou uma linha discreta no fim da página.",
          "Tela de resolução em coluna de leitura: alternativas inteiras clicáveis, Confirmar resposta e depois Próxima questão, com o feedback no mesmo lugar.",
        ],
      },
    ],
  },
  {
    version: "6.14.1",
    date: "23/12/2026",
    title: "Base de questões incluída no instalador",
    categories: [
      {
        title: "Questões",
        type: "improvement",
        items: [
          "Na primeira abertura, o SOE prepara automaticamente as 12.863 questões da base 1.5.5 para uso offline. Quem já tem uma base instalada mantém a versão ativa.",
        ],
      },
    ],
  },
  {
    version: "6.14.0",
    date: "23/12/2026",
    title: "Treino da base, retomada e histórico mais leve",
    categories: [
      {
        title: "Questões e simulados",
        type: "feature",
        items: [
          "Treino misto com revisões, erros e inéditas. Diagnóstico e micro-sessões podem usar a base própria.",
          "Simulado da base com rascunho, retomada, pontuação consistente e revisão para impressão.",
          "Atalhos de navegação nas alternativas, explicação pós-erro e estatísticas por assunto, formato e tempo.",
        ],
      },
      {
        title: "Dados de estudo",
        type: "fix",
        items: [
          "Importação de edital com prévia e versão de recuperação. Anotações preservam rascunhos ao trocar de nota.",
          "Respostas da base sobrevivem ao reenvio. Histórico e Revisões carregam páginas, com contagens do conjunto completo.",
        ],
      },
      {
        title: "Mentor",
        type: "improvement",
        items: [
          "Lembretes e treinos da base disponíveis pelo chat sem chave de IA.",
          "Agenda interpreta datas, dias da semana e lembretes com mais de um horário.",
        ],
      },
    ],
  },
  {
    version: "6.13.0",
    date: "22/12/2026",
    title: "Banco de questões próprio: aba Questões completa",
    categories: [
      {
        title: "Questões",
        type: "feature",
        items: [
          "Nova aba Questões com o banco próprio (12.863 questões de provas reais 2020–2026), totalmente separado do seu banco de dados: pacote versionado importado por arquivo ou URL configurável, com verificação de integridade, rollback e uso offline depois de importar.",
          "Filtros com contagens em tempo real: disciplina, assunto, banca, ano, órgão/cargo, formato certo/errado ou múltipla escolha, atualidade, status, imagem, texto de apoio e busca.",
          "Treino livre, simulado por quotas e recorte de prova com cronômetro e nota líquida, favoritos, revisão espaçada por questão, cadernos próprios, histórico e estatísticas por fatia — toda resposta registrada desde a primeira.",
          "O Mentor enxerga a base, monta micro-sessões da fatia certa e entende pedidos no chat sem gastar IA; o Browser continua como estava, ao lado da base.",
          "Histórico protegido: fim do teto que apagava tentativas antigas, contador por fonte sem dupla contagem e nenhum modelo caro em caminho nenhum do app.",
        ],
      },
    ],
  },
  {
    version: "6.12.0",
    date: "22/12/2026",
    title: "Tudo ligado: os 48 estudos no caminho real",
    categories: [
      {
        title: "Proatividade",
        type: "feature",
        items: [
          "Decisão em duas etapas auditáveis: seleção e entrega separadas, com carga, memória de resposta, prontidão e ação pedagógica modulando ordem e forma — nunca calando o Mentor. Trilha visível no status.",
          "Agenda negociável com premissas corrigíveis, plano semanal viável, proposta de replanejo e decisão do aluno fechando o ciclo; provocação de reflexão com incerteza declarada.",
          "Memória de reflexão persistida: episódios imutáveis, insights votados por evidência e validados em episódios retidos, validade temporal, heat que ordena sem apagar e substituição sem deletar histórico.",
        ],
      },
      {
        title: "Ensino e revisões",
        type: "feature",
        items: [
          "Correção com profundidade de ajuda, contexto explícito auditável, evidência turno-resposta contestável, candidatos de feedback escolhidos por rubrica com teto do aluno, dica graduada e micro-sessão.",
          "Entrada de ensino por base medida e discursiva com itens de ação aprováveis/contestáveis e reescrita medida.",
          "Dose de revisão por tipo de conhecimento ajustada pela retenção medida, com razão visível e sem promessa de garantia.",
        ],
      },
    ],
  },
  {
    version: "6.11.0",
    date: "22/12/2026",
    title: "Big release: Mentor que mede, aprende e não domina",
    categories: [
      {
        title: "Proatividade",
        type: "feature",
        items: [
          "Estado do aluno fora do modelo e auditável no contexto do Mentor: ele verbaliza a partir do estado estruturado e abstém-se de fato sem dado.",
          "Cada intervenção classificada por necessidade e intensidade, com rotulagem cedo/na janela/tarde no status — rotular ordena e formata, nunca cala o Mentor.",
          "Presença e preview no painel O que o Mentor vê: em que ele presta atenção, ação proposta, custo sugerido e benefício só quando há base medida.",
          "Snapshot do contexto versionado por hash e biblioteca de reflexão votada por evidência com testes (ligação ao wake em andamento, sem anunciar como pronta).",
        ],
      },
      {
        title: "Ensino e revisões",
        type: "feature",
        items: [
          "Correção do bloco com feedback elaborado ancorado no gabarito (lacuna declarada quando falta dado), ação primária pós-erro e dica graduada sem entregar a resposta.",
          "Fila de revisões intercalada entre disciplinas com dose por tipo de conhecimento: backlog de uma matéria não monopoliza o dia.",
          "Calibração estimativa × resultado × previsão com faixa e base no contexto do Mentor.",
        ],
      },
      {
        title: "Correções",
        type: "fix",
        items: [
          "Teste da semana do Mentor corrigido de forma geral (regra de formato, sem depender do dia em que roda) e limpeza de comentários do código.",
        ],
      },
    ],
  },
  {
    version: "6.10.25",
    date: "20/12/2026",
    title: "Mentor variado, sem repetir o mesmo recado",
    categories: [
      {
        title: "Proatividade",
        type: "feature",
        items: [
          "Revisões vencidas não dominam mais: rodízio entre os assuntos com fato, recado em lote viável do dia em vez do total acumulado, e notificação do Mentor também aparece na conversa.",
          "Sem prova ou edital cadastrados, o Mentor avisa e pede o cadastro em vez de calar.",
        ],
      },
      {
        title: "Revisões",
        type: "feature",
        items: [
          "Card para coalescer dívida antiga de revisões com prévia, backup e Desfazer — nada é apagado sem volta.",
        ],
      },
    ],
  },
  {
    version: "6.10.24",
    date: "20/12/2026",
    title: "Mentor sem freio",
    categories: [
      {
        title: "Proatividade livre",
        type: "feature",
        items: [
          "Sem cooldown, sem silêncio noturno, sem teto e sem janela calando: o Mentor fala quando decidir e quanto decidir, a partir dos seus dados. Limite só se você configurar; pausa que você pedir continua valendo.",
        ],
      },
      {
        title: "Bugs corrigidos",
        type: "fix",
        items: [
          "Backup local exporta e importa todas as coleções sem perder dados, contagens de pendentes padronizadas entre telas, flashcards e calibração corrigidos.",
        ],
      },
    ],
  },
  {
    version: "6.10.23",
    date: "20/12/2026",
    title: "Ciência da aprendizagem aplicada",
    categories: [
      {
        title: "Aprender de verdade",
        type: "feature",
        items: [
          "Tentativa antes do gabarito, dica graduada e acerto sem IA separado do assistido no painel — resposta pronta antes de tentar prejudica, e agora o app protege você disso.",
          "Confiança antes do gabarito em 1 toque: erro com certeza vai para a frente da fila de reteste com questão variante.",
          "Modos rotulados (diagnóstico, aprendizagem, revisão, simulado fiel), intercalação seletiva, cobertura do edital como risco e calibração visível.",
        ],
      },
      {
        title: "Mentor proativo com respeito",
        type: "improvement",
        items: [
          'Até 3 janelas previsíveis escolhidas por você, 1 recado por janela e zero se nada for acionável; canal silencioso padrão e "por que agora?" com fonte em cada recado.',
          "Streak reparável sem reset punitivo, lembrete que espaça quando a rotina estabiliza e check-in semanal com seu plano se-então.",
          "Painel de eficácia mede ação, conclusão, descarte e retenção — abrir o app não conta como aprender.",
        ],
      },
    ],
  },
  {
    version: "6.10.22",
    date: "20/12/2026",
    title: "Segurança, caminho real e compreensão de verdade",
    categories: [
      {
        title: "Segurança",
        type: "fix",
        items: [
          "O servidor local não expõe mais sua chave de IA nem suas ações para outros aparelhos da rede: fora do próprio aparelho, só com token válido. Proxy protegido, CORS exato e Notas sanitizadas.",
        ],
      },
      {
        title: "Mentor proativo no caminho real",
        type: "fix",
        items: [
          "Worker com app fechado e fila agora dividem um orçamento só: teto e cooldown de 72h respeitados dos dois lados, sem entrega fantasma sem permissão e sem repetir o que já foi dito.",
        ],
      },
      {
        title: "Compreensão",
        type: "feature",
        items: [
          'Negação, cancelamento com alvo, correção e pedidos compostos entendidos de forma geral: "não me manda X" não agenda, "não, era em 5 minutos" reagenda sem duplicar, "cancela o farol" cancela só o farol.',
        ],
      },
      {
        title: "Contexto honesto",
        type: "fix",
        items: [
          "Nota de simulado múltipla escolha corrigida, concurso do Mentor sem invenção, meta só quando cadastrada e caderno de erros com total real.",
        ],
      },
    ],
  },
  {
    version: "6.10.21",
    date: "19/12/2026",
    title: "O Mentor para de repetir — e os concursos aparecem",
    categories: [
      {
        title: "Proatividade consertada",
        type: "fix",
        items: [
          "Diagnóstico completo: os recados de simulado, discursiva e edital morriam antes da entrega e sobravam os de calendário, repetidos. Agora todos os sinais chegam, com cooldown de 72h por assunto — o mesmo fato só volta se piorar de verdade.",
          "Teto diário respeitado de verdade, silêncio noturno das 22h às 7h (configurável), e o Mentor aprende por assunto: ignorar um tipo de recado silencia aquele tipo, não todos.",
          "Novos recados além de cobrança: progresso, retorno após pausa, véspera e dia da prova, pós-simulado e meta semanal.",
        ],
      },
      {
        title: "Concursos no Plano",
        type: "feature",
        items: [
          "Seção Concursos no topo do Plano: os que você está fazendo e os que vai fazer, com data, dias restantes, meta e cobertura do edital. Cadastrar, editar e tornar ativo sem sair do Plano.",
        ],
      },
      {
        title: "Bugs gerais",
        type: "fix",
        items: [
          "Correções de diagnóstico geral: loop com simulados desativados, crash em Estatísticas, XSS via texto de IA, flashcards pulando card, datas e fusos errados, entre outros.",
        ],
      },
    ],
  },
  {
    version: "6.10.20",
    date: "18/12/2026",
    title: "O Mentor decide sozinho, vê tudo e entende você",
    categories: [
      {
        title: "Agente proativo de verdade",
        type: "feature",
        items: [
          "Mesmo com o app fechado, o Mentor acorda em segundo plano, olha seus dados do momento e decide na hora se chama ou cala — com o motivo registrado no status do Perfil.",
          'Ele agora enxerga edital, questões, gabaritos e notas de simulado, discursivas, caderno de erros, revisões e plano. O painel "O que o Mentor vê", ao lado do chat, mostra as fontes e as prioridades da semana.',
          "Novos recados a partir de simulado abaixo da meta, discursiva em queda ou sem treino, cobertura do edital baixa perto da prova e erro aguardando re-teste.",
          "Caderno de erros vivo: cada erro avança de pendente para revisado e superado, com re-teste agendado. Painel de eficácia mostra quais recados viraram estudo.",
        ],
      },
      {
        title: "Compreensão e conversa",
        type: "fix",
        items: [
          '"Daqui a 20 segundos" agora são 20 segundos, não 20h. Tempos por extenso, abreviações e combinações são entendidos de forma geral.',
          '"Me mande essa frase novamente" repete a frase anterior de verdade. Sem antecedente claro, ele pergunta em vez de agendar errado.',
          "Sem apelidos: o Mentor fala direto com você e só usa o nome que você pedir. Recado falado e ditado por voz disponíveis onde o aparelho suporta.",
          "Importador de prova oficial em PDF com gabarito, com prévia e confirmação antes de salvar.",
        ],
      },
      {
        title: "Interface",
        type: "improvement",
        items: [
          "Correções de UI/UX: reações visíveis no toque, estados de carregamento e erro honestos, alvos de toque maiores, contraste, safe-area e zoom liberado.",
        ],
      },
    ],
  },
  {
    version: "6.10.19",
    date: "18/12/2026",
    title: "O Mentor aprende quando chamar — e quando calar",
    categories: [
      {
        title: "Mentor proativo",
        type: "feature",
        items: [
          "Antes de entregar um recado, o Mentor confere se o motivo ainda existe: se você já estudou, ele cala em vez de mandar aviso vencido; se surgiu algo mais importante, ele troca o recado.",
          "Novos sinais: revisão vencendo amanhã, sequência de estudos em risco e padrão de erros por tópico, sempre com o fato concreto.",
          "Ele aprende com você: recados ignorados ou com avaliação negativa reduzem a frequência e deixam o tom mais direto; os horários em que você abre ensinam o melhor momento. O que ele aprendeu aparece no status do Perfil.",
          "Tocar na notificação abre direto a ação — a revisão vencida ou o treino do tópico fraco — e o mesmo fato não se repete sem novidade.",
        ],
      },
      {
        title: "Browser e limpeza",
        type: "improvement",
        items: [
          "A integração de questões pelo navegador agora se chama Browser em todo o app, com seus dados preservados.",
          "Código limpo de comentários desnecessários e README resumido.",
          "Correções de interface: recados do Mentor não somem mais enquanto as estatísticas carregam e as abas de Revisões ganharam rótulos visíveis.",
        ],
      },
    ],
  },
  {
    version: "6.10.18",
    date: "17/12/2026",
    title:
      "O Mentor chama mesmo com o app fechado — e cumpre a palavra que você ditou",
    categories: [
      {
        title: "⏰ Com o app fechado",
        type: "feature",
        items: [
          'Pedir "me manda um \'Yousef\' em 1 minuto" agora entrega exatamente "Yousef", com notificação que toca mesmo com o app fechado, e a mensagem esperando no histórico ao abrir.',
          "Lembretes e recados proativos têm filas de alarme separadas: reagendar um não apaga o outro, e reiniciar o aparelho não perde nenhum.",
        ],
      },
      {
        title: "🤖 Proativo de verdade",
        type: "fix",
        items: [
          "Revisão vencida, dias sem estudar e queda de desempenho geram recado por iniciativa do Mentor mesmo sem chave de IA configurada e mesmo antes de conceder a permissão de notificação — a fila fica agendada e entrega quando você liberar.",
          "Lembretes que você pediu não comem mais o espaço dos recados proativos do dia, e todo silêncio mostra o motivo no status do Perfil.",
        ],
      },
      {
        title: "📱 Chat no celular",
        type: "improvement",
        items: [
          "O campo de escrever não fica mais escondido atrás da barra inferior, o cabeçalho duplicado saiu da tela do Mentor e o teclado não empurra a conversa para fora da tela.",
        ],
      },
    ],
  },
  {
    version: "6.10.17",
    date: "17/12/2026",
    title:
      "O Mentor cumpre a palavra exata, entende suas reações e o chat ganhou cara nova",
    categories: [
      {
        title: "🎯 Ordem literal cumprida",
        type: "fix",
        items: [
          'Pedir "me mande em 1 minuto falando \'aloha\'" agora entrega exatamente "aloha" no horário — antes o conteúdo era descartado e chegava um resumo genérico com estatística, ainda atrasado pelo ciclo de 5 minutos.',
          '"Me lembra de revisar Crase daqui a 1h" entrega "Lembrete: revisar Crase", e agendar pelo chat arma o timer exato na hora.',
        ],
      },
      {
        title: "👍 Reações no chat",
        type: "feature",
        items: [
          "Reaja com emoji a qualquer mensagem: passe o mouse no computador ou segure o toque no celular. Tocar de novo troca, tocar na mesma remove.",
          "O Mentor enxerga sua reação no contexto da conversa e responde ao sentimento dela, sem disparar resposta automática — e ele também reage às suas mensagens quando há motivo de verdade.",
          "As reações viajam no backup e na sincronização entre aparelhos sem sumir nem ressuscitar.",
        ],
      },
      {
        title: "✨ Chat redesenhado",
        type: "improvement",
        items: [
          "A conversa ganhou a largura que era margem vazia: sem título duplicado, sem painel lateral fixo, trilho de conversas no desktop e memória em gaveta pelo botão Memória.",
          "O Mentor fala direto na coluna, sem bolha; suas mensagens ficam em bolha arredondada à direita, sem nome e hora repetidos em toda fala.",
          "Campo de escrever flutuante e arredondado, sem cortar embaixo; no Android, cabeçalho enxuto e ajuste para o teclado.",
        ],
      },
    ],
  },
  {
    version: "6.10.16",
    date: "17/12/2026",
    title:
      "A proatividade do Mentor parou de morrer em silêncio: ela tenta de novo e mostra onde travou",
    categories: [
      {
        title: "🔁 Ignição que não desiste",
        type: "fix",
        items: [
          "A proatividade não tenta uma vez só ao abrir o app: ela reage quando a permissão de notificação, a chave de IA, a pausa ou o plano mudam, e também ao voltar para o app.",
          "A permissão de notificação agora é pedida dentro do fluxo do Mentor, e o ciclo só é dado como concluído depois que o Android confirma a fila agendada.",
          "Alarmes antigos de recados apagados são cancelados, e uma fila nativa divergente é reparada sem apagar o recado que já estava valendo.",
        ],
      },
      {
        title: "🩺 Status no aparelho",
        type: "feature",
        items: [
          "Em Perfil → Inteligência Artificial, o novo card de status mostra permissão, alarme exato, chave presente, pausa, última tentativa, motivo do silêncio, recados agendados e próxima entrega.",
          "Os botões Testar agora, Testar em 1 minuto e Reexecutar ignição permitem provar no próprio aparelho se a notificação chega com o app fechado.",
        ],
      },
    ],
  },
  {
    version: "6.10.15",
    date: "14/12/2026",
    title:
      "O Mentor agora sabe as horas, só fala do que você já viu e cumpre o que prometeu responder depois",
    categories: [
      {
        title: "⏰ Relógio no chat",
        type: "feature",
        items: [
          "O Mentor agora sabe a data, a hora e o fuso na sua conversa, e cada mensagem do histórico leva o horário em que foi dita, no computador e no celular.",
          'Ele entende "me responde daqui a 10 minutos", "hoje às 21h30" ou "amanhã de manhã às 8h" e cria um compromisso de verdade na agenda, com até 3 respostas por dia e no máximo 7 dias à frente.',
          "No horário pedido ele responde com os números daquele momento (revisões pendentes, dias sem estudar e acerto), ou cancela o compromisso se você pedir pelo chat. A pausa e o dia de prova continuam valendo.",
        ],
      },
      {
        title: "👀 Só o que você já viu",
        type: "fix",
        items: [
          "O chat parou de ler recados escondidos: ele só enxerga o que já foi entregue na sua tela, então não responde a um recado que você ainda não recebeu.",
          "Recado agendado que vence com o app aberto aparece no fim da conversa, com o horário em que valeu, e a tela recarrega sozinha.",
          "O Mentor pensa de novo a cada 5 minutos enquanto o app está aberto e dispara o recado no horário exato, sem serviço escondido rodando em segundo plano.",
          "No Android, cada nova agenda cancela os alarmes antigos antes de marcar os próximos, então recado apagado não toca.",
          "Enviar mensagem sem a chave de IA configurada agora avisa em vez de não fazer nada.",
        ],
      },
    ],
  },
  {
    version: "6.10.14",
    date: "13/12/2026",
    title:
      "Quem cala o Mentor é você: pausa de até amanhã, 7 ou 30 dias, e ele passa a registrar por que falou",
    categories: [
      {
        title: "🤫 Quem cala o Mentor",
        type: "feature",
        items: [
          "Quem cala o Mentor agora é você: no Perfil, pause até amanhã, por 7 dias ou por 30 dias. Ele para de abrir assunto no card e de avisar por notificação, e volta sozinho no fim.",
          "O Mentor não respeita mais faixa fixa de descanso: ele fala quando há novidade de verdade, a qualquer momento do seu dia, e quem decide ficar quieto é você.",
        ],
      },
      {
        title: "🧾 Por que ele falou",
        type: "improvement",
        items: [
          "Cada recado passa a guardar por que ele foi dado, com número de verdade: materialidade, novidade, urgência, peso da razão e penalidade, no computador e no celular.",
          "A auditoria do Mentor agora traz o comando exato para você ver o dia dele, então dá para conferir o que ele viu antes de falar.",
        ],
      },
    ],
  },
  {
    version: "6.10.13",
    date: "13/12/2026",
    title:
      "O card do Mentor abre a sessão de questões certo no primeiro clique, e a tela ficou navegável pelo teclado",
    categories: [
      {
        title: "🎯 Treinar o que o Mentor aponta",
        type: "fix",
        items: [
          "Quando o Mentor oferece treinar questões de um assunto, o card agora abre a sessão desse assunto no primeiro clique. Antes ele parava numa aba intermediária e você tinha de clicar de novo.",
          "Com uma sessão antiga guardada, o card respeita o assunto que veio do Mentor, em vez de abrir a matéria anterior.",
          "A oferta só aparece quando existe questão de verdade para treinar. Se o assunto não tem nenhuma, ele diz isso em vez de mandar você para uma tela vazia.",
        ],
      },
      {
        title: "⌨️ Teclado e leitor de tela",
        type: "fix",
        items: [
          "Os campos de disciplina e assunto mostram um anel visível quando o teclado está neles, no tema claro e no escuro.",
          "O leitor de tela anuncia o nome dos dois campos e avisa quando o assunto foi preenchido.",
          "Ao abrir a tela direto por um link no celular, o teclado já começa na disciplina, sem arrastar a página e sem roubar o cursor de quem está digitando em outro campo.",
        ],
      },
    ],
  },
  {
    version: "6.10.12",
    date: "13/12/2026",
    title:
      "O campo do Mentor parou de cortar no desktop, e agora você pode avisar que estudou por fora",
    categories: [
      {
        title: "🖖 No desktop",
        type: "fix",
        items: [
          "O campo de escrever do Mentor não fica mais cortado. O painel mede a altura real da janela, então o chat e a linha de digitação aparecem inteiros mesmo com o cabeçalho grande ou a janela pequena.",
          "A conversa mantém um espaço mínimo na tela, e o painel sempre termina no fim da janela, em qualquer tamanho.",
        ],
      },
      {
        title: "🙋 Já fiz por fora",
        type: "feature",
        items: [
          "Quando você estuda por outro meio, avise no Mentor: ele para de tratar aquilo como tempo sem estudo.",
          "A declaração só evita o alerta. Não conta como estudo feito no app, não mexe no seu calendário e não vira número no relatório.",
          "O aviso vale por 14 dias e fica registrado no histórico.",
        ],
      },
    ],
  },
  {
    version: "6.10.11",
    date: "12/12/2026",
    title:
      "O Mentor passou a julgar o seu estudo por fatos, sem teto de mensagens",
    categories: [
      {
        title: "💬 Na conversa do Mentor",
        type: "feature",
        items: [
          "Acabou o limite de mensagens por dia. Ele fala quando tem algo que julga importante, não quando o contador deixa.",
          "Ele passou a julgar 15 sinais em vez de 3, em cinco famílias: prazo, padrão de erro, lacuna, janela boa para estudar e o que você mesmo combinou.",
          "Quando o mesmo problema aparece em muitos tópicos, ele fala uma vez sobre o conjunto, com a contagem e até três exemplos, em vez de uma mensagem por tópico.",
        ],
      },
      {
        title: "🤫 O que o segura",
        type: "improvement",
        items: [
          "Um assunto não volta antes de 14 dias, e só volta se algo piorou de verdade.",
          "O fato precisa aparecer em dias diferentes. Um dia ruim isolado não vira mensagem.",
          "O silêncio entre 22h e 7h continua, e agora é o único controle que sobrou no Perfil.",
        ],
      },
      {
        title: "🧾 De onde vem o que ele diz",
        type: "improvement",
        items: [
          "Ele deixou de ler o histórico solto e passou a ler uma tabela de fatos do seu estudo: matéria, tópico, período, quantas amostras e a origem de cada número.",
          "Se o dado não existe, ele cala em vez de completar com outro número parecido.",
        ],
      },
    ],
  },
  {
    version: "6.10.10",
    date: "10/12/2026",
    title: "A conversa com o Mentor usa melhor a tela do computador",
    categories: [
      {
        title: "\u{1F4BB} No computador",
        type: "fix",
        items: [
          "A conversa com o Mentor parou de ficar espremida: agora ela usa a tela toda.",
          "A lista de conversas fica ao lado, com rolagem própria, sem comer a altura da conversa.",
          "O campo de digitar não é mais empurrado para fora da tela.",
        ],
      },
    ],
  },
  {
    version: "6.10.9",
    date: "10/12/2026",
    title:
      "Aviso de novidades mais acessível e conferência entre servidor e celular",
    categories: [
      {
        title: "\u{1F4F1} Na tela de novidades",
        type: "fix",
        items: [
          "O aviso de novidades agora se anuncia para quem usa leitor de tela, cabe na tela mesmo com fonte grande e o X fecha com um toque.",
          "Quando o texto é maior que a tela, o conteúdo rola por dentro e o botão de fechar continua no lugar.",
        ],
      },
      {
        title: "\u{1F9EA} Nos testes",
        type: "improvement",
        items: [
          "A conferência entre servidor e celular deixou de ser manual e virou teste: o mesmo caso passa pelos dois caminhos e o resultado é comparado.",
        ],
      },
    ],
  },
  {
    version: "6.10.8",
    date: "10/12/2026",
    title: "Lei no nome do tópico não deixa mais o Mentor mudo",
    categories: [
      {
        title: "\u{1F4AC} Na conversa do Mentor",
        type: "fix",
        items: [
          "Tópicos com número ou lei no nome, como Lei 8.112/1990, não ficam mais mudos. O Mentor fala deles pela disciplina, com até dois números reais do dia.",
          "O nome completo continua aparecendo na fonte e no botão Começar. Nada muda no calendário, no plano nem na regra 25/50.",
        ],
      },
    ],
  },
  {
    version: "6.10.7",
    date: "10/12/2026",
    title:
      "O Mentor puxa assunto com você dentro da conversa, no máximo uma vez por dia",
    categories: [
      {
        title: "\u{1F4AC} Na conversa do Mentor",
        type: "feature",
        items: [
          "O Mentor abre assunto sozinho na conversa, no máximo 1 vez por dia, e sempre sobre algo do seu próprio estudo: revisão vencendo, erro que se repete ou um horário em que você costuma estudar.",
          "O texto só usa números que existem no seu histórico. Se não houver dado suficiente para dizer algo útil, ele fica quieto naquele dia em vez de inventar.",
          "O botão Começar leva direto ao item certo, já com o filtro do tópico aplicado na lista de revisões. Um aviso na tela diz que está mostrando só aquele tópico, com o caminho de volta para todas as revisões.",
        ],
      },
      {
        title: "\u2699\u{FE0F} Como desligar",
        type: "improvement",
        items: [
          "O Perfil ganhou a opção \u201CSugestões na conversa do Mentor\u201D, ligada por padrão. Para desligar, abra o Perfil e desative essa opção: nenhuma sugestão aparece na conversa e nada do seu histórico é apagado.",
        ],
      },
      {
        title: "\u{1F6AB} O que não muda",
        type: "improvement",
        items: [
          "No computador e no navegador, nada de notificação, som ou badge. No Android, o aviso fora do app existe desde 6.10.2 e continua condicionado ao app nativo, à chave de IA, à permissão de notificação e a pelo menos um sinal com dado. O assunto aparece dentro da conversa do Mentor.",
          "A mudança não pede permissão nova, não abre tela nova e não mexe no calendário, no plano nem na regra 25/50.",
          "Quando o nome do tópico tem número, como \u201CLei 8.112/1990\u201D, a sugestão fala pela disciplina, por exemplo Raciocínio Lógico, e o nome completo continua na fonte e no botão.",
        ],
      },
      {
        title: "\u{1F4E6} Embalagem da versão",
        type: "fix",
        items: [
          "Esta versão só é publicada quando os três instaladores ficam prontos: aplicativo Android, instalador Windows e AppImage do Linux. Se um deles falhar, a publicação é segurada em vez de sair uma versão pela metade.",
        ],
      },
    ],
  },
  {
    version: "6.10.6",
    date: "10/12/2026",
    title:
      "O Mentor agora puxa assunto com você dentro da conversa, no máximo uma vez por dia",
    categories: [
      {
        title: "\u{1F4AC} Na conversa do Mentor",
        type: "feature",
        items: [
          "O Mentor abre assunto sozinho na conversa, no máximo 1 vez por dia, e sempre sobre algo do seu próprio estudo: revisão vencendo, erro que se repete ou um horário em que você costuma estudar.",
          "O texto só usa números que existem no seu histórico. Se não houver dado suficiente para dizer algo útil, ele fica quieto naquele dia em vez de inventar.",
          "O botão Começar leva direto ao item certo, já com o filtro do tópico aplicado na lista de revisões, e um aviso na tela diz que está mostrando só aquele tópico, com o caminho de volta para todas as revisões.",
        ],
      },
      {
        title: "\u2699\u{FE0F} Como desligar",
        type: "improvement",
        items: [
          "O Perfil ganhou a opção \u201CSugestões na conversa do Mentor\u201D, ligada por padrão. Desligar segura a entrega: nenhuma sugestão aparece na conversa, e nada do seu histórico é apagado.",
        ],
      },
      {
        title: "\u{1F6AB} O que não muda",
        type: "improvement",
        items: [
          "No computador e no navegador, este release não tem notificação, som nem badge. No Android, o aviso fora do app continua condicionado ao app nativo, à chave de IA, à permissão e a um sinal com dado. O assunto aparece dentro da conversa do Mentor.",
          "A mudança não pede permissão nova, não abre tela nova e não mexe no calendário, no plano nem na regra 25/50.",
          "Quando o nome do tópico tem número, como \u201CLei 8.112/1990\u201D, a sugestão fala pela disciplina, por exemplo Raciocínio Lógico, para não soltar número solto. O nome completo continua na fonte e no botão, e se o nome do tópico for o único caminho possível o Mentor prefere ficar quieto naquele dia.",
        ],
      },
    ],
  },
  {
    version: "6.10.5",
    date: "10/12/2026",
    title:
      "Motor de proatividade em fase de medição: decide e registra, ainda sem entrega visível",
    categories: [
      {
        title: "\u{1F4CA} Fase de medição",
        type: "improvement",
        items: [
          "No computador e no navegador, esta versão não entrega nada visível: nenhum card, mensagem ou linha na conversa. O motor apenas prepara, decide e registra para medir antes de qualquer entrega.",
          "Três gatilhos com piso de dado: revisão vencendo com recorte do dia, erro recorrente e janela ociosa só com sessões suficientes no mesmo horário. Sem dado, não inventa.",
          "Freios testados: dia da prova bloqueia, janela das 22h às 7h bloqueia push, item é reavaliado ao abrir o app, e o teto de interrupção é consumido a cada envio.",
          "Retenção de 30 dias e teto de 500 linhas por aluno, guardando as mais novas; o aluno pode apagar o histórico de proatividade nas configurações.",
          "A tabela nova é aditiva, sem preencher dado antigo e sem tocar no que já existia.",
        ],
      },
    ],
  },
  {
    version: "6.10.4",
    date: "10/12/2026",
    title:
      "Chat do mentor no celular: sem vazio piscando, campo livre e nova conversa abrindo",
    categories: [
      {
        title: "\u{1F4F1} Conversa no celular",
        type: "fix",
        items: [
          "O campo de digitar não fica mais atrás da barra do sistema: zero pixel de sobreposição nas três larguras testadas.",
          "O vazio da conversa não pisca mais antes das mensagens: 0 ms no boot e ao abrir o mentor, com o conteúdo aparecendo direto.",
          "A área da conversa ganhou 22 px e chega a 474 px de altura em uma tela de 360 px de largura.",
          "Os botões de tentar de novo, conversas e enviar têm alvo de toque de 44 px, e o field acompanha o teclado sem cobrir o texto.",
          "Mensagens de erro e o aviso de falha agora aparecem em português, sem texto técnico em inglês na tela.",
        ],
      },
      {
        title: "\u{1F4AC} Nova conversa",
        type: "fix",
        items: [
          "O botão Nova conversa cria a conversa e já abre ela; antes a conversa nascia no banco, mas a tela continuava na antiga.",
        ],
      },
    ],
  },
  {
    version: "6.10.3",
    date: "10/12/2026",
    title:
      "Recado com o recorte do dia, fila gigante bloqueada e tela do chat reescrita",
    categories: [
      {
        title: "\u{1F6A7} Fila gigante nunca mais sozinha",
        type: "fix",
        items: [
          "Total acima de 100 só aparece com um recorte real do dia, em relatório e em conversa: o mentor cita o tópico ou quantas revisões cabem hoje, não o número solto.",
          "Se a IA escrever o total sem recorte, o texto é recusado e trocado por um recado que mostra o que dá para fazer hoje.",
          "O número por extenso também é conferido, e disciplina fraca, acerto ou dias até a prova não valem como recorte.",
        ],
      },
      {
        title: "\u{1F4AC} Recado com a sua conversa",
        type: "improvement",
        items: [
          "O mentor recebe o formato do dia (relatório ou conversa) e só retoma o que você disse quando existe histórico de verdade, sem inventar passado.",
          "A notificação de 180 caracteres preserva a pergunta final e nunca corta número, milhar ou unidade pela metade.",
          "Pergunta só em conversa, no máximo uma por dia; relatório termina em convite de um toque.",
        ],
      },
      {
        title: "\u{1F5A5}\u{FE0F} Tela do chat reescrita",
        type: "feature",
        items: [
          "A conversa com o mentor ganhou tela nova no modo focado, que segue como padrão, com o layout clássico ainda disponível.",
          "Tema claro e escuro acompanham o app, e o recado agendado para depois não aparece antes da hora.",
        ],
      },
    ],
  },
  {
    version: "6.10.2",
    date: "08/12/2026",
    title:
      "Uma semana de recados na frente, chaves em rodízio e o aparelho sem backup automático",
    categories: [
      {
        title: "\u{1F4C5} Uma semana de recados planejada",
        type: "feature",
        items: [
          "Ao abrir o app, ele agenda os recados dos próximos 7 dias, não só do dia: cada abertura confere a semana e completa o que falta.",
          "Os assuntos alternam e o mesmo tema não cai em dois dias seguidos, então o mentor não fica repetindo o mesmo ponto fraco.",
          "O recado só nasce quando você abre o app: é ali que a semana é recalculada e os alarmes são marcados.",
        ],
      },
      {
        title: "\u{23F1}\u{FE0F} Cadência sem sufoco",
        type: "improvement",
        items: [
          "Espaçamento mínimo de 30 minutos entre recados e disjuntor de 24 por dia (no dia local, virando à meia-noite).",
          "Na versão 6.10.2, o teto automático era de 1 a 3 recados por dia conforme os seus sinais, com o perfil podendo ir de 1 a 12. O teto de produto foi removido depois.",
          "Nenhum horário vencido no plano: perto da meia-noite ele empurra para os próximos 5 minutos em vez de marcar no passado.",
        ],
      },
      {
        title: "\u{1F511} Rodízio de chaves de IA",
        type: "improvement",
        items: [
          "As duas pontas usam a mesma regra de rodízio: começa pela chave menos usada no dia, guarda espera com tempo de retry e não faz duas chamadas simultâneas na mesma chave.",
          "O estado por chave e modelo ficou gravado no aparelho (nova coleção, Dexie v11) e guarda só uma impressão digital da chave, nunca a chave.",
          "Essa coleção fica fora do export/import: backup de dado do aluno não carrega credencial.",
          "Nenhum caminho imprime, mostra, devolve em erro ou grava a chave ou parte dela; as mensagens de erro passam por uma máscara.",
        ],
      },
      {
        title: "\u{1F512} Seus dados fora do backup do sistema",
        type: "fix",
        items: [
          "O backup automático do Android foi desligado e as regras de nuvem e de transferência entre aparelhos fechadas: o caminho de backup é o export/import do próprio app, com você no controle.",
          "O backup do celular saiu sem chave de IA e sem token de push, e o import nunca instala credencial vinda de arquivo: a do aparelho é preservada.",
        ],
      },
      {
        title: "\u{1F3AF} Guarda mais firme",
        type: "fix",
        items: [
          "A guarda de especificidade passou a validar por campo e a reconhecer número escrito por extenso, então número inventado por extenso também é recusado.",
          "Os textos que citam o disjuntor leem a constante de verdade: acabou o número escrito à mão no prompt e no perfil.",
        ],
      },
    ],
  },
  {
    version: "6.10.1",
    date: "08/12/2026",
    title:
      "Agora o mentor te procura sozinho, e não só responde quando você chama",
    categories: [
      {
        title: "\u{1F511} A ignição que faltava",
        type: "fix",
        items: [
          "O recado proativo estava construído inteiro (memória, guarda, alarme, canal silencioso) e sem gatilho: nada chamava a geração do recado nem agendava o alarme. Ao abrir o app, ele passa a fazer a conta do dia e agendar.",
          "No Android, sem chave de IA ou sem permissão de notificação, o app sai calado e não gasta nada.",
          "O recado só é gerado se houver dado real do aluno e respeitando o teto do dia (padrão 4, ajustável de 1 a 8 no perfil).",
        ],
      },
      {
        title: "\u{1F504} Sem recado repetido",
        type: "improvement",
        items: [
          "Abrir o app dez vezes não duplica recado nem alarme: uma marca de ciclo (dia, teto e contadores) impede a segunda chamada de IA no mesmo estado.",
          "A fila enviada ao Android é sempre a do dia inteiro, porque o agendador nativo substitui a fila em vez de acumular.",
          "Os horários são espalhados ao longo do dia, com folga mínima entre eles, em vez de todos caírem no mesmo minuto.",
        ],
      },
      {
        title: "\u{1F4AC} O mentor conta a verdade sobre si mesmo",
        type: "fix",
        items: [
          "No Android, o prompt do chat agora diz que ele pode avisar por notificação e que o toque abre a conversa. No computador e no navegador, ele diz que o recado aparece só dentro da conversa. Antes ele respondia como se fosse só um chat, e dava a impressão de que a memória era tudo.",
        ],
      },
    ],
  },
  {
    version: "6.10.0",
    date: "08/12/2026",
    title:
      "O mentor lembra de você e chama no celular, mesmo com o app fechado",
    categories: [
      {
        title: "\u{1F9E0} Memória que fica",
        type: "feature",
        items: [
          "A conversa do Mentor saiu do armazenamento temporário do navegador e foi para o banco do app: fechar, limpar dados ou reiniciar não apaga mais nada.",
          "Cada conversa vira fato durável (objetivo, rotina, restrição, erro que se repete, dias parado), com a data em que apareceu e quantas vezes se repetiu.",
          'Novo painel "O que eu lembro de você" no celular, com lixeira por fato: apagar tira o fato do próximo recado na hora.',
          "O export/import em .json leva e traz mensagens, fatos, agenda e recados, com os ids remapeados.",
        ],
      },
      {
        title: "\u{1F4E3} Recado com o app fechado",
        type: "feature",
        items: [
          "Os recados são entregues por alarme do próprio Android, sem depender do app aberto, e sobrevivem ao reinício do aparelho.",
          "No Android, tocar na notificação abre a aba Mentor com o recado já dentro da conversa, com o app aberto, em segundo plano ou morto.",
          "Canal silencioso: o recado não toca nem vibra, e a prévia na tela de bloqueio fica escondida.",
          "Sem janela de horário: quem segura barulho é o Não Perturbe do celular.",
        ],
      },
      {
        title: "\u{1F3AF} Nada de frase genérica",
        type: "improvement",
        items: [
          "Todo recado precisa citar um dado real do aluno; sem dado, o app cala em vez de falar frase de vendedor.",
          "O mentor não repete o mesmo texto em 14 dias e fala no máximo 4 vezes por dia, ajustável no perfil.",
        ],
      },
      {
        title: "\u{1FA79} Correções",
        type: "fix",
        items: [
          "No celular, cada mensagem nova sobrescrevia a anterior porque o contador de ids voltava a 1. Corrigido, junto com thread, agenda e turno.",
          "A migração da conversa antiga duplicava histórico acima de 200 mensagens. Corrigido, com retomada no mesmo ponto se falhar no meio.",
          "O selo de domínio contava o dia em UTC, então acerto às 22h30 podia cair no dia seguinte. Passou a usar o dia local (o bug da 6.9.21).",
          "O CI agora varre o pacote do cliente atrás de chave de IA vazada e falha se encontrar.",
        ],
      },
    ],
  },
  {
    version: "6.9.20",
    date: "05/12/2026",
    title: "O app abre na metade do tempo e não quebra quando uma tela falha",
    categories: [
      {
        title: "⚡ Abertura mais leve",
        type: "improvement",
        items: [
          "A página inicial caiu de 368 KB para 2 KB: o runtime que era injetado no build de produção agora fica só no ambiente de desenvolvimento.",
          "O banco local do aparelho e o histórico de versões saíram da carga inicial: a entrada caiu de 951 KB para 133 KB (43 KB comprimidos).",
          "Os blocos pesados (banco local, histórico de versões, planilha, PDF, gráfico) saíram da carga inicial e só baixam quando a tela usa.",
          "As fontes do editor de fórmulas ficam só em woff2: 40 arquivos (cerca de 800 KB) a menos no pacote, com as fórmulas idênticas.",
        ],
      },
      {
        title: "📊 Importação de planilha",
        type: "improvement",
        items: [
          "O leitor de XLSX só carrega no clique de importar, em vez de vir junto com a tela Editais.",
        ],
      },
      {
        title: "📶 Offline",
        type: "fix",
        items: [
          "O cache offline guarda o essencial para abrir o app; planilha, PDF e gráfico de barras baixam na primeira vez que são usados e ficam guardados depois.",
        ],
      },
      {
        title: "🛡️ Quando algo dá errado",
        type: "improvement",
        items: [
          "Tela de erro em português, com explicação curta e botão de tentar de novo, no lugar do texto técnico em inglês.",
          "Enquanto uma tela carrega aparece um esqueleto de carregamento, no lugar da tela em branco.",
          "Falha ao baixar parte do app (offline ou versão antiga em cache) faz o app se recarregar uma única vez, em vez de travar com a tela quebrada.",
        ],
      },
      {
        title: "🔐 Bibliotecas atualizadas",
        type: "fix",
        items: [
          "Atualizamos as bibliotecas com falha de segurança conhecida: o leitor de planilhas foi para a versão 0.20.3 e as dependências internas do servidor subiram para as versões corrigidas. O app passou de 18 vulnerabilidades conhecidas para 4, e nenhuma delas é grave.",
        ],
      },
      {
        title: "📚 Revisões e dados",
        type: "improvement",
        items: [
          "A lista de revisões deixou de ser reordenada a cada leitura: o resultado fica guardado e é descartado a cada escrita no banco.",
          "O banco local grava de forma mais econômica em disco e o arquivo de transações é enxugado ao fechar o app.",
        ],
      },
    ],
  },

  {
    version: "6.9.19",
    date: "29/11/2026",
    title: "Caderno com as duas colunas lado a lado, de verdade",
    categories: [
      {
        title: "📄 Diagramação",
        type: "fix",
        items: [
          "A versão anterior tentou duas colunas com CSS multicoluna e o resultado saiu empilhado em uma coluna só. Agora cada disciplina é dividida em duas colunas explícitas, lado a lado, com divisória entre elas.",
          "A leitura desce a coluna da esquerda e continua na direita, na mesma ordem da numeração, como no caderno da banca.",
          "Divisão equilibrada pelo volume de texto de cada questão, para as colunas não ficarem desiguais.",
        ],
      },
    ],
  },

  {
    version: "6.9.18",
    date: "29/11/2026",
    title: "Caderno do simulado em duas colunas, como o modelo de banca",
    categories: [
      {
        title: "📄 Diagramação do simulado",
        type: "improvement",
        items: [
          "As questões passaram a correr em duas colunas, com o cabeçalho da disciplina atravessando as duas — igual ao caderno da banca.",
          "Questão nunca é cortada entre colunas ou páginas; a numeração continua de 1 a N ao trocar de disciplina.",
          "Fonte e espaçamento ajustados para caber mais itens por página sem perder legibilidade.",
        ],
      },
    ],
  },

  {
    version: "6.9.17",
    date: "29/11/2026",
    title: "Caderno de prova no padrão de banca",
    categories: [
      {
        title: "📄 Caderno impresso",
        type: "feature",
        items: [
          "O PDF do simulado agora tem folha de rosto de banca: instruções numeradas de 01 a 13 (sete comuns e quatro do modo), ficha técnica com tipo de material, numeração do simulado, órgão, cargo, banca, edital e data, e um código curto do simulado para conferência.",
          "As questões são agrupadas por área — CONHECIMENTOS GERAIS (Português, Raciocínio Lógico, Inglês, Informática) e CONHECIMENTOS ESPECÍFICOS — com cabeçalho de disciplina e contagem de itens (ex.: DIREITO ADMINISTRATIVO · 8 itens).",
          "Numeração contínua de 1 a N no caderno inteiro, nunca reiniciando por disciplina, em coluna única com alternativas empilhadas.",
          "Cabeçalho corrente em toda página (simulado à esquerda, modo à direita), rodapé com o código do simulado e Página X de Y.",
        ],
      },
      {
        title: "✍️ Folha de respostas",
        type: "feature",
        items: [
          "Última página destacável, com linha DESTAQUE AQUI, bloco de identificação (nome, inscrição, cargo, data e assinatura) e instrução de preenchimento.",
          "Múltipla escolha: grade em blocos de 25 itens por coluna, com as cinco alternativas em círculos vazados.",
          "Certo/Errado: três campos por item — C, E e EM BRANCO — com o aviso de que uma resposta errada anula uma resposta certa.",
        ],
      },
    ],
  },

  {
    version: "6.9.16",
    date: "27/11/2026",
    title: "Calendário e Sync não quebram mais com dado corrompido",
    categories: [
      {
        title: "🛠 Correções",
        type: "fix",
        items: [
          "Calendário e Sync liam o armazenamento local com JSON.parse direto: um valor corrompido (escrita interrompida, versão antiga, extensão do navegador) derrubava a página inteira em tela branca. Agora o dado inválido é ignorado e a tela abre normal.",
          "Card de domínio em Estatísticas dizia '3 recuperações espaçadas'; o critério vigente é 2 (3 apenas para o selo consolidado).",
        ],
      },
    ],
  },

  {
    version: "6.9.15",
    date: "27/11/2026",
    title: "Julgamento atrasado, A/B interno e pendências",
    categories: [
      {
        title: "🧠 Julgar depois de corrigir",
        type: "feature",
        items: [
          'Em bloco de 5+ questões, a correção agora pergunta primeiro: "de 0 a 100, quantas dessas você acha que acertou?" — e só depois mostra o placar. Julgar com a tarefa já resolvida e sem a questão à vista é bem mais preciso que prever antes (g = 0,93).',
          "O card de calibração mostra três números lado a lado: previsto antes, estimado depois e real, cada um com o erro em p.p. O Brier é calculado separado por tipo — misturar os dois esconderia justamente o efeito.",
          "A estimativa é julgamento, não nota: ela não altera a acurácia do bloco.",
        ],
      },
      {
        title: "🧪 O app mede a própria política",
        type: "feature",
        items: [
          "Não existe estudo de gabarito em bloco × imediato em concurso público brasileiro. Então o SOE sorteia a variante por aluno (determinística), aplica como padrão e mede o resultado.",
          "Você pode trocar a correção no setup; a troca é registrada como override, nunca como erro.",
          'O card "Experimento interno" em Estatísticas mostra n por variante, acerto no bloco e acerto em questão nova 7+ dias depois. Com menos de 20 tentativas em cada variante ele não elege vencedor: diz "amostra insuficiente (n=X)".',
        ],
      },
      {
        title: "🧹 Pendências",
        type: "fix",
        items: [
          'A tela de questão ganhou "Me dá uma dica": o tutor responde com o movimento da coleira (dica → princípio → explicação) e, sem chave de IA, devolve a pergunta socrática padrão — inclusive no APK.',
          'No leitor, os dois seletores do topo mostravam o mesmo texto. Agora o da esquerda é o documento ("Doc · …") e o da direita é a seção ("Seção 1 · …"), sem mudar o layout.',
          "Página curta (menos de 60% do orçamento de palavras) não fica mais boiando num quadro alto: a altura mínima encolhe, e o paginador continua igual.",
          "Sobraram duas datas UTC: o tópico criado pelo Browser e o criado pelo classificador gravavam `studyDate` com ISO completo e podiam nascer no dia seguinte depois das 21h. Agora é dia local.",
        ],
      },
    ],
  },

  {
    version: "6.9.14",
    date: "27/11/2026",
    title: "Leitor paginado (e a republicação da entrega anterior)",
    categories: [
      {
        title: "📖 Leitura em páginas",
        type: "feature",
        items: [
          "O leitor deixou de rolar: cada página cabe inteira na tela, com 'X de Y', setas, teclado e swipe. A rolagem é o que mais prejudica a compreensão na tela (papel vence por g=0,35–0,48 quando há rolagem; sem rolagem, empatam).",
          "A posição fica guardada por documento e seção: você volta exatamente onde parou.",
          "Página sem enfeite: nada de ícone, gradiente ou divisória decorativa no corpo do texto.",
          "Esta versão republica o conteúdo da 6.9.13, que teve o release bloqueado por um erro de tipo no próprio teste.",
        ],
      },
    ],
  },

  {
    version: "6.9.13",
    date: "27/11/2026",
    title: "Leitor paginado: uma página por vez, sem rolagem",
    categories: [
      {
        title: "📖 Leitura em páginas",
        type: "feature",
        items: [
          'O Caderno Vivo deixou de rolar: cada seção é lida em páginas ("3 de 12"), com setas, teclado (← →) e swipe no celular. Sem rolagem, papel e tela empatam na compreensão; com rolagem, o papel vence (Clinton-Lisell & Litzinger, 2026).',
          "A página nunca corta: se o texto passar da altura da tela, o paginador reduz o orçamento de palavras e repagina sozinho, sempre cortando entre parágrafos ou entre frases.",
          "A posição fica salva por documento e seção: fechar o app e voltar abre na mesma página.",
          "Ao terminar a última página, o avanço para a próxima seção passa pela pergunta de recuperação da seção atual; pular é permitido, mas o app avisa uma vez que isso reduz a retenção.",
        ],
      },
      {
        title: "🧹 Corpo do texto limpo",
        type: "improvement",
        items: [
          "Nada de enfeite no corpo do texto: só título e o número da página do PDF na margem. Detalhe sedutor custa compreensão (g = −0,16).",
        ],
      },
    ],
  },
  {
    version: "6.9.12",
    date: "27/11/2026",
    title: "Tutor com coleira: a resposta sai do prompt",
    categories: [
      {
        title: "🛡️ Coleira do tutor",
        type: "feature",
        items: [
          "O tutor só entrega a resposta a partir da 3ª tentativa. A política vive em código (shared/tutorPolicy): pedido de gabarito é recusado com pergunta de volta, a 2ª tentativa libera o princípio e só a 3ª libera a explicação completa.",
          "Enquanto a resposta é proibida, gabarito, alternativa correta e explicação oficial não vão para o modelo: o contexto é montado por buildTutorContext e o modelo não recebe o que não pode entregar (Bastani et al., 2025: tutoria sem salvaguarda piora o desempenho depois que o acesso é removido).",
          "Novo endpoint mentor.tutorTurn: devolve o movimento (dica, princípio ou explicação) e a resposta. Sem chave de IA, devolve a pergunta socrática padrão em vez de erro.",
          "O chat do Mentor também segue a política: o turno é classificado e a instrução de tutoria entra acima do estilo.",
        ],
      },
      {
        title: "📊 Métrica de coleira",
        type: "feature",
        items: [
          'O card de Retenção mostra "Tutor entregou a resposta direto: X% (meta: 0%)" — uso normal deve ficar em 0%. Cada turno é registrado com intenção, movimento, nível de dica e se liberou a resposta.',
        ],
      },
      {
        title: "🌙 Datas UTC que sobraram",
        type: "fix",
        items: [
          '"Estudou hoje" e "aula estudada" gravavam o dia UTC: depois das 21h em Brasília o tópico caía no dia seguinte. Agora usam o dia local, no servidor e no modo offline.',
          "Aula concluída, mapa de consistência e correlação humor × sessão também passaram a agrupar pelo dia do aluno.",
          "Varredura nova (tests/localDaySweep): fatiar um timestamp ISO para tirar o dia, em código de produção, agora exige decisão explícita — ou o teste falha.",
        ],
      },
    ],
  },
  {
    version: "6.9.11",
    date: "27/11/2026",
    title: "O SOE implacável: espaçamento, diagnóstico e retenção medida",
    categories: [
      {
        title: "⏳ Intervalo mínimo de 3 dias",
        type: "feature",
        items: [
          "Um tópico não volta em menos de 3 dias: o guard empurra as revisões futuras que violavam o intervalo, com backup e registro em StudyEvents. A lógica 25/50 continua intocada.",
          "O guard roda sozinho uma vez por dia ao abrir o app e sempre que você entra na tela de Revisões; rodar de novo não move nada.",
        ],
      },
      {
        title: "🎯 Diagnóstico e domínio",
        type: "feature",
        items: [
          "Tema novo abre com um diagnóstico de 5 questões (erro esperado). Ele entra como linha de base — nunca como acurácia, proficiência ou domínio.",
          "Selo de domínio 0–4 por tópico: 2 recuperações espaçadas já valem, e o selo de dominado exige acerto em questão nova depois delas (estudante abandona o item cedo demais com 1 acerto).",
          "Aviso suave de consolidação quando o dia termina com tópicos em nível 0–1.",
        ],
      },
      {
        title: "🧠 Gabarito em bloco e auto-explicação",
        type: "feature",
        items: [
          "Sessões com 5+ questões corrigem no final: durante o bloco, sem gabarito nem explicação.",
          "Ao errar, o app pede uma frase explicando por que a alternativa marcada está errada. Sem a frase, a questão fica pendente.",
          "Erro marcado com certeza cria cartão corretivo na hora, agenda recuperação para o dia seguinte e faz uma rechecagem em 7 dias: a correção de erro confiante cai de ~86% para ~56% em uma semana.",
        ],
      },
      {
        title: "📊 Retenção, contraste e simulado",
        type: "feature",
        items: [
          "Novo card de Retenção: acerto em questão nova a 7/25/50 dias, retenção por hora, cobertura × proficiência, Brier e nota esperada com intervalo. Amostra pequena aparece como amostra insuficiente, não como número inventado.",
          "Blocos de contraste entre tópicos confundíveis da mesma disciplina, com ganho esperado por minuto como desempate.",
          "Simulado com régua da banca (Cebraspe anula 1 acerto por erro) e pós-prova de 6 perguntas para fechar o relatório.",
          "Conteúdo novo difícil não entra depois das 21h30; o plano oferece recall curto e a revisão de manhã.",
        ],
      },
      {
        title: "🧾 Caderno de erros",
        type: "improvement",
        items: [
          "Cada erro pode receber uma causa em 1 toque (conceito, literalidade, leitura, desatenção, banca). O deck de erros ordena pela causa dominante e respeita o intervalo de 3 dias.",
          "Micro-recuperação por seção no leitor: uma pergunta antes de liberar a próxima seção, com autoavaliação — sem IA obrigatória.",
        ],
      },
    ],
  },

  {
    version: "6.9.10",
    date: "24/11/2026",
    title: "No celular: importar PDF e contar as questões da sessão",
    categories: [
      {
        title: "📄 Ler PDF no APK",
        type: "feature",
        items: [
          "O botão de importar arquivo no modo leitura agora funciona no celular: o texto do PDF é extraído no próprio aparelho e dividido em seções, sem precisar do computador.",
          "O documento importado abre depois sem internet, com o sumário, a página na margem e o texto na medida de leitura.",
          "PDF digitalizado (sem texto) avisa com clareza em vez de falhar sem explicação.",
          "Gerar perguntas, analogias e micro-mundo continua usando a sua chave de IA e internet — e agora diz isso em vez de erro genérico.",
        ],
      },
      {
        title: "🧮 Questões contadas",
        type: "fix",
        items: [
          "A sessão fechada no celular passou a entrar no histórico com as questões, os acertos e a duração. Antes o fechamento falhava em silêncio e o relatório dizia que nenhuma questão tinha sido respondida.",
          "O retrato de domínio por tópico (antes e depois da sessão) também passou a existir no aparelho, que é o que alimenta a contagem do relatório.",
        ],
      },
    ],
  },

  {
    version: "6.9.9",
    date: "21/11/2026",
    title: "O aviso de novidades volta a mostrar a versão certa",
    categories: [
      {
        title: "🧹 Ajuste",
        type: "fix",
        items: [
          "A janela de novidades da 6.9.8 aparecia com o texto da 6.9.7. Corrigido, e um teste agora garante que a versão do app e a do aviso andam juntas.",
        ],
      },
    ],
  },
  {
    version: "6.9.8",
    date: "21/11/2026",
    title: "Fim de ficar preso no mesmo tópico, e o app erra menos o dia",
    categories: [
      {
        title: "🔁 Revisão que avança de verdade",
        type: "fix",
        items: [
          'O plano não volta para um tópico que você já concluiu hoje. Antes, concluir a revisão deixava a próxima do mesmo tema (cada tópico acumula dezenas) como "próximo".',
          "O atraso passou a pesar no máximo 30 dias e entram no máximo 2 revisões seguidas antes de um bloco de outro tipo, então conteúdo novo e pontos fracos aparecem.",
          '"Encerrar sessão e concluir" é um botão só, com a opção de concluir também as revisões anteriores do tópico. As futuras do calendário não são tocadas.',
          'Um aviso por ação: acabaram as duas mensagens "Revisão concluída" e o botão solto no canto da tela.',
        ],
      },
      {
        title: "🕘 Dia certo à noite",
        type: "fix",
        items: [
          "Depois das 21h o app achava que já era o dia seguinte (usava o relógio UTC). Revisões de amanhã apareciam como vencidas e o histórico gravava no dia errado. Agora tudo usa o dia local, em 37 pontos.",
        ],
      },
      {
        title: "🛡 Menos erros bobos",
        type: "improvement",
        items: [
          "Concluir uma revisão atualiza plano, calendário, fila e painel juntos, em qualquer tela. Antes cinco das seis telas deixavam o plano desatualizado.",
          'Cartão "Saúde dos dados" em Sync e Backup: encontra erro sem enunciado, simulado vazio, flashcards muito atrasados e disciplinas fora de ordem, e corrige com backup antes.',
          "Servidor local não cai mais ao abrir arquivos grandes (corrigido um erro do gzip).",
          "Testes que simulam o aluno concluindo revisão pelos seis caminhos e virando o dia às 23:59 entram no portão do release.",
        ],
      },
    ],
  },
  {
    version: "6.9.7",
    date: "21/11/2026",
    title:
      "Calibração do chute, lei seca do seu próprio material e ritmo de prova",
    categories: [
      {
        title: "🎯 Calibração certeza × acerto",
        type: "feature",
        items: [
          "Novo card em Estatísticas e no relatório da sessão: quantas questões você acertou por nível (certeza, dúvida, chute), a taxa de chute e o índice de confiança.",
          "A confiança que você marca no Browser passou a ser gravada de verdade na tentativa — antes o eco da captura era descartado e o dado se perdia.",
          "Frase de risco objetiva: quantos acertos vieram de chute e quantas certezas você errou. Nada de IA aqui: é contagem.",
          "Com mais de 80% das tentativas sem confiança declarada, o card vira um convite curto em vez de um gráfico vazio.",
        ],
      },
      {
        title: "📕 Lei seca automática",
        type: "feature",
        items: [
          "Nova aba em Flashcards: monta cartões de literalidade a partir dos seus erros com resolução e das notas dos tópicos — nenhum texto legal inventado, cada cartão aponta a origem.",
          "Detecta os pontos cegos (10+ questões com menos de 60% de acerto) e prioriza os tópicos que citam artigo.",
          "Deck com meta diária de 15 cartões, reaproveitando a repetição espaçada que já existia; cada cartão mostra tópico e número da questão e pode ser editado ou apagado.",
        ],
      },
      {
        title: "⏱ Ritmo de prova no simulado",
        type: "feature",
        items: [
          "Durante a prova: alvo por questão conforme a banca (Cebraspe 90s, FGV 120s), indicador 'no ritmo / atrasado / adiantado' e aviso discreto ao passar do dobro do alvo — nada bloqueia a resposta.",
          "No resultado: mediana, média, distribuição por faixa de tempo, questões acima do alvo, o tópico onde você perdeu mais tempo e quantas questões ficariam em branco no ritmo alvo.",
          "O tempo por questão é gravado no simulado, então o relatório reabre depois sem recalcular.",
        ],
      },
      {
        title: "🧹 Disciplinas duplicadas",
        type: "fix",
        items: [
          "Card em Disciplinas com a prévia completa (origem → destino, tópicos e questões) e um botão único para consolidar todos os grupos.",
          "A mescla soma a performance das disciplinas — antes o total de questões da origem desaparecia do catálogo — e registra o evento no histórico.",
          "Backup automático em data/backups antes de cada mescla; rodar de novo sem duplicadas não faz nada.",
        ],
      },
    ],
  },
  {
    version: "6.9.6",
    date: "21/11/2026",
    title:
      "Caderno Vivo: ler com conforto, ver a geração andar e aprender com animação",
    categories: [
      {
        title: "🛠 Confiabilidade e desempenho",
        type: "fix",
        items: [
          "Ícone da bandeja do Windows: era uma imagem vazia e agora aparece de verdade (ícone próprio para 16px, e os assets passaram a ir no pacote instalado).",
          "Fila de revisões: um cartão por tópico e tópico já concluído hoje sai da fila do dia — acabou a sequência do mesmo tema.",
          "Dashboard caiu de 200 KB para 130 KB e o servidor passou a comprimir as respostas (16 KB na prática).",
          "Histórico diário do tópico mostrava o número anterior ao da atualização; corrigido.",
          "Recursos de IA usam a chave salva em Ajustes quando a tela não manda chave (outra máquina, navegador limpo).",
          "Conteúdo de flashcard e de redação não é mais injetado como HTML cru.",
          "Eventos de estudo limitados a 1.000 por usuário (antes cresciam sem teto dentro das configurações).",
        ],
      },
      {
        title: "📖 Ambiente de leitura",
        type: "improvement",
        items: [
          "O leitor virou três zonas: documentos e sumário à esquerda (com '4 de 55'), o texto no centro em medida de leitura (62–72ch, corpo 17,5px, 1.65) e 'Estudar esta seção' à direita.",
          "A navegação ‹ anterior · próxima › fica fixa no rodapé do painel de leitura; no celular tudo vira uma coluna, o sumário vira seletor no topo e as ações descem para uma barra fixa.",
          "Cada trecho mostra o número da página na margem quando o PDF trouxe esse metadado — PDF antigo não ganha número inventado.",
          "As três ações deixaram de ser botões soltos: viraram uma lista com o que cada uma faz, e o resultado aparece no próprio painel.",
          "O layout clássico continua disponível em Perfil → Interface → 'Clássico · completo'.",
        ],
      },
      {
        title: "📊 Geração com progresso",
        type: "feature",
        items: [
          "Gerar com IA agora é um job: barra com %, estágio (preparando → enviando ao modelo → gerando → validando → pronto), tempo decorrido, Cancelar e Tentar de novo.",
          "Se a aba perder o foco, o trabalho continua no servidor e o status é consultado quando você volta.",
          "Erros viraram frases: cota esgotada, IA demorou demais, resposta ilegível, artefato fora do contrato. Nunca mais stack trace.",
          "No máximo 2 gerações simultâneas por usuário; cancelar libera a vaga na hora.",
        ],
      },
      {
        title: "🎬 Aula interativa (novo)",
        type: "feature",
        items: [
          "Nova saída do Caderno Vivo: uma animação HTML autocontida que ensina o conceito — canvas/SVG com play/pause/reiniciar e velocidade 0,5×/1×/2×, narração em 3–6 passos sincronizados, uma interação para explorar e uma pergunta de verificação com feedback.",
          "Disponível na seção do PDF, no tema em Temas e no Caderno de Erros (para explicar o erro).",
          "Fica salva por tópico: reabre sem gerar de novo, guarda até 5 versões e pode ser apagada.",
          "O HTML é validado antes de salvar (tem documento, tem script, sem fetch/src=http) e roda em sandbox sem rede; `prefers-reduced-motion` desliga a animação automática.",
          "'Marcar como estudado' grava um evento de estudo no tópico — uma vez por dia.",
        ],
      },
      {
        title: "📱 Offline",
        type: "fix",
        items: [
          "No APK o Caderno Vivo deixou de responder 'procedimento local não implementado': aulas, analogias e micro-mundos salvos abrem e o que falta (PDF e IA) é explicado com clareza.",
        ],
      },
    ],
  },
  {
    version: "6.9.5",
    date: "19/11/2026",
    title:
      "Captura do Browser que não perde questão e classificação sem achismo",
    categories: [
      {
        title: "🔑 IA e rodízio de chaves",
        type: "fix",
        items: [
          "Cota esgotada em um modelo agora tenta o próximo modelo da mesma chave antes de trocar de chave.",
          "O app lembra qual chave/modelo esgotou e pula direto, em vez de começar sempre pela chave 1.",
          "Rodízio entre as chaves a cada chamada, espalhando o limite por minuto.",
          "Toda chamada ao Gemini tem timeout (o gemini-3.5 chegou a travar mais de 20s).",
          "Classificação de questões do Browser pede JSON sem 'thinking' — antes a resposta vinha truncada.",
        ],
      },
      {
        title: "🎯 Captura do Browser",
        type: "fix",
        items: [
          'A resposta passa a ser detectada pelo próprio DOM (MutationObserver + checagem a cada 1,5 s): o banner "Você acertou/errou" não precisa mais de uma requisição para aparecer. Continua 100% passivo — o app só lê a página aberta, sem clique, rolagem ou requisição ao Browser.',
          'Cada questão tem identidade estável: #id do Browser → id na URL/atributo → hash do enunciado → hash do assunto com contador de transição. Nunca mais "a URL é a questão": 10 questões seguidas na mesma página contam 10.',
          "O tempo por questão vai de quando ela aparece até o resultado, com teto de 600 s — acabou o registro de 443 s.",
          "O Caderno de Erros guarda o enunciado e as alternativas de verdade; quando o texto não é capturado, fica marcado como enunciado pendente em vez de um texto de mentira.",
        ],
      },
      {
        title: "🧠 Classificação",
        type: "feature",
        items: [
          "A matéria do cabeçalho é procurada primeiro nas suas disciplinas e tópicos (com alias). A IA só entra quando não bate, uma única vez por rótulo novo, com limite por hora e sem quebrar quando a cota acaba.",
          "Cabeçalho genérico do site (Blog, Guias, Browser) não vira mais disciplina nem joga o acerto no tópico errado.",
          'Quando a certeza é baixa, nada é criado sozinho: o app mostra "N questões do Browser aguardam classificação" e você escolhe o tópico, cria um novo ou ignora. A decisão vira alias e reatribui as questões antigas daquele rótulo.',
        ],
      },
      {
        title: "📅 Sessão e calendário",
        type: "feature",
        items: [
          'Contador ao vivo na Sessão Guiada ("Contabilizadas: N") com as últimas respostas: hora, #id, acerto/erro e tópico — e botões +Acertei / +Errei / Desfazer última.',
          "Aviso discreto quando passa de 4 min sem nenhuma captura com o Browser aberto.",
          "O relatório da sessão sai das tentativas com horário dentro de [início, fim]; o delta de performance virou só fallback.",
          "Ao treinar um tópico que tem revisão de teste vencida, o SOE conclui no máximo uma a cada N questões (padrão 5, configurável, 0 desliga) com Desfazer no aviso. Revisão de teoria nunca é concluída sozinha: o app pergunta.",
        ],
      },
    ],
  },
  {
    version: "6.9.4",
    date: "18/11/2026",
    title: "Fila de revisões utilizável e evolução por questão",
    categories: [
      {
        title: "📚 Revisões",
        type: "feature",
        items: [
          "A fila do dia agora é priorizada: tópico mais fraco × peso da disciplina × atraso (saturado), com revisão antes de teste no empate.",
          "Ela mostra só o topo (padrão 25, ajustável, 0 = sem limite); o resto fica recolhido em Em espera — nada é apagado e a geração 25/50 não mudou.",
        ],
      },
      {
        title: "📈 Evolução",
        type: "feature",
        items: [
          "Cada resposta (Browser, sessão, simulado) vira uma tentativa com data, tópico e disciplina; o histórico saiu de settings para a coleção própria, com migração e backup automáticos.",
          "Estatísticas mostram acerto por disciplina nos últimos 7 dias contra os 30 dias anteriores, com seta e sem dados suficientes quando há menos de 10 tentativas.",
        ],
      },
      {
        title: "🧹 Organização",
        type: "improvement",
        items: [
          "Matéria:, TI - e parênteses deixam de criar disciplina duplicada na captura do Browser.",
          "Disciplinas ganharam mescla manual (origem → destino) que leva tópicos homônimos, revisões, tentativas, flashcards, erros e notas, somando a performance, com backup antes.",
          "Edital agora pertence ao concurso: escolha o concurso ativo, ligue cada linha a tópicos (sugestão por similaridade + ajuste manual) e veja cobertura, questões e blocos sem nenhuma questão.",
          "Simulado entregue com zero respostas pede confirmação de descarte e não entra mais em média; modo C/E mostra a nota líquida e quantas erradas teriam sido melhores em branco.",
          "Botão Gerar flashcards no Caderno de Erros cria um card por erro (frente: assertiva; verso: gabarito + resolução), sem duplicar.",
          "Foto de perfil saiu de settings e virou arquivo; chave de IA e token de push não vão mais para o auto-backup.",
        ],
      },
    ],
  },
  {
    version: "6.9.3",
    date: "16/11/2026",
    title: "Contagem exata no Browser",
    categories: [
      {
        title: "🎯 Captura do Browser",
        type: "fix",
        items: [
          "Cada resposta conta uma vez só: a identificação da questão passou a usar o número da questão ou o início do enunciado, em vez da URL — que muda depois de responder e fazia a mesma resposta contar duas vezes.",
          "O servidor descarta, por 10 minutos, resposta repetida da mesma questão — segunda barreira contra contagem dupla.",
          "Nenhuma requisição extra ao Browser: a captura continua sendo só leitura da página que você já abriu.",
        ],
      },
    ],
  },
  {
    version: "6.9.2",
    date: "16/11/2026",
    title: "Sessão que analisa de verdade, Feynman e o Browser do tema",
    categories: [
      {
        title: "🎯 Sessão guiada",
        type: "feature",
        items: [
          "Ao encerrar, a sessão mostra questões, acertos e erros por tópico — antes só um número global.",
          "Pontos fortes e pontos fracos saem da acurácia desta sessão, cruzada com a prontidão de cada tema.",
          "Revisão vencida do plano ganhou o botão de concluir: o plano avança e o mesmo tema para de voltar.",
          "O próximo bloco sugerido nunca é o que você acabou de fazer.",
          "Se a captura do Browser chegar atrasada, o botão Atualizar análise refaz o relatório.",
        ],
      },
      {
        title: "🧠 Aprender",
        type: "feature",
        items: [
          "Explique com as suas palavras (Feynman): a IA diz o que ficou certo, o que ficou vago e qual pergunta expõe a lacuna.",
          "A explicação pode ser salva como anotação do tema.",
        ],
      },
      {
        title: "📖 Caderno Vivo",
        type: "feature",
        items: [
          "Nova aba Ler: importe um PDF e ele é dividido em seções, cada uma virando uma sessão de estudo.",
          "Perguntas de recuperação por seção (não resumo), com a página onde a resposta está.",
          "Três analogias por tema, cada uma com o mapeamento e o ponto onde quebra — você escolhe a que funciona.",
          "Micro-mundo: para temas procedimentais, um artefato manipulável gerado por IA, isolado em sandbox.",
        ],
      },
      {
        title: "🧭 Decisões",
        type: "improvement",
        items: [
          "Árvores de decisão explícitas: qual bloco pegar, o que fazer depois de cada resposta, como atacar cada tipo de conteúdo e quando revisar.",
          "Cada sessão termina com a próxima revisão sugerida e o motivo.",
          "A sessão passou a ser registrada como dado (início, fim, tópico, acertos) — base do histórico por sessão.",
          "Cada questão incrementada pelo Browser agora vira tentativa com horário, o que permite atribuir acerto ao tópico certo.",
        ],
      },
      {
        title: "🗂 Histórico e cadência",
        type: "feature",
        items: [
          "Nova tela Sessões: as últimas 30 sessões com tópico, duração, acertos e acurácia, mais o resumo dos últimos 7 dias.",
          "A home avisa quando o backlog de revisões passa de 30 e leva direto para a fila.",
          "Ao encerrar a sessão você pode reagendar a revisão do tema para a data sugerida, com um clique.",
          "Analogias escolhidas ficam salvas no tema (com o seu porquê) e voltam nas próximas leituras.",
          "Micro-mundos gerados ficam salvos no tópico — um por tema.",
          "Botão Browser do caderno: quando a disciplina do tema casa com um caderno sincronizado, a janela do Browser abre já nele.",
        ],
      },
      {
        title: "🛠 Correções",
        type: "fix",
        items: [
          "Começar no Plano abre a sessão guiada; antes caía direto na aba de revisões.",
          "Sync por QR volta a funcionar na rede local: o app escuta em 0.0.0.0 e o QR leva o token.",
          "Um único X no modal de novidades.",
        ],
      },
    ],
  },
  {
    version: "6.9.0",
    date: "10/11/2026",
    title: "Persistência em SQLite, correções de segurança e Edital mais leve",
    categories: [
      {
        title: "💾 Dados",
        type: "improvement",
        items: [
          "O banco agora usa SQLite (sem dependência nativa) com escrita incremental: só o que mudou é gravado, dentro de uma transação.",
          "A migração do database.json é automática na primeira abertura; o arquivo original fica guardado como .migrated-<data>.",
          "Se o banco estiver corrompido, ele é preservado como .corrupt-<data> em vez de ser sobrescrito.",
          "O backup automático passou a exportar pela API de storage e funciona nos dois motores.",
        ],
      },
      {
        title: "🔐 Segurança",
        type: "fix",
        items: [
          "Removida a execução de código (new Function) sobre respostas da IA.",
          "O servidor local escuta apenas em 127.0.0.1; acesso pela rede exige token.",
          "Exportação e sync não levam mais chave de IA nem token de sincronização.",
          "A janela do Browser roda com contextIsolation e valida a origem das mensagens.",
          "Rotas de arquivo protegidas contra path traversal.",
        ],
      },
      {
        title: "⚡ Edital",
        type: "fix",
        items: [
          "Editar o acerto não grava mais o edital inteiro a cada tecla: a gravação é agrupada e confirmada ao sair do campo.",
          "Uma atualização de dados não apaga mais a linha que você está editando.",
        ],
      },
      {
        title: "🔁 Sincronização",
        type: "fix",
        items: [
          "Quando o envio de volta falha, o app mostra Sincronização Parcial em vez de afirmar que deu tudo certo.",
          "Menos recarregamentos de página: as telas atualizam os dados em vez de reiniciar o app.",
        ],
      },
      {
        title: "🛠️ Qualidade",
        type: "improvement",
        items: [
          "Os testes agora também passam pelo typecheck (341 casos) e a suíte roda de forma reprodutível.",
          "Pipeline com testes E2E e release manual, evitando publicar a cada push.",
          "Build de release do Android passa a usar keystore própria quando configurada.",
        ],
      },
    ],
  },
  {
    version: "6.8.1",
    date: "29/10/2026",
    title: "Nome do tópico inteiro no calendário e treino direto no dia",
    categories: [
      {
        title: "📅 Calendário",
        type: "fix",
        items: [
          "Tocar no nome da tarefa não abre mais o modal antigo do calendário.",
          "O nome do tópico aparece em até duas linhas e, quando ainda não cabe, tocar expande o texto inteiro.",
        ],
      },
      {
        title: "🎯 Treinar",
        type: "feature",
        items: [
          "Cada tarefa do dia tem um botão Treinar que leva direto às questões do tópico.",
        ],
      },
      {
        title: "📱 Celular",
        type: "improvement",
        items: [
          "O modal do dia cabe na largura da tela — os botões de ação não ficam mais cortados.",
          "Os filtros do dia rolam na horizontal em vez de quebrar em duas linhas.",
        ],
      },
    ],
  },
  {
    version: "6.8.0",
    date: "29/10/2026",
    title:
      "Títulos na cor certa, consistência com dados reais e fim das revisões duplicadas",
    categories: [
      {
        title: "🎨 Interface",
        type: "fix",
        items: [
          "Títulos do app voltaram a respeitar a própria cor: rótulos de seção em azul e o cabeçalho do modal de novidades legível no tema claro.",
          "Página 404 usa as cores do tema e continua legível no modo escuro.",
        ],
      },
      {
        title: "📊 Estatísticas",
        type: "improvement",
        items: [
          "O mapa de consistência agora conta revisões concluídas e questões respondidas, não só sessões cronometradas.",
          "Dias sem minutos medidos ganham intensidade pelo volume de atividades.",
        ],
      },
      {
        title: "🗂️ Dados",
        type: "fix",
        items: [
          "Revisões repetidas no mesmo dia foram consolidadas — oito cópias de uma mesma revisão viraram uma só.",
        ],
      },
      {
        title: "🔄 Sync & Backup",
        type: "fix",
        items: [
          "Histórico de backups mostra a hora de cada arquivo e não quebra mais a linha de data/tamanho.",
          "O botão de restaurar backup fica visível no celular, onde não existe hover.",
        ],
      },
    ],
  },
  {
    version: "6.7.9",
    date: "29/10/2026",
    title: "Splash com a marca nova",
    categories: [
      {
        title: "🎨 Identidade",
        type: "improvement",
        items: [
          "Tela de abertura com o ícone azul do app e apenas o nome SOE.",
        ],
      },
    ],
  },
  {
    version: "6.7.8",
    date: "29/10/2026",
    title: "Dia em modal com fundo desfocado e fim das revisões duplicadas",
    categories: [
      {
        title: "📅 Calendário",
        type: "improvement",
        items: [
          "O fundo escurece e desfoca de verdade quando o dia abre em modal.",
          "A trilha lateral desaparece suavemente enquanto o modal está aberto.",
          "Modal mais largo, animação de entrada mais suave e o botão de fechar não sobrepõe mais o Abrir dia.",
        ],
      },
      {
        title: "🐞 Revisões duplicadas",
        type: "fix",
        items: [
          "A criação de revisões agora é idempotente: a mesma revisão (tópico + data + número + tipo) não é mais inserida duas vezes a cada importação.",
          "Sete revisões duplicadas que já estavam na base foram removidas, com backup em data/backups.",
        ],
      },
    ],
  },
  {
    version: "6.7.7",
    date: "29/10/2026",
    title: "Importação opcional de caderno do Browser",
    categories: [
      {
        title: "📥 Browser",
        type: "feature",
        items: [
          "Nova opção em Estudar → Mais ferramentas: importar caderno colando as linhas que você já vê no Browser.",
          "Nada é lido do site automaticamente — é uma importação manual, sem risco para a conta.",
          "Os totais são absolutos e só aumentam: o SOE nunca reduz o seu histórico.",
          "Tópicos com nome diferente do cadastro aparecem como ignorados.",
          "Funciona também no APK, no banco local.",
        ],
      },
    ],
  },
  {
    version: "6.7.6",
    date: "29/10/2026",
    title: "Nome do app é SOE; plano e confiança funcionando no APK",
    categories: [
      {
        title: "📱 Nome",
        type: "improvement",
        items: [
          "O app aparece como SOE no Android, no Windows, no Linux, na janela e no PWA.",
        ],
      },
      {
        title: "🐞 APK",
        type: "fix",
        items: [
          "Plano passa a funcionar no modo offline: revisão semanal implementada no banco local.",
          "Registro de respostas e o prompt de confiança do Browser também ganharam versão offline.",
        ],
      },
    ],
  },
  {
    version: "6.7.5",
    date: "29/10/2026",
    title: "Dia em modal, confiança no Browser e fim da contagem inflada",
    categories: [
      {
        title: "📅 Calendário",
        type: "feature",
        items: [
          "Clicar em um dia abre a agenda daquele dia em um modal central, com animação de entrada.",
          "Filtros novos na trilha e no modal: Revisões e Testes, além de Todas, Pendentes e Feitas.",
          "O modal mostra o progresso do dia e o atalho Abrir dia.",
        ],
      },
      {
        title: "🐞 Contagem do Browser",
        type: "fix",
        items: [
          "Cada resposta agora registra no máximo uma questão por requisição — um payload com +300 é rejeitado.",
          "Sincronização de caderno só acontece em importação explícita; a captura automática não envia totais por tópico.",
        ],
      },
      {
        title: "🎯 Calibração",
        type: "feature",
        items: [
          "Depois de cada resposta capturada do Browser, o app pergunta como foi: sabia, ficou na dúvida ou chutou.",
          "A resposta é gravada no histórico com o grau de confiança, alimentando a calibração e o Mentor.",
        ],
      },
      {
        title: "🎨 Tema",
        type: "improvement",
        items: [
          "Diálogos e menus agora herdam o tema do layout focado (antes caíam nas cores antigas).",
        ],
      },
    ],
  },
  {
    version: "6.7.4",
    date: "29/10/2026",
    title: "Ícone novo também na extensão do Chrome",
    categories: [
      {
        title: "🧩 Extensão",
        type: "improvement",
        items: [
          "Ícones 16/48/128 da extensão agora usam a mesma marca do app (livro azul).",
          "Pacote client/public/soe-extension.zip regerado com os ícones novos.",
          "Versão do manifest da extensão para 1.0.1 para o Chrome detectar a atualização.",
        ],
      },
    ],
  },
  {
    version: "6.7.3",
    date: "29/10/2026",
    title: "Novo ícone do app para desktop e Android",
    categories: [
      {
        title: "🎨 Identidade",
        type: "feature",
        items: [
          "Ícone novo com o livro aberto em azul, alinhado ao layout focado.",
          "Windows e Linux recebem o ícone no instalador, no atalho e na janela.",
          "Android com ícone adaptativo (fundo azul) e versão redonda para launchers antigos.",
          "Favicon e ícones do PWA atualizados, com versão maskable.",
        ],
      },
    ],
  },
  {
    version: "6.7.2",
    date: "29/10/2026",
    title: "Calendário legível no celular",
    categories: [
      {
        title: "📱 Mobile",
        type: "improvement",
        items: [
          "A grade do mês no celular passa a mostrar pontos por dia em vez de rótulos cortados.",
          "Células mais compactas no mobile e o dia selecionado continua destacado.",
        ],
      },
    ],
  },
  {
    version: "6.7.1",
    date: "29/10/2026",
    title: "Correções do calendário, marcação de revisões e ajustes de layout",
    categories: [
      {
        title: "🐞 Correções",
        type: "fix",
        items: [
          "Marcar revisão como feita voltou a funcionar: o cache otimista usava uma chave de consulta diferente da lista do mês e a alteração não aparecia.",
          "A trilha do dia mostra o número da revisão e não repete mais o rótulo em cada linha.",
          "Removidas 12 revisões duplicadas da base (mesmo tópico, data e número), com backup em data/backups.",
        ],
      },
      {
        title: "📅 Calendário",
        type: "improvement",
        items: [
          "Grade do mês sem sobreposição de linhas e sem corte de conteúdo.",
          "Cada dia mostra quantas tarefas foram concluídas (ex.: 2/28).",
          "Cabeçalho do mês e ações em caixa de frase, alinhados ao layout focado.",
          "Filtros do dia no formato de controle segmentado.",
        ],
      },
      {
        title: "🎛️ Ajustes e Mentor",
        type: "improvement",
        items: [
          "Ajustes com o perfil e a navegação na coluna esquerda e um único título na página.",
          "Mentor IA com título de página acima do card de conversa.",
        ],
      },
    ],
  },
  {
    version: "6.7.0",
    date: "29/10/2026",
    title: "Telas do layout focado refeitas no padrão dos prints",
    categories: [
      {
        title: "🎨 Layout focado",
        type: "feature",
        items: [
          "Primitivas compartilhadas (PageTitle, Card, GroupedList, SegmentedControl, StatTile, ProgressBar) usadas pelas telas focadas.",
          "Topbar focado com breadcrumb SOE / página, busca, estatísticas e avatar; no mobile, avatar, SOE e busca.",
          "Sidebar focado sem o cartão de foco, com subtítulo do produto e rótulos discretos.",
          "Home refeita: missão compacta com prontidão, ritmo do dia, Para hoje com horário sugerido, matérias e coluna direita com anel, rotina base, edital, acerto geral e faixa da semana.",
          "Estudar refeito: hero do Browser, Praticar em 6 ferramentas e Conteúdo em 3 áreas.",
          "Treinos com seletor Questões / Sessões / Erros, cartões de métrica e atalhos reorganizados.",
          "Mentor IA com cabeçalho da conversa no padrão do print, dias restantes no contexto e sessões na coluna da direita.",
          "Ajustes alinhados à largura do layout focado, com navegação mais discreta.",
        ],
      },
      {
        title: "🧪 Qualidade",
        type: "improvement",
        items: [
          "Testes do modo focado: hub Estudar e seletor de visões de Treinos.",
          "Modo clássico preservado em Configurações → Aparência → Layout da interface.",
        ],
      },
    ],
  },
  {
    version: "6.6.4",
    date: "29/10/2026",
    title: "Layout focado, calendário com trilho do dia e Browser principal",
    categories: [
      {
        title: "🧭 Novo layout focado",
        type: "feature",
        items: [
          "Sidebar curta com Hoje, Aprender e Sistema; ferramentas agrupadas no hub Estudar.",
          "Browser em destaque como ferramenta principal do estudo.",
          "Grid do hub Estudar ajustado para desktop e mobile.",
          "Ajustes ganhou cabeçalho e navegação em grid no layout focado.",
          "Home focado reorganizado em missão, Para hoje e matérias, sem o vazio do layout antigo.",
          "Ajustes sem cabeçalho duplicado e Mentor IA com título visível.",
          "Mentor IA ganhou painel de contexto e sessões recentes no desktop.",
          "Ajustes adotou o título Mais e o calendário separa tarefas de dia inteiro.",
          "Tab bar mobile reorganizada em Hoje, Plano, Estudar, Calendário e Mais.",
          "Calendário mobile com um ponto por dia e lista do dia logo abaixo.",
          "Mentor IA com cabeçalho mais legível no layout focado.",
          "Modo clássico preservado em Configurações → Aparência → Layout da interface.",
        ],
      },
      {
        title: "📅 Calendário",
        type: "feature",
        items: [
          "Mês e trilho do dia lado a lado no desktop, com todas as tarefas visíveis.",
          "Lista do dia inline no mobile, abaixo da grade mensal.",
          "Clique no dia não abre mais modal; o modal fica para detalhes e edição.",
        ],
      },
      {
        title: "🎨 Identidade visual",
        type: "improvement",
        items: [
          "Paleta azul Apple, superfícies neutras e tipografia do sistema no layout focado.",
          "Dark mode preservado e layout clássico mantendo a identidade anterior.",
        ],
      },
      {
        title: "🧹 Limpeza",
        type: "fix",
        items: [
          "Remoção do onboarding modal inicial e do componente legado.",
          "Ajustes de build, testes e versão 6.6.4.",
        ],
      },
    ],
  },
  {
    version: "5.5.0",
    date: "27/04/2026",
    title: "Ecossistema de Mineração & Command Center",
    categories: [
      {
        title: "📅 Command Center",
        type: "feature",
        items: [
          "Redesign total do detalhe do dia no Calendário: interface de alta densidade com timeline vertical.",
          "Checklists interativos: marque suas tarefas diretamente na timeline com feedback visual tátil.",
          "Layout 'Apple-style' otimizado para produtividade, removendo redundâncias e melhorando a escala visual.",
        ],
      },
      {
        title: "⛏️ Mineração Sequential AI",
        type: "feature",
        items: [
          "Novo motor de mineração massiva: processe PDFs de 200+ questões com processamento paralelo e inteligente.",
          "Chunking Estratégico: a IA agora analisa o PDF em blocos para garantir que nenhuma questão seja perdida.",
          "Desduplicação Automática: proteção nativa contra questões repetidas durante a ingestão de dados.",
        ],
      },
      {
        title: "🎯 Treino de Elite",
        type: "improvement",
        items: [
          "Integração Mentor-Lab: recomendações do Mentor agora permitem iniciar o 'Treino de Elite' com um clique.",
          "Badge de Questões Integradas: visualize instantaneamente quais tópicos possuem questões mineradas prontas.",
          "Correção de tipagem tRPC: estabilidade garantida no tráfego de métricas de performance.",
        ],
      },
    ],
  },
  {
    version: "5.2.0",
    date: "25/04/2026",
    title: "Diagnóstico Tático & Rastreamento Resiliente",
    categories: [
      {
        title: "🛠️ Diagnóstico Tático",
        type: "feature",
        items: [
          "Ativação do DevTools (F12) no ambiente Electron para auditoria em tempo real do sistema.",
          "Novo sistema de logs de proxy no processo principal para monitoramento de sincronização.",
        ],
      },
      {
        title: "📊 Rastreamento Resiliente",
        type: "improvement",
        items: [
          "Algoritmo de Fuzzy Matching aprimorado: Contabilização inteligente de questões mesmo com divergências de nomes entre Browser e SOE.",
          "Fallback de Disciplina: Registro garantido de progresso mesmo quando a disciplina não é detectada automaticamente.",
          "Deduplicação de Requisições: Proteção contra registros duplicados em conexões instáveis.",
        ],
      },
    ],
  },
  {
    version: "5.1.0",
    date: "24/04/2026",
    title: "Navegação Tática & Tour de Descoberta",
    categories: [
      {
        title: "🚀 Tour de Descoberta",
        type: "feature",
        items: [
          "Novo Guided Tour 360°: Uma jornada completa pelas funcionalidades do SOE.",
          "Motor de Spotlight Resiliente: Destaque visual infalível com suporte a navegação multi-página.",
          "Fallback Inteligente: O tour nunca trava, permitindo pular etapas ou navegar livremente.",
        ],
      },
      {
        title: "🧠 Mentor de Elite",
        type: "improvement",
        items: [
          "Recomendações Granulares: A IA agora analisa platôs, regressões e erros do Browser para sugerir ações reais.",
          "Botão 'Recalcular Rota': Force uma nova análise tática do Mentor a qualquer momento.",
          "Diagnósticos Técnicos: Chega de dicas genéricas; agora o Mentor diz exatamente onde você está perdendo pontos.",
        ],
      },
      {
        title: "🛠️ Robustez Visual",
        type: "fix",
        items: [
          "Correção de bugs de renderização no destaque de elementos (black screen bug fix).",
          "Ajuste de posicionamento automático de cards explicativos em telas menores.",
        ],
      },
    ],
  },
  {
    version: "5.0.0",
    date: "24/04/2026",
    title: "Autonomia & Inteligência",
    categories: [
      {
        title: "🤖 IA de Ingestão",
        type: "feature",
        items: [
          "Fim da dependência de planilhas: Importação de editais via PDF ou Texto com IA.",
          "Extração automática de disciplinas e tópicos com alta precisão.",
          "Novo modal de 'Adição Rápida' para colagem manual de listas de temas.",
        ],
      },
      {
        title: "⚙️ Ciclo Adaptativo",
        type: "feature",
        items: [
          "Otimização Estratégica de Ciclo: A IA reorganiza seu estudo com base nos seus pontos fracos.",
          "Cálculo automático de carga horária por slot e 'Saúde do Ciclo'.",
          "Animações fluidas e visual moderno de fluxo de estudos.",
        ],
      },
      {
        title: "📱 Mobile Experience",
        type: "fix",
        items: [
          "Correção definitiva dos erros 404 no Browser em dispositivos Android.",
          "Interface do navegador adaptada com botões de controle e saída resilientes.",
          "Suporte a subdomínios mobile e reescrita de URLs dinâmica.",
        ],
      },
      {
        title: "📊 Gestão de Estudo",
        type: "improvement",
        items: [
          "Registro direto de tempo e questões resolvidas dentro de cada tema do edital.",
          "Melhoria na estabilidade do backend e correção do crash no registro de temas.",
        ],
      },
    ],
  },
  {
    version: "4.9.8",
    date: "24/04/2026",
    title: "A Era da Elegância e Estabilidade",
    categories: [
      {
        title: "✨ Design Premium",
        type: "improvement",
        items: [
          "Redesign completo dos cards do Calendário com estética 'Apple Glassmorphism'.",
          "Novo sistema de Zoom Global (80% a 200%) para máxima acessibilidade.",
          "Refinamento de tipografia e espaçamento para uma leitura menos cansativa.",
        ],
      },
      {
        title: "🛡️ Estabilidade",
        type: "fix",
        items: [
          "Correção de crash crítico ao registrar novos temas no edital.",
          "Otimização de performance no carregamento de estatísticas complexas.",
        ],
      },
    ],
  },
];
