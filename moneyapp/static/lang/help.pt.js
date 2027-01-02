// Ajuda do MoneyThistle em português (Brasil). Traduzida por IA; ainda não revisada por um falante nativo.
"use strict";
I18N.helpText({
  guides: {
    about: { title: "Sobre o MoneyThistle", body: `
      <p><b>Por que ele existe.</b> Durante anos, o Microsoft Money Plus Sunset foi o último de uma coisa boa: um programa de
      finanças gratuito e off-line que guardava tudo no seu próprio computador. A Microsoft parou de fazer o Money há muito tempo, e
      a edição Sunset só envelhece. O MoneyThistle nasceu do desejo de uma família de manter esse jeito de fazer as coisas, só que mais
      simples: as mesmas contas, extratos, contas a pagar, orçamento e relatórios, rodando em casa (num computador, num servidor
      doméstico ou no Docker), aberto em qualquer navegador nos computadores e celulares da família, sem conexão com bancos e com
      backups automáticos no Nextcloud ou lugares parecidos. A ideia é que qualquer pessoa da família consiga usar, não só quem instalou.</p>
      <p>Ele foi construído depois de estudar como o Money Plus Sunset se comporta (suas categorias, tipos de conta, agendas de
      contas e regras de backup) e então escrito do zero; não contém nenhum código da Microsoft.</p>
      <p><b>Como foi feito: "vibe coding".</b> Para deixar claro desde já: o MoneyThistle foi escrito por uma IA. Quase todo o
      código, as telas, esta Ajuda e os testes automáticos foram produzidos pelo Claude, da Anthropic, a partir de pedidos em
      linguagem simples. O mantenedor humano decidiu o que ele devia fazer e como devia ser, usou e testou cada recurso, apontou o
      que estava errado e pediu de novo até funcionar. O mantenedor não revisou o código linha por linha.</p>
      <p><b>O que isso significa para você.</b> O MoneyThistle tem um conjunto de testes automáticos e uso real no dia a dia, mas
      não passou por revisão profissional de código nem auditoria de segurança. Então:</p>
      <ul>
        <li>Mantenha backups (o MoneyThistle faz sozinho; de vez em quando confira se eles são verificados).</li>
        <li>Mantenha-o na sua rede de casa ou no Tailscale, nunca aberto para a internet pública.</li>
        <li>Confira os números importantes com os extratos do banco e do cartão, como faria com qualquer programa de finanças.</li>
        <li>Se você sabe ler código: revisões, relatos de erros e correções são muito bem-vindos.</li>
      </ul>
      <p><b>Software livre.</b> O MoneyThistle é livre e de código aberto sob a GNU AGPL-3.0, e vem sem nenhuma garantia. Você pode
      usar, alterar e compartilhar; uma versão alterada que você ofereça a outras pessoas, inclusive como site, também precisa
      compartilhar as alterações. O link no rodapé de cada página baixa o código-fonte exatamente desta cópia. Ele não coleta
      nenhum dado seu e não envia nada a lugar nenhum, a não ser para onde você mandar (seus backups e notificações).</p>` },
    start: { title: "Primeiros passos", body: `
      <p>O MoneyThistle guarda o dinheiro da sua casa num só lugar: contas e seus extratos, contas a pagar e depósitos numa agenda,
      um orçamento mensal, relatórios e backups automáticos. Não há conexão com o banco: você digita os lançamentos, ou traz de um
      arquivo que o seu banco deixa baixar.</p>
      <ol>
        <li><b>Adicione suas contas</b> (Contas → Novo): corrente, poupança, cartões de crédito, empréstimos, investimentos.
          Informe o saldo de cada uma numa data e, para cartões e empréstimos, quanto você deve.</li>
        <li><b>Coloque contas e salários regulares na agenda</b> (Contas e depósitos) para o Início mostrar o que vem por aí e o
          orçamento saber o que esperar.</li>
        <li><b>Registre o que acontece</b> no extrato de cada conta, ou com o <a href="#/help/quick">Lançamento rápido</a>
          no celular.</li>
        <li><b>Ative os backups</b> (Backups): uma pasta e, de preferência, também o Nextcloud ou outro servidor WebDAV.</li>
      </ol>
      <p>Personalize o Início com <b>Personalizar</b> na página Início. Refaça o tour quando quiser a partir desta página de Ajuda.</p>
      <p><b>Idioma:</b> o primeiro cartão do tour mostra o idioma, já o que o seu navegador pede; escolha outro e o tour (e o MoneyThistle) mudam para ele. Configurações → Aparência muda quando quiser.</p>` },
    register: { title: "As contas e o extrato", body: `
      <p>Cada conta tem um <b>extrato</b>: todos os lançamentos com data, favorecido, categoria, valor e o saldo corrente.
      Digite um novo na linha de baixo: escolha <b>Saque</b> ou <b>Depósito</b> e preencha o favorecido; o MoneyThistle lembra a
      categoria e o valor habituais de cada favorecido.</p>
      <ul>
        <li><b>Nomes:</b> duas contas de um mesmo ambiente não podem ter o mesmo nome (sem contar maiúsculas e espaços), contas encerradas incluídas; o nome de uma conta excluída fica livre de novo. Para dois cartões ou contas do mesmo banco, acrescente os 4 últimos dígitos: <i>Conta corrente Banco - 1234</i>.</li>
        <li><b>Alterar um lançamento:</b> clique nele no extrato. Ele aparece na linha de baixo, travado; escolha
          <b>Editar lançamento</b>, altere e depois <b>Salvar alterações</b> (ou <b>Cancelar</b>). A lixeira o exclui.</li>
        <li><b>Holerites e pagamentos divididos</b> aparecem em uma linha; <i>▸ partes</i> mostra cada parte (impostos,
          descontos, principal e juros), e clicar na linha o abre. Feche qualquer janela com ✕, Esc ou um clique ao lado:
          se algo mudou, ela pergunta se deve salvar antes.</li>
        <li><b>Transferências:</b> escolha <b>Transferência</b> na linha abaixo do extrato e depois a conta de onde o dinheiro sai e a
          conta para onde ele vai. Uma das duas é sempre a conta em que você está. O lançamento correspondente é adicionado sozinho à
          outra conta. Entre duas moedas, digite também o valor que chega. As contas oferecidas são as da visão escolhida no alto da página.</li>
        <li><b>Um lançamento não terminado</b> continua aberto quando você muda a visão no alto, enquanto a visão tiver a conta dele. Uma conta
          escolhida que não está na nova visão é retirada, e o formulário avisa. Ir para outro lugar pergunta antes e depois o apaga.</li>
        <li><b>Lançamentos divididos</b> (um pagamento de empréstimo, um holerite) aparecem como uma linha com as partes embaixo.</li>
        <li><b>Valor e cores:</b> uma só coluna Valor: <b>+</b> é dinheiro que entra nesta conta, <b>-</b> dinheiro que
          sai (uma transferência é + na conta em que chega e - na que deixa). O sinal e as barras dos dois lados de cada
          linha usam as cores que Contas e depósitos usa para dinheiro que entra e que sai. Um lançamento sim, outro não,
          fica um pouco sombreado, para acompanhar a linha de ponta a ponta.</li>
        <li><b>Com data depois de hoje:</b> os lançamentos de dias que ainda vão chegar têm barras amarelas dos dois lados
          e um fundo sombreado, para separar bem o passado do futuro.</li>
        <li><b>Vários lançamentos de uma vez:</b> mantenha pressionado um lançamento (ou o botão do mouse sobre ele) para
          começar a selecionar: aparecem caixas à esquerda. Clique ou toque em lançamentos para incluí-los ou tirá-los,
          Shift+clique para pegar tudo desde o primeiro (no celular, mantenha pressionado um segundo lançamento), ou marque a
          caixa do topo para todos. A linha de baixo muda todos eles: Categoria, Nº, Observação e Situação (Compensado ou
          Conciliado). Valor, data e favorecido mudam um lançamento por vez, e nada é excluído em lote. Antes de aplicar,
          ela diz quantos mudam, quais ficam de fora e por quê (compensados ou conciliados estão bloqueados; transferências,
          pagamentos divididos e salários mantêm a categoria; uma categoria vai só para lançamentos do seu tipo), e o total.
          <b>Limpar a seleção</b>, Esc, outra página ou um filtro a encerram.</li>
        <li><b>Clique direito num lançamento</b> (no computador) para um menu: Editar, Marcar como compensado, conciliado
          ou não compensado, Filtrar por este favorecido ou categoria, Selecionar, Duplicar (uma cópia com data de hoje; para um pagamento dividido ou holerite, o formulário preenchido a
          partir dele),
          Tornar recorrente (o cartão de Contas e depósitos, preenchido a partir do lançamento, a próxima data um período
          depois), Mover para outra conta (não para transferências, nem para um lançamento compensado ou conciliado; um que
          veio de um item agendado continua lançado) e Excluir. Uma transferência também oferece Ir para a outra conta; um
          lançamento de um item agendado, Abrir em Contas e depósitos. Com vários selecionados, o clique direito num deles
          mostra o que vale para todos. Tudo o que o menu faz também se faz sem ele.</li>
        <li><b>Desfazer:</b> o botão no topo desfaz a última ação desta página (até cinco, a mais recente primeiro),
          depois de perguntar: uma edição, uma exclusão, uma mudança de conta, uma mudança em vários lançamentos, um item
          agendado criado. Deixe o ponteiro sobre ele para ver os outros. Uma exclusão desfeita volta inteira (continua lançada
          para o item agendado, um holerite continua holerite). Se algo que ele desfaria mudou desde então, ou agora
          está compensado ou conciliado, ele espera e diz por quê. Desfazer dura até sair ou trocar de ambiente; para coisas
          mais antigas, existem os backups.</li>
        <li><b>Ao voltar:</b> enquanto o navegador ficar aberto, Contas, Relatórios, Contas e depósitos e Configurações
          abrem onde você os deixou (a última conta, relatório ou seção). Uma nova sessão do navegador começa da primeira
          página de cada um.</li>
        <li><b>Ordem:</b> "Mais recentes primeiro" inverte a ordem. Lançamentos do mesmo dia podem mudar de ordem: abra o 🔒 no topo da coluna das alças (à esquerda de C) e arraste um lançamento pela alça (no celular, ▲ ▼).</li>
        <li><b>Filtros:</b> o pequeno funil no cabeçalho de uma coluna abre um painel pequeno logo abaixo. Favorecido, Categoria
          e Observação mostram seus valores dos últimos 90 dias: marque os que quer ver (qualquer um deles). Digitar em
          <b>Encontrar</b> busca todos os valores da conta e só estreita a lista; <b>Enter</b> marca tudo o que aparece e fecha o painel (em Data e Valor também, Enter aplica e fecha), e os
          valores marcados ficam no topo. Situação marca Compensado, Conciliado ou Não compensado. Data aceita uma só escolha:
          Qualquer data, Últimos 7 dias, Últimos 30 dias, Este mês, Mês passado, um mês, ou De e Até (um só dia: o mesmo dia
          nos dois). Valor aceita Igual a ou De e Até, em qualquer sentido, com Entrada ou Saída para um só sentido. Em Data e
          Valor, a última escolha que você toca é o filtro. As colunas e a busca valem juntas. Enquanto algo filtra a lista, um
          funil com um pequeno x aparece à esquerda da busca: ele limpa tudo de uma vez (Esc na busca também). No celular, use
          <b>Filtros</b> ali.</li>
        <li><b>Compensado e conciliado:</b> clique na coluna de situação para marcar um lançamento como compensado (C) ou
          conciliado (R). <b>Conciliar a conta</b> guia você para conferir um extrato do banco.
          Um lançamento compensado ou conciliado fica bloqueado: só o status pode mudar (entre C e R). Para mudar o resto,
          ou excluí-lo, marque-o primeiro como não compensado (um de cada vez, depois de uma confirmação).</li>
        <li><b>Detalhes da conta</b> guardam o banco, o número da conta, o site, o telefone e a taxa de juros e, nos cartões, o
          limite e os dias da fatura.</li>
        <li><b>Favoritas e ordem:</b> clique na ☆ ao lado de uma conta na lista para torná-la favorita (★); as favoritas vêm primeiro no grupo.
          Para mudar a ordem, abra o 🔒 no alto da lista (o mesmo cadeado vale onde quer que dê para mudar a ordem), arraste uma conta (no celular, ▲ ▼) e feche de novo; sair de Contas também fecha.
          Favoritas e ordem são só suas: cada pessoa que usa as mesmas contas mantém as suas.</li>
        <li><b>Um salário com o holerite:</b> um clique o mostra na linha de baixo como qualquer lançamento, com <b>Recibos</b> (guarde ali o PDF do holerite)
          e <b>Holerite</b>, que abre o holerite. A etiqueta verde <b>Holerite</b> na linha o abre direto.</li>
              <li><b>Novo:</b> um só botão para qualquer conta nova: escolha uma conta bancária, um cartão de crédito, um empréstimo, uma conta de investimento ou aposentadoria, ou um imóvel.</li>
        <li><b>Mudar a ordem é um modo:</b> enquanto um 🔒 está aberto, os itens não respondem (nenhum lançamento abre, as estrelas e a marca C/R não mudam); só as alças (▲ ▼ no celular) movem. Feche de novo, aperte Esc ou saia da página para terminar.</li>
        <li><b>Um pagamento dividido</b> (principal e juros de um empréstimo, uma divisão) aparece na linha de baixo como qualquer lançamento; <b>Abrir o pagamento</b> mostra as partes e a data.</li>
        <li><b>Dividir o lançamento</b> (na linha de baixo de um lançamento), ou um clique em <b>Split</b> de um pagamento
          dividido no extrato, abre o editor de divisão. Divida depois uma conta, um depósito ou uma fatura de cartão por
          categoria, ou mude as partes de uma divisão: incluir, remover, mudar uma categoria ou um valor. O total fica igual
          (mude-o editando o lançamento); o que você não distribuir fica na primeira linha, ou, numa divisão digitada parte por
          parte, a diferença tem que ser zero. <b>Remover a divisão</b> volta a um lançamento só. Um depósito simples pode
          receber um <b>holerite</b> do mesmo jeito (escolha Salário): a partir daí é um salário, e <b>Remover o holerite</b> no
          holerite volta a um depósito simples. Antes de salvar, dá para trocar entre os dois; depois, o tipo fica. Editar um
          lançamento de um item agendado não muda o item. Não para lançamentos compensados ou conciliados, transferências nem
          pagamentos de empréstimo (as partes são o principal e os juros).</li>
      </ul>` },
    balances: { title: "Saldo e saldo compensado", body: `
      <p>Uma conta tem três valores.</p>
      <ul>
        <li><b>Saldo compensado</b>: os lançamentos marcados como compensados (C) ou conciliados (R), com data de hoje ou antes: o que o banco já contou. É ele que se compara com o saldo do banco. Aparece no extrato e na página Contas.</li>
        <li><b>Saldo atual</b>: tudo com data de hoje ou antes, compensado ou não. Toda lista de contas mostra ele (o Início, a página Contas, a lista ao lado de cada extrato), e o patrimônio líquido e a Previsão partem dele. Por isso o Início diz <i>Na data de hoje</i>.</li>
        <li><b>Saldo do extrato</b>: cada lançamento do extrato, inclusive os com data depois de hoje (uma conta lançada com antecedência, por exemplo). Aparece no alto do extrato (como <i>Saldo</i>) e na página Contas.</li>
        <li><b>Por que diferem:</b> cheques ainda não descontados, compras no cartão pendentes e depósitos ainda não lançados contam no saldo atual, mas não no compensado; os lançamentos com data depois de hoje contam só no saldo do extrato.</li>
        <li><b>Quando olhar com atenção:</b> uma diferença que vai e volta é normal. Uma que só cresce, ou lançamentos de semanas atrás ainda não compensados, costuma indicar algo que nunca chegou ao banco ou foi lançado duas vezes.
          <b>Conciliar a conta</b> percorre um extrato e marca o que confere. Uma conta nunca conciliada mostra uma diferença grande só porque nada foi marcado ainda.</li>
      </ul>
      <p><b>Pontos de controle do saldo</b> (contas correntes, de poupança e de dinheiro): um ponto de controle do saldo
      registra o saldo que seu banco mostra. Escolha <b>Ponto de controle do saldo</b> na linha abaixo do extrato e digite a
      data (hoje ou antes, nunca antes da abertura da conta) e o saldo, com sinal de menos quando a conta estiver no
      negativo. A nota é opcional e pode ser mudada a qualquer momento.</p>
      <ul>
        <li><b>Dali em diante, o saldo parte dele.</b> Cada saldo (o do extrato, o compensado, o atual, o Início, Contas, Relatórios, a Previsão) soma só o que vem depois dele. Os lançamentos anteriores continuam no extrato e continuam contando nos relatórios; só não chegam ao saldo depois dele. Adicionar, mudar ou excluir um lançamento anterior muda o saldo logo antes dele, nunca o valor dele nem nada depois.</li>
        <li><b>Não é dinheiro entrando nem saindo.</b> Ele não tem valor nem categoria: nenhum relatório, orçamento ou média de item agendado o conta, e nenhuma diferença é calculada a partir dele nem mostrada.</li>
        <li><b>O lugar dele:</b> com data de hoje, fica depois dos lançamentos do dia até agora, e os adicionados mais tarde nesse dia vêm depois dele; com data anterior, fica por último no dia. Ele só sobe ou desce dentro do próprio dia (abra o 🔒 acima do extrato), nunca para outra data.</li>
        <li><b>Sempre compensado, nunca bloqueado:</b> conta igual no saldo compensado e no atual, não marca nenhum outro lançamento como compensado, e a data, o saldo e a nota dele continuam podendo ser mudados. Ao excluí-lo, primeiro aparece qual seria o saldo sem ele.</li>
        <li><b>Um lançamento que o banco conta depois:</b> um cheque emitido antes de um ponto de controle mas descontado depois não é problema. O saldo do banco naquele dia não o incluía, e ele continua antes do ponto de controle, então o saldo depois do ponto de controle não o conta até que um ponto de controle posterior (registrado quando o banco já o tiver) o faça. Nada avisa nem o marca como compensado.</li>
        <li><b>Conciliar a conta</b> parte do último ponto de controle com data do extrato bancário ou anterior: os lançamentos até ele não fazem parte desse extrato bancário, e um ponto de controle nunca é marcado.</li>
        <li><b>Exportar:</b> a exportação CSV do MoneyThistle marca cada ponto de controle (a data, o lugar no dia, o saldo e a nota), e trazer esse arquivo para o MoneyThistle os cria de novo. Outros programas não têm pontos de controle do saldo: um arquivo aberto em outro programa os perde.</li>
      </ul>` },
    cards: { title: "Cartões de crédito", body: `
      <p>Cada cartão é controlado de um de dois jeitos (Detalhes da conta → <i>Como você controla este cartão?</i>):</p>
      <ul>
        <li><b>Saldo da fatura:</b> uma vez por mês você lança o saldo da fatura; um lançamento leva o cartão ao que ele deve.
          Com o dia de fechamento preenchido, o Início avisa quando uma fatura fechou.
          Uma fatura diz o que o cartão devia naquele dia; não é uma compra. Uma com data anterior ao saldo inicial do cartão
          fica guardada como a última fatura e não muda nada (o saldo inicial já cobre esse dia).
          <b>Dividir por categoria</b> no cartão da fatura detalha os gastos do mês: o valor inteiro começa na categoria do
          próprio cartão (<i>Para que este cartão é usado?</i>, ou nenhuma categoria); cada categoria que você adiciona
          (mercado, viagens, os juros...) tira o seu valor dela, e o resto fica lá. As partes sempre somam o lançamento da
          fatura. Um mês em que pagamentos e estornos superam os gastos não se divide, e uma fatura lançada de novo para a
          mesma data volta com a divisão para conferir.</li>
        <li><b>Cada compra:</b> você lança cada compra. O orçamento por itens agendados mostra as compras do mês como pendentes,
          pagas depois pelo pagamento do cartão, para nada contar duas vezes.</li>
      </ul>
      <p><b>Pagar um cartão:</b> uma transferência da conta corrente para o cartão. Um botão oferece o saldo da última fatura
      (menos o que já foi pago desde então). Marque <i>Manter o pagamento do cartão na minha agenda</i> para ter o pagamento em
      Contas e depósitos todo mês no dia do vencimento. Lançar um pagamento agendado para um cartão controlado pelo saldo da
      fatura (o dele, uma transferência para ele ou um pago de outro dos seus ambientes) pode incluir a fatura.</p>
      <p><b>Em que mês conta o gasto no cartão:</b> no mês em que é registrado pela primeira vez. Num cartão em que você lança cada
      compra, a compra conta quando é feita. Num cartão controlado pelo saldo da fatura, a fatura conta quando fecha. O pagamento de
      um cartão só com os dados conta quando é pago, porque é o primeiro registro desse gasto.</p>
      <p><b>Um cartão para um só tipo de gasto</b> (despesas elegíveis à HSA, doações, uma empresa): escolha em
      <i>Para que serve este cartão?</i>. As compras e faturas dele vão sozinhas para essa categoria.</p>
      <p><b>Último dia do mês:</b> digite 31 no dia de fechamento ou de vencimento. Meses mais curtos usam o último dia;
      29 e 30 funcionam do mesmo jeito em fevereiro.</p>` },
    receipts: { title: "Recibos e outros arquivos", body: `
      <p>Guarde a foto do recibo, ou um PDF (uma nota fiscal, uma garantia, uma conta médica para a sua HSA), junto com o
      lançamento a que pertence.</p>
      <ul>
        <li><b>No celular:</b> embaixo de um novo lançamento, <b>📷 Tirar foto</b> abre a câmera; a foto é anexada quando você
          aperta Lançar. <b>Escolher uma foto ou arquivo</b> pega um que você já tem.</li>
        <li><b>Depois:</b> escolha o lançamento no extrato e clique em <b>Recibos</b> para adicionar mais, abrir, baixar ou remover.
          Lançamentos com algo anexado mostram um clipe.</li>
        <li><b>Documentos guardados com uma conta:</b> num cartão em que você só lança faturas e pagamentos, não há lançamento para
          a TV que você comprou. Escolha <b>Documentos</b> na página da conta para guardar o recibo, a garantia ou o contrato com a
          própria conta, com a data a que se refere.</li>
        <li><b>Observações e palavras-chave:</b> dê a qualquer arquivo uma observação curta ("TV, garantia 2 anos, série 12345")
          ao adicionar, ou depois embaixo dele. Tudo o que você digita é salvo quando sai do campo.</li>
        <li><b>Arquivos</b> (no menu) lista todos os recibos e documentos deste ambiente, mais recentes primeiro. Pesquise por
          qualquer palavra da observação, do nome do arquivo, do favorecido ou da conta; filtre por uma conta ou um período;
          clique numa coluna para ordenar.</li>
        <li>As fotos são reduzidas antes de serem enviadas (cerca de 400 KB em vez de vários MB); um PDF pode ter até 20 MB.</li>
        <li>Os arquivos ficam na pasta de dados e entram em todo backup, inclusive no Nextcloud.</li>
        <li>Excluir um lançamento deixa os arquivos dele guardados por 60 dias, então desfazer a exclusão (Histórico) os traz de volta.</li>
              <li><b>Ambiente:</b> Arquivos mostra os arquivos dos ambientes à vista no topo da página; desmarque alguns para restringir, ou <i>Todos</i> para cada um deles. Um sempre fica marcado.</li>
      </ul>` },
    paystubs: { title: "Salários e holerites", body: `
      <p>Registre um salário com o que você souber. O <b>salário líquido</b> (o que chegou no banco) é suficiente; o salário bruto
      e os descontos do holerite podem vir agora ou depois. Na conta onde o salário cai, escolha <b>Salário…</b> acima da linha
      de lançamento. Só o salário líquido é obrigatório.</p>
      <ul>
        <li><b>Outros descontos:</b> quando você informa o salário bruto, o que não estiver detalhado (bruto menos líquido menos
          os descontos digitados) aparece e é salvo como <b>Outros descontos</b>. Detalhe o quanto quiser; em 0 tudo está
          detalhado. Se os descontos passarem do bruto menos o líquido, o holerite só pode ser salvo quando os valores baterem.</li>
        <li><b>Adicionado após impostos:</b> dinheiro no salário líquido que não é salário (um reembolso de despesas, uma
          devolução). Adicione em <b>+ Algo adicionado após impostos</b> para não esconder um desconto.</li>
        <li><b>Salários agendados:</b> em Contas e depósitos, marque <b>É um salário</b> no depósito (o valor dele é o salário
          líquido, ou a média). Quando vencer, <b>Lançar</b> oferece <b>Registrar só o salário líquido</b> ou
          <b>Preencher o holerite</b>.</li>
        <li><b>Adicionar detalhes depois:</b> um salário registrado só com o líquido aparece marcado como <b>Salário</b> no
          extrato; abra e escolha <b>Adicionar detalhes do holerite</b>. O que o holerite deposita nessa conta deve ser o valor já registrado.</li>
        <li><b>O que falta é sinalizado:</b> o MoneyThistle aprende o que é normal para cada empregador (só líquido, bruto e
          líquido, ou cada imposto e desconto) pelos últimos salários. Um salário com menos que o normal mostra <b>⚑</b> no
          extrato (<i>falta o salário bruto</i>, <i>falta: Medicare</i>, ou <i>R$ 220,00 não detalhados</i> quando os holerites
          desse empregador costumam ser todos detalhados), e o relatório fiscal de fim de ano lista esses em
          <b>Salários a verificar</b>. Se bruto e líquido é o seu normal, Outros descontos nunca são sinalizados; se só o líquido
          é o seu normal, nada é. <b>Completo assim</b> para a sinalização de um que não terá mais detalhes.</li>
        <li>Cada imposto ou desconto vai para uma categoria (Imposto de renda federal, Seguros : Saúde…) ou para uma das suas
          contas (previdência, HSA), onde aparece como dinheiro entrando. Não acompanha essa conta no MoneyThistle? Use <b>Poupança e investimentos</b>
          (Plano de previdência, Conta de saúde). Cada novo holerite começa como cópia do anterior;
          para seguir a ordem do seu holerite, abra o 🔒 acima das linhas e arraste uma linha pela alça (no celular, ▲ ▼; Alt+↑ ↓ funciona sempre).</li>
        <li><b>Salário depositado em mais de uma conta</b> (R$ 250 na poupança, R$ 3.210,14 na corrente): em <i>Depositado em</i>,
          escolha <i>+ Adicionar uma conta</i> e informe o que chegou em cada uma. O salário líquido é o total delas. Funciona
          também só com o salário líquido. O valor de um pagamento agendado pode ser o total ou o que chega na própria conta. Um depósito agendado também pode ter mais de uma conta (Contas e depósitos, <i>+ Adicionar uma conta</i>), cada uma
          com valor fixo ou a média do que recebeu antes; elas são registradas juntas.</li>
        <li>No orçamento, um salário conta pelo valor líquido. Os relatórios mostram cada linha, e o relatório fiscal de fim de
          ano mostra bruto x líquido de cada empregador.</li>
      </ul>` },
    bills: { title: "Contas e depósitos (a agenda)", body: `
      <p>Tudo o que se repete: contas, salários, transferências para a poupança, pagamentos de empréstimo e de cartão. Cada item
      tem uma conta, um valor e uma frequência, de diária a anual (ou só uma vez). Um item mensal pode cair no
      <b>último dia do mês</b>. Para adicionar um, escolha <b>Novo ▾</b> e o tipo: uma conta, um depósito ou uma transferência
      (o tipo ainda pode mudar na janela). Ao lançar uma ocorrência você pode escolher outra conta só dessa vez
      (um salário depositado na Poupança num mês): ela continua contando como desse item, que mantém a própria
      conta, a que a Previsão usa.</p>
      <ul>
        <li><b>Lançar</b> registra o próximo no extrato (você pode mudar o valor e a data antes); para passar um que não
          aconteceu, escolha <b>Pular esta ocorrência</b> nessa mesma janela (oferecido para o próximo a vencer, bem à esquerda dos seus botões, longe de Registrar). Um recibo, fatura ou holerite pode ir junto: escolha <b>Adicionar um recibo ou arquivo</b> (ou
          <b>Tirar foto</b> no celular) antes de registrar.</li>
        <li><b>Dividir por categoria</b> (contas e depósitos): quando um pagamento cobre vários tipos de gasto desta vez
          (uma compra que é mercado e casa), abra <i>Dividir por categoria</i> no cartão de lançar. A categoria do item começa
          com o valor inteiro; cada categoria que você adiciona tira a sua parte dele, e o resto fica lá (uma parte acima do
          valor não pode ser salva). Fica registrado como um pagamento dividido; o item continua com uma categoria só, e da
          próxima vez as mesmas categorias voltam, com os valores em branco. Transferências (pagamentos de cartão incluídos:
          o extrato do próprio cartão tem as categorias), pagamentos de empréstimo e salários não se dividem assim.</li>
        <li><b>Pagamentos de empréstimo</b>, pelo botão Pagar do empréstimo ou por aqui, contam como lançados como qualquer
          item: aparecem no histórico dele, e excluir um faz esse pagamento voltar a vencer.</li>
        <li><b>Valor variável:</b> a agenda espera a média dos últimos lançados.</li>
        <li><b>Automático ⟳:</b> marque os itens que acontecem sozinhos (débito automático, depósito direto). Escolha
          <i>lançar para mim</i> e o MoneyThistle registra cada um na data, marcado com ⟳ no extrato.</li>
        <li>O Início lista o que vence em breve; Relatórios → Previsão usa a agenda para prever os saldos.</li>
        <li><b>Em breve</b> mostra cada vez que um item acontece nos dias escolhidos. Só o primeiro pode ser lançado ou pulado; os seguintes mostram o que vem por aí.
          A conta com mais itens vem primeiro. Numa tela larga os cartões preenchem duas colunas de altura parecida; numa mais estreita, uma só.
          Abaixo de cada item: o que é, e depois com que frequência acontece.</li>
        <li><b>Mostrar automáticos</b> (marcado) inclui também os itens automáticos; desmarque para ver só o que precisa de você. Sua escolha é lembrada em todos os seus aparelhos.</li>
        <li><b>Pagar esta conta ↗</b> abre o site onde a conta é paga: digite-o em <i>Mais opções</i> (<i>Site para pagá-la</i>). Pagamentos de cartão e de empréstimo usam o site dos detalhes do cartão ou do empréstimo.
          Depósitos e transferências têm <b>Ver conta ↗</b>, para o site da conta. Os dois ficam na janela que <b>Lançar</b> abre (no Início, em Contas e depósitos e no Lançamento rápido; as linhas só têm Lançar):
          o site abre em uma nova aba e a janela continua aberta como estava, para pagar, voltar e escolher <b>Registrar</b>.</li>
        <li><b>Uma média:</b> clique no valor médio de um item agendado para ver os valores de onde ela vem, com as datas.</li>
              <li><b>Pagamentos de cartão</b> são transferências e contas ao mesmo tempo: levam as duas etiquetas, na cor das contas, e <b>Pagar esta conta ↗</b> abre o site do cartão, não importa como o pagamento foi agendado (pelos detalhes do cartão ou como transferência, também de outro ambiente).</li>
              <li><b>Uma transferência com outro ambiente</b> também pode ser agendada pelo extrato: abra o lançamento e escolha <b>Agendar…</b>.</li>
      </ul>
      <p>Cores e símbolos: dinheiro que entra é verde <b>+</b>, dinheiro que sai é laranja <b>−</b>, movimentações entre suas
      próprias contas são azuis <b>⇄</b>.</p>` },
    budget: { title: "O orçamento", body: `
      <p>Dois estilos; troque com os botões no topo da página Orçamento:</p>
      <ul>
        <li><b>Por categoria:</b> cada categoria do orçamento recebe um valor mensal. Deixe uma em 0 e ela espera o que a sua
          agenda tem para ela naquele mês. Os gastos aparecem em cada linha conforme acontecem.</li>
        <li><b>Por itens agendados:</b> para quem não acompanha categorias. Cada conta, depósito e transferência da agenda é uma
          linha: o que se espera neste mês e o que já foi lançado.</li>
              <li><b>As barras:</b> o traço em cada barra marca em que ponto do mês você está. Uma barra que passa dele diz <i>à frente do ritmo</i>
          (gastando mais rápido do que o mês avança); acima do orçamento, a barra fica listrada e Restante fica negativo.</li>
        <li><b>Fora do orçamento:</b> o gasto do mês em categorias sem linha no orçamento aparece como um só valor abaixo dos totais. Abra-o para ver essas categorias e as contas de onde o dinheiro saiu; uma conta abre o extrato daquele mês. Nada é adicionado ao orçamento por você.</li>
      </ul>
      <p>Pagamentos de empréstimo contam inteiros (principal, juros e caução juntos). Holerites contam pelo salário líquido.
      Algo lançado antes com a data do mês que vem conta no mês que vem; o orçamento avisa.</p>` },
    reports: { title: "Relatórios", body: `
      <ul>
        <li><b>Para onde vai / de onde vem o dinheiro:</b> totais por categoria num período. Clique numa para ver os lançamentos.</li>
        <li><b>Receitas x gastos:</b> mês a mês no último ano.</li>
        <li><b>Patrimônio líquido ao longo do tempo:</b> tudo o que você tem menos tudo o que deve, mês a mês.</li>
        <li><b>Previsão:</b> o saldo de cada conta dia a dia a partir do de hoje, com os lançamentos já feitos para datas futuras e a sua agenda, cada um na sua data. Marque contas para
          desenhá-las; clique num item agendado para marcar o dia dele.</li>
        <li><b>Impostos:</b> veja <a href="#/help/taxes">o relatório fiscal de fim de ano</a>.</li>
              <li><b>Diferenciar linhas e fatias sem cor:</b> cada linha da previsão tem seu próprio tracejado e um número no fim, que a lista sob o gráfico nomeia (Total por último);
          as fatias de um gráfico de pizza levam os números da lista ao lado.</li>
      </ul>
      <p>As contas compartilhadas com este ambiente estão incluídas.</p>` },
    taxes: { title: "O relatório fiscal de fim de ano", body: `
      <p>Relatórios → <b>Impostos</b> reúne tudo nas categorias marcadas como <b>Relacionado a impostos</b> (defina isso em
      Categorias) de um ano-calendário, com cada lançamento listado: receitas e depois deduções e despesas. Baixe como planilha
      ou imprima (ou salve em PDF) para o seu contador.</p>
      <ul>
        <li><b>Salário:</b> com holerites lançados, bruto x líquido de cada empregador e cada imposto e desconto.
          Não é preciso digitar o W-2: compare estes totais com o W-2 que o empregador envia.</li>
        <li><b>Contas de poupança para saúde (HSA):</b> marque uma conta como HSA nos detalhes e diga quem deposita dinheiro.
          O relatório soma os seus depósitos após impostos (dedutíveis) e os antes dos impostos (do empregador ou da folha, no
          seu W-2) em <i>todas</i> as suas HSAs, compara com o limite anual que você informa e lista as retiradas. Os seus
          próprios depósitos feitos de 1º de janeiro a 15 de abril podem contar para o ano anterior.</li>
        <li><b>Outras moedas:</b> o relatório fica na moeda principal; as contas em outras moedas são listadas para você somar
          com as cotações oficiais.</li>
      </ul>
      <p>É um resumo para conferir com seus formulários fiscais, não orientação fiscal.</p>` },
    promos: { title: "Ferramentas: o controle de saldos promocionais", body: `
      <p><b>Ferramentas</b> reúne ferramentas avulsas que você usa de vez em quando, fora do dia a dia (Contas, Contas e
      depósitos, Orçamento, Relatórios). Cada uma responde uma pergunta com números que já estão no MoneyThistle. A primeira é
      o <b>controle de saldos promocionais</b>: quanto pagar por mês para que cada saldo promocional dos seus cartões (uma
      compra a 0% até uma data, por exemplo) seja quitado antes de a promoção acabar.</p>
      <p>Esta ferramenta foi feita para ser consultada com frequência, a cada vez que você agenda um pagamento. Atualize cada saldo quando ele mudar e pague o valor que ele mostrar naquele momento. Ela serve para as promoções habituais de 0% nos cartões, curtas e contadas em meses. Para uma quitação longa com valor fixo, uma conta de empréstimo a 0% vai servir melhor, porque a parcela é a mesma todo mês.</p>
      <p>Cada ferramenta tem sua aba. Em Ferramentas, Relatórios e Configurações, a <b>☆</b> ao lado de uma aba a torna a padrão
      daquela página: uma nova aba do navegador abre a página ali (na primeira aba se nada tiver estrela). Numa aba que você
      já está usando, ela reabre onde você parou. Clique de novo na estrela para tirá-la.</p>
      <ul>
        <li><b>O que você digita:</b> o nome de cada promoção, o saldo atual e a data de fim, sob a conta em que ela está: um
          cartão no MoneyThistle, ou só um nome que você digita. Mantenha cada saldo em dia à mão, como o valor de um bem; a
          data ao lado diz quando você atualizou, para um número antigo aparecer como antigo. Salvar o saldo põe essa data em
          hoje, mesmo quando o valor é o mesmo de antes; mudar o resto, não. Saldos são valores, sem sinal.</li>
        <li><b>A data de término:</b> não pode ser uma data que já passou. Uma a mais de 12 meses é salva depois que você confirma (o formulário mostra a data e os meses que faltam).</li>
        <li><b>Como o pagamento é calculado:</b> os meses restantes são os dias até a data de fim divididos por 30, arredondados
          para baixo; o pagamento mensal é o saldo atual dividido por esses meses (arredondado para cima no centavo).
          Arredondar para baixo quita o saldo cerca de um mês antes: uma promoção de 12 meses é paga em 11. O pagamento é
          recalculado a partir do saldo atual toda vez que aparece, então atrasar aumenta o valor: o mesmo saldo um mês depois
          é dividido por menos meses.</li>
        <li><b>Menos de um mês</b> (ou a data de fim já passada): o pagamento é todo o saldo restante, e a promoção diz isso
          com clareza: pague agora, antes de os juros começarem. Uma promoção nunca fica zerada: salvar um saldo de
          zero a remove, depois que você confirma.</li>
        <li><b>Os totais:</b> o total promocional de cada conta (o que as promoções dela pedem por mês) e, no alto, o total de
          todas: todo o pagamento promocional do mês num número só. Contas em outras moedas entram pela taxa aproximada
          (marcada ≈), como em todo o resto.</li>
        <li><b>O valor provável fora da promoção:</b> para um cartão no MoneyThistle com uma fatura lançada, o controle lê o
          último saldo de fatura desse cartão e tira os saldos promocionais do cartão. O que sobra provavelmente é a parte que
          vai gerar juros na hora se não for paga inteira: provável, porque é calculado a partir de números que você digitou. O
          <b>pagamento sugerido</b> do cartão é o total promocional mais esse valor provável fora da promoção. Sem fatura
          lançada, nenhum dos dois aparece.</li>
      </ul>
      <p><b>O pagamento é um mínimo.</b> O pagamento de cada promoção é o mínimo a considerar para ela. O que você paga ao cartão
      é o total promocional mais qualquer saldo fora da promoção que vença neste mês. Pagar só a parte fora da promoção num mês
      evita juros sobre ela, mas pula um mês de avanço nas promoções, e os pagamentos delas crescem depois para ainda cumprir o
      prazo.</p>
      <p><b>Um exemplo.</b> Alguns emissores de cartão dão automaticamente às compras maiores um prazo fixo para quitar,
      enquanto as compras menores no mesmo cartão precisam ser pagas no mesmo mês para evitar juros. Então o pagamento real do
      mês é o total calculado das promoções mais o valor inteiro das compras menores daquele mês.</p>
      <p>O controle guarda só as próprias anotações. Não consulta nada, não simula juro nenhum (as condições de juros ficam por
      sua conta) e nunca muda uma conta, um lançamento ou um item agendado, nem ao ler a fatura de um cartão ou remover uma
      promoção. As anotações ficam com o ambiente e os backups dele.</p>` },
    loancalc: { title: "Ferramentas: a calculadora de empréstimo", body: `
      <p>A <b>Calculadora de empréstimo</b> em Ferramentas calcula um empréstimo que você ainda não tem, antes de pedi-lo:
      experimente um prazo maior ou menor, ou outra taxa, e veja o que muda na parcela. Nada é salvo.</p>
      <ul>
        <li><b>Sei o preço:</b> digite o preço ou o valor do empréstimo (e qualquer entrada ou troca) para ver cada parcela.</li>
        <li><b>Sei a parcela que cabe no bolso:</b> digite a parcela para ver o preço que ela pode pagar.</li>
        <li>Com a taxa, os anos e a frequência dos pagamentos, mostra cada parcela, quantas são, o valor do empréstimo, o preço,
          os juros ao longo do empréstimo, o total das parcelas e a <b>data de quitação</b>. Abra o <b>Cronograma de pagamentos</b>
          para ver cada parcela: a data, o principal, os juros e o saldo que resta.</li>
        <li>A última parcela fica com o que o arredondamento ao centavo deixou, então o empréstimo termina no prazo. Quando ela é
          diferente, <b>Detalhamento</b> mostra: tantos pagamentos de um valor e 1 pagamento de outro. Se a parcela não cobre os
          juros, ela avisa que o empréstimo nunca seria quitado. Vai até 1200 pagamentos.</li>
        <li><b>Data do primeiro pagamento</b> (opcional): o cronograma e a data de quitação começam ali. Em branco, o primeiro
          pagamento é hoje; o valor da parcela é o mesmo nos dois casos.</li>
        <li>Digite a taxa com ponto ou vírgula (5.5 ou 5,5); informe 0 para um empréstimo sem juros. Uma taxa em branco não é
          tomada como 0%. Quando a entrada cobre o preço todo, ela avisa: não há empréstimo a calcular.</li>
        <li>É uma estimativa: impostos sobre vendas, taxas e seguros não entram, e os credores arredondam um pouco diferente.</li>
        <li>Fez o empréstimo? <b>Criar este empréstimo…</b> cria a nova conta de empréstimo com estas condições já preenchidas.</li>
      </ul>
      <p>O link <b>Calculadora de empréstimo</b> abaixo da lista de contas na página Contas também a abre.</p>` },
    extrapay: { title: "Ferramentas: o explorador de pagamentos extras", body: `
      <p>O <b>Explorador de pagamentos extras</b> em Ferramentas mostra o que pagar mais faria em um empréstimo que você tem: quando ele
      seria quitado e quanto de juros custaria, ao lado de como está agora. Nada é salvo, e nada muda no empréstimo.</p>
      <ul>
        <li><b>Como chegar:</b> abra em Ferramentas e escolha o empréstimo, ou escolha <b>E se…</b> na página do empréstimo.
          <b>Voltar ao empréstimo</b> leva ao empréstimo de onde você veio; aberto em Ferramentas, <b>Ir para o empréstimo</b> abre o escolhido.</li>
        <li><b>Extra no principal, uma vez:</b> vai com o primeiro pagamento na data dele ou depois.</li>
        <li><b>Extra no principal em cada pagamento:</b> o mesmo valor somado toda vez que você paga.</li>
        <li><b>Extra no principal, repetido:</b> um valor que volta todo mês, a cada três meses, a cada 6 meses ou todo ano a partir da
          data que você der, como um bônus anual. Cada um vai com o primeiro pagamento na data dele ou depois.
          Uma data de início que já passou conta a partir do próximo pagamento, porque os anteriores nunca foram pagos.</li>
        <li>Preencha mais de um e todos contam juntos.</li>
        <li><b>Com que frequência você paga</b> e <b>Cada pagamento:</b> experimente duas vezes por mês, a cada duas semanas, ou outro valor. Um pagamento
          mensal é dividido em metades para que cada vencimento continue pago por inteiro: uma metade antes do vencimento e a outra no dia. Se não houver mais tempo
          para a primeira metade, seu próximo pagamento continua inteiro e as metades começam depois. Pagando pelo menos o mesmo que agora, o empréstimo nunca termina depois do que terminaria hoje.</li>
        <li>A resposta mostra a data de quitação, os pagamentos restantes e os juros, agora e com as suas mudanças, e quantos
          meses antes isso é. Abra o <b>Cronograma de pagamentos</b> para ver cada pagamento.</li>
      </ul>
      <p>Conta só principal e juros, não o escrow. Os credores variam: pergunte ao seu antes de mudar a forma de pagar.</p>` },
    refinance: { title: "Ferramentas: o ponto de equilíbrio do refinanciamento", body: `
      <p>O <b>Ponto de equilíbrio do refinanciamento</b> em Ferramentas ajuda a decidir se vale a pena refinanciar um empréstimo que você
      tem. Nada é salvo, e o empréstimo não muda.</p>
      <ul>
        <li>Escolha o empréstimo e digite a nova taxa de juros, o número de pagamentos (começa nos que faltam) e os custos de
          fechamento.</li>
        <li>Coloca lado a lado seu empréstimo como está e o refinanciamento: o pagamento, os pagamentos restantes, a data de quitação, o pagamento
          final, os juros e o total ainda a pagar, e quanto você economizaria. Em cada linha, ✓ marca o melhor e ✗ o pior.</li>
        <li><b>Custos de fechamento:</b> assim que você digita algum, aparecem mais duas colunas. Uma inclui os custos no novo empréstimo: você não paga nada
          à vista e os devolve com juros. A outra coloca o mesmo dinheiro no principal do empréstimo que você tem, como pagamento extra. Abaixo dos
          números, diz se quem sai ganhando é o seu principal ou o refinanciamento pago à vista, e por quanto.</li>
        <li><b>Ponto de equilíbrio:</b> o primeiro pagamento em que os pagamentos menores compensam os custos de fechamento, pagos à vista. Se o novo pagamento não for
          menor, se o novo empréstimo acabar antes, ou se refinanciar custar mais no total, ele diz que o refinanciamento não se paga.</li>
        <li><b>Total e economia:</b> o total do refinanciamento pago à vista inclui os custos de fechamento, e o que ele economiza são os juros economizados menos esses custos.
          A economia é sempre medida contra manter seu empréstimo atual como está e não fazer nenhum pagamento extra.</li>
        <li><b>Outro número de pagamentos:</b> um empréstimo mais longo pode baixar o pagamento e ainda assim custar mais no total, então ele mostra quanto cada empréstimo custa em toda a sua duração.</li>
        <li><b>Ir para o empréstimo</b> abre o empréstimo escolhido.</li>
        <li>O que você digita aqui, na Calculadora de empréstimo e no Explorador de pagamentos extras fica enquanto esta aba do navegador
          estiver aberta: dá para ir ver uma conta e voltar. Fechar a aba ou sair da conta apaga tudo.</li>
      </ul>
      <p>Conta só principal e juros, não o escrow, e os credores arredondam um pouco diferente.</p>` },
    import: { title: "Importar do seu banco", body: `
      <p>No extrato de uma conta, escolha <b>Importar arquivo</b> e um arquivo baixado do site do seu banco:
      <b>OFX, QFX ou QBO</b> (o melhor: trazem os identificadores do próprio banco), <b>CSV</b> (uma planilha com colunas Data e
      Valor, ou Débito/Crédito) ou <b>QIF</b>.</p>
      <p>Antes de adicionar qualquer coisa você vê uma revisão: lançamentos iguais a um que você já tem (mesmo valor em poucos
      dias) são associados em vez de duplicados; uma linha igual a um lançamento que já está no extrato é pulada,
      uma para cada lançamento; o resto você decide. Duas linhas iguais no arquivo são adicionadas, marcadas para conferir.
      Importar o mesmo arquivo duas vezes não adiciona nada.</p>
      <p>Cabeçalhos CSV em inglês, francês, espanhol e português são reconhecidos. Quando não dizem qual coluna é qual, você
      escolhe as colunas (uma por campo), e o MoneyThistle pode lembrar a escolha para arquivos com os mesmos cabeçalhos. Um
      lançamento QIF dividido entre categorias chega como um único lançamento dividido.</p>
      <p>Para qualquer CSV, a revisão tem <b>Verificar as colunas…</b>: a mesma tela de colunas, preenchida com as colunas em uso (reconhecidas pelos cabeçalhos ou lembradas). Mude uma coluna e escolha <b>Continuar</b> para ver a revisão de novo com ela; <b>Cancelar</b> volta à revisão como estava.</p>
      <p>Datas como 05/12/2026 são lidas do mesmo jeito no arquivo todo: com o dia primeiro quando alguma data dele só pode ter o dia
      primeiro (13/12/2026); senão, pelo idioma dos cabeçalhos (cabeçalhos em francês, espanhol ou português querem dizer dia primeiro),
      depois pela sua configuração Estilo de data e depois pelo idioma do aplicativo. A revisão diz como foram lidas, com uma das datas
      como exemplo. Mude isso em <b>Verificar as colunas…</b> (lembrado com as colunas), ou na própria revisão para um arquivo QIF.</p>
      <p>Linhas de um CSV que não são lançamentos, como os cabeçalhos repetidos no meio do arquivo ou uma linha Total no fim, ficam de
      fora e aparecem em <b>linhas ignoradas</b> na revisão, cada uma com o número da linha, o motivo e o texto. Um sinal de menos depois
      do número (59.99-) ou parênteses indicam dinheiro que sai. Um CSV exportado do MoneyThistle volta com as marcas de compensado e
      conciliado, e os lançamentos divididos continuam divididos.</p>
      <p>Se o registro mudar entre a revisão e <b>Importar estes</b> (por exemplo, um lançamento com que ele combinaria é apagado), nada
      é importado e a revisão abre de novo como as coisas estão agora.</p>` },
    "move-in": { title: "Trazer tudo de outro programa", body: `
      <p>Configurações → <b>Trazer tudo de outro programa…</b> traz cada conta e o histórico dela de uma vez.</p>
      <ul>
        <li><b>Microsoft Money:</b> Arquivo → Exportar, uma vez por conta (Loose QIF serve). Escolha todos os arquivos juntos;
          cada conta pega o nome real do saldo inicial, e as transferências entre elas se casam.</li>
        <li><b>Quicken, Moneydance, KMyMoney, HomeBank, Money Manager Ex, Banktivity:</b> exporte tudo para um arquivo QIF.</li>
        <li><b>YNAB, GnuCash, Actual Budget, Mint, Firefly III:</b> o CSV de exportação de todas as transações. Qualquer outro CSV
          funciona quando tem colunas Conta, Data, Favorecido, Categoria e Valor.</li>
      </ul>
      <p>Primeiro você vê o que há no arquivo: cada conta com seus lançamentos, datas e saldo, e as categorias que seriam
      adicionadas. Para cada conta escolha uma conta nova, uma que você já tem, ou deixar de fora. Nada muda até
      <b>Importar</b>.</p>
      <p>Vem: contas, saldos iniciais, categorias, favorecidos e cada transação com divisões, transferências e marcas de
      compensado. Não vem: contas agendadas, orçamentos e posições de investimento. Lançamentos que já estão numa conta escolhida
      não são adicionados duas vezes. Faça um backup antes; o download do banco de uma só conta continua passando por
      <a href="#/help/import">Importar arquivo</a>.</p>
      <p>Arquivos salvos em UTF-16 (o "Texto Unicode" do Excel) também são lidos. Um lançamento dividido com um valor de divisão que não
      pode ser lido entra inteiro, sem a divisão, e a prévia e o resultado dizem quantos.</p>
      <p>Para montar sua agenda de novo, abra um registro e clique numa conta, salário ou transferência que se repete, depois em
      <b>Agendar…</b>. Um novo item agendado é preenchido a partir desse lançamento: o favorecido, a conta, a categoria e o valor, e
      a frequência e a próxima data pelos outros lançamentos do mesmo favorecido nessa conta (um valor que muda fica variável, pela
      média). Confira e salve.</p>
      <p>Um empréstimo ou financiamento chega como uma simples conta de empréstimo, sem a taxa e o pagamento. Abra a conta e escolha
      <b>Configurar detalhes do empréstimo…</b>: eles são preenchidos a partir dos pagamentos (confira com um extrato), e então
      ela tem cronograma de pagamentos, data de quitação e <b>E se…</b>. O registro e o saldo ficam como estão.</p>` },
    history: { title: "Histórico de alterações e desfazer", body: `
      <p>O MoneyThistle registra cada lançamento, item agendado, conta, categoria e valor de orçamento adicionado, alterado ou
      excluído: quem fez, quando, em qual ambiente e como estava antes e depois. Fica guardado por um ano e entra em todo backup.</p>
      <ul>
        <li><b>Tudo:</b> Pessoas → <b>Histórico de alterações</b> (ou Configurações → Seus dados). Filtre por ambiente ou pessoa,
          ou pesquise.</li>
        <li><b>Um lançamento:</b> clique nele no extrato e depois em <b>Histórico</b>.</li>
        <li><b>Desfazer:</b> alterações em lançamentos e itens agendados podem ser desfeitas por quem pode alterar aquele ambiente:
          um lançamento adicionado some, um alterado volta ao que era, um excluído volta (uma transferência com os dois lados).
          Se foi alterado de novo depois, desfaça primeiro a alteração mais recente. Para o resto, restaure um backup.</li>
      </ul>` },
    allenvs: { title: "Ver vários ambientes juntos", body: `
      <p>O botão no topo da página escolhe o que está à vista: um ambiente (todas as suas contas), uma conta compartilhada
      com você, ou uma <b>visão</b>, vários deles juntos. Início, Contas, Contas e depósitos, Orçamento, Relatórios, Arquivos e o
      acompanhamento mostram o que está à vista, e a busca só abrange isso.</p>
      <ul>
        <li><b>Tudo</b> é cada ambiente e conta compartilhada que você tem, inclusive os adicionados depois. Não pode ser alterado.</li>
        <li><b>+ Nova visão:</b> digite um nome e pressione Enter. Ela começa com o que está à vista e fica escolhida. Enquanto uma
          visão está escolhida, as caixas ao lado dos ambientes e das contas compartilhadas a alteram na hora. Uma visão sempre mantém pelo menos um.</li>
        <li><b>Renomear, excluir ou reordenar</b> uma visão: clique com o botão direito nela, ou mantenha pressionado num celular. Reordenar
          mostra ▲ ▼ e alças para arrastar; <b>Concluído</b> guarda a nova ordem.</li>
        <li><b>Sua própria ordem:</b> clique com o botão direito num ambiente ou numa conta compartilhada (ou mantenha pressionado) para reordená-los do mesmo jeito.
          Cada um só se move dentro do seu grupo: seus ambientes continuam antes dos compartilhados com você.</li>
        <li><b>★ Favorito:</b> dê estrela a uma visão, um ambiente ou uma conta compartilhada; uma nova aba do navegador abre nele
          (sem estrela, no que você escolheu por último). Um de cada vez; o que tem estrela vem primeiro no seu grupo. Cada aba do
          navegador guarda a sua escolha: mudá-la numa não muda a outra.</li>
        <li>Tudo é somado no que está à vista; cada item mostra em qual ambiente está, e totais em moedas diferentes mostram cada
          um o seu. Uma conta compartilhada entre dois ambientes à vista conta uma vez.</li>
        <li>Abrir algo de outro ambiente não muda o que está à vista. Uma conta nova, com vários ambientes à vista, pergunta
          em qual ela vai, sem nada escolhido antes. Uma conta a pagar, um depósito ou uma transferência vai para onde está a sua conta: a
          que paga ou, num depósito, a que recebe.</li>
        <li>Uma transferência entre dois ambientes mostra as duas contas em qualquer um deles. Para alterá-la ou excluí-la, tenha
          as duas à vista (Tudo tem tudo) e permissão para alterar as duas.</li>
        <li>O orçamento combinado é para olhar: linhas com a mesma categoria se somam. Os valores do orçamento são definidos em
          cada ambiente.</li>
      </ul>` },
    signin: { title: "Login e senhas esquecidas", body: `
      <p>Cada pessoa tem o próprio acesso. Mude seu nome, e-mail ou senha em <b>Pessoas → Seu acesso</b>.</p>
      <ul>
        <li><b>Escolher uma senha:</b> pelo menos 12 caracteres, e não uma das senhas muito comuns da lista que o MoneyThistle traz consigo (a verificação é feita neste computador; nada é enviado a lugar nenhum). Não é preciso usar símbolos nem números, a não ser que um administrador peça: algumas palavras sem relação entre si fazem uma boa senha. Uma senha escolhida antes destas regras continua funcionando; elas valem na próxima vez que ela for mudada.</li>
        <li><b>O que uma senha não pode ter:</b> 4 ou mais teclas seguidas de uma fileira do teclado (como qwer, asdf ou 7890, em qualquer sentido, nos layouts de teclado comuns), o mesmo caractere 3 ou mais vezes seguidas (como aaa), ou 4 ou mais letras ou números em sequência (como abcd ou 9876). Isso vale sempre. Um administrador também pode definir o comprimento mínimo (nunca menos de 8) e exigir um símbolo, um número, uma letra maiúscula ou uma minúscula, em <b>Configurações → Pessoas e acesso → Regras das senhas</b>; essas opções começam desligadas. Quando uma senha é recusada, a mensagem diz qual regra ela não cumpre.</li>
        <li><b>Manter conectado neste dispositivo:</b> marcado ao entrar, você fica conectado por 30 dias, inclusive depois de
          reiniciar o computador. Desmarcado (melhor em dispositivos compartilhados), você sai quando o navegador fecha, ou
          depois de uma hora sem uso. <b>Sair</b> encerra na hora.</li>
        <li><b>Esqueceu a senha?</b> Na página de login escolha <i>Esqueceu a senha?</i>. Se o seu acesso tem e-mail e um
          administrador configurou o e-mail (Configurações → Notificações), o MoneyThistle envia um link para escolher uma nova.
          O link vale uma vez, por 30 minutos, a partir da sua rede de casa ou do Tailscale.</li>
        <li><b>Sem e-mail?</b> Qualquer administrador pode definir uma nova senha para você em Pessoas.</li>
        <li><b>O único administrador, sem acesso:</b> no computador ou servidor onde o MoneyThistle roda, execute
          <code>python main.py --reset-password SEU-USUARIO</code> na pasta dele (com Docker:
          <code>docker exec -it moneythistle python main.py --reset-password SEU-USUARIO</code>).
          <code>--list-users</code> mostra os nomes de usuário.</li>
      </ul>
      <p>Sempre que uma senha muda, cada dispositivo que a usa é desconectado, e a pessoa recebe um e-mail avisando (quando tem endereço).</p>` },
    quick: { title: "Lançamento rápido no celular", body: `
      <p>No celular, o botão redondo <b>+</b> (ou o endereço <code>#/quick</code>) abre uma tela feita para um polegar: escolha
      dinheiro saindo, entrando ou uma movimentação, digite o valor, o favorecido e a conta, e salve. O que vence hoje também
      pode ser lançado dali.</p>
      <p>Adicione o MoneyThistle à tela inicial do celular (no menu de compartilhar ou do navegador: <i>Adicionar à tela
      inicial</i>) e ele abre como um app. O celular precisa alcançar o MoneyThistle: na sua rede de casa ou pelo Tailscale.</p>` },
    people: { title: "Pessoas, ambientes e compartilhamento", body: `
      <ul>
        <li><b>Pessoas:</b> cada um entra com o próprio nome de usuário e senha. Administradores adicionam acessos e redefinem senhas.</li>
        <li><b>E-mail de boas-vindas:</b> com o e-mail configurado (Configurações › Notificações), ao adicionar alguém dá para enviar boas-vindas:
          quem adicionou, o nome de usuário, os endereços para abrir o MoneyThistle, o que a pessoa pode ver e um link para escolher a
          própria senha (funciona uma vez, por 3 dias). <b>Enviar boas-vindas</b> na lista envia de novo.</li>
        <li><b>Um cartão pago de outro ambiente:</b> nos detalhes de um cartão, <b>Pagar com</b> também lista contas de outros
          ambientes que são seus. O pagamento fica onde o dinheiro sai (por exemplo a conta corrente do Household), conectado
          sozinho, e aparece também em Contas e depósitos e no Início do cartão.</li>
        <li><b>Ambientes</b> são grupos de contas separados (Pessoal, Empresa, Sogros…). Só os membros veem um ambiente. Os donos
          adicionam membros como dono, editor (pode alterar) ou leitor (só olha). Troque no canto superior direito: os seus
          primeiro, e um de outra pessoa diz de quem é, como "Personal (de Mike)".</li>
        <li><b>Contas compartilhadas:</b> mostre uma conta também em outro ambiente (sua conta corrente no ambiente do seu
          cônjuge): um extrato, um saldo, visto nos dois, opcionalmente com as contas e depósitos dela.</li>
        <li><b>Conexões</b> permitem mover dinheiro entre ambientes: uma transferência para a conta conectada preenche o outro lado.
          Entre dois ambientes dos quais você é proprietário não é preciso conexão: tenha os dois à vista.</li>
        <li><b>Mover contas:</b> para dar um novo lar às contas (por exemplo, do seu ambiente Pessoal para um da casa que vocês
          dois têm), abra a conta, escolha <b>Detalhes da conta → Mover para outro ambiente…</b>, marque todas as contas que vão
          juntas e confira o que vai acontecer antes. Tudo vai junto: lançamentos, itens agendados, categorias e favorecidos.
          Transferências para contas que ficam viram transferências entre ambientes. Um empréstimo e sua conta de escrow vão juntos;
          para mover um sem o outro, marque <b>Tirar o vínculo do escrow</b> (o empréstimo fica sem conta de escrow até você escolher
          uma). Um backup é feito antes.</li>
      </ul>` },
    backups: { title: "Backups", body: `
      <p>O MoneyThistle faz backup sozinho: depois de alterações e numa agenda. Cada backup guarda tudo: todos os ambientes e acessos.</p>
      <ul>
        <li><b>Onde:</b> uma pasta, e o Nextcloud ou qualquer servidor WebDAV (use uma <i>senha de aplicativo</i> do Nextcloud).
          A pasta de backup lá é criada se não existir.</li>
        <li><b>Verificado:</b> depois de cada envio a cópia é baixada de novo e comparada; uma cópia ruim é excluída.
          <b>Verificar</b> confere qualquer backup quando você pedir.</li>
        <li><b>Criptografia:</b> com uma senha de backup, os backups não podem ser lidos sem ela. Guarde essa senha bem:
          <b>uma senha perdida não pode ser recuperada</b>, nem os backups dela.</li>
        <li><b>Até quando:</b> os poucos backups mais recentes feitos após alterações, mais o último backup de cada um dos últimos
          7 dias, 4 semanas e 12 meses. Um dia cheio de alterações não empurra para fora o backup de ontem, então um erro
          descoberto depois ainda pode ser desfeito. Cópias de <b>Fazer backup agora</b> ficam até você excluí-las. A lista diz
          por que cada uma é mantida.</li>
        <li><b>Restaure</b> qualquer backup pela página Backups. Tudo volta a como estava (antes é feita uma cópia de segurança
          de agora). Antes de qualquer coisa ser substituída, cada arquivo do backup é aberto e verificado: um backup danificado é recusado e não muda nada. Para um lançamento ou item agendado alterado por engano, <b>Histórico de alterações → Desfazer</b> é mais
          rápido e deixa todo o resto como está.</li>
      </ul>` },
    startover: { title: "Recomeçar de um backup (computador ou servidor novo)", body: `
      <p>O computador quebrou, foi roubado, ou você está levando o MoneyThistle para um servidor. Basta um backup: um no Nextcloud,
      ou um arquivo de backup (<code>money-…zip</code>, ou <code>.zip.enc</code> quando criptografado) e, se estiver
      criptografado, <b>a senha do backup</b>.</p>
      <ol>
        <li><b>Instale o MoneyThistle</b> no computador ou servidor novo, do mesmo jeito da primeira vez: num computador, o
          instalador (ou a pasta do MoneyThistle e <b>Start MoneyThistle</b>); num servidor, o Docker Compose ou o script de
          instalação do Unraid. Ainda não crie um acesso.</li>
        <li><b>Abra no navegador.</b> Uma instalação nova mostra <i>Configurar o MoneyThistle</i>. Embaixo, abra
          <b>Vindo de outro computador ou servidor? Começar de um backup</b>.</li>
        <li><b>Escolha o backup:</b> escolha o arquivo de backup e digite a senha, ou informe o endereço da pasta de backup do
          Nextcloud, o usuário e a senha de aplicativo, escolha <b>Mostrar seus backups</b>, escolha um (o mais recente primeiro)
          e restaure.</li>
        <li><b>Entre</b> com seu usuário e senha de sempre. Tudo voltou: cada ambiente, conta, lançamento, recibo, histórico de
          alterações e acesso.</li>
        <li><b>Confira Configurações e Backups.</b> Eles pertencem ao computador, não ao backup, então configure de novo: a conexão
          com o Nextcloud se você restaurou de um arquivo (do Nextcloud ela já vem pronta), notificações, "Outros dispositivos" e
          como o MoneyThistle inicia. A senha de backup que você digitou é mantida para os novos backups.</li>
      </ol>
      <ul>
        <li><b>Num servidor sem navegador à mão:</b> pare o MoneyThistle, depois rode
          <code>python main.py --restore money-….zip.enc</code> na pasta dele (ele pede a senha do backup) e inicie de novo. Isso funciona mesmo quando o MoneyThistle não consegue mais abrir os próprios arquivos: eles são movidos para uma pasta chamada damaged-… ao lado deles (guardados, não apagados) e o backup é colocado no lugar.</li>
        <li><b>Já está rodando e configurado?</b> Um administrador usa <b>Backups → Restaurar de um arquivo…</b> (ou
          <b>Restaurar</b> ao lado de um backup na lista). Antes é salva uma cópia de segurança de tudo como está agora.</li>
        <li><b>Pratique uma vez:</b> restaurar num computador reserva ou num contêiner de teste é a única prova certa de que seus
          backups funcionam. <b>Verificar</b> na página Backups confere se um backup abre sem mudar nada.</li>
      </ul>` },
    simple: { title: "Simples ou Tudo", body: `
      <p>Cada pessoa escolhe quanto o MoneyThistle mostra, em <b>Configurações → Aparência</b>. Novos acessos começam no
      <b>Simples</b>.</p>
      <ul>
        <li><b>Simples</b> mostra o dia a dia. Os extras ficam recolhidos em <b>Mais opções</b> (ou <b>Mais campos</b>), prontos
          quando você quiser: número, observação e situação de um lançamento; os impostos e descontos detalhados de um holerite;
          os dados bancários, taxas e dias do cartão de uma conta; o valor variável, o lançamento automático e o último dia do mês
          de um item agendado; o horário dos backups e outros lugares para guardá-los. Mover contas entre ambientes fica de fora,
          e a lista de ambientes no topo só aparece quando há mais de um.</li>
        <li><b>Tudo</b> abre tudo.</li>
        <li>O que você abre ou fecha é lembrado para você, lugar por lugar: abra os impostos de um holerite uma vez e eles ficam
          abertos ali.</li>
        <li>Nada que afete se os seus números estão certos fica escondido, e uma seção recolhida mostra <b>● preenchido</b> quando
          algo dentro dela tem valor.</li>
      </ul>` },
    notifications: { title: "Notificações", body: `
      <p>O resumo diário lembra o que precisa de você: itens que não são automáticos, a vencer ou atrasados, em cada ambiente de
      que você participa e cada conta compartilhada com você, uma vez cada. Os automáticos (débito automático, depósito direto)
      não entram, a não ser que você marque <i>Itens automáticos a vencer também</i>: acontecem sozinhos.</p>
      <p>Configurações → Notificações envia um resumo diário (o que vence, o que foi lançado automaticamente, problemas de backup)
      por e-mail, Pushover, ntfy ou Gotify. Cada pessoa configura o seu; o e-mail pode usar as configurações compartilhadas que um
      administrador informou, ou as da própria pessoa.</p>
      <p><b>E-mail: por que uma senha de app.</b> Nas configurações de E-mail (SMTP), o campo <i>App Password</i> fica melhor com uma
      senha de app: uma senha separada que o seu provedor de e-mail cria para um único programa (Gmail, Outlook, iCloud e Yahoo oferecem
      isso nas configurações de segurança da conta). Ela serve só para enviar e-mail, pode ser revogada sozinha sem mudar a sua senha de
      verdade, e continua funcionando quando a conta usa a verificação em duas etapas, que recusaria a sua senha de sempre. Depois de
      salva, não aparece de novo: deixe o campo vazio para mantê-la.</p>
      <p><b>Pushover para a família:</b> um administrador pode compartilhar o Pushover dele: cada celular da família entra como aparelho
      da conta Pushover do administrador, e os outros escolhem <i>Usar o Pushover que um administrador compartilhou</i> e o próprio
      aparelho (<b>Buscar aparelhos</b> lista todos). Não precisam de conta Pushover própria; a configuração própria também funciona.
      As notícias de um ambiente compartilhado vão para os membros que as ativaram; as do ambiente próprio de alguém, só para essa pessoa.</p>
      <p>Marque mais de um aparelho (um celular e um tablet, por exemplo) para receber o resumo em cada um. Se <b>Buscar aparelhos</b> não conseguir a lista, o motivo aparece ao lado do botão (muitas vezes um token ou chave digitados errado).</p>
      <p><b>Logo nas notificações (opcional).</b> As mensagens de teste e o resumo diário levam o logo do MoneyThistle como imagem anexa no Pushover e no ntfy
      (a imagem viaja com a mensagem; nenhum endereço é enviado). O ícone ao lado das mensagens no Pushover e no Gotify é uma imagem do aplicativo que se define uma vez do lado deles: <a href="/brand/logo-128.png" download="moneythistle-logo.png">baixe o logo</a>, depois
      em pushover.net abra seu aplicativo (Your Applications), edite e envie a imagem; no seu servidor Gotify, abra Apps e defina a imagem do
      aplicativo. Não precisa de mais nada, e a letra que o Pushover mostra fora isso funciona do mesmo jeito.</p>` },
    startstop: { title: "Iniciar e parar o MoneyThistle", body: `
      <p>O MoneyThistle é um pequeno servidor; seu navegador só o mostra. <b>Fechar a aba do navegador não o para</b>, porque
      celulares e outros computadores podem estar usando. Num computador (não Docker), um administrador escolhe em
      <b>Configurações → Este computador</b>:</p>
      <ul>
        <li><b>Menu Iniciar:</b> o MoneyThistle se coloca lá na primeira vez que inicia: <b>MoneyThistle</b> abre no navegador,
          iniciando antes se não estiver rodando, e <b>Stop MoneyThistle</b> o para. Um ícone na área de trabalho é oferecido na
          instalação e nas Configurações.</li>
        <li><b>Quando eu entro neste computador:</b> ele inicia sozinho em segundo plano toda vez que você entra.</li>
        <li><b>Quando o computador ligar, mesmo que ninguém entre:</b> o Windows o inicia toda vez que o computador liga, então um
          favorito no celular sempre funciona enquanto o computador estiver ligado; você nunca precisa iniciar. Essa escolha pede
          permissão de administrador do Windows uma vez, então escolha num navegador nesse computador. Para parar, escolha uma das
          outras opções (sem permissão); o MoneyThistle continua rodando até você desligá-lo ou reiniciar o computador. No Mac ou
          no Linux, cole o comando mostrado num terminal.</li>
        <li><b>⏻ Desligar</b> (no topo da página, administradores): salva, faz o backup e para. Ninguém consegue abrir até ele ser
          iniciado de novo pelo ícone (ou o computador reiniciar, se ele inicia com o computador).</li>
        <li><b>Docker:</b> o contêiner inicia com o servidor e o mantém rodando; pare com <code>docker stop moneythistle</code>.</li>
      </ul>` },
    settings: { title: "Configurações e atualizações", body: `
      <ul>
        <li><b>Aparência:</b> claro ou escuro, cor de destaque, formato de data e o seu <b>idioma</b>: inglês, francês (Canadá),
          espanhol (América Latina) ou português (Brasil). Datas e valores seguem o estilo desse idioma. As traduções foram feitas
          por IA e ainda não foram revisadas por um falante nativo. Nomes que você digitou (contas, favorecidos, ambientes)
          aparecem sempre como estão. As categorias podem ter um nome em cada idioma (nos detalhes da categoria, em
          <i>Nome em outros idiomas</i>); as categorias iniciais já vêm com todos, e uma categoria sem ele mostra o próprio
          nome.</li>
        <li><b>Moedas:</b> cada conta tem a sua moeda (nos detalhes dela): as moedas das Américas e o euro. Uma transferência entre
          duas moedas pede o valor que realmente chegou; nenhuma cotação é buscada. Em Aparência, <b>Moedas</b> define a principal
          (totais, orçamento e relatório fiscal ficam nela) e cotações aproximadas opcionais para as outras: patrimônio líquido e
          relatórios contam as outras moedas por essas cotações, marcados como aproximados, e deixam de fora uma moeda sem cotação.
          O relatório fiscal fica na moeda principal.</li>
        <li><b>Outros dispositivos:</b> uma cópia rodando num computador só atende esse computador, a menos que você permita outros
          dispositivos da sua rede de casa. Os endereços para abrir estão no rodapé de cada página. Num notebook, escolha
          <b>Usar esta rede como a de casa</b> enquanto estiver em casa: o MoneyThistle guarda o seu roteador (o endereço físico
          dele, não o nome da rede) e só compartilha ali. Em qualquer outro lugar (um café, uma biblioteca) ele mostra
          <i>Compartilhamento pausado, você não está na rede de casa</i> e só atende o notebook; volta a compartilhar sozinho
          quando você voltar. O Tailscale continua funcionando em todo lugar. Se você trocar o roteador, o compartilhamento fica
          pausado até você confirmar o novo como o de casa. Sem rede de casa definida, compartilha em qualquer rede, como antes.
          (Alguém que conheça o endereço físico do seu roteador poderia imitá-lo de propósito; isto protege contra compartilhar
          por acidente.)</li>
        <li><b>Atualizações:</b> o MoneyThistle pergunta ao GitHub uma vez por dia se há uma versão nova (só o número
          da versão é enviado; desligue em Configurações → Este computador). No Windows, <b>Atualizar agora</b> instala e
          reinicia, ou marque <i>Instalar as versões novas sozinho</i>. No Unraid, o <i>update ready</i> da aba Docker
          atualiza o contêiner; com Docker Compose, faça pull e inicie de novo. Seus dados ficam.</li>
        <li><b>Onde estão as coisas:</b> os arquivos do app, a pasta de dados, os backups e o log aparecem em Configurações.</li>
        <li><b>Salvar:</b> uma seção com configurações para mudar tem <b>Salvar</b> e <b>Descartar alterações</b> no alto e embaixo, em cinza até algo mudar
          (enquanto isso o nome da seção ganha um ponto). Sair com alterações não salvas pergunta antes. Botões que agem na hora (Adicionar pessoa, Fazer backup agora, Enviar teste) funcionam sozinhos.</li>
              <li><b>Temas:</b> Claro, Escuro, Igual a este aparelho, <b>Alto contraste</b> (preto no branco, bordas em tudo, contorno de foco
          bem visível) e um par <b>seguro para daltônicos</b>, claro e escuro (azul e laranja em vez de vermelho e verde; símbolos, palavras e
          padrões continuam iguais).</li>
      </ul>` },
    safety: { title: "Mantendo seguro", body: `
      <p><b>Nunca exponha o MoneyThistle à internet pública</b> (sem redirecionamento de porta, sem proxy reverso público).
      Use na sua rede de casa ou por uma VPN privada como o Tailscale. Ele tem login, mas não foi feito nem testado para
      resistir a ataques da internet, e ninguém pode garantir que uma cópia exposta publicamente esteja segura.</p>
      <p>Use uma senha forte para cada acesso, guarde backups em mais de um lugar e criptografe os que saem da sua casa.</p>` },
  },
  faq: [
    { q: "O MoneyThistle se conecta ao meu banco?", a: `Não. Você digita os lançamentos, ou importa um arquivo baixado do seu banco (OFX, QFX, QBO, CSV ou QIF). Nada vai para um banco nem para ninguém.` },
    { q: "Por que algo não aparece no orçamento deste mês?", a: `Confira a data: algo lançado para um mês seguinte conta naquele mês (o orçamento lista os itens lançados antes). Confira também se a categoria está no orçamento e, nas transferências, se são pagamentos (de cartão ou empréstimo) e não movimentações entre suas próprias contas.` },
    { q: "Qual a diferença entre uma conta a pagar e uma transferência?", a: `Uma conta é dinheiro saindo para outra pessoa (laranja −). Uma transferência move dinheiro entre suas próprias contas (azul ⇄); uma transferência que paga um cartão de crédito ou empréstimo conta como gasto no orçamento por itens agendados.` },
    { q: "Devo lançar cada compra no cartão ou só a fatura?", a: `Os dois jeitos funcionam. Saldo da fatura é mais rápido: um lançamento por mês. Lançar as compras dá os gastos por categoria na hora. Escolha por cartão nos Detalhes da conta; veja <a href="#/help/cards">Cartões de crédito</a>.` },
    { q: "Um lançamento se registrou sozinho. Por quê?", a: `É um item automático em Contas e depósitos com "lançar para mim" ligado. Eles aparecem marcados com ⟳ no extrato. Desligue no item se preferir lançar você mesmo.` },
    { q: "Como corrijo um erro no extrato?", a: `Clique no lançamento, escolha <b>Editar lançamento</b>, altere e escolha <b>Salvar alterações</b>. Para removê-lo, use a lixeira durante a edição.` },
    { q: "Meu cônjuge e eu podemos compartilhar contas?", a: `Sim. Dê a cada pessoa o próprio acesso (Pessoas) e depois compartilhe uma conta com o ambiente da outra pessoa, ou torne-a membro do seu. Veja <a href="#/help/people">Pessoas, ambientes e compartilhamento</a>.` },
    { q: "Posso usar no celular?", a: `Sim, no navegador do celular, na sua rede de casa ou pelo Tailscale. O Lançamento rápido (o botão +) é feito para celulares. Veja <a href="#/help/quick">Lançamento rápido</a>.` },
    { q: "Onde meus dados ficam?", a: `Na pasta de dados mostrada em Configurações → Este computador: num computador, sua própria pasta de dados de aplicativos; no Docker ou no Unraid, a pasta de dados que você mapeou. Os backups vão para onde você configurou em Configurações → Backups.` },
    { q: "Esqueci a senha de criptografia dos backups.", a: `Backups criptografados não podem ser abertos sem ela, de propósito. O seu arquivo de finanças não é afetado: defina uma nova senha em Configurações → Backups e faça um backup novo logo em seguida.` },
    { q: "Como restauro um backup?", a: `Configurações → Backups → escolha o backup → Restaurar. O MoneyThistle faz antes uma cópia de segurança do que você tem.` },
    { q: "Restaurar um backup também volta a versão antiga do MoneyThistle?", a: `Não: uma restauração traz de volta os seus dados (contas, lançamentos, recibos, pessoas), nunca o programa. O MoneyThistle que você tem continua rodando e lê os dados mais antigos. Um backup feito por um MoneyThistle <i>mais novo</i> que o seu é recusado até você atualizar, para nada se perder ou se misturar.` },
    { q: "É seguro abrir o MoneyThistle pela internet?", a: `Não: mantenha na sua rede de casa ou no Tailscale. Veja <a href="#/help/safety">Mantendo seguro</a>.` },
    { q: "Esqueci minha senha.", a: `Use <i>Esqueceu a senha?</i> na página de login, peça a um administrador, ou veja <a href="#/help/signin">Login e senhas esquecidas</a> para o caminho de volta que funciona sem e-mail.` },
    { q: "Posso trazer meu histórico do Microsoft Money ou do Quicken?", a: `Sim: cada conta, categoria e lançamento. Veja <a href="#/help/move-in">Trazer tudo de outro programa</a>.` },
    { q: "Como vejo o tour de novo?", a: `Escolha <b>Fazer o tour</b> no topo desta página de Ajuda.` },
    { q: "Como removo os dados de exemplo, ou começo do zero?", a: `Enquanto os dados de exemplo estiverem em uso, uma barra no
      topo de cada página oferece <b>Começar do zero com meu próprio dinheiro</b> (se você já adicionou ou mudou algo, também pede o nome do ambiente). Depois, um proprietário pode começar um ambiente
      do zero em Configurações → Seus dados (digitando o nome para confirmar): saem as contas, lançamentos, a agenda, o orçamento e
      os recibos; pessoas, logins, configurações de backup e outros ambientes ficam, e uma cópia do que havia fica guardada na
      pasta de dados do MoneyThistle.` },
    { q: "Como mantenho o valor de um investimento em dia?", a: `O MoneyThistle não busca valores. Abra a conta e escolha
      <b>Atualizar valor</b>, e digite quanto vale numa data pelo extrato ou pelo site: esse próprio valor fica registrado para essa
      data (um retrato), fora dos orçamentos e dos relatórios de gastos. Registrar de novo a mesma data o substitui. A conta vale o seu último
      valor por data, seja qual for a ordem em que você digitou, então um valor esquecido do mês passado pode ser incluído depois sem
      desequilibrar nada; o registro mostra quanto cada valor mudou, calculado na hora de mostrar. Um valor é para hoje ou antes. Contas de investimento e aposentadoria lembram
      todo mês (junto às faturas dos cartões); desligue, ou ligue para um bem como uma casa, nos detalhes da conta.` },
    { q: "Por que não consigo digitar um sinal de menos num valor?", a: `Valores são valores: digite só o número (de um número colado
      saem os sinais e símbolos). O sentido vem do que você escolhe: Saque ou Depósito, uma conta ou um depósito, para onde vai uma
      transferência. Para uma fatura de cartão que mostra crédito (uma devolução maior do que você deve), marque <b>A meu favor</b>: o
      cartão fica exatamente nesse crédito. Importar um arquivo do banco é diferente: os sinais do arquivo são lidos como o banco escreveu.` },
    { q: "Em que fuso horário ficam os horários?", a: `Os horários (backups, o histórico de alterações, quando algo foi incluído) ficam
      guardados em UTC e aparecem no seu próprio fuso, com o nome dele. Escolha o seu em Configurações → Idioma, dinheiro e datas; ele começa
      como o escolhido para todos aqui (um administrador pode definir), ou então o deste MoneyThistle. Datas não são horários: o que vence
      hoje, o mês do orçamento e os lançamentos automáticos seguem o relógio deste MoneyThistle, o mesmo para todos.` },
    { q: "Como mostro minha casa (ou meu carro) com o financiamento (ou o empréstimo)?", a: `Crie uma conta do tipo <b>Asset</b>
      (bem): o formulário pergunta <i>Que tipo de bem?</i> (imóvel, veículo, outro bem físico, financeiro ou intangível) e o <i>Valor
      atual</i>. Um bem físico guarda uma página de referência (um anúncio, por exemplo) em vez de um banco; os valores são digitados
      com <b>Atualizar valor</b>. Depois vincule: um bem novo pergunta <i>Há um empréstimo associado a este bem?</i> (um que você
      tem, ou criado logo depois), e o formulário de um empréstimo ou linha de crédito pergunta <i>Há um bem vinculado?</i> (nenhum,
      um que você tem, ou um novo criado junto). Vários empréstimos podem estar sobre um bem (um financiamento e um crédito com
      garantia da casa, um refinanciamento); um empréstimo está sobre um bem no máximo. O bem então mostra o que se deve sobre ele e o
      seu <b>patrimônio</b> (o valor menos isso) nas listas de contas. Vincule ou desvincule depois pelas configurações de qualquer um
      dos dois: desvincular só tira o vínculo. Os vínculos não mudam nenhum total: o patrimônio líquido é o mesmo. Um empréstimo e o
      seu bem ficam no mesmo ambiente, e o patrimônio só aparece na mesma moeda.` },
    { q: "Vendi meu carro (ou dei na troca): como registro?", a: `Abra a conta dele e escolha <b>Vender…</b>. Digite a data e o preço, depois diga para onde foi o dinheiro:
      para uma conta, para um empréstimo ou linha de crédito, ou para o que você está comprando. Os valores devem somar o preço. O valor do carro passa para o preço de venda e depois
      para zero, a conta dele é fechada e a diferença não conta como gasto. Marque <b>Estou comprando algo com ele</b> para adicionar o novo bem e o empréstimo dele no mesmo
      passo, incluindo o que você ainda deve do empréstimo antigo, se quiser. Um empréstimo que não foi quitado continua aberto. Para ver ou corrigir a venda depois, escolha
      <b>Abrir a venda</b> na conta do carro ou em qualquer lançamento que a venda fez. Ali você também pode excluí-la:
      tudo o que a venda fez é desfeito, a menos que uma conta criada por ela tenha sido usada depois.` },
    { q: "Estou comprando algo com um empréstimo: o MoneyThistle calcula o empréstimo?", a: `Sim. No formulário de um empréstimo novo escolha <b>Criar um bem
      novo agora…</b> e, em <i>Quanto custou</i>, <b>Um só preço total</b> (o bem vale tudo isso) ou <b>O preço, e cada taxa</b> (o bem vale o seu preço;
      cada taxa entra só no empréstimo e conta como gasto na categoria dela). Adicione uma entrada, e o que você ainda deve de um empréstimo ou linha de crédito
      antigo se o novo o assumir: o antigo fecha em zero e o valor tem a sua própria linha no novo. O formulário mostra, linha por linha, com quanto o novo
      empréstimo começa, antes de salvar.` },
    { q: "A partir de quando um empréstimo conta?", a: `A partir da <b>Data de início</b> do formulário dele: o empréstimo conta nos saldos, no patrimônio líquido e no valor líquido do bem a partir desse dia, que pode ser o dia em que você o fez, hoje, ou uma data de assinatura ainda por vir.` },
    { q: "Posso ver o que um pagamento extra faria no meu empréstimo?", a: `Sim. Abra a conta do empréstimo e escolha <b>E se…</b> no cartão Empréstimo, ou abra o
      <b>Explorador de pagamentos extras</b> em Ferramentas. Experimente um pagamento extra no principal uma vez, um extra em cada pagamento,
      um extra repetido (todo ano, por exemplo), ou pagar duas vezes por mês ou a cada duas semanas em vez de mensalmente. Mostra quando seria quitado e quanto de juros
      custaria, ao lado de como está agora. Nada é salvo; pergunte ao seu credor antes de mudar a forma de pagar. Para calcular
      um empréstimo que você ainda não tem, como quanto carro um pagamento mensal pode comprar, use a <b>Calculadora de
      empréstimo</b> em Ferramentas (ou a que fica abaixo da lista de contas na página Contas); <b>Criar este empréstimo…</b> começa um novo a partir dela.` },
    { q: "O que é a xícara de café?", a: `O MoneyThistle é gratuito. A xícara pequena no topo e a linha no rodapé da página levam à
      página Buy Me a Coffee do autor, para quem quiser contribuir; nada é esperado, e nada é enviado para lá a menos que
      você clique. Para ocultá-las só para você, desmarque em Configurações → Aparência → Xícara de café; um administrador
      também pode ocultá-las para todos.` },
    { q: "Onde mudo a conta que paga um cartão de crédito?", a: `Em qualquer um dos dois lugares: os <b>Detalhes da conta</b> do cartão
      (Pagar com), ou o pagamento dele em <b>Contas e depósitos</b> (abra e mude a conta, o valor ou a data). Um acompanha o
      outro. Um pagamento que ficou para trás ao mover um cartão ou uma conta entre ambientes é retomado pelo cartão na próxima
      vez que os detalhes dele forem salvos: nunca fica um segundo.` },
  ],
  terms: [
    { term: "Conta", def: "Um lugar onde há dinheiro guardado ou devido: conta corrente, poupança, cartão de crédito, empréstimo, investimento." },
    { term: "Extrato", def: "A lista de lançamentos de uma conta com o saldo corrente, como um talão de cheques." },
    { term: "Lançamento", def: "Uma linha no extrato: dinheiro entrando ou saindo numa data." },
    { term: "Favorecido", def: "Para quem você pagou ou quem pagou você." },
    { term: "Categoria", def: "Para que foi o dinheiro (Supermercado, Aluguel) ou de onde veio (Salário). Categorias principais podem ter subcategorias." },
    { term: "Relacionado a impostos", def: "Uma categoria cujos lançamentos entram no relatório fiscal de fim de ano. Defina em Categorias." },
    { term: "Transferência (mover)", def: "Dinheiro passando entre duas contas suas: um lançamento em cada extrato, mantidos juntos." },
    { term: "Dividido", def: "Um pagamento feito de partes em categorias ou contas diferentes, como um pagamento de empréstimo (principal, juros, caução) ou um holerite." },
    { term: "Compensado (C)", def: "Seu banco já processou o lançamento." },
    { term: "Conciliado (R)", def: "O lançamento foi conferido com um extrato do banco em Conciliar a conta." },
    { term: "Item agendado", def: "Uma conta, depósito, transferência ou pagamento em Contas e depósitos que se repete." },
    { term: "Automático ⟳", def: "Um item agendado que acontece sozinho; com 'lançar para mim', o MoneyThistle o registra na data." },
    { term: "Saldo da fatura", def: "O que a fatura de um cartão diz que você deve na data de fechamento." },
    { term: "Dia de fechamento / vencimento", def: "O dia em que a fatura de um cartão fecha e o dia em que o pagamento vence. 31 quer dizer o último dia do mês." },
    { term: "Salário bruto", def: "Salário antes dos impostos e descontos." },
    { term: "Salário líquido", def: "O que chega na sua conta depois dos impostos e descontos." },
    { term: "Desconto antes dos impostos", def: "Tirado do salário antes do imposto de renda, como um 401(k), uma HSA pela folha ou um plano de saúde. Reduz o salário tributável (W-2 quadro 1)." },
    { term: "HSA", def: "Conta de poupança para saúde (EUA): dinheiro para despesas médicas com vantagens fiscais, até um limite anual somando todas as suas HSAs." },
    { term: "Ambiente", def: "Um grupo separado de contas (Pessoal, Empresa…) que só os membros veem." },
    { term: "Conta compartilhada", def: "Uma conta mostrada também em outro ambiente: um extrato e um saldo vistos nos dois." },
    { term: "Patrimônio líquido", def: "Tudo o que você tem menos tudo o que deve." },
    { term: "Previsão", def: "Saldos projetados a partir de hoje usando a sua agenda (Relatórios → Previsão)." },
    { term: "WebDAV", def: "Um jeito padrão de guardar arquivos num servidor; o Nextcloud usa. Serve para os backups." },
    { term: "Tailscale", def: "Uma rede privada entre os seus próprios dispositivos, para um celular longe de casa alcançar o MoneyThistle sem expô-lo à internet." },
  ],
});
