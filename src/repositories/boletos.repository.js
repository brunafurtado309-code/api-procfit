// Financeiro > Contas a receber > Boletos e prazos (dez/2026).
// Uma linha por TÍTULO (parcela) de cada pedido que tem boleto, com todas as datas do título e
// quem mexeu nele. Mesmo jeito do Follow-up de pedidos (a tela filtra e pagina sem ir ao banco).
//
// Como a lista é montada:
//   1. #B  = os boletos do recorte (cliente, sem recebível de cartão), pela data de vencimento ATUAL.
//   2. #P  = os pedidos desses boletos (direto no título, pela nota fiscal ou pelo nome "nota/parcela"
//            do título gerado no acerto de despacho ou na renegociação).
//   3. #NF + titulos-pedidos.js = TODOS os títulos de cada pedido, pela MESMA regra do Follow-up e do
//            Faturamento (#TPV). Entra também o que não é boleto (ex.: parte paga em PIX), para a tela
//            mostrar o pedido inteiro. Boleto sem pedido achado entra sozinho.
//   4. Cada título com: saldo, recebido, a 1ª e a última prorrogação (PRORROGACOES_RECEBER_TITULOS:
//      VENCIMENTO -> VENCIMENTO_NOVO, com quem e quando) e a última baixa (onde, forma e quem).
//
// Datas do título (dez/2026, validado com 200 títulos prorrogados): quando o financeiro prorroga, o
// PROCFIT grava a data nova no próprio TITULOS_RECEBER.VENCIMENTO. Então:
//   venc_atual    = TITULOS_RECEBER.VENCIMENTO (a data que vale)
//   venc_original = o VENCIMENTO (antigo) da PRIMEIRA prorrogação; sem prorrogação, o próprio atual
// "Hoje" vem da API no horário de Brasília (@hoje -> @hj): o banco pode estar em outro fuso.

const { sql, getPool } = require('../config/db');
const { TITULOS_SEM_BAIXAS, TAB_NOTA_FISCAL, TAB_RENEGOCIACAO, TAB_ACERTO_DESPACHO } = require('./titulos-pedidos');

const NOME_USUARIO = (alias) => `COALESCE(NULLIF(LTRIM(RTRIM(${alias}.NOME)), ''), LTRIM(RTRIM(${alias}.LOGIN)))`;

const FORMA = (coluna) => `CASE ${coluna}
    WHEN 0 THEN 'Carteira'  WHEN 1 THEN 'Boleto'   WHEN 2 THEN 'Depósito'
    WHEN 3 THEN 'Cheque'    WHEN 4 THEN 'Dinheiro' WHEN 5 THEN 'Débito em conta'
    WHEN 6 THEN 'Cartão crédito' WHEN 7 THEN 'Promissória' WHEN 8 THEN 'Vale'
    WHEN 9 THEN 'Devolução' WHEN 11 THEN 'PIX'     WHEN 12 THEN 'Cartão débito'
    WHEN 13 THEN 'Convênio' ELSE CASE WHEN ${coluna} IS NULL THEN NULL ELSE CONCAT('Forma ', ${coluna}) END END`;

// Onde a baixa foi feita (a mesma tradução do Follow-up e das Notas canceladas)
const ONDE_BAIXOU = `CASE WHEN TX.TAB_MASTER_ORIGEM = 668401 AND ISNULL(RB.FORM_ORIGEM, 0) = 456558
          THEN 'Acerto de despacho (PIX, em Bancos por títulos)'
        WHEN TX.TAB_MASTER_ORIGEM = 668401 THEN 'Bancos por títulos'
        WHEN TX.TAB_MASTER_ORIGEM = 356928 THEN 'Caixa'
        WHEN TX.TAB_MASTER_ORIGEM = 249008 THEN 'Cofre da loja'
        WHEN TX.TAB_MASTER_ORIGEM = 455510 THEN 'Retorno de despacho'
        ELSE CONCAT('Tela ', TX.TAB_MASTER_ORIGEM) END`;

// As telas do PROCFIT que fazem a baixa (para achar quem baixou)
const JUNCOES_BAIXA = `
    LEFT JOIN RECEBIMENTOS_BANCOS RB WITH (NOLOCK) ON TX.TAB_MASTER_ORIGEM = 668401 AND RB.RECEBIMENTO_BANCO = TX.REG_MASTER_ORIGEM
    LEFT JOIN RECEBIMENTOS_CAIXA RC WITH (NOLOCK) ON TX.TAB_MASTER_ORIGEM = 356928 AND RC.RECEBIMENTO_CAIXA = TX.REG_MASTER_ORIGEM
    LEFT JOIN COFRES_LOJAS_LANCAMENTOS CF WITH (NOLOCK) ON TX.TAB_MASTER_ORIGEM = 249008 AND CF.COFRE_LANCAMENTO = TX.REG_MASTER_ORIGEM
    LEFT JOIN RECEBIMENTOS_FATURAMENTO_DESPACHO_DETALHES DT WITH (NOLOCK)
      ON TX.TAB_MASTER_ORIGEM = 455510 AND DT.RECEBIMENTO_FATURAMENTO_DESPACHO_DETALHE = TX.REG_MASTER_ORIGEM
    LEFT JOIN RECEBIMENTOS_FATURAMENTO_DESPACHO RD WITH (NOLOCK) ON RD.RECEBIMENTO_FATURAMENTO_DESPACHO = DT.RECEBIMENTO_FATURAMENTO_DESPACHO
    LEFT JOIN USUARIOS BU WITH (NOLOCK) ON BU.USUARIO = COALESCE(RB.USUARIO_LOGADO, RC.USUARIO_LOGADO, CF.USUARIO_LOGADO, RD.USUARIO_LOGADO)`;

const NAO_E_CARTAO = (alias) => `NOT EXISTS (SELECT 1 FROM ADQUIRENTES A WITH (NOLOCK)
                    WHERE A.ENTIDADE = ${alias}.ENTIDADE AND A.ENTIDADE > 1)`;

const CONSULTA = `
  SET NOCOUNT ON;
  DECLARE @hj date = CAST(@hoje AS date);
  IF OBJECT_ID('tempdb..#B') IS NOT NULL DROP TABLE #B;
  IF OBJECT_ID('tempdb..#BP') IS NOT NULL DROP TABLE #BP;
  IF OBJECT_ID('tempdb..#P') IS NOT NULL DROP TABLE #P;
  IF OBJECT_ID('tempdb..#NF') IS NOT NULL DROP TABLE #NF;
  IF OBJECT_ID('tempdb..#TL') IS NOT NULL DROP TABLE #TL;
  IF OBJECT_ID('tempdb..#L') IS NOT NULL DROP TABLE #L;

  -- 1. Boletos do recorte (forma "todas": qualquer forma a prazo, menos cartão)
  SELECT T.TITULO_RECEBER, T.EMPRESA, T.ENTIDADE, T.PEDIDO_PREVENDA, T.TAB_MASTER_ORIGEM,
         T.REG_MASTER_ORIGEM, LTRIM(RTRIM(T.TITULO)) AS TITULO
  INTO #B
  FROM TITULOS_RECEBER T WITH (NOLOCK)
  WHERE (@empresa IS NULL OR T.EMPRESA = @empresa)
    AND ((@forma = 'todas' AND ISNULL(T.MODALIDADE, -1) NOT IN (6, 12)) OR T.MODALIDADE = 1)
    AND (@inicio IS NULL OR T.VENCIMENTO >= @inicio)
    AND (@fim IS NULL OR T.VENCIMENTO < DATEADD(day, 1, CAST(@fim AS date)))
    AND ${NAO_E_CARTAO('T')}
    -- "Em aberto" (padrão): só os boletos com saldo. Deixa a consulta leve: os pedidos são só os
    -- que ainda têm boleto a receber (os títulos já pagos desses pedidos entram depois, no passo 4)
    -- (título sem nenhuma transação: o saldo é o próprio valor, como no resto do painel)
    AND (@mostrar = 'todos' OR ISNULL((
      SELECT SUM(ISNULL(TX.CREDITO, 0)) - SUM(ISNULL(TX.DEBITO, 0))
      FROM TITULOS_RECEBER_TRANSACOES TX WITH (NOLOCK)
      WHERE TX.TITULO_RECEBER = T.TITULO_RECEBER), T.VALOR) > 0.009)
  OPTION (RECOMPILE);
  CREATE CLUSTERED INDEX IX_B ON #B (TITULO_RECEBER);

  -- 2. O pedido de cada boleto
  SELECT DISTINCT X.TITULO_RECEBER, X.pedido
  INTO #BP
  FROM (
    SELECT B.TITULO_RECEBER, NULLIF(B.PEDIDO_PREVENDA, 0) AS pedido FROM #B B
    UNION ALL
    SELECT B.TITULO_RECEBER, COALESCE(NULLIF(N.PEDIDO_VENDA, 0), TRY_CAST(LTRIM(RTRIM(N.PEDIDO_CLIENTE)) AS numeric(18, 0)))
    FROM #B B
    JOIN NF_FATURAMENTO N WITH (NOLOCK)
      ON B.TAB_MASTER_ORIGEM = ${TAB_NOTA_FISCAL} AND N.NF_FATURAMENTO = B.REG_MASTER_ORIGEM
    UNION ALL
    -- Acerto de despacho e renegociação: "nota/parcela" da MESMA loja e do MESMO cliente
    SELECT B.TITULO_RECEBER, P.PEDIDO_PREVENDA
    FROM #B B
    JOIN NF_FATURAMENTO N WITH (NOLOCK)
      ON B.TAB_MASTER_ORIGEM IN (${TAB_ACERTO_DESPACHO}, ${TAB_RENEGOCIACAO})
     AND CHARINDEX('/', B.TITULO) > 1
     AND N.NF_NUMERO = TRY_CAST(LEFT(B.TITULO, CHARINDEX('/', B.TITULO) - 1) AS bigint)
     AND N.EMPRESA = B.EMPRESA
    JOIN PEDIDOS_PREVENDAS P WITH (NOLOCK)
      ON P.PEDIDO_PREVENDA = COALESCE(NULLIF(N.PEDIDO_VENDA, 0), TRY_CAST(LTRIM(RTRIM(N.PEDIDO_CLIENTE)) AS numeric(18, 0)))
     AND P.CLIENTE = B.ENTIDADE
  ) X
  WHERE X.pedido IS NOT NULL;

  -- 3. Os pedidos e as notas válidas deles (o que a regra única #TPV precisa)
  SELECT P.PEDIDO_PREVENDA, P.EMPRESA, P.DATA_HORA, P.CLIENTE, P.VENDEDOR
  INTO #P
  FROM PEDIDOS_PREVENDAS P WITH (NOLOCK)
  WHERE P.PEDIDO_PREVENDA IN (SELECT pedido FROM #BP);
  CREATE CLUSTERED INDEX IX_P ON #P (PEDIDO_PREVENDA);

  DECLARE @desde date = (SELECT CAST(MIN(DATA_HORA) AS date) FROM #P);

  SELECT X.pedido, X.NF_NUMERO, X.NF_FATURAMENTO,
         ROW_NUMBER() OVER (PARTITION BY X.pedido ORDER BY X.NF_FATURAMENTO DESC) AS ordem
  INTO #NF
  FROM (
    SELECT N.PEDIDO_VENDA AS pedido, N.NF_NUMERO, N.NF_FATURAMENTO
    FROM NF_FATURAMENTO N WITH (NOLOCK)
    JOIN #P PP ON PP.PEDIDO_PREVENDA = N.PEDIDO_VENDA
    UNION
    SELECT C.pedido, C.NF_NUMERO, C.NF_FATURAMENTO
    FROM (
      SELECT TRY_CAST(LTRIM(RTRIM(N.PEDIDO_CLIENTE)) AS numeric(18, 0)) AS pedido, N.NF_NUMERO, N.NF_FATURAMENTO
      FROM NF_FATURAMENTO N WITH (NOLOCK)
      WHERE N.MOVIMENTO >= @desde AND N.PEDIDO_CLIENTE IS NOT NULL
    ) C
    JOIN #P PP ON PP.PEDIDO_PREVENDA = C.pedido
  ) X
  -- Nota cancelada na SEFAZ não conta (como no Follow-up)
  WHERE NOT EXISTS (SELECT 1 FROM CANCELAMENTOS_NOTAS_FISCAIS NC WITH (NOLOCK)
                    WHERE NC.TIPO = 1 AND NC.CHAVE = X.NF_FATURAMENTO AND NC.PROTOCOLO IS NOT NULL);
  CREATE CLUSTERED INDEX IX_NF ON #NF (pedido, ordem);

  ${TITULOS_SEM_BAIXAS}

  -- 4. Títulos da lista: todos os títulos dos pedidos (#TPV) + os boletos do recorte que a regra
  --    única não ligou a um pedido (com o pedido achado no passo 2, se houver)
  SELECT DISTINCT TITULO_RECEBER, pedido
  INTO #TL
  FROM (
    SELECT TITULO_RECEBER, pedido FROM #TPV
    UNION ALL
    SELECT B.TITULO_RECEBER,
           (SELECT MIN(BP.pedido) FROM #BP BP JOIN #P PP ON PP.PEDIDO_PREVENDA = BP.pedido
            WHERE BP.TITULO_RECEBER = B.TITULO_RECEBER)
    FROM #B B
    WHERE NOT EXISTS (SELECT 1 FROM #TPV V WHERE V.TITULO_RECEBER = B.TITULO_RECEBER)
  ) X;

  -- Cada título com saldo, datas, prorrogações e última baixa
  SELECT
    TL.TITULO_RECEBER                                   AS id,
    TL.pedido                                           AS pedido,
    T.EMPRESA                                           AS empresa,
    CONVERT(varchar(10), P.DATA_HORA, 23)               AS pedido_dia,
    LTRIM(RTRIM(V.NOME))                                AS vendedor,
    T.ENTIDADE                                          AS cod_cliente,
    LTRIM(RTRIM(E.NOME))                                AS cliente,
    LTRIM(RTRIM(T.TITULO))                              AS titulo,
    NF.NF_NUMERO                                        AS nota,
    T.MODALIDADE                                        AS forma_id,
    ${FORMA('T.MODALIDADE')}                            AS forma,
    CASE T.TAB_MASTER_ORIGEM
      WHEN ${TAB_NOTA_FISCAL} THEN 'Nota fiscal'
      WHEN ${TAB_ACERTO_DESPACHO} THEN 'Acerto de despacho'
      WHEN ${TAB_RENEGOCIACAO} THEN 'Renegociação'
      WHEN 999999 THEN 'Carga inicial'
      ELSE CONCAT('Tela ', T.TAB_MASTER_ORIGEM) END     AS origem,
    ROW_NUMBER() OVER (PARTITION BY T.EMPRESA, T.ENTIDADE, T.TAB_MASTER_ORIGEM, T.REG_MASTER_ORIGEM, T.MODALIDADE
                       ORDER BY T.VENCIMENTO, T.TITULO_RECEBER) AS parcela_num,
    COUNT(*)     OVER (PARTITION BY T.EMPRESA, T.ENTIDADE, T.TAB_MASTER_ORIGEM, T.REG_MASTER_ORIGEM, T.MODALIDADE)
                                                        AS parcela_total,
    CONVERT(varchar(10), T.EMISSAO, 23)                 AS emissao,
    CONVERT(varchar(10), COALESCE(PR1.VENCIMENTO, T.VENCIMENTO), 23) AS venc_original,
    CONVERT(varchar(10), T.VENCIMENTO, 23)              AS venc_atual,
    DATEDIFF(day, T.EMISSAO, T.VENCIMENTO)              AS prazo_dias,
    ISNULL(PRQ.qtd, 0)                                  AS prorrogacoes,
    CONVERT(varchar(19), PRU.DATA_HORA, 126)            AS prorrogado_em,
    PRU.usuario                                         AS prorrogado_por,
    LTRIM(RTRIM(PRU.MOTIVO))                            AS motivo,
    T.VALOR                                             AS valor,
    ISNULL(S.recebido, 0)                               AS recebido,
    ISNULL(S.descontos, 0)                              AS descontos,
    ISNULL(S.juros, 0)                                  AS juros,
    ISNULL(S.pendente, T.VALOR)                         AS saldo,
    CONVERT(varchar(10), BX.DATA, 23)                   AS baixa_dia,
    BX.onde                                             AS baixa_onde,
    BX.forma                                            AS baixa_forma,
    BX.usuario                                          AS baixa_por,
    CASE
      WHEN ISNULL(S.pendente, T.VALOR) <= 0.009 AND ISNULL(S.recebido, 0) > 0.009 THEN 'Pago'
      WHEN ISNULL(S.pendente, T.VALOR) <= 0.009                                    THEN 'Quitado sem recebimento'
      WHEN T.VENCIMENTO < @hj AND ISNULL(S.recebido, 0) > 0.009                  THEN 'Atrasado, pago em parte'
      WHEN T.VENCIMENTO < @hj                                                    THEN 'Atrasado'
      WHEN CAST(T.VENCIMENTO AS date) = @hj                                      THEN 'Vence hoje'
      WHEN ISNULL(S.recebido, 0) > 0.009                                           THEN 'A vencer, pago em parte'
      ELSE                                                                              'A vencer'
    END                                                 AS situacao,
    CASE WHEN ISNULL(S.pendente, T.VALOR) > 0.009 AND T.VENCIMENTO < @hj
         THEN DATEDIFF(day, T.VENCIMENTO, @hj) END    AS dias_atraso
  INTO #L
  FROM #TL TL
  JOIN TITULOS_RECEBER T WITH (NOLOCK) ON T.TITULO_RECEBER = TL.TITULO_RECEBER
  LEFT JOIN #P P ON P.PEDIDO_PREVENDA = TL.pedido
  LEFT JOIN VENDEDORES V WITH (NOLOCK) ON V.VENDEDOR = P.VENDEDOR
  LEFT JOIN ENTIDADES E WITH (NOLOCK) ON E.ENTIDADE = T.ENTIDADE
  LEFT JOIN #NF NF ON NF.pedido = TL.pedido AND NF.ordem = 1
  OUTER APPLY (
    SELECT SUM(ISNULL(TX.CREDITO, 0)) - SUM(ISNULL(TX.DEBITO, 0)) AS pendente,
           SUM(CASE WHEN TX.TRANSACAO_FINANCEIRA = 12 THEN ISNULL(TX.DEBITO, 0) ELSE 0 END) AS recebido,
           SUM(CASE WHEN TX.TRANSACAO_FINANCEIRA IN (16, 17) THEN ISNULL(TX.DEBITO, 0) ELSE 0 END) AS descontos,
           SUM(CASE WHEN TX.TRANSACAO_FINANCEIRA IN (18, 19) THEN ISNULL(TX.CREDITO, 0) ELSE 0 END) AS juros
    FROM TITULOS_RECEBER_TRANSACOES TX WITH (NOLOCK)
    WHERE TX.TITULO_RECEBER = TL.TITULO_RECEBER
  ) S
  -- Prorrogações que mudaram a data: quantas, a primeira (data original) e a última (quem e quando)
  OUTER APPLY (
    SELECT COUNT(*) AS qtd FROM PRORROGACOES_RECEBER_TITULOS PT WITH (NOLOCK)
    WHERE PT.TITULO_RECEBER = TL.TITULO_RECEBER AND PT.VENCIMENTO_NOVO IS NOT NULL AND PT.VENCIMENTO_NOVO <> PT.VENCIMENTO
  ) PRQ
  OUTER APPLY (
    SELECT TOP 1 PT.VENCIMENTO
    FROM PRORROGACOES_RECEBER_TITULOS PT WITH (NOLOCK)
    JOIN PRORROGACOES_RECEBER PR WITH (NOLOCK) ON PR.PRORROGACAO_RECEBER = PT.PRORROGACAO_RECEBER
    WHERE PT.TITULO_RECEBER = TL.TITULO_RECEBER AND PT.VENCIMENTO_NOVO IS NOT NULL AND PT.VENCIMENTO_NOVO <> PT.VENCIMENTO
    ORDER BY PR.DATA_HORA, PT.PRORROGACAO_RECEBER_TITULO
  ) PR1
  OUTER APPLY (
    SELECT TOP 1 PR.DATA_HORA, PT.MOTIVO, ${NOME_USUARIO('PU')} AS usuario
    FROM PRORROGACOES_RECEBER_TITULOS PT WITH (NOLOCK)
    JOIN PRORROGACOES_RECEBER PR WITH (NOLOCK) ON PR.PRORROGACAO_RECEBER = PT.PRORROGACAO_RECEBER
    LEFT JOIN USUARIOS PU WITH (NOLOCK) ON PU.USUARIO = PR.USUARIO_LOGADO
    WHERE PT.TITULO_RECEBER = TL.TITULO_RECEBER AND PT.VENCIMENTO_NOVO IS NOT NULL AND PT.VENCIMENTO_NOVO <> PT.VENCIMENTO
    ORDER BY PR.DATA_HORA DESC, PT.PRORROGACAO_RECEBER_TITULO DESC
  ) PRU
  -- Última baixa do título: quando, onde, forma e quem
  OUTER APPLY (
    SELECT TOP 1 TX.DATA, ${ONDE_BAIXOU} AS onde,
           ${FORMA('COALESCE(RB.MODALIDADE, RC.MODALIDADE, DT.MODALIDADE, T.MODALIDADE)')} AS forma,
           ${NOME_USUARIO('BU')} AS usuario
    FROM TITULOS_RECEBER_TRANSACOES TX WITH (NOLOCK)
    ${JUNCOES_BAIXA}
    WHERE TX.TITULO_RECEBER = TL.TITULO_RECEBER AND TX.TRANSACAO_FINANCEIRA = 12 AND ISNULL(TX.DEBITO, 0) > 0
    ORDER BY TX.DATA DESC, TX.REG_MASTER_ORIGEM DESC
  ) BX
  WHERE ${NAO_E_CARTAO('T')};

  -- "Em aberto": pedidos com algum título em aberto (com TODOS os títulos deles) e boletos
  -- sem pedido que estão em aberto
  SELECT TOP (@limite) L.*
  FROM #L L
  WHERE @mostrar = 'todos'
     OR (L.pedido IS NOT NULL AND EXISTS (SELECT 1 FROM #L A WHERE A.pedido = L.pedido AND A.saldo > 0.009))
     OR (L.pedido IS NULL AND L.saldo > 0.009)
  ORDER BY CASE WHEN L.pedido IS NULL THEN 1 ELSE 0 END, L.pedido DESC, L.venc_atual, L.titulo;
`;

async function lista(filtros, { limite = 20000 } = {}) {
  const pool = await getPool();
  const { recordset } = await pool.request()
    .input('empresa', sql.Int, filtros.empresa ?? null)
    .input('inicio', sql.VarChar(10), filtros.inicio ?? null)
    .input('fim', sql.VarChar(10), filtros.fim ?? null)
    .input('forma', sql.VarChar(10), filtros.forma)
    .input('mostrar', sql.VarChar(10), filtros.mostrar)
    .input('hoje', sql.VarChar(10), filtros.hoje)
    .input('limite', sql.Int, limite)
    .query(CONSULTA);
  return recordset;
}

// Tudo o que aconteceu com UM título: as prorrogações (data antiga -> nova, quem, quando, motivo)
// e o extrato (emissão, baixas, descontos, juros, cancelamento), com quem fez cada baixa.
const TRANSACOES = {
  1: 'Emissão (valor original)', 12: 'Recebimento (baixa)', 13: 'Cancelamento', 16: 'Abatimento',
  17: 'Desconto', 18: 'Juros', 19: 'Multa',
};

async function manutencao(id) {
  const pool = await getPool();
  const { recordsets } = await pool.request()
    .input('id', sql.BigInt, id)
    .query(`
      SET NOCOUNT ON;
      SELECT T.TITULO_RECEBER AS id, LTRIM(RTRIM(T.TITULO)) AS titulo, T.ENTIDADE AS cod_cliente,
             LTRIM(RTRIM(E.NOME)) AS cliente, T.VALOR AS valor,
             CONVERT(varchar(10), T.EMISSAO, 23) AS emissao, CONVERT(varchar(10), T.VENCIMENTO, 23) AS venc_atual
      FROM TITULOS_RECEBER T WITH (NOLOCK)
      LEFT JOIN ENTIDADES E WITH (NOLOCK) ON E.ENTIDADE = T.ENTIDADE
      WHERE T.TITULO_RECEBER = @id;

      SELECT CONVERT(varchar(19), PR.DATA_HORA, 126) AS quando, ${NOME_USUARIO('PU')} AS usuario,
             CONVERT(varchar(10), PT.VENCIMENTO, 23) AS venc_antes, CONVERT(varchar(10), PT.VENCIMENTO_NOVO, 23) AS venc_depois,
             DATEDIFF(day, PT.VENCIMENTO, PT.VENCIMENTO_NOVO) AS dias, LTRIM(RTRIM(PT.MOTIVO)) AS motivo
      FROM PRORROGACOES_RECEBER_TITULOS PT WITH (NOLOCK)
      JOIN PRORROGACOES_RECEBER PR WITH (NOLOCK) ON PR.PRORROGACAO_RECEBER = PT.PRORROGACAO_RECEBER
      LEFT JOIN USUARIOS PU WITH (NOLOCK) ON PU.USUARIO = PR.USUARIO_LOGADO
      WHERE PT.TITULO_RECEBER = @id
      ORDER BY PR.DATA_HORA, PT.PRORROGACAO_RECEBER_TITULO;

      SELECT CONVERT(varchar(10), TX.DATA, 23) AS dia, TX.TRANSACAO_FINANCEIRA AS transacao,
             ISNULL(TX.CREDITO, 0) AS credito, ISNULL(TX.DEBITO, 0) AS debito,
             CASE WHEN TX.TRANSACAO_FINANCEIRA = 12 THEN ${ONDE_BAIXOU} END AS onde,
             CASE WHEN TX.TRANSACAO_FINANCEIRA = 12
                  THEN ${FORMA('COALESCE(RB.MODALIDADE, RC.MODALIDADE, DT.MODALIDADE)')} END AS forma,
             ${NOME_USUARIO('BU')} AS usuario
      FROM TITULOS_RECEBER_TRANSACOES TX WITH (NOLOCK)
      ${JUNCOES_BAIXA}
      WHERE TX.TITULO_RECEBER = @id
      ORDER BY TX.DATA, TX.REG_MASTER_ORIGEM;
    `);
  const [titulo] = recordsets[0];
  if (!titulo) return null;
  return {
    titulo,
    prorrogacoes: recordsets[1],
    extrato: recordsets[2].map((x) => ({ ...x, tipo: TRANSACOES[x.transacao] ?? `Transação ${x.transacao}` })),
  };
}

module.exports = { lista, manutencao };
