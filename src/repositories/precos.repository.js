// Módulo TABELA DE PREÇOS.
//
// 1. lista()      código, produto, preço de varejo (tabela 1) e de atacado (tabela 4).
//                 Entram só os produtos com preço de varejo maior que zero (mesma regra da Logística:
//                 logistica.repository.js). O atacado só é mostrado para quem tem a permissão
//                 "Tabela de preços: atacado e histórico" (precos_historico) — quem decide é o service.
// 2. vendidos()   (dez/2026) só os produtos que JÁ FORAM VENDIDOS na loja, com o resumo do histórico.
//                 Não tem lista fixa: a consulta olha as vendas toda vez, então um produto que vende
//                 pela primeira vez aparece sozinho.
// 3. historico()  a ficha de um produto: resumo, mês a mês, dia da semana e as últimas devoluções.
//
// Regras das vendas (as mesmas do painel de vendas, vendas.repository.js):
//   - VENDAS_ANALITICAS, MOVIMENTO = data da venda; tipo 20 (importação de demanda) não é venda;
//   - CAIXA = tipos 1, 2, 9, 10, 18, 19 · DEVOLUÇÃO POR NOTA = 12, 13, 16 · DEVOLUÇÃO NO CAIXA = 14 ·
//     NOTA = os demais;
//   - cancelamento e devolução vêm como linhas NEGATIVAS. Por isso tudo é somado por DOCUMENTO
//     (cupom ou nota): um cupom só conta como venda se terminou com quantidade positiva (um cupom
//     cancelado inteiro some), e uma devolução só conta se terminou negativa;
//   - identificação do documento: caixa = EMPRESA + CAIXA + VENDA; nota = EMPRESA + DOCUMENTO_NUMERO +
//     SERIE_NF; devolução no caixa = REG_MASTER_ORIGEM; devolução por nota = a nota original
//     (DOCUMENTO_NUMERO + SERIE_NF).
// Período: desde 1º de janeiro do ano passado, a mesma base da Precificação (o PROCFIT começou depois
// disso, então pega o histórico inteiro do sistema). Vendas da época do e-gestor não estão neste banco.

const { sql, getPool } = require('../config/db');

const TABELA_VAREJO = 1;
const TABELA_ATACADO = 4;

// Dia da semana sem depender da configuração do banco: 1º/01/1900 foi segunda-feira,
// então 0 = segunda ... 6 = domingo.
const DIA_DA_SEMANA = "DATEDIFF(day, '19000101', D.dia) % 7";

async function lista() {
  const pool = await getPool();
  const { recordset } = await pool.request().query(`
    SELECT
      P.PRODUTO                                                                AS codigo,
      LTRIM(RTRIM(P.DESCRICAO))                                                AS produto,
      MAX(CASE WHEN PV.GRUPO_PRECO = ${TABELA_VAREJO}  THEN PV.PRECO_VENDA END) AS preco,
      MAX(CASE WHEN PV.GRUPO_PRECO = ${TABELA_ATACADO} THEN PV.PRECO_VENDA END) AS atacado
    FROM PRODUTOS_VENDAS PV WITH (NOLOCK)
    JOIN PRODUTOS P WITH (NOLOCK) ON P.PRODUTO = PV.PRODUTO
    WHERE PV.GRUPO_PRECO IN (${TABELA_VAREJO}, ${TABELA_ATACADO})
    GROUP BY P.PRODUTO, P.DESCRICAO
    HAVING MAX(CASE WHEN PV.GRUPO_PRECO = ${TABELA_VAREJO} THEN PV.PRECO_VENDA END) > 0
    ORDER BY LTRIM(RTRIM(P.DESCRICAO));
  `);
  return recordset;
}

// Bloco comum: cada DOCUMENTO (cupom, nota ou devolução) de cada produto, já somado.
// @empresa NULL = todas as lojas; @produto NULL = todos os produtos.
const DOCUMENTOS = `
  DECLARE @hoje date = CAST(GETDATE() AS date);
  DECLARE @desde date = DATEFROMPARTS(YEAR(@hoje) - 1, 1, 1);

  WITH ITENS AS (
    SELECT
      VA.PRODUTO,
      VA.EMPRESA,
      CAST(VA.MOVIMENTO AS date) AS dia,
      CASE
        WHEN VA.DOCUMENTO_TIPO = 14                     THEN 'DEV_CAIXA'
        WHEN VA.DOCUMENTO_TIPO IN (12, 13, 16)          THEN 'DEV_NOTA'
        WHEN VA.DOCUMENTO_TIPO IN (1, 2, 9, 10, 18, 19) THEN 'CAIXA'
        ELSE 'NOTA'
      END AS cat,
      CASE
        WHEN VA.DOCUMENTO_TIPO = 14
          THEN CONCAT('DC-', VA.EMPRESA, '-', VA.REG_MASTER_ORIGEM)
        WHEN VA.DOCUMENTO_TIPO IN (1, 2, 9, 10, 18, 19)
          THEN CONCAT('C-', VA.EMPRESA, '-', VA.CAIXA, '-', VA.VENDA)
        ELSE CONCAT(CASE WHEN VA.DOCUMENTO_TIPO IN (12, 13, 16) THEN 'DN-' ELSE 'N-' END,
                    VA.EMPRESA, '-', VA.DOCUMENTO_NUMERO, '-', VA.SERIE_NF)
      END AS doc,
      VA.DOCUMENTO_NUMERO AS numero,
      VA.QUANTIDADE,
      VA.VENDA_LIQUIDA
    FROM VENDAS_ANALITICAS VA WITH (NOLOCK)
    WHERE VA.MOVIMENTO >= @desde
      AND VA.MOVIMENTO < DATEADD(day, 1, @hoje)
      AND ISNULL(VA.DOCUMENTO_TIPO, 0) <> 20
      AND VA.PRODUTO IS NOT NULL
      AND (@empresa IS NULL OR VA.EMPRESA = @empresa)
      AND (@produto IS NULL OR VA.PRODUTO = @produto)
  ),
  DOCS AS (
    SELECT
      PRODUTO, EMPRESA, cat, doc,
      MIN(dia)           AS dia,
      MAX(numero)        AS numero,
      SUM(QUANTIDADE)    AS q,
      SUM(VENDA_LIQUIDA) AS v
    FROM ITENS
    GROUP BY PRODUTO, EMPRESA, cat, doc
  ),
  -- Só o que vale: venda que terminou positiva e devolução que terminou negativa
  D AS (
    SELECT * FROM DOCS
    WHERE (cat IN ('CAIXA', 'NOTA') AND q > 0)
       OR (cat IN ('DEV_CAIXA', 'DEV_NOTA') AND q < 0)
  )
`;

// Uma linha por produto já vendido: resumo das vendas e das devoluções
const RESUMO = `
  SELECT
    D.PRODUTO                                                               AS codigo,
    CONVERT(varchar(10), MIN(CASE WHEN D.cat IN ('CAIXA', 'NOTA') THEN D.dia END), 23) AS primeira_venda,
    CONVERT(varchar(10), MAX(CASE WHEN D.cat IN ('CAIXA', 'NOTA') THEN D.dia END), 23) AS ultima_venda,
    COUNT(DISTINCT CASE WHEN D.cat IN ('CAIXA', 'NOTA') THEN D.dia END)     AS dias_com_venda,
    SUM(CASE WHEN D.cat = 'CAIXA' THEN 1 ELSE 0 END)                        AS vendas_caixa,
    SUM(CASE WHEN D.cat = 'NOTA'  THEN 1 ELSE 0 END)                        AS vendas_nota,
    SUM(CASE WHEN D.cat = 'CAIXA' THEN D.q ELSE 0 END)                      AS qtd_caixa,
    SUM(CASE WHEN D.cat = 'NOTA'  THEN D.q ELSE 0 END)                      AS qtd_nota,
    SUM(CASE WHEN D.cat = 'CAIXA' THEN D.v ELSE 0 END)                      AS valor_caixa,
    SUM(CASE WHEN D.cat = 'NOTA'  THEN D.v ELSE 0 END)                      AS valor_nota,
    SUM(CASE WHEN D.cat = 'DEV_CAIXA' THEN 1 ELSE 0 END)                    AS devolucoes_caixa,
    SUM(CASE WHEN D.cat = 'DEV_NOTA'  THEN 1 ELSE 0 END)                    AS devolucoes_nota,
    -SUM(CASE WHEN D.cat = 'DEV_CAIXA' THEN D.q ELSE 0 END)                 AS qtd_dev_caixa,
    -SUM(CASE WHEN D.cat = 'DEV_NOTA'  THEN D.q ELSE 0 END)                 AS qtd_dev_nota,
    -SUM(CASE WHEN D.cat IN ('DEV_CAIXA', 'DEV_NOTA') THEN D.v ELSE 0 END)  AS valor_devolvido,
    CONVERT(varchar(10), MAX(CASE WHEN D.cat IN ('DEV_CAIXA', 'DEV_NOTA') THEN D.dia END), 23) AS ultima_devolucao
  FROM D
  GROUP BY D.PRODUTO
  HAVING SUM(CASE WHEN D.cat IN ('CAIXA', 'NOTA') THEN 1 ELSE 0 END) > 0
`;

const PRECOS_DO_PRODUTO = `
  SELECT
    PRODUTO,
    MAX(CASE WHEN GRUPO_PRECO = ${TABELA_VAREJO}  THEN PRECO_VENDA END) AS varejo,
    MAX(CASE WHEN GRUPO_PRECO = ${TABELA_ATACADO} THEN PRECO_VENDA END) AS atacado
  FROM PRODUTOS_VENDAS WITH (NOLOCK)
  WHERE GRUPO_PRECO IN (${TABELA_VAREJO}, ${TABELA_ATACADO})
  GROUP BY PRODUTO
`;

function pedido(pool, { empresa = null, produto = null }) {
  return pool.request()
    .input('empresa', sql.Int, empresa)
    .input('produto', sql.Int, produto);
}

async function vendidos({ empresa }) {
  const pool = await getPool();
  const { recordsets } = await pedido(pool, { empresa }).query(`
    SET NOCOUNT ON;
    ${DOCUMENTOS},
    R AS (${RESUMO})
    SELECT
      R.*,
      LTRIM(RTRIM(P.DESCRICAO)) AS produto,
      PR.varejo,
      PR.atacado
    FROM R
    JOIN PRODUTOS P WITH (NOLOCK) ON P.PRODUTO = R.codigo
    LEFT JOIN (${PRECOS_DO_PRODUTO}) PR ON PR.PRODUTO = R.codigo
    ORDER BY LTRIM(RTRIM(P.DESCRICAO));

    SELECT CONVERT(varchar(10), @hoje, 23) AS hoje, CONVERT(varchar(10), @desde, 23) AS desde;
  `);
  const [produtos, [{ hoje, desde }]] = recordsets;
  return { produtos, hoje, desde };
}

async function historico({ produto, empresa }) {
  const pool = await getPool();
  const { recordsets } = await pedido(pool, { empresa, produto }).query(`
    SET NOCOUNT ON;
    ${DOCUMENTOS}
    SELECT * INTO #D FROM D;

    -- 1. Cadastro e preços (mesmo que nunca tenha vendido)
    SELECT P.PRODUTO AS codigo, LTRIM(RTRIM(P.DESCRICAO)) AS produto, PR.varejo, PR.atacado
    FROM PRODUTOS P WITH (NOLOCK)
    LEFT JOIN (${PRECOS_DO_PRODUTO}) PR ON PR.PRODUTO = P.PRODUTO
    WHERE P.PRODUTO = @produto;

    -- 2. Resumo
    WITH D AS (SELECT * FROM #D) ${RESUMO};

    -- 3. Mês a mês
    SELECT
      CONVERT(varchar(7), D.dia, 23)                                        AS mes,
      COUNT(DISTINCT CASE WHEN D.cat IN ('CAIXA', 'NOTA') THEN D.dia END)   AS dias_com_venda,
      SUM(CASE WHEN D.cat = 'CAIXA' THEN D.q ELSE 0 END)                    AS qtd_caixa,
      SUM(CASE WHEN D.cat = 'NOTA'  THEN D.q ELSE 0 END)                    AS qtd_nota,
      SUM(CASE WHEN D.cat IN ('CAIXA', 'NOTA') THEN D.v ELSE 0 END)         AS valor,
      SUM(CASE WHEN D.cat IN ('DEV_CAIXA', 'DEV_NOTA') THEN 1 ELSE 0 END)   AS devolucoes,
      -SUM(CASE WHEN D.cat IN ('DEV_CAIXA', 'DEV_NOTA') THEN D.q ELSE 0 END) AS qtd_devolvida
    FROM #D D
    GROUP BY CONVERT(varchar(7), D.dia, 23)
    ORDER BY mes;

    -- 4. Dia da semana (0 = segunda ... 6 = domingo)
    SELECT
      ${DIA_DA_SEMANA}         AS dia_semana,
      COUNT(DISTINCT D.dia)    AS dias_com_venda,
      SUM(D.q)                 AS quantidade
    FROM #D D
    WHERE D.cat IN ('CAIXA', 'NOTA')
    GROUP BY ${DIA_DA_SEMANA};

    -- 5. Últimas devoluções (as 30 mais novas)
    SELECT TOP 30
      CONVERT(varchar(10), D.dia, 23)                          AS dia,
      CASE WHEN D.cat = 'DEV_CAIXA' THEN 'Caixa' ELSE 'Nota' END AS tipo,
      D.EMPRESA                                                AS empresa,
      D.numero,
      -D.q                                                     AS quantidade,
      -D.v                                                     AS valor
    FROM #D D
    WHERE D.cat IN ('DEV_CAIXA', 'DEV_NOTA')
    ORDER BY D.dia DESC;

    SELECT CONVERT(varchar(10), @hoje, 23) AS hoje, CONVERT(varchar(10), @desde, 23) AS desde;
    DROP TABLE #D;
  `);
  // A ordem aqui é a mesma dos SELECTs acima. Se mudar a ordem de um, mude aqui também.
  const [[cadastro], [resumo], meses, semana, devolucoes, [{ hoje, desde }]] = recordsets;
  return { cadastro, resumo, meses, semana, devolucoes, hoje, desde };
}

module.exports = { lista, vendidos, historico };
