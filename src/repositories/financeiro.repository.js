// Camada de dados do FINANCEIRO: somente consultas SQL de contas a receber.
//
// Aprendizados sobre TITULOS_RECEBER (validados com dados reais em set/2026):
// - Um título é UMA PARCELA. O campo TITULO vem como "nota/parcela" (ex.: 10302/1).
// - TITULOS_RECEBER_TRANSACOES é o extrato do título, e o SINAL é ao contrário do
//   que parece: CREDITO AUMENTA a dívida, DEBITO DIMINUI.
//     pendente  = soma(CREDITO) - soma(DEBITO)
//     recebido  = soma(DEBITO) onde TRANSACAO_FINANCEIRA = 12
// - TRANSACAO_FINANCEIRA (tabela TRANSACOES_FINANCEIRAS):
//     1 = valor original (emissão)      12 = recebimento       13 = cancelamento
//     16 = abatimento                   17 = desconto          18 = juros
//     19 = multa                        51..55 = estornos
// - A ligação com a NOTA FISCAL só vale quando TAB_MASTER_ORIGEM = 753289
//   (tabela NF_FATURAMENTO). Outras origens usam o mesmo REG_MASTER_ORIGEM para
//   apontar para OUTRAS tabelas: sem esse filtro, a consulta mostra nota trocada.
//   Origens da carteira (medido em set/2026, por valor): 753289 nota fiscal (88,6%),
//   455510 acerto de despacho (6,3%), 999999 carga inicial do sistema antigo (4,0%),
//   757539 recebível de cartão, gerado na conciliação (3,9%, todos da REDECARD).
// - MODALIDADE identifica a forma: 1 = boleto, 6 = cartão crédito, 12 = cartão débito,
//   11 = PIX, 4 = dinheiro, 0 = carteira (cadastro em MODALIDADES_TITULOS).

const { sql, getPool } = require('../config/db');
// Títulos e saldo de cada pedido: regra única do painel (a mesma do Faturamento e do Follow-up)
const { TITULOS_DOS_PEDIDOS } = require('./titulos-pedidos');

const TAB_NOTA_FISCAL = 753289; // TAB_MASTER_ORIGEM da NF_FATURAMENTO

// Separa os títulos que nasceram de nota fiscal dos demais (ver a lista de origens acima)
const ORIGENS = {
  nota: `T.TAB_MASTER_ORIGEM = ${TAB_NOTA_FISCAL}`,
  sem_nota: `(T.TAB_MASTER_ORIGEM <> ${TAB_NOTA_FISCAL} OR T.TAB_MASTER_ORIGEM IS NULL)`,
};

// Nota de um título gerado no ACERTO DE DESPACHO (origem 455510). Esse título não aponta para a
// NF_FATURAMENTO, mas o nome dele segue "nota/parcela" (ex.: 8684/Parc = nota 8684), a mesma convenção
// já usada na tela de despachos. Sem isso a lista mostrava "sem nota" para um pedido com nota
// (caso real nov/2026: título 8684/Parc, pedido 12776, cliente 5593).
const notaPeloTitulo = (alias) => `CASE
        WHEN ${alias}.TAB_MASTER_ORIGEM = 455510 AND CHARINDEX('/', LTRIM(${alias}.TITULO)) > 1
        THEN TRY_CAST(LEFT(LTRIM(${alias}.TITULO), CHARINDEX('/', LTRIM(${alias}.TITULO)) - 1) AS bigint)
      END`;

// Saldo de cada título, a partir do extrato de transações
const SALDOS = `
  WITH SALDOS AS (
    SELECT
      TX.TITULO_RECEBER,
      SUM(ISNULL(TX.CREDITO, 0)) - SUM(ISNULL(TX.DEBITO, 0))                    AS PENDENTE,
      SUM(CASE WHEN TX.TRANSACAO_FINANCEIRA = 12 THEN ISNULL(TX.DEBITO, 0)  ELSE 0 END) AS RECEBIDO,
      SUM(CASE WHEN TX.TRANSACAO_FINANCEIRA IN (18, 19) THEN ISNULL(TX.CREDITO, 0) ELSE 0 END) AS JUROS_MULTA,
      SUM(CASE WHEN TX.TRANSACAO_FINANCEIRA IN (16, 17) THEN ISNULL(TX.DEBITO, 0) ELSE 0 END)  AS DESCONTOS,
      MAX(CASE WHEN TX.TRANSACAO_FINANCEIRA = 12 THEN TX.DATA END)              AS ULTIMO_RECEBIMENTO,
      COUNT(CASE WHEN TX.TRANSACAO_FINANCEIRA = 12 THEN 1 END)                  AS QTD_RECEBIMENTOS
    FROM TITULOS_RECEBER_TRANSACOES TX WITH (NOLOCK)
    GROUP BY TX.TITULO_RECEBER
  )`;

// Um título com tudo que a tela precisa: nota, pedido, cliente e valores
const TITULOS = `
  TITULOS AS (
    SELECT
      T.TITULO_RECEBER                        AS id,
      T.EMPRESA                               AS empresa,
      LTRIM(RTRIM(T.TITULO))                  AS titulo,
      COALESCE(NF.NF_NUMERO, ${notaPeloTitulo('T')}) AS nota,
      COALESCE(NULLIF(T.PEDIDO_PREVENDA, 0), NULLIF(NF.PEDIDO_CLIENTE, 0)) AS pedido,
      T.ENTIDADE                              AS cod_cliente,
      LTRIM(RTRIM(E.NOME))                    AS cliente,
      -- CPF/CNPJ do devedor: ajuda a achar o pagamento no extrato do banco (PIX mostra o documento)
      LTRIM(RTRIM(E.INSCRICAO_FEDERAL))       AS documento,
      T.MODALIDADE                            AS modalidade_id,
      CASE T.MODALIDADE
        WHEN 0  THEN 'Carteira'      WHEN 1  THEN 'Boleto'
        WHEN 2  THEN 'Depósito'      WHEN 3  THEN 'Cheque'
        WHEN 4  THEN 'Dinheiro'      WHEN 5  THEN 'Débito em conta'
        WHEN 6  THEN 'Cartão crédito' WHEN 7  THEN 'Promissória'
        WHEN 8  THEN 'Vale'          WHEN 9  THEN 'Devolução'
        WHEN 11 THEN 'PIX'           WHEN 12 THEN 'Cartão débito'
        WHEN 13 THEN 'Convênio'
        ELSE CASE WHEN T.MODALIDADE IS NULL THEN NULL ELSE CONCAT('Modalidade ', T.MODALIDADE) END
      END                                     AS modalidade,
      -- Quem paga: a ADQUIRENTE (maquininha) ou o cliente da venda.
      -- A regra vem do cadastro ADQUIRENTES, que liga cada maquininha a uma ENTIDADE
      -- (ex.: REDE -> entidade 8025 = REDECARD). ENTIDADE 1 é preenchimento das
      -- adquirentes não usadas pela empresa, por isso fica de fora.
      -- Uma venda parcelada no cartão continua sendo dívida do CLIENTE.
      CASE WHEN ADQ.ADQUIRENTE_ID IS NOT NULL THEN 'ADQUIRENTE' ELSE 'CLIENTE' END AS tipo_devedor,
      ADQ.DESCRICAO                           AS adquirente,
      T.TAB_MASTER_ORIGEM                     AS origem_id,
      -- De onde o título veio (só o de nota fiscal tem nota e pedido)
      CASE
        WHEN T.TAB_MASTER_ORIGEM = ${TAB_NOTA_FISCAL} THEN 'Nota fiscal'
        WHEN ADQ.ADQUIRENTE_ID IS NOT NULL            THEN 'Recebível de cartão'
        -- 757539: geração dos recebíveis de cartão (validado set/2026: todos da REDECARD)
        WHEN T.TAB_MASTER_ORIGEM = 757539             THEN 'Recebível de cartão (conciliação)'
        -- 455510: o acerto do despacho gera os títulos das notas entregues
        WHEN T.TAB_MASTER_ORIGEM = 455510             THEN 'Gerado no acerto de despacho'
        WHEN T.TAB_MASTER_ORIGEM = 750078             THEN 'Importado do sistema antigo'
        -- 999999: carga inicial da implantação (carnês e títulos antigos, sem nota e sem pedido)
        WHEN T.TAB_MASTER_ORIGEM = 999999             THEN 'Carga inicial (sistema antigo)'
        WHEN T.TAB_MASTER_ORIGEM IS NULL              THEN 'Sem origem registrada'
        ELSE CONCAT('Lançado sem nota (tela ', T.TAB_MASTER_ORIGEM, ')')
      END                                     AS origem,
      CONVERT(varchar(10), T.EMISSAO, 23)     AS emissao,
      CONVERT(varchar(10), T.VENCIMENTO, 23)  AS vencimento,
      DATEDIFF(day, T.VENCIMENTO, CAST(GETDATE() AS date)) AS dias_atraso,
      T.VALOR                                 AS valor,
      S.RECEBIDO                              AS recebido,
      S.PENDENTE                              AS pendente,
      S.JUROS_MULTA                           AS juros_multa,
      S.DESCONTOS                             AS descontos,
      S.QTD_RECEBIMENTOS                      AS qtd_recebimentos,
      CONVERT(varchar(10), S.ULTIMO_RECEBIMENTO, 23) AS ultimo_recebimento,
      CASE
        WHEN S.PENDENTE <= 0.009      THEN 'QUITADO'
        WHEN S.RECEBIDO > 0.009       THEN 'PARCIAL'
        ELSE                               'ABERTO'
      END                                     AS situacao,
      -- Cada título é UMA PARCELA. Estas colunas somam todas as parcelas da mesma NOTA,
      -- para a tela poder mostrar o valor total da nota, o quanto já foi pago e o que falta.
      -- (título sem nota fiscal própria, ex.: gerado no acerto, fica no grupo dele sozinho)
      COUNT(*)      OVER (PARTITION BY T.EMPRESA, COALESCE(CAST(NF.NF_NUMERO AS varchar(20)), CONCAT('titulo-', T.TITULO_RECEBER))) AS nota_parcelas,
      SUM(T.VALOR)  OVER (PARTITION BY T.EMPRESA, COALESCE(CAST(NF.NF_NUMERO AS varchar(20)), CONCAT('titulo-', T.TITULO_RECEBER))) AS nota_valor,
      SUM(S.RECEBIDO) OVER (PARTITION BY T.EMPRESA, COALESCE(CAST(NF.NF_NUMERO AS varchar(20)), CONCAT('titulo-', T.TITULO_RECEBER))) AS nota_recebido,
      SUM(S.PENDENTE) OVER (PARTITION BY T.EMPRESA, COALESCE(CAST(NF.NF_NUMERO AS varchar(20)), CONCAT('titulo-', T.TITULO_RECEBER))) AS nota_pendente,
      -- Número da parcela ("2 de 4"): títulos gerados juntos, pela mesma origem (nota, acerto,
      -- renegociação...), para o mesmo devedor e na mesma forma, em ordem de vencimento
      ROW_NUMBER() OVER (PARTITION BY T.EMPRESA, T.ENTIDADE, T.TAB_MASTER_ORIGEM, T.REG_MASTER_ORIGEM, T.MODALIDADE
                         ORDER BY T.VENCIMENTO, T.TITULO_RECEBER) AS parcela_num,
      COUNT(*)     OVER (PARTITION BY T.EMPRESA, T.ENTIDADE, T.TAB_MASTER_ORIGEM, T.REG_MASTER_ORIGEM, T.MODALIDADE)
                                                                   AS parcela_total
    FROM TITULOS_RECEBER T WITH (NOLOCK)
    JOIN SALDOS S ON S.TITULO_RECEBER = T.TITULO_RECEBER
    -- Só quando a origem É a nota fiscal; senão o REG_MASTER_ORIGEM aponta para outra tabela
    LEFT JOIN NF_FATURAMENTO NF WITH (NOLOCK)
           ON T.TAB_MASTER_ORIGEM = ${TAB_NOTA_FISCAL}
          AND NF.NF_FATURAMENTO = T.REG_MASTER_ORIGEM
    LEFT JOIN ENTIDADES E WITH (NOLOCK) ON E.ENTIDADE = T.ENTIDADE
    -- A entidade do título é uma adquirente cadastrada?
    OUTER APPLY (
      SELECT TOP 1 A.ADQUIRENTE_ID, A.DESCRICAO
      FROM ADQUIRENTES A WITH (NOLOCK)
      WHERE A.ENTIDADE = T.ENTIDADE AND A.ENTIDADE > 1
    ) ADQ
    WHERE (@empresa IS NULL OR T.EMPRESA = @empresa)
  )`;

// Todas as consultas recebem os MESMOS parâmetros: assim os cartões, o resumo
// e a lista falam sempre do mesmo conjunto de títulos.
async function criarRequest(filtros = {}) {
  const pool = await getPool();
  return pool
    .request()
    .input('empresa', sql.Int, filtros.empresa ?? null)
    .input('inicio', sql.VarChar(10), filtros.inicio ?? null)
    .input('fim', sql.VarChar(10), filtros.fim ?? null)
    .input('modalidade', sql.Int, filtros.modalidade ?? null)
    .input('busca', sql.VarChar(80), filtros.busca ?? null)
    // Filtros de coluna (cada um vale sozinho)
    .input('f_nota', sql.VarChar(20), filtros.f_nota ?? null)
    .input('f_pedido', sql.VarChar(20), filtros.f_pedido ?? null)
    .input('f_titulo', sql.VarChar(40), filtros.f_titulo ?? null)
    .input('f_cliente', sql.VarChar(80), filtros.f_cliente ?? null)
    .input('f_valor_min', sql.Decimal(18, 2), filtros.f_valor_min ?? null)
    .input('f_valor_max', sql.Decimal(18, 2), filtros.f_valor_max ?? null)
    // Faixa de atraso em dias (ao clicar numa barra de "Por tempo de atraso")
    .input('atraso_min', sql.Int, filtros.atraso_min ?? null)
    .input('atraso_max', sql.Int, filtros.atraso_max ?? null);
}

// Filtros que valem para TODAS as consultas (período de vencimento, modalidade e pesquisa)
const FILTRO_COMUM = `
  (@inicio IS NULL OR vencimento >= @inicio)
  AND (@fim IS NULL OR vencimento <= @fim)
  AND (@modalidade IS NULL OR modalidade_id = @modalidade)
  AND (
    @busca IS NULL
    OR CAST(nota AS varchar(20)) = @busca
    OR CAST(pedido AS varchar(20)) = @busca
    OR CAST(cod_cliente AS varchar(20)) = @busca
    OR titulo = @busca
    OR cliente LIKE '%' + @busca + '%'
  )
  AND (@f_nota IS NULL OR CAST(nota AS varchar(20)) LIKE @f_nota + '%')
  AND (@f_pedido IS NULL OR CAST(pedido AS varchar(20)) LIKE @f_pedido + '%')
  AND (@f_titulo IS NULL OR titulo LIKE '%' + @f_titulo + '%')
  AND (
    @f_cliente IS NULL
    OR cliente COLLATE Latin1_General_CI_AI LIKE '%' + @f_cliente + '%'
    OR CAST(cod_cliente AS varchar(20)) = @f_cliente
  )
  AND (@f_valor_min IS NULL OR pendente >= @f_valor_min)
  AND (@f_valor_max IS NULL OR pendente <= @f_valor_max)
  AND (@atraso_min IS NULL OR dias_atraso >= @atraso_min)
  AND (@atraso_max IS NULL OR dias_atraso <= @atraso_max)`;

// Vencido é o que já passou do vencimento; a vencer é o que ainda está no prazo
function filtroAtraso(atraso) {
  if (atraso === 'vencidos') return 'dias_atraso > 0';
  if (atraso === 'a_vencer') return 'dias_atraso <= 0';
  return '1 = 1';
}

// Quem deve: o cliente da venda ou a adquirente do cartão
function filtroDevedor(devedor) {
  if (devedor === 'adquirente') return `tipo_devedor = 'ADQUIRENTE'`;
  if (devedor === 'cliente') return `tipo_devedor = 'CLIENTE'`;
  return '1 = 1';
}

// Separa os títulos que nasceram de nota fiscal dos demais
function filtroOrigem(origem) {
  return ORIGENS[origem] ?? '1 = 1';
}

// Filtro de situação usado pelas abas
function filtroSituacao(situacao) {
  if (situacao === 'parcial') return `situacao = 'PARCIAL'`;
  if (situacao === 'quitado') return `situacao = 'QUITADO'`;
  if (situacao === 'todos') return '1 = 1';
  return `situacao IN ('ABERTO', 'PARCIAL')`; // padrão: em aberto
}

// Totais do topo da tela
async function resumo(filtros) {
  const request = await criarRequest(filtros);
  const { recordset } = await request.query(`
    ${SALDOS},
    ${TITULOS}
    SELECT
      COUNT(*)                                                             AS titulos,
      SUM(valor)                                                           AS valor_original,
      SUM(recebido)                                                        AS recebido,
      SUM(pendente)                                                        AS pendente,
      SUM(CASE WHEN dias_atraso > 0 THEN pendente ELSE 0 END)              AS vencido,
      SUM(CASE WHEN dias_atraso <= 0 THEN pendente ELSE 0 END)             AS a_vencer,
      COUNT(CASE WHEN situacao = 'PARCIAL' THEN 1 END)                     AS titulos_parciais,
      SUM(CASE WHEN situacao = 'PARCIAL' THEN pendente ELSE 0 END)         AS pendente_parciais,
      COUNT(DISTINCT cod_cliente)                                          AS clientes
    FROM TITULOS
    WHERE ${filtroSituacao(filtros.situacao)} AND ${filtroAtraso(filtros.atraso)} AND ${filtroOrigem(filtros.origem)} AND ${filtroDevedor(filtros.devedor)} AND ${FILTRO_COMUM}
  `);
  return recordset[0];
}

// Pendente por faixa de atraso (aba de cobrança)
async function porFaixaAtraso(filtros) {
  const request = await criarRequest(filtros);
  const { recordset } = await request.query(`
    ${SALDOS},
    ${TITULOS}
    SELECT
      CASE
        WHEN dias_atraso <= 0  THEN '1. A vencer'
        WHEN dias_atraso <= 30 THEN '2. 1 a 30 dias'
        WHEN dias_atraso <= 60 THEN '3. 31 a 60 dias'
        WHEN dias_atraso <= 90 THEN '4. 61 a 90 dias'
        ELSE                        '5. Mais de 90 dias'
      END          AS faixa,
      COUNT(*)     AS titulos,
      SUM(pendente) AS pendente,
      COUNT(DISTINCT cod_cliente) AS clientes
    FROM TITULOS
    WHERE situacao IN ('ABERTO', 'PARCIAL') AND ${filtroOrigem(filtros.origem)} AND ${filtroDevedor(filtros.devedor)} AND ${FILTRO_COMUM}
    GROUP BY CASE
        WHEN dias_atraso <= 0  THEN '1. A vencer'
        WHEN dias_atraso <= 30 THEN '2. 1 a 30 dias'
        WHEN dias_atraso <= 60 THEN '3. 31 a 60 dias'
        WHEN dias_atraso <= 90 THEN '4. 61 a 90 dias'
        ELSE                        '5. Mais de 90 dias'
      END
    ORDER BY faixa
  `);
  return recordset;
}

// Colunas que a lista aceita ordenar. Lista fechada: o texto que vem da tela
// nunca entra direto no SQL, só escolhe uma destas expressões.
const ORDENACAO = {
  vencimento: 'vencimento',
  nota: 'nota',
  titulo: 'titulo',
  devedor: 'cliente COLLATE Latin1_General_CI_AI', // A a Z ignorando acentos
  forma: 'modalidade',
  valor: 'valor',
  recebido: 'recebido',
  pendente: 'pendente',
  nota_valor: 'nota_valor',
  nota_recebido: 'nota_recebido',
  nota_pendente: 'nota_pendente',
};

// Ordem escolhida na tela; empate (e sem escolha) cai na ordem padrão
function ordenacao(filtros) {
  const coluna = ORDENACAO[filtros.ordem];
  if (!coluna) return 'vencimento, nota, titulo';
  const direcao = filtros.direcao === 'desc' ? 'DESC' : 'ASC';
  // Desempate sem repetir a coluna escolhida (o SQL Server recusa coluna repetida no ORDER BY)
  const desempate = ['vencimento', 'nota', 'titulo'].filter((c) => c !== coluna);
  return [`${coluna} ${direcao}`, ...desempate].join(', ');
}

// Lista dos títulos, com paginação e pesquisa
async function titulos(filtros) {
  const request = await criarRequest(filtros);
  request.input('pular', sql.Int, (filtros.pagina - 1) * filtros.limite);
  request.input('limite', sql.Int, filtros.limite);

  const condicoes = `
    ${filtroSituacao(filtros.situacao)}
    AND ${filtroAtraso(filtros.atraso)}
    AND ${filtroOrigem(filtros.origem)} AND ${filtroDevedor(filtros.devedor)}
    AND ${FILTRO_COMUM}`;

  const { recordsets } = await request.query(`
    ${SALDOS},
    ${TITULOS}
    SELECT
      COUNT(*)      AS total,
      SUM(valor)    AS valor_original,
      SUM(recebido) AS recebido,
      SUM(pendente) AS pendente
    FROM TITULOS WHERE ${condicoes};

    ${SALDOS},
    ${TITULOS}
    SELECT *
    FROM TITULOS
    WHERE ${condicoes}
    ORDER BY ${ordenacao(filtros)}
    OFFSET @pular ROWS FETCH NEXT @limite ROWS ONLY;
  `);

  return { total: recordsets[0][0], lista: recordsets[1] };
}

// Totais de cada cartão do topo, numa consulta só
async function cartoes(filtros) {
  const request = await criarRequest(filtros);
  const { recordset } = await request.query(`
    ${SALDOS},
    ${TITULOS}
    SELECT
      SUM(CASE WHEN situacao <> 'QUITADO' THEN pendente ELSE 0 END)                        AS aberto,
      COUNT(CASE WHEN situacao <> 'QUITADO' THEN 1 END)                                    AS aberto_titulos,
      SUM(CASE WHEN situacao <> 'QUITADO' AND dias_atraso > 0 THEN pendente ELSE 0 END)     AS vencido,
      COUNT(CASE WHEN situacao <> 'QUITADO' AND dias_atraso > 0 THEN 1 END)                 AS vencido_titulos,
      SUM(CASE WHEN situacao <> 'QUITADO' AND dias_atraso <= 0 THEN pendente ELSE 0 END)    AS a_vencer,
      COUNT(CASE WHEN situacao <> 'QUITADO' AND dias_atraso <= 0 THEN 1 END)                AS a_vencer_titulos,
      SUM(CASE WHEN situacao = 'PARCIAL' THEN pendente ELSE 0 END)                          AS parcial,
      COUNT(CASE WHEN situacao = 'PARCIAL' THEN 1 END)                                      AS parcial_titulos,
      -- Vencido há mais de 90 dias: candidato a revisão (pago e não baixado, cancelar ou cobrar)
      SUM(CASE WHEN situacao <> 'QUITADO' AND dias_atraso > 90 THEN pendente ELSE 0 END)    AS antigo,
      COUNT(CASE WHEN situacao <> 'QUITADO' AND dias_atraso > 90 THEN 1 END)                AS antigo_titulos,
      COUNT(DISTINCT CASE WHEN situacao <> 'QUITADO' THEN cod_cliente END)                  AS clientes
    FROM TITULOS
    -- Nov/2026: cliente e cartão (adquirente) não se misturam mais nos cartões do topo.
    -- A aba escolhida manda o devedor: as abas de cliente mandam "cliente", a de cartão "adquirente".
    WHERE ${filtroOrigem(filtros.origem)} AND ${filtroDevedor(filtros.devedor)} AND ${FILTRO_COMUM}
  `);
  return recordset[0];
}

// Formas de pagamento que EXISTEM nos títulos da tela (nov/2026): alimenta a caixinha "Forma" em cima
// da lista. Usa os mesmos filtros da lista, menos a própria forma (senão só sobraria a escolhida).
async function formas(filtros) {
  const request = await criarRequest({ ...filtros, modalidade: null });
  const { recordset } = await request.query(`
    ${SALDOS},
    ${TITULOS}
    SELECT modalidade_id, MAX(modalidade) AS forma, COUNT(*) AS titulos, SUM(pendente) AS pendente
    FROM TITULOS
    WHERE modalidade_id IS NOT NULL
      AND ${filtroSituacao(filtros.situacao)}
      AND ${filtroAtraso(filtros.atraso)}
      AND ${filtroOrigem(filtros.origem)} AND ${filtroDevedor(filtros.devedor)}
      AND ${FILTRO_COMUM}
    GROUP BY modalidade_id
    ORDER BY SUM(pendente) DESC
  `);
  return recordset;
}

// Um resumo por cliente (cartão "Clientes")
async function porCliente(filtros) {
  const request = await criarRequest(filtros);
  const { recordset } = await request.query(`
    ${SALDOS},
    ${TITULOS}
    SELECT TOP 300
      cod_cliente,
      MAX(cliente)                                          AS cliente,
      COUNT(*)                                              AS titulos,
      SUM(pendente)                                         AS pendente,
      SUM(CASE WHEN dias_atraso > 0 THEN pendente ELSE 0 END) AS vencido,
      MAX(CASE WHEN dias_atraso > 0 THEN dias_atraso END)   AS maior_atraso,
      MIN(vencimento)                                       AS vencimento_mais_antigo,
      MAX(ultimo_recebimento)                               AS ultimo_recebimento
    FROM TITULOS
    WHERE ${filtroSituacao(filtros.situacao)}
      AND ${filtroAtraso(filtros.atraso)}
      AND ${filtroOrigem(filtros.origem)} AND ${filtroDevedor(filtros.devedor)}
      AND ${FILTRO_COMUM}
    GROUP BY cod_cliente
    ORDER BY pendente DESC
  `);
  return recordset;
}

// Ficha do cliente: quem é, o que deve e o que compra.
// Junta o financeiro (TITULOS_RECEBER) com as vendas (VENDAS_ANALITICAS),
// que já usamos no painel de vendas. O tipo 20 (importação de demanda) fica fora.
async function fichaCliente(entidade, { meses = 12, empresa = null } = {}) {
  const pool = await getPool();
  const request = pool
    .request()
    .input('entidade', sql.Int, entidade)
    .input('desde', sql.Int, meses)
    // A ficha mostra o cliente inteiro, sem os filtros da tela — só a loja escolhida no menu vale
    .input('empresa', sql.Int, empresa ?? null)
    .input('inicio', sql.VarChar(10), null)
    .input('fim', sql.VarChar(10), null)
    .input('modalidade', sql.Int, null)
    .input('busca', sql.VarChar(80), null);

  const { recordsets } = await request.query(`
    -- 1. Cadastro
    SELECT
      E.ENTIDADE                    AS cod_cliente,
      LTRIM(RTRIM(E.NOME))          AS cliente,
      LTRIM(RTRIM(E.NOME_FANTASIA)) AS fantasia
    FROM ENTIDADES E WITH (NOLOCK)
    WHERE E.ENTIDADE = @entidade;

    -- 2. Situação financeira
    ${SALDOS},
    ${TITULOS}
    SELECT
      COUNT(*)                                                 AS titulos,
      SUM(CASE WHEN situacao <> 'QUITADO' THEN 1 ELSE 0 END)   AS titulos_abertos,
      SUM(CASE WHEN situacao <> 'QUITADO' THEN pendente ELSE 0 END) AS pendente,
      SUM(CASE WHEN situacao <> 'QUITADO' AND dias_atraso > 0 THEN pendente ELSE 0 END) AS vencido,
      MAX(CASE WHEN situacao <> 'QUITADO' AND dias_atraso > 0 THEN dias_atraso END) AS maior_atraso,
      MAX(ultimo_recebimento)                                  AS ultimo_recebimento,
      SUM(recebido)                                            AS total_recebido
    FROM TITULOS
    WHERE cod_cliente = @entidade;

    -- 3. O que já comprou (últimos meses)
    SELECT
      SUM(VA.VENDA_LIQUIDA)                                      AS total_comprado,
      COUNT(DISTINCT CASE WHEN VA.DOCUMENTO_NUMERO > 0 THEN VA.DOCUMENTO_NUMERO END) AS documentos,
      CONVERT(varchar(10), MIN(VA.MOVIMENTO), 23)                AS primeira_compra,
      CONVERT(varchar(10), MAX(VA.MOVIMENTO), 23)                AS ultima_compra
    FROM VENDAS_ANALITICAS VA WITH (NOLOCK)
    WHERE VA.CLIENTE = @entidade
      AND VA.DOCUMENTO_TIPO <> 20
      AND (@empresa IS NULL OR VA.EMPRESA = @empresa)
      AND VA.MOVIMENTO >= DATEADD(month, -@desde, CAST(GETDATE() AS date));

    -- 4. Produtos que mais compra
    SELECT TOP 10
      VA.PRODUTO                  AS produto,
      P.DESCRICAO                 AS descricao,
      SUM(VA.QUANTIDADE)          AS quantidade,
      SUM(VA.VENDA_LIQUIDA)       AS valor
    FROM VENDAS_ANALITICAS VA WITH (NOLOCK)
    LEFT JOIN PRODUTOS P WITH (NOLOCK) ON P.PRODUTO = VA.PRODUTO
    WHERE VA.CLIENTE = @entidade
      AND VA.DOCUMENTO_TIPO <> 20
      AND (@empresa IS NULL OR VA.EMPRESA = @empresa)
      AND VA.MOVIMENTO >= DATEADD(month, -@desde, CAST(GETDATE() AS date))
    GROUP BY VA.PRODUTO, P.DESCRICAO
    HAVING SUM(VA.QUANTIDADE) > 0
    ORDER BY valor DESC;

    -- 5. Títulos do cliente (abertos primeiro), com a baixa mais recente de cada um:
    --    quando foi, por qual tela e quem lançou. Título quitado SEM baixa registrada
    --    veio quitado da carga inicial (não foi pago aqui dentro).
    ${SALDOS},
    ${TITULOS}
    SELECT TOP 100 T.*,
      CONVERT(varchar(10), B.DATA, 23)                                  AS baixa_dia,
      COALESCE(NULLIF(LTRIM(RTRIM(U.NOME)), ''), LTRIM(RTRIM(U.LOGIN)))  AS baixa_usuario,
      CASE B.TAB_MASTER_ORIGEM
        WHEN ${ORIGENS_RECEBIMENTO.bancos.id}   THEN '${ORIGENS_RECEBIMENTO.bancos.nome}'
        WHEN ${ORIGENS_RECEBIMENTO.caixa.id}    THEN '${ORIGENS_RECEBIMENTO.caixa.nome}'
        WHEN ${ORIGENS_RECEBIMENTO.cofre.id}    THEN '${ORIGENS_RECEBIMENTO.cofre.nome}'
        WHEN ${ORIGENS_RECEBIMENTO.despacho.id} THEN '${ORIGENS_RECEBIMENTO.despacho.nome}'
        WHEN NULL THEN NULL
        ELSE CONCAT('Outra tela (', B.TAB_MASTER_ORIGEM, ')')
      END                                                               AS baixa_origem
    FROM TITULOS T
    OUTER APPLY (
      SELECT TOP 1 TX.DATA, TX.TAB_MASTER_ORIGEM, TX.REG_MASTER_ORIGEM
      FROM TITULOS_RECEBER_TRANSACOES TX WITH (NOLOCK)
      WHERE TX.TITULO_RECEBER = T.id AND TX.TRANSACAO_FINANCEIRA = 12 AND ISNULL(TX.DEBITO, 0) > 0
      ORDER BY TX.DATA DESC
    ) B
    LEFT JOIN RECEBIMENTOS_BANCOS RB WITH (NOLOCK)
      ON B.TAB_MASTER_ORIGEM = ${ORIGENS_RECEBIMENTO.bancos.id} AND RB.RECEBIMENTO_BANCO = B.REG_MASTER_ORIGEM
    LEFT JOIN RECEBIMENTOS_CAIXA RC WITH (NOLOCK)
      ON B.TAB_MASTER_ORIGEM = ${ORIGENS_RECEBIMENTO.caixa.id} AND RC.RECEBIMENTO_CAIXA = B.REG_MASTER_ORIGEM
    LEFT JOIN USUARIOS U WITH (NOLOCK) ON U.USUARIO = COALESCE(RB.USUARIO_LOGADO, RC.USUARIO_LOGADO)
    WHERE T.cod_cliente = @entidade
    ORDER BY CASE WHEN T.situacao = 'QUITADO' THEN 1 ELSE 0 END, T.vencimento DESC;

    -- 6. Pedidos do cliente (inclusive os que ainda não viraram título)
    SELECT TOP 100
      P.PEDIDO_PREVENDA                                 AS pedido,
      CONVERT(varchar(10), P.DATA_HORA, 23)             AS dia,
      P.EMPRESA                                         AS empresa,
      LTRIM(RTRIM(V.NOME))                              AS vendedor,
      TOT.PRECO_TOTAL                                   AS valor,
      TOT.DESCONTO_TOTAL                                AS desconto,
      NF.NF_NUMERO                                      AS nota,
      CUPOM.ECF_CUPOM                                   AS cupom,
      CUPOM.CAIXA                                       AS caixa,
      CONVERT(varchar(10), CUPOM.MOVIMENTO, 23)         AS dia_cupom,
      ISNULL(TIT.titulos, 0)                            AS titulos,
      ISNULL(TIT.pendente, 0)                           AS pendente,
      -- Onde a venda parou: cupom no caixa, nota fiscal (com ou sem título), em aberto ou cancelada
      CASE
        WHEN P.CANCELADA = 'S'                THEN 'Cancelado'
        WHEN CUPOM.ECF_CUPOM IS NOT NULL      THEN 'Pago no caixa'
        WHEN NF.NF_NUMERO IS NOT NULL AND ISNULL(TIT.titulos, 0) = 0 THEN 'Faturado sem título'
        WHEN NF.NF_NUMERO IS NOT NULL         THEN 'Faturado'
        WHEN P.PROCESSAR = 'S'                THEN 'Processado'
        ELSE                                       'Em aberto'
      END                                               AS situacao
    FROM PEDIDOS_PREVENDAS P WITH (NOLOCK)
    LEFT JOIN PEDIDOS_PREVENDAS_TOTAIS TOT WITH (NOLOCK) ON TOT.PEDIDO_PREVENDA = P.PEDIDO_PREVENDA
    LEFT JOIN VENDEDORES V WITH (NOLOCK) ON V.VENDEDOR = P.VENDEDOR
    OUTER APPLY (
      SELECT TOP 1 N.NF_NUMERO
      FROM NF_FATURAMENTO N WITH (NOLOCK)
      WHERE TRY_CAST(LTRIM(RTRIM(N.PEDIDO_CLIENTE)) AS numeric(18, 0)) = P.PEDIDO_PREVENDA
      ORDER BY N.NF_FATURAMENTO DESC
    ) NF
    -- Pago na hora no caixa: o pedido virou cupom no PDV
    -- (ligação pela pré-venda do PDV, como no Follow-up do PROCFIT; ver faturamento.repository.js)
    OUTER APPLY (
      SELECT TOP 1 PV.ECF_CUPOM, PV.CAIXA, PV.MOVIMENTO
      FROM PDV_PREVENDAS PPV WITH (NOLOCK)
      JOIN PDV_VENDAS PV WITH (NOLOCK) ON PV.PREVENDA = PPV.PREVENDA AND PV.LOJA = PPV.LOJA
      WHERE PPV.PEDIDO_INTERNET = P.PEDIDO_PREVENDA
        AND ISNULL(PV.STATUS, '') NOT LIKE 'C'
      ORDER BY PV.MOVIMENTO DESC
    ) CUPOM
    -- Títulos gerados por este pedido (se não houver nenhum e a nota existir, é venda sem cobrança)
    OUTER APPLY (
      SELECT COUNT(*) AS titulos,
             SUM(CASE WHEN TR.VALOR > 0 THEN TR.VALOR ELSE 0 END) AS pendente
      FROM TITULOS_RECEBER TR WITH (NOLOCK)
      WHERE TR.PEDIDO_PREVENDA = P.PEDIDO_PREVENDA
    ) TIT
    WHERE P.CLIENTE = @entidade
      AND (@empresa IS NULL OR P.EMPRESA = @empresa)
      AND P.DATA_HORA >= DATEADD(month, -@desde, CAST(GETDATE() AS date))
    ORDER BY P.DATA_HORA DESC;

    -- 7. Recebimentos do cliente (todas as origens), para a auditoria
    ${SELECT_RECEBIMENTOS}
    WHERE TX.TRANSACAO_FINANCEIRA = 12
      AND ISNULL(TX.DEBITO, 0) > 0
      AND T.ENTIDADE = @entidade
      AND (@empresa IS NULL OR T.EMPRESA = @empresa)
      AND TX.DATA >= DATEADD(month, -@desde, CAST(GETDATE() AS date))
    ORDER BY TX.DATA DESC;
  `);

  return {
    cliente: recordsets[0][0] ?? { cod_cliente: entidade, cliente: null },
    financeiro: recordsets[1][0],
    compras: recordsets[2][0],
    produtos: recordsets[3],
    titulos: recordsets[4],
    pedidos: recordsets[5],
    recebimentos: recordsets[6],
  };
}

// Indicadores de comportamento da carteira (cartão do topo da tela).
// O atraso médio é PONDERADO PELO VALOR: um título grande atrasado pesa mais
// que vários pequenos, que é como a cobrança enxerga o problema.
async function indicadores(filtros) {
  const request = await criarRequest(filtros);
  const { recordset } = await request.query(`
    ${SALDOS},
    ${TITULOS}
    SELECT
      SUM(pendente)                                            AS pendente,
      SUM(CASE WHEN dias_atraso > 0 THEN pendente ELSE 0 END)   AS vencido,
      -- soma(dias * valor) / soma(valor), só do que está vencido
      CASE
        WHEN SUM(CASE WHEN dias_atraso > 0 THEN pendente ELSE 0 END) > 0
        THEN SUM(CASE WHEN dias_atraso > 0 THEN dias_atraso * pendente ELSE 0 END)
             / SUM(CASE WHEN dias_atraso > 0 THEN pendente ELSE 0 END)
      END                                                      AS atraso_medio,
      CASE WHEN COUNT(*) > 0 THEN SUM(pendente) / COUNT(*) END AS ticket_medio,
      MIN(vencimento)                                          AS vencimento_mais_antigo
    FROM TITULOS
    WHERE ${filtroSituacao(filtros.situacao)}
      AND ${filtroAtraso(filtros.atraso)}
      AND ${filtroOrigem(filtros.origem)} AND ${filtroDevedor(filtros.devedor)}
      AND ${FILTRO_COMUM}
  `);
  return recordset[0];
}

// Previsão de recebimento por SEMANA (só o que ainda vai vencer).
// DATEADD/DATEDIFF com week devolve a segunda-feira da semana do vencimento.
async function previsao(filtros) {
  const request = await criarRequest(filtros);
  const { recordset } = await request.query(`
    ${SALDOS},
    ${TITULOS}
    SELECT TOP 12
      CONVERT(varchar(10),
        DATEADD(week, DATEDIFF(week, 0, CAST(vencimento AS date)), 0), 23) AS semana,
      COUNT(*)      AS titulos,
      SUM(pendente) AS pendente
    FROM TITULOS
    WHERE situacao IN ('ABERTO', 'PARCIAL')
      AND dias_atraso <= 0
      AND ${filtroOrigem(filtros.origem)} AND ${filtroDevedor(filtros.devedor)}
      AND ${FILTRO_COMUM}
    GROUP BY DATEADD(week, DATEDIFF(week, 0, CAST(vencimento AS date)), 0)
    ORDER BY semana
  `);
  return recordset;
}

// Análise de CLIENTES e CRÉDITO: uma linha por cliente, com a exposição de hoje e o
// comportamento de pagamento dos últimos 12 meses (pelo vencimento).
// - Só clientes: recebível de cartão (adquirente) não é crédito dado ao cliente.
// - "Pago em dia" aceita até 3 dias depois do vencimento (fim de semana, compensação).
// - Atraso médio de pagamento é ponderado pelo valor do título.
// - A data do pagamento é a do recebimento lançado (transação 12). Se as baixas
//   estiverem atrasadas no PROCFIT, o cliente parece pior pagador do que é.
// Datas em texto AAAA-MM-DD viram date com CAST (datetime estoura no formato DMY).
async function analiseClientes(filtros) {
  const request = await criarRequest(filtros);
  const { recordset } = await request.query(`
    ${SALDOS},
    ${TITULOS},
    BASE AS (
      SELECT *,
        CAST(vencimento AS date) AS venc_d,
        CAST(emissao AS date) AS emis_d,
        CASE WHEN ultimo_recebimento IS NOT NULL
             THEN DATEDIFF(day, CAST(vencimento AS date), CAST(ultimo_recebimento AS date)) END AS dias_pagamento
      FROM TITULOS
      WHERE tipo_devedor = 'CLIENTE' AND ${FILTRO_COMUM}
    )
    SELECT
      cod_cliente,
      MAX(cliente)                                                             AS cliente,
      SUM(CASE WHEN pendente > 0.009 THEN pendente ELSE 0 END)                 AS aberto,
      COUNT(CASE WHEN pendente > 0.009 THEN 1 END)                             AS titulos_abertos,
      SUM(CASE WHEN pendente > 0.009 AND dias_atraso > 0 THEN pendente ELSE 0 END) AS vencido,
      MAX(CASE WHEN pendente > 0.009 AND dias_atraso > 0 THEN dias_atraso END) AS maior_atraso,
      SUM(CASE WHEN emis_d >= DATEADD(day, -365, CAST(GETDATE() AS date)) THEN valor ELSE 0 END) AS vendido_12m,
      SUM(CASE WHEN emis_d >= DATEADD(day, -30, CAST(GETDATE() AS date)) THEN valor ELSE 0 END)  AS vendido_30d,
      COUNT(CASE WHEN situacao = 'QUITADO' AND venc_d >= DATEADD(day, -365, CAST(GETDATE() AS date)) THEN 1 END) AS pagos_12m,
      COUNT(CASE WHEN situacao = 'QUITADO' AND venc_d >= DATEADD(day, -365, CAST(GETDATE() AS date))
                  AND dias_pagamento <= 3 THEN 1 END)                          AS pagos_em_dia_12m,
      SUM(CASE WHEN situacao = 'QUITADO' AND venc_d >= DATEADD(day, -365, CAST(GETDATE() AS date))
               THEN valor * CASE WHEN dias_pagamento > 0 THEN dias_pagamento ELSE 0 END ELSE 0 END)
        / NULLIF(SUM(CASE WHEN situacao = 'QUITADO' AND venc_d >= DATEADD(day, -365, CAST(GETDATE() AS date))
                          THEN valor ELSE 0 END), 0)                           AS atraso_medio_pagamento,
      SUM(CASE WHEN ultimo_recebimento >= CONVERT(varchar(10), DATEADD(day, -365, GETDATE()), 23)
               THEN recebido ELSE 0 END)                                       AS recebido_12m,
      CONVERT(varchar(10), MAX(emis_d), 23)                                    AS ultima_compra,
      CONVERT(varchar(10), MIN(emis_d), 23)                                    AS cliente_desde,
      MAX(ultimo_recebimento)                                                  AS ultimo_pagamento
    FROM BASE
    GROUP BY cod_cliente
    HAVING SUM(CASE WHEN pendente > 0.009 THEN pendente ELSE 0 END) > 0.009
        OR SUM(CASE WHEN emis_d >= DATEADD(day, -365, CAST(GETDATE() AS date)) THEN valor ELSE 0 END) > 0.009
  `);
  return recordset;
}

// Saúde das baixas do contas a receber: por mês de vencimento (últimos 6 meses até o atual),
// quanto já venceu e quanto disso continua sem baixa. Mês com pouca baixa = recebimento que
// entrou e não foi baixado no PROCFIT (mesma leitura do contas a pagar).
// RECEBIMENTOS: toda baixa de título (transação 12), venha de onde vier.
// As quatro origens do PROCFIT, identificadas em set/2026 por TAB_MASTER_ORIGEM:
//   668401 Bancos por títulos (financeiro)    356928 Recebimento no caixa
//   249008 Cofre da loja (automático)         455510 Retorno de despacho
// De cada origem vem QUEM lançou e QUANDO lançou; a data do recebimento é a da transação.
const ORIGENS_RECEBIMENTO = {
  bancos: { id: 668401, nome: 'Bancos por títulos' },
  caixa: { id: 356928, nome: 'Recebimento no caixa' },
  cofre: { id: 249008, nome: 'Cofre da loja' },
  despacho: { id: 455510, nome: 'Retorno de despacho' },
};

// Forma de pagamento (para filtrar): nome na tela -> código no PROCFIT
const FORMAS_RECEBIMENTO = {
  Carteira: 0, Boleto: 1, Depósito: 2, Cheque: 3, Dinheiro: 4, 'Débito em conta': 5,
  'Cartão crédito': 6, Promissória: 7, Vale: 8, Devolução: 9, PIX: 11, 'Cartão débito': 12, Convênio: 13,
};

const ORDENACAO_RECEBIMENTOS = {
  dia: 'TX.DATA',
  cliente: 'E.NOME COLLATE Latin1_General_CI_AI',
  titulo: 'T.TITULO',
  recebido: 'TX.DEBITO',
  vencimento: 'T.VENCIMENTO',
};

// O SELECT dos recebimentos é usado na aba Recebimentos e na ficha do cliente
const SELECT_RECEBIMENTOS = `
    SELECT TOP 20000
      CONVERT(varchar(10), TX.DATA, 23)                                  AS dia,
      CONVERT(varchar(16), COALESCE(RB.DATA_HORA, RC.DATA_HORA, CF.DATA_HORA, RD.DATA_HORA), 120) AS lancado_em,
      TX.TAB_MASTER_ORIGEM                                               AS origem_id,
      CASE TX.TAB_MASTER_ORIGEM
        WHEN ${ORIGENS_RECEBIMENTO.bancos.id}   THEN '${ORIGENS_RECEBIMENTO.bancos.nome}'
        WHEN ${ORIGENS_RECEBIMENTO.caixa.id}    THEN '${ORIGENS_RECEBIMENTO.caixa.nome}'
        WHEN ${ORIGENS_RECEBIMENTO.cofre.id}    THEN '${ORIGENS_RECEBIMENTO.cofre.nome}'
        WHEN ${ORIGENS_RECEBIMENTO.despacho.id} THEN '${ORIGENS_RECEBIMENTO.despacho.nome}'
        ELSE CONCAT('Outra tela (', TX.TAB_MASTER_ORIGEM, ')') END       AS origem,
      TX.REG_MASTER_ORIGEM                                               AS lote,
      COALESCE(RB.USUARIO_LOGADO, RC.USUARIO_LOGADO, CF.USUARIO_LOGADO, RD.USUARIO_LOGADO) AS usuario,
      COALESCE(NULLIF(LTRIM(RTRIM(U.NOME)), ''), LTRIM(RTRIM(U.LOGIN)))  AS usuario_nome,
      LTRIM(RTRIM(T.TITULO))                                             AS titulo,
      COALESCE(NF.NF_NUMERO, ${notaPeloTitulo('T')})                     AS nota,
      COALESCE(NULLIF(T.PEDIDO_PREVENDA, 0), NULLIF(NF.PEDIDO_CLIENTE, 0)) AS pedido,
      T.ENTIDADE                                                         AS cod_cliente,
      LTRIM(RTRIM(E.NOME))                                               AS cliente,
      CONVERT(varchar(10), T.VENCIMENTO, 23)                             AS vencimento,
      T.VALOR                                                            AS valor_titulo,
      TX.DEBITO                                                          AS recebido,
      CASE COALESCE(RB.MODALIDADE, RC.MODALIDADE, DT.MODALIDADE, T.MODALIDADE)
        WHEN 0 THEN 'Carteira'  WHEN 1 THEN 'Boleto'   WHEN 2 THEN 'Depósito'
        WHEN 3 THEN 'Cheque'    WHEN 4 THEN 'Dinheiro' WHEN 5 THEN 'Débito em conta'
        WHEN 6 THEN 'Cartão crédito' WHEN 7 THEN 'Promissória' WHEN 8 THEN 'Vale'
        WHEN 9 THEN 'Devolução' WHEN 11 THEN 'PIX'     WHEN 12 THEN 'Cartão débito'
        WHEN 13 THEN 'Convênio' ELSE 'Outra' END                         AS forma
    FROM TITULOS_RECEBER_TRANSACOES TX WITH (NOLOCK)
    JOIN TITULOS_RECEBER T WITH (NOLOCK) ON T.TITULO_RECEBER = TX.TITULO_RECEBER
    LEFT JOIN NF_FATURAMENTO NF WITH (NOLOCK)
      ON T.TAB_MASTER_ORIGEM = ${TAB_NOTA_FISCAL} AND NF.NF_FATURAMENTO = T.REG_MASTER_ORIGEM
    LEFT JOIN ENTIDADES E WITH (NOLOCK) ON E.ENTIDADE = T.ENTIDADE
    LEFT JOIN RECEBIMENTOS_BANCOS RB WITH (NOLOCK)
      ON TX.TAB_MASTER_ORIGEM = ${ORIGENS_RECEBIMENTO.bancos.id} AND RB.RECEBIMENTO_BANCO = TX.REG_MASTER_ORIGEM
    LEFT JOIN RECEBIMENTOS_CAIXA RC WITH (NOLOCK)
      ON TX.TAB_MASTER_ORIGEM = ${ORIGENS_RECEBIMENTO.caixa.id} AND RC.RECEBIMENTO_CAIXA = TX.REG_MASTER_ORIGEM
    LEFT JOIN COFRES_LOJAS_LANCAMENTOS CF WITH (NOLOCK)
      ON TX.TAB_MASTER_ORIGEM = ${ORIGENS_RECEBIMENTO.cofre.id} AND CF.COFRE_LANCAMENTO = TX.REG_MASTER_ORIGEM
    LEFT JOIN RECEBIMENTOS_FATURAMENTO_DESPACHO_DETALHES DT WITH (NOLOCK)
      ON TX.TAB_MASTER_ORIGEM = ${ORIGENS_RECEBIMENTO.despacho.id}
     AND DT.RECEBIMENTO_FATURAMENTO_DESPACHO_DETALHE = TX.REG_MASTER_ORIGEM
    LEFT JOIN RECEBIMENTOS_FATURAMENTO_DESPACHO RD WITH (NOLOCK)
      ON RD.RECEBIMENTO_FATURAMENTO_DESPACHO = DT.RECEBIMENTO_FATURAMENTO_DESPACHO
    LEFT JOIN USUARIOS U WITH (NOLOCK)
      ON U.USUARIO = COALESCE(RB.USUARIO_LOGADO, RC.USUARIO_LOGADO, CF.USUARIO_LOGADO, RD.USUARIO_LOGADO)`;

async function recebimentos(filtros) {
  const pool = await getPool();
  const coluna = ORDENACAO_RECEBIMENTOS[filtros.ordem] ?? 'TX.DATA';
  const direcao = filtros.direcao === 'asc' ? 'ASC' : 'DESC';
  const request = pool
    .request()
    .input('inicio', sql.VarChar(10), filtros.inicio)
    .input('fim', sql.VarChar(10), filtros.fim)
    .input('busca', sql.VarChar(60), filtros.busca ?? null)
    .input('origem', sql.Int, filtros.origem ?? null)
    .input('usuario', sql.Int, filtros.usuario ?? null)
    .input('forma', sql.Int, filtros.forma ?? null)
    .input('empresa', sql.Int, filtros.empresa ?? null); // loja escolhida no menu (vazio = todas)
  // A data que manda no período: a do recebimento informado ou a do lançamento no PROCFIT
  const dataDoPeriodo = filtros.base === 'lancamento'
    ? 'COALESCE(RB.DATA_HORA, RC.DATA_HORA, CF.DATA_HORA, RD.DATA_HORA, TX.DATA)'
    : 'TX.DATA';

  const { recordset } = await request.query(`
    ${SELECT_RECEBIMENTOS}
    WHERE TX.TRANSACAO_FINANCEIRA = 12
      AND ISNULL(TX.DEBITO, 0) > 0
      AND ${dataDoPeriodo} >= CAST(@inicio AS date)
      AND ${dataDoPeriodo} <  DATEADD(day, 1, CAST(@fim AS date))
      AND (@origem IS NULL OR TX.TAB_MASTER_ORIGEM = @origem)
      AND (@empresa IS NULL OR T.EMPRESA = @empresa)
      AND (@usuario IS NULL
        OR COALESCE(RB.USUARIO_LOGADO, RC.USUARIO_LOGADO, CF.USUARIO_LOGADO, RD.USUARIO_LOGADO) = @usuario)
      AND (@forma IS NULL
        OR COALESCE(RB.MODALIDADE, RC.MODALIDADE, DT.MODALIDADE, T.MODALIDADE) = @forma)
      AND (@busca IS NULL
        OR T.TITULO LIKE '%' + @busca + '%'
        OR CAST(NF.NF_NUMERO AS varchar(20)) = @busca
        OR CAST(${notaPeloTitulo('T')} AS varchar(20)) = @busca
        OR CAST(T.PEDIDO_PREVENDA AS varchar(20)) = @busca
        OR CAST(T.ENTIDADE AS varchar(20)) = @busca
        OR E.NOME LIKE '%' + @busca + '%')
    ORDER BY ${coluna} ${direcao}, TX.TITULO_RECEBER;
  `);
  return recordset;
}

async function baixasPorMes(filtros) {
  const request = await criarRequest(filtros);
  const { recordset } = await request.query(`
    ${SALDOS},
    ${TITULOS}
    SELECT
      LEFT(vencimento, 7)                                                            AS mes,
      SUM(CASE WHEN dias_atraso >= 0 THEN valor ELSE 0 END)                          AS ja_venceu,
      SUM(CASE WHEN dias_atraso > 0 AND pendente > 0.009 THEN pendente ELSE 0 END)   AS vencido_sem_baixa
    FROM TITULOS
    WHERE vencimento >= CONVERT(varchar(10), DATEADD(month, -5, DATEFROMPARTS(YEAR(GETDATE()), MONTH(GETDATE()), 1)), 23)
      AND vencimento <  CONVERT(varchar(10), DATEADD(month, 1, DATEFROMPARTS(YEAR(GETDATE()), MONTH(GETDATE()), 1)), 23)
      AND ${filtroDevedor(filtros.devedor)}
      AND ${FILTRO_COMUM}
    GROUP BY LEFT(vencimento, 7)
    ORDER BY 1
  `);
  return recordset;
}

// Pedidos que ainda não foram pagos e que, na maioria, AINDA NÃO VIRARAM TÍTULO.
// Nov/2026 (loja 05): o "Total a receber" mostrava R$ 2,10 (só os títulos) e o Follow-up de
// pedidos do PROCFIT mostrava R$ 6.336,70 em 9 pedidos "Pendente Pagamento": 8 deles não tinham
// título nenhum (não foram faturados nem passaram no caixa). Esses pedidos entram no total a
// receber pelo valor cheio; o pedido que já tem título entra só pelo saldo do título (que o resumo
// já soma). Regra de pedido pendente, igual à tela Faturamento > Pedidos:
//   - status "Pedido Processado" (orçamento e pendente de aprovação ainda não são venda);
//   - sem cancelamento (CANCELAMENTOS_PEDIDOS_PREVENDAS);
//   - sem cupom válido no caixa (PDV_PREVENDAS.PEDIDO_INTERNET -> PDV_VENDAS, STATUS 'C' não conta);
//   - sem título, ou com título ainda com saldo.
// Os títulos do pedido seguem a regra única do painel (titulos-pedidos.js, dez/2026): pelo pedido,
// pela nota, renegociados e do acerto de despacho; cartão à parte. Só os pedidos dos últimos
// DIAS_PEDIDOS_PENDENTES dias.
const DIAS_PEDIDOS_PENDENTES = 90;

async function pedidosPendentes(filtros) {
  const pool = await getPool();
  const { recordset } = await pool
    .request()
    .input('empresa', sql.Int, filtros.empresa ?? null)
    .input('dias', sql.Int, DIAS_PEDIDOS_PENDENTES)
    .query(`
      SET NOCOUNT ON;
      IF OBJECT_ID('tempdb..#PP') IS NOT NULL DROP TABLE #PP;
      DECLARE @desde date = DATEADD(day, -@dias, CAST(GETDATE() AS date));

      -- 1. Pedidos processados, sem cancelamento e sem cupom válido no caixa
      SELECT P.PEDIDO_PREVENDA, P.DATA_HORA, ISNULL(TOT.PRECO_TOTAL, 0) AS valor
      INTO #PP
      FROM PEDIDOS_PREVENDAS P WITH (NOLOCK)
      JOIN PEDIDOS_PREVENDAS_TOTAIS TOT WITH (NOLOCK) ON TOT.PEDIDO_PREVENDA = P.PEDIDO_PREVENDA
      WHERE P.DATA_HORA >= @desde
        AND (@empresa IS NULL OR P.EMPRESA = @empresa)
        AND LTRIM(RTRIM(ISNULL(TOT.STATUS, ''))) = 'Pedido Processado'
        AND NOT EXISTS (SELECT 1 FROM CANCELAMENTOS_PEDIDOS_PREVENDAS X WITH (NOLOCK)
                        WHERE X.PEDIDO_PREVENDA = P.PEDIDO_PREVENDA)
        AND NOT EXISTS (SELECT 1
                        FROM PDV_PREVENDAS PPV WITH (NOLOCK)
                        JOIN PDV_VENDAS PV WITH (NOLOCK) ON PV.PREVENDA = PPV.PREVENDA AND PV.LOJA = PPV.LOJA
                        WHERE PPV.PEDIDO_INTERNET = P.PEDIDO_PREVENDA
                          AND ISNULL(PV.STATUS, '') NOT LIKE 'C')
      OPTION (RECOMPILE);
      CREATE CLUSTERED INDEX IX_PP ON #PP (PEDIDO_PREVENDA);

      -- 2. Títulos desses pedidos pela regra ÚNICA do painel (titulos-pedidos.js), a mesma do
      --    Faturamento e do Follow-up: pelo pedido, pela nota, renegociados e do acerto de despacho;
      --    título de cartão fica à parte (não é dívida do cliente).
      IF OBJECT_ID('tempdb..#P') IS NOT NULL DROP TABLE #P;
      IF OBJECT_ID('tempdb..#NF') IS NOT NULL DROP TABLE #NF;
      SELECT PP.PEDIDO_PREVENDA, P.CLIENTE
      INTO #P
      FROM #PP PP
      JOIN PEDIDOS_PREVENDAS P WITH (NOLOCK) ON P.PEDIDO_PREVENDA = PP.PEDIDO_PREVENDA;
      CREATE CLUSTERED INDEX IX_P ON #P (PEDIDO_PREVENDA);

      -- Notas válidas desses pedidos (mesma ligação da montarBase: PEDIDO_VENDA ou PEDIDO_CLIENTE;
      -- nota cancelada na SEFAZ não conta)
      SELECT DISTINCT X.pedido, X.NF_FATURAMENTO, X.NF_NUMERO
      INTO #NF
      FROM (
        SELECT N.PEDIDO_VENDA AS pedido, N.NF_FATURAMENTO, N.NF_NUMERO
        FROM NF_FATURAMENTO N WITH (NOLOCK)
        JOIN #P PP ON PP.PEDIDO_PREVENDA = N.PEDIDO_VENDA
        UNION
        SELECT TRY_CAST(LTRIM(RTRIM(N.PEDIDO_CLIENTE)) AS numeric(18, 0)), N.NF_FATURAMENTO, N.NF_NUMERO
        FROM NF_FATURAMENTO N WITH (NOLOCK)
        JOIN #P PP ON PP.PEDIDO_PREVENDA = TRY_CAST(LTRIM(RTRIM(N.PEDIDO_CLIENTE)) AS numeric(18, 0))
        WHERE N.MOVIMENTO >= @desde AND N.PEDIDO_CLIENTE IS NOT NULL
      ) X
      WHERE NOT EXISTS (SELECT 1 FROM CANCELAMENTOS_NOTAS_FISCAIS NC WITH (NOLOCK)
                        WHERE NC.TIPO = 1 AND NC.CHAVE = X.NF_FATURAMENTO AND NC.PROTOCOLO IS NOT NULL);

      ${TITULOS_DOS_PEDIDOS}

      -- 3. Resumo: sem título (entra no total pelo valor cheio) e com título do cliente em aberto
      --    (já está no total pelo saldo). Pago no cartão (só título de adquirente) não é pendente.
      --    "Valor no Follow-up" = valor cheio de todos.
      SELECT
        SUM(CASE WHEN ISNULL(T.titulos, 0) = 0 AND ISNULL(T.titulos_cartao, 0) = 0 THEN 1 ELSE 0 END)
                                                                                   AS sem_titulo,
        ISNULL(SUM(CASE WHEN ISNULL(T.titulos, 0) = 0 AND ISNULL(T.titulos_cartao, 0) = 0
                        THEN PP.valor ELSE 0 END), 0)                              AS valor_sem_titulo,
        SUM(CASE WHEN ISNULL(T.titulos, 0) = 0 AND ISNULL(T.titulos_cartao, 0) = 0
                  AND PP.DATA_HORA < DATEADD(day, -7, GETDATE()) THEN 1 ELSE 0 END) AS sem_titulo_parados,
        SUM(CASE WHEN ISNULL(T.titulos, 0) > 0 AND T.pendente > 0.009 THEN 1 ELSE 0 END)
                                                                                   AS com_titulo,
        ISNULL(SUM(CASE WHEN ISNULL(T.titulos, 0) > 0 AND T.pendente > 0.009 THEN T.pendente ELSE 0 END), 0)
                                                                                   AS saldo_com_titulo,
        SUM(CASE WHEN (ISNULL(T.titulos, 0) = 0 AND ISNULL(T.titulos_cartao, 0) = 0)
                   OR (ISNULL(T.titulos, 0) > 0 AND T.pendente > 0.009) THEN 1 ELSE 0 END) AS pendentes,
        ISNULL(SUM(CASE WHEN (ISNULL(T.titulos, 0) = 0 AND ISNULL(T.titulos_cartao, 0) = 0)
                         OR (ISNULL(T.titulos, 0) > 0 AND T.pendente > 0.009) THEN PP.valor ELSE 0 END), 0)
                                                                                   AS valor_follow_up,
        @dias                                                                      AS dias
      FROM #PP PP
      LEFT JOIN #TPS T ON T.pedido = PP.PEDIDO_PREVENDA;
    `);
  return recordset[0];
}

// ===== Visão geral do financeiro (nov/2026) =====
// Usa os MESMOS blocos SALDOS/TITULOS das outras telas: assim o número daqui sempre bate
// com o do Contas a receber e o do Recebíveis de cartão.
// Semana = segunda-feira, pela mesma conta do contas a pagar (01/01/1900 foi segunda;
// não depende da configuração de idioma do servidor).
const SEMANA_SQL = `CONVERT(varchar(10), DATEADD(day,
  -(DATEDIFF(day, '19000101', CAST(vencimento AS date)) % 7), CAST(vencimento AS date)), 23)`;

async function visaoGeral(filtros) {
  const request = await criarRequest({ empresa: filtros.empresa });
  request.input('semanas', sql.Int, filtros.semanas);
  const { recordsets } = await request.query(`
    ${SALDOS},
    ${TITULOS}
    -- 1) Posição de hoje, separada por quem deve (cliente x adquirente do cartão)
    SELECT
      tipo_devedor,
      SUM(pendente)                                                  AS aberto,
      COUNT(*)                                                       AS titulos,
      SUM(CASE WHEN dias_atraso > 0 THEN pendente ELSE 0 END)        AS vencido,
      COUNT(CASE WHEN dias_atraso > 0 THEN 1 END)                    AS vencido_titulos,
      SUM(CASE WHEN dias_atraso <= 0 THEN pendente ELSE 0 END)       AS a_vencer,
      SUM(CASE WHEN dias_atraso > 90 THEN pendente ELSE 0 END)       AS antigo,
      COUNT(CASE WHEN dias_atraso > 90 THEN 1 END)                   AS antigo_titulos,
      COUNT(DISTINCT cod_cliente)                                    AS devedores
    FROM TITULOS
    WHERE situacao IN ('ABERTO', 'PARCIAL')
    GROUP BY tipo_devedor;

    ${SALDOS},
    ${TITULOS}
    -- 2) Entradas previstas por semana (só o que ainda vai vencer), por quem deve
    SELECT ${SEMANA_SQL} AS semana, tipo_devedor, SUM(pendente) AS valor
    FROM TITULOS
    WHERE situacao IN ('ABERTO', 'PARCIAL')
      AND dias_atraso <= 0
      AND CAST(vencimento AS date) < DATEADD(week, @semanas, CAST(GETDATE() AS date))
    GROUP BY ${SEMANA_SQL}, tipo_devedor;
  `);

  // 3) Prazo médio de recebimento (últimos 90 dias): da emissão até o dia do recebimento,
  //    ponderado pelo valor recebido. Só clientes (cartão não é prazo dado ao cliente) e sem
  //    a carga inicial do sistema antigo (999999), que tem emissão de anos atrás.
  const prazo = await (await criarRequest({ empresa: filtros.empresa })).query(`
    SELECT
      SUM(CAST(DATEDIFF(day, T.EMISSAO, TX.DATA) AS decimal(18, 2)) * TX.DEBITO)
        / NULLIF(SUM(TX.DEBITO), 0)                                AS prazo_medio,
      SUM(TX.DEBITO)                                               AS recebido,
      COUNT(DISTINCT T.TITULO_RECEBER)                             AS titulos
    FROM TITULOS_RECEBER_TRANSACOES TX WITH (NOLOCK)
    JOIN TITULOS_RECEBER T WITH (NOLOCK) ON T.TITULO_RECEBER = TX.TITULO_RECEBER
    WHERE TX.TRANSACAO_FINANCEIRA = 12
      AND ISNULL(TX.DEBITO, 0) > 0
      AND TX.DATA >= DATEADD(day, -90, CAST(GETDATE() AS date))
      AND T.EMISSAO <= TX.DATA
      AND (T.TAB_MASTER_ORIGEM IS NULL OR T.TAB_MASTER_ORIGEM <> 999999)
      AND (@empresa IS NULL OR T.EMPRESA = @empresa)
      AND NOT EXISTS (SELECT 1 FROM ADQUIRENTES A WITH (NOLOCK)
                      WHERE A.ENTIDADE = T.ENTIDADE AND A.ENTIDADE > 1);
  `);

  // 4) Recebido no mês atual (todas as baixas de recebimento, clientes e cartão): a última etapa
  //    do caminho do dinheiro, que depois é conferida com o extrato do banco na Conciliação
  const mes = await (await criarRequest({ empresa: filtros.empresa })).query(`
    SELECT SUM(TX.DEBITO) AS recebido, COUNT(*) AS baixas
    FROM TITULOS_RECEBER_TRANSACOES TX WITH (NOLOCK)
    JOIN TITULOS_RECEBER T WITH (NOLOCK) ON T.TITULO_RECEBER = TX.TITULO_RECEBER
    WHERE TX.TRANSACAO_FINANCEIRA = 12
      AND ISNULL(TX.DEBITO, 0) > 0
      AND TX.DATA >= DATEFROMPARTS(YEAR(GETDATE()), MONTH(GETDATE()), 1)
      AND (@empresa IS NULL OR T.EMPRESA = @empresa);
  `);

  return {
    porDevedor: recordsets[0], semanas: recordsets[1], prazo: prazo.recordset[0] ?? {},
    recebidoMes: mes.recordset[0] ?? {},
  };
}

module.exports = {
  pedidosPendentes,
  resumo, cartoes, indicadores, previsao, porFaixaAtraso, porCliente, titulos, fichaCliente, analiseClientes, formas,
  baixasPorMes, recebimentos, visaoGeral, ORIGENS_RECEBIMENTO, ORDENACAO_RECEBIMENTOS, FORMAS_RECEBIMENTO,
};