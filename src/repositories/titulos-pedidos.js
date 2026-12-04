// TÍTULOS E SALDO DEVEDOR DE CADA PEDIDO: a regra ÚNICA do painel (dez/2026).
//
// Usada por todas as telas que mostram saldo de pedido, para um pedido nunca aparecer com um
// valor numa tela e outro valor em outra:
//   Faturamento > Pedidos e a janela do pedido (faturamento.repository.js, montarBase)
//   Financeiro > Follow-up de pedidos              (followup.repository.js, lê a #BASE)
//   Contas a receber / Visão geral: pedidos não pagos (financeiro.repository.js, pedidosPendentes)
//
// Precisa, antes dele, de duas tabelas temporárias:
//   #P   PEDIDO_PREVENDA, CLIENTE        (os pedidos)
//   #NF  pedido, NF_FATURAMENTO, NF_NUMERO (as notas VÁLIDAS de cada pedido)
// e deixa pronta a #TPS: uma linha por pedido com os títulos dele.
//
// Títulos do pedido (mesma ligação da tela Acerto de despachos, despachos.repository.js):
//   1. TITULOS_RECEBER.PEDIDO_PREVENDA = pedido
//   2. título da nota: TAB_MASTER_ORIGEM 753289 e REG_MASTER_ORIGEM = NF_FATURAMENTO da nota
//   3. título renegociado (650512) ou gerado no acerto de despacho (455510) da nota:
//      mesmo cliente e TITULO = "nº da nota/parcela"
// Título de cartão (entidade em ADQUIRENTES) NÃO é dívida do cliente: o cliente já pagou no cartão.
// Ele é contado à parte (titulos_cartao) e fica fora do saldo devedor, como no Contas a receber
// (que separa cliente x adquirente) e no Acerto de despachos.
//
// Saldo de cada título = créditos - débitos do extrato TITULOS_RECEBER_TRANSACOES; título sem
// nenhuma transação vale o valor dele. Recebido = transação 12 (baixa).
//
// Baixas do pedido (#TPB): a última baixa dos títulos do cliente, com QUEM baixou, ONDE (o formulário
// do PROCFIT), a FORMA e o valor, e o total baixado. Mesma tradução da tela Notas canceladas
// (notas-canceladas.repository.js): 668401 Bancos por títulos (com FORM_ORIGEM 456558 = acerto de
// despacho por PIX), 356928 Caixa, 249008 Cofre da loja, 455510 Retorno de despacho.

const TAB_NOTA_FISCAL = 753289;
const TAB_RENEGOCIACAO = 650512;
const TAB_ACERTO_DESPACHO = 455510;

// Parte 1: #TPV e #TPS (títulos e saldo de cada pedido)
const TITULOS_E_SALDO = `
  IF OBJECT_ID('tempdb..#TPV') IS NOT NULL DROP TABLE #TPV;
  IF OBJECT_ID('tempdb..#TPS') IS NOT NULL DROP TABLE #TPS;

  -- Títulos de cada pedido (as três ligações; UNION tira repetidos)
  SELECT X.pedido, X.TITULO_RECEBER
  INTO #TPV
  FROM (
    SELECT T.PEDIDO_PREVENDA AS pedido, T.TITULO_RECEBER
    FROM TITULOS_RECEBER T WITH (NOLOCK)
    JOIN #P PP ON PP.PEDIDO_PREVENDA = T.PEDIDO_PREVENDA
    UNION
    SELECT NF.pedido, T.TITULO_RECEBER
    FROM #NF NF
    JOIN TITULOS_RECEBER T WITH (NOLOCK)
      ON T.TAB_MASTER_ORIGEM = ${TAB_NOTA_FISCAL} AND T.REG_MASTER_ORIGEM = NF.NF_FATURAMENTO
    UNION
    SELECT NF.pedido, T.TITULO_RECEBER
    FROM #NF NF
    JOIN #P PP ON PP.PEDIDO_PREVENDA = NF.pedido
    JOIN TITULOS_RECEBER T WITH (NOLOCK)
      ON T.TAB_MASTER_ORIGEM IN (${TAB_RENEGOCIACAO}, ${TAB_ACERTO_DESPACHO})
     AND T.ENTIDADE = PP.CLIENTE
     AND LTRIM(RTRIM(T.TITULO)) LIKE CAST(CAST(NF.NF_NUMERO AS bigint) AS varchar(20)) + '/%'
  ) X;
  CREATE CLUSTERED INDEX IX_TPV ON #TPV (pedido);

  -- Um resumo por pedido: títulos do cliente (com saldo, recebido e boletos) e títulos de cartão
  SELECT TP.pedido,
         SUM(CASE WHEN AD.cartao = 0 THEN 1 ELSE 0 END)                                  AS titulos,
         SUM(CASE WHEN AD.cartao = 1 THEN 1 ELSE 0 END)                                  AS titulos_cartao,
         SUM(CASE WHEN AD.cartao = 0 THEN ISNULL(T.VALOR, 0) ELSE 0 END)                 AS valor_titulos,
         SUM(CASE WHEN AD.cartao = 0 THEN ISNULL(S.recebido, 0) ELSE 0 END)              AS recebido,
         SUM(CASE WHEN AD.cartao = 0 THEN ISNULL(S.pendente, T.VALOR) ELSE 0 END)        AS pendente,
         SUM(CASE WHEN AD.cartao = 0 AND ISNULL(S.pendente, T.VALOR) > 0.009 THEN 1 ELSE 0 END)
                                                                                         AS abertos,
         STRING_AGG(CASE WHEN AD.cartao = 0 AND ISNULL(S.pendente, T.VALOR) > 0.009
                         THEN LTRIM(RTRIM(T.TITULO)) END, ', ')                          AS numeros_abertos,
         MIN(CASE WHEN AD.cartao = 0 AND ISNULL(S.pendente, T.VALOR) > 0.009 THEN T.VENCIMENTO END)
                                                                                         AS vence_aberto,
         SUM(CASE WHEN AD.cartao = 0 AND T.MODALIDADE = 1 AND ISNULL(S.pendente, T.VALOR) > 0.009
                  THEN 1 ELSE 0 END)                                                     AS boletos_abertos,
         -- Vencimento mais antigo entre os boletos ainda em aberto (Follow-up: boleto vencido)
         MIN(CASE WHEN AD.cartao = 0 AND T.MODALIDADE = 1 AND ISNULL(S.pendente, T.VALOR) > 0.009
                  THEN T.VENCIMENTO END)                                                 AS boleto_vence,
         -- Último vencimento entre TODOS os boletos do pedido, pagos ou não (Follow-up: Cliente prazo).
         -- É a data que está no título hoje: quando o financeiro prorroga (tela Prorrogação de
         -- títulos), o PROCFIT grava a data nova no próprio TITULOS_RECEBER.VENCIMENTO (dez/2026).
         MAX(CASE WHEN AD.cartao = 0 AND T.MODALIDADE = 1 THEN T.VENCIMENTO END)          AS boleto_ultimo_vence
  INTO #TPS
  FROM #TPV TP
  JOIN TITULOS_RECEBER T WITH (NOLOCK) ON T.TITULO_RECEBER = TP.TITULO_RECEBER
  OUTER APPLY (
    SELECT SUM(ISNULL(TX.CREDITO, 0)) - SUM(ISNULL(TX.DEBITO, 0)) AS pendente,
           SUM(CASE WHEN TX.TRANSACAO_FINANCEIRA = 12 THEN ISNULL(TX.DEBITO, 0) ELSE 0 END) AS recebido
    FROM TITULOS_RECEBER_TRANSACOES TX WITH (NOLOCK)
    WHERE TX.TITULO_RECEBER = TP.TITULO_RECEBER
  ) S
  CROSS APPLY (
    SELECT CASE WHEN EXISTS (SELECT 1 FROM ADQUIRENTES A WITH (NOLOCK)
                             WHERE A.ENTIDADE = T.ENTIDADE AND A.ENTIDADE > 1)
                THEN 1 ELSE 0 END AS cartao
  ) AD
  GROUP BY TP.pedido;
  CREATE CLUSTERED INDEX IX_TPS ON #TPS (pedido);
`;

// Parte 2: #TPB (a última baixa de cada pedido). É a parte mais pesada; quem não mostra a baixa
// (o Follow-up de pedidos) usa só a parte 1: TITULOS_SEM_BAIXAS.
const BAIXAS_DOS_PEDIDOS = `
  -- Baixas dos títulos do cliente: a última de cada pedido, com quem, onde e a forma
  IF OBJECT_ID('tempdb..#TPB') IS NOT NULL DROP TABLE #TPB;
  SELECT pedido, baixas, total_baixado, dia, valor, onde, forma, usuario
  INTO #TPB
  FROM (
    SELECT TP.pedido,
           COUNT(*) OVER (PARTITION BY TP.pedido)                       AS baixas,
           SUM(ISNULL(TX.DEBITO, 0)) OVER (PARTITION BY TP.pedido)      AS total_baixado,
           ROW_NUMBER() OVER (PARTITION BY TP.pedido ORDER BY TX.DATA DESC, TX.REG_MASTER_ORIGEM DESC) AS ordem,
           CONVERT(varchar(10), TX.DATA, 23)                            AS dia,
           ISNULL(TX.DEBITO, 0)                                         AS valor,
           CASE WHEN TX.TAB_MASTER_ORIGEM = 668401 AND ISNULL(RB.FORM_ORIGEM, 0) = 456558
                  THEN 'Acerto de despacho (PIX, em Bancos por títulos)'
                WHEN TX.TAB_MASTER_ORIGEM = 668401 THEN 'Bancos por títulos'
                WHEN TX.TAB_MASTER_ORIGEM = 356928 THEN 'Caixa'
                WHEN TX.TAB_MASTER_ORIGEM = 249008 THEN 'Cofre da loja'
                WHEN TX.TAB_MASTER_ORIGEM = 455510 THEN 'Retorno de despacho'
                ELSE CONCAT('Tela ', TX.TAB_MASTER_ORIGEM) END          AS onde,
           CASE COALESCE(RB.MODALIDADE, RC.MODALIDADE, DT.MODALIDADE, T.MODALIDADE)
             WHEN 0 THEN 'Carteira'  WHEN 1 THEN 'Boleto'   WHEN 2 THEN 'Depósito'
             WHEN 3 THEN 'Cheque'    WHEN 4 THEN 'Dinheiro' WHEN 5 THEN 'Débito em conta'
             WHEN 6 THEN 'Cartão crédito' WHEN 7 THEN 'Promissória' WHEN 8 THEN 'Vale'
             WHEN 9 THEN 'Devolução' WHEN 11 THEN 'PIX'     WHEN 12 THEN 'Cartão débito'
             WHEN 13 THEN 'Convênio' ELSE NULL END                       AS forma,
           COALESCE(NULLIF(LTRIM(RTRIM(U.NOME)), ''), LTRIM(RTRIM(U.LOGIN))) AS usuario
    FROM #TPV TP
    JOIN TITULOS_RECEBER T WITH (NOLOCK) ON T.TITULO_RECEBER = TP.TITULO_RECEBER
    JOIN TITULOS_RECEBER_TRANSACOES TX WITH (NOLOCK) ON TX.TITULO_RECEBER = TP.TITULO_RECEBER
    LEFT JOIN RECEBIMENTOS_BANCOS RB WITH (NOLOCK) ON TX.TAB_MASTER_ORIGEM = 668401 AND RB.RECEBIMENTO_BANCO = TX.REG_MASTER_ORIGEM
    LEFT JOIN RECEBIMENTOS_CAIXA RC WITH (NOLOCK) ON TX.TAB_MASTER_ORIGEM = 356928 AND RC.RECEBIMENTO_CAIXA = TX.REG_MASTER_ORIGEM
    LEFT JOIN COFRES_LOJAS_LANCAMENTOS CF WITH (NOLOCK) ON TX.TAB_MASTER_ORIGEM = 249008 AND CF.COFRE_LANCAMENTO = TX.REG_MASTER_ORIGEM
    LEFT JOIN RECEBIMENTOS_FATURAMENTO_DESPACHO_DETALHES DT WITH (NOLOCK)
      ON TX.TAB_MASTER_ORIGEM = 455510 AND DT.RECEBIMENTO_FATURAMENTO_DESPACHO_DETALHE = TX.REG_MASTER_ORIGEM
    LEFT JOIN RECEBIMENTOS_FATURAMENTO_DESPACHO RD WITH (NOLOCK) ON RD.RECEBIMENTO_FATURAMENTO_DESPACHO = DT.RECEBIMENTO_FATURAMENTO_DESPACHO
    LEFT JOIN USUARIOS U WITH (NOLOCK) ON U.USUARIO = COALESCE(RB.USUARIO_LOGADO, RC.USUARIO_LOGADO, CF.USUARIO_LOGADO, RD.USUARIO_LOGADO)
    WHERE TX.TRANSACAO_FINANCEIRA = 12 AND ISNULL(TX.DEBITO, 0) > 0
      AND NOT EXISTS (SELECT 1 FROM ADQUIRENTES A WITH (NOLOCK) WHERE A.ENTIDADE = T.ENTIDADE AND A.ENTIDADE > 1)
  ) B
  WHERE ordem = 1;
  CREATE CLUSTERED INDEX IX_TPB ON #TPB (pedido);
`;

// Completo (#TPV, #TPS e #TPB): o que as telas já usavam. Sem as baixas: só #TPV e #TPS.
const TITULOS_DOS_PEDIDOS = TITULOS_E_SALDO + BAIXAS_DOS_PEDIDOS;
const TITULOS_SEM_BAIXAS = TITULOS_E_SALDO;

// Saldo devedor do pedido (o mesmo em todas as telas). Recebe os apelidos usados na consulta:
//   tps = linha da #TPS; cupom = coluna do cupom válido; nota = coluna da nota válida;
//   cancelado = condição de pedido cancelado; orcamento = condição de orçamento; valor = valor do pedido.
//   - com título do cliente: o saldo desses títulos;
//   - cancelado ou orçamento: zero;
//   - pago no caixa (cupom) ou no cartão (título de adquirente): zero;
//   - sem título nenhum: o valor do pedido (ainda não foi cobrado; é o que o Contas a receber soma
//     como "pedido sem título"). Isso vale com ou sem nota.
const saldoDevedor = ({ tps, cupom, cancelado, orcamento, valor }) => `
  CASE
    WHEN ISNULL(${tps}.titulos, 0) > 0         THEN ISNULL(${tps}.pendente, 0)
    WHEN ${cancelado}                          THEN 0
    WHEN ${orcamento}                          THEN 0
    WHEN ${cupom} IS NOT NULL                  THEN 0
    WHEN ISNULL(${tps}.titulos_cartao, 0) > 0  THEN 0
    ELSE ISNULL(${valor}, 0)
  END`;

module.exports = { TITULOS_DOS_PEDIDOS, TITULOS_SEM_BAIXAS, saldoDevedor, TAB_NOTA_FISCAL, TAB_RENEGOCIACAO, TAB_ACERTO_DESPACHO };
