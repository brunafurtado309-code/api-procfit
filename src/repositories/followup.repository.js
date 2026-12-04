// FOLLOW-UP DE PEDIDOS (financeiro, dez/2026): a planilha "Pedidos Follow-Up" levada para a API.
//
// Uma linha por pedido, com as MESMAS colunas da aba BASE da planilha:
//   Vendedor · Pedido · Empresa · Data · Tipo de entrega · Nº do cliente · Nome do cliente ·
//   Valor frete · Valor pedido · Saldo devedor · Nº NF-e · Cupom fiscal · Despacho · Cliente prazo
// e a "situação no sistema" (o status da planilha), calculada pelas regras abaixo.
//
// A base é a MESMA da tela Faturamento (montarBase do faturamento.repository.js): nota pelo
// PEDIDO_CLIENTE, cupom pela pré-venda do PDV, cancelamento, orçamento. Assim o número daqui
// sempre bate com o das outras telas.
//
// Validado no banco (dez/2026), com pedidos da planilha de out-nov/2026:
//   Tipo de entrega = PEDIDOS_PREVENDAS.TIPO_FRETE
//     7 = UBER · 8 = RETIRADA EM LOJA · 9 = ROTA · 10 = CLIENTE EM LOJA · 11 = MOTOBOY
//   Valor do frete  = PEDIDOS_PREVENDAS.FRETE_PEDIDO_PREVENDA (só motoboy tem valor)
//
// Regras do status (tiradas das planilhas: batem em 98,3% de out-nov e 99,9% de ago-set).
// A PRIMEIRA que for verdadeira vale:
//    1. ORCAMENTO          orçamento ou pendente de aprovação (mesmo se cancelado depois)
//    2. CANCELADO          pedido cancelado
//    3. CUPOM_CANCELADO    só tem cupom cancelado (STATUS 'C'), nenhum cupom válido e NENHUMA nota
//                          válida. Dez/2026: antes não olhava a nota; na planilha de ago-nov/2026,
//                          33 dos 79 "cupom cancelado" tinham virado venda com nota (4 com saldo).
//                          Com nota, o pedido segue para as regras seguintes (pago, boleto, rota...).
//    4. NOTA_CANCELADA     só tem nota cancelada na SEFAZ e nenhuma nota válida
//    5. BONIFICACAO        nota com CFOP x.910
//    6. FREEZER            nota com CFOP x.908 (comodato de freezer)
//    7. FILIAIS_NEY        cliente é filial ou Ney (lista CLIENTES_FILIAIS_NEY)
//    8. PAGO               sem saldo devedor e com nota ou cupom
//    9. SEM_NOTA           sem saldo devedor, mas sem nota e sem cupom          (pendência)
//   10. BOLETO_VENCIDO     com saldo e com boleto em aberto JÁ VENCIDO (vencimento antes de hoje)
//                          Dez/2026: antes todo boleto em aberto era "Boleto emitido e enviado", sem
//                          pendência; na planilha de ago-nov/2026 eram 250 pedidos e R$ 436 mil fora
//                          das pendências, inclusive boleto vencido e não pago.              (pendência)
//                          Dez/2026: texto "Boleto emitido e enviado, atrasado" e a coluna "Atraso"
//                          com os dias desde o vencimento do boleto em aberto mais antigo.
//
// Vencimento do boleto: é o que está no título (TITULOS_RECEBER.VENCIMENTO). O vendedor muitas
// vezes lança o boleto com a data errada (à vista ou fora do dia do cliente) e o financeiro corrige
// na tela Prorrogação de títulos (PRORROGACOES_RECEBER_TITULOS: VENCIMENTO -> VENCIMENTO_NOVO).
// A prorrogação grava a data nova no próprio título (dez/2026: num título prorrogado duas vezes, o
// "vencimento antigo" da segunda é a data nova da primeira). Então a data do título já é a correta.
//
// Pagamento: situação da cobrança do pedido, porque o saldo "—" vale tanto para pago quanto para
// pedido que ainda não gerou título. Pago no caixa (cupom) · Pago no cartão (só título de
// adquirente) · Pago (títulos do cliente quitados com recebimento) · Quitado sem recebimento
// (zerado por cancelamento, abatimento ou desconto) · Pago em parte · Em aberto · Sem título
// (não faturado: nenhuma cobrança no PROCFIT).
//
// Cliente prazo: "Boleto" quando o PEDIDO tem boleto do cliente, com a data dele (cliente_prazo_venc:
// o boleto em aberto mais antigo ou, se todos já foram pagos, o último vencimento). Pedido sem boleto
// segue a regra de antes, pelo cliente: "Boleto" se teve boleto nos últimos 180 dias, senão "Sem prazo".
//   11. BOLETO             com saldo e com boleto em aberto ainda a vencer
//   12. ROTA_CONFERENCIA   com saldo, é rota e está numa carga (despacho)       (pendência)
//   13. ROTA_FORA_CONTROLE com saldo, é rota e não está em nenhuma carga        (pendência)
//   14. SEM_COMPROVANTE    com saldo e não é rota                               (pendência)
//
// Saldo devedor (como a coluna SALDO DEVEDOR da planilha): a soma do saldo dos títulos DO CLIENTE
// ligados ao pedido, pela regra ÚNICA do painel (titulos-pedidos.js, a mesma do Contas a receber):
// pelo pedido, pela nota, renegociados e do acerto de despacho. Título de cartão (adquirente) não
// é dívida do cliente e fica fora. Pedido SEM título tem saldo zero.
//   Dez/2026: antes o Follow-up tinha o cálculo dele (só pedido e nota, contando cartão) e podia
//   mostrar um saldo diferente do Contas a receber para o mesmo pedido.
//   Dez/2026: antes, pedido sem título entrava com o valor cheio. Na planilha de nov/2026 isso tirava
//   85 dos 86 "Finalizado, mas não foi emitida nota fiscal" (eles ganhavam saldo e iam para
//   "sem comprovante" e para os status de rota) e inflava as pendências (431 x 257).
//
// Orçamento cancelado: a planilha chama de "Apenas orçamento", não de "Pedido Cancelado"
// (nov/2026: 82 orçamentos a menos e 85 cancelados a mais no painel). Por isso o status do pedido
// no PROCFIT (Orçamento / Pendente Aprovação) vale antes do cancelamento.

const { sql, getPool } = require('../config/db');
const { montarBase, PEDIDOS_DO_PERIODO } = require('./faturamento.repository');
const { TITULOS_SEM_BAIXAS } = require('./titulos-pedidos');

// Clientes que a planilha trata como "Filiais ou Ney" (tirados das planilhas de ago-nov/2026)
const CLIENTES_FILIAIS_NEY = [5790, 7247, 7248, 7250, 7314];

const DIAS_CLIENTE_BOLETO = 180;
const ENTREGA_ROTA = 9;
const ENTREGA_CLIENTE_EM_LOJA = 10;

// Texto de cada status, igual ao da planilha, e se ele é pendência ("Precisa de ação?")
const STATUS = {
  CANCELADO: { texto: 'Pedido Cancelado', pendencia: false },
  CUPOM_CANCELADO: { texto: 'Cupom Fiscal Cancelado', pendencia: false },
  NOTA_CANCELADA: { texto: 'Nota Fiscal Cancelada', pendencia: false },
  ORCAMENTO: { texto: 'Apenas orçamento', pendencia: false },
  BONIFICACAO: { texto: 'Nota Fiscal de Bonificação', pendencia: false },
  FREEZER: { texto: 'Pedido de freezer', pendencia: false },
  FILIAIS_NEY: { texto: 'Filiais ou Ney', pendencia: false },
  PAGO: { texto: 'Pago', pendencia: false },
  SEM_NOTA: { texto: 'Finalizado, mas não foi emitida nota fiscal', pendencia: true },
  BOLETO_VENCIDO: { texto: 'Boleto emitido e enviado, atrasado', pendencia: true },
  BOLETO: { texto: 'Boleto emitido e enviado', pendencia: false },
  ROTA_CONFERENCIA: {
    texto: 'Pedido finalizado, com fiscal, e é de rota - Aguardando conferência de rota', pendencia: true,
  },
  ROTA_FORA_CONTROLE: {
    texto: 'Finalizado, com fiscal, consta que é rota, mas não está em controle de rota', pendencia: true,
  },
  SEM_COMPROVANTE: {
    texto: 'Finalizado, tem fiscal, não é rota, mas não recebemos comprovante', pendencia: true,
  },
};

const PENDENCIAS = Object.keys(STATUS).filter((codigo) => STATUS[codigo].pendencia);

// Monta #FU: a linha da planilha de cada pedido. Roda logo depois da montarBase (usa #P, #NF, #CUPS e #BASE).
const MONTAR_FOLLOWUP = `
  IF OBJECT_ID('tempdb..#FU') IS NOT NULL DROP TABLE #FU;
  IF OBJECT_ID('tempdb..#CP') IS NOT NULL DROP TABLE #CP;

  -- 1. Títulos e saldo de cada pedido pela regra ÚNICA do painel (titulos-pedidos.js): monta a #TPS
  --    (uma linha por pedido: titulos, pendente, boletos_abertos... só títulos do cliente, sem cartão).
  --    Dez/2026: sem a #TPB (quem baixou e onde), que o Follow-up não mostra e era a parte mais pesada.
  ${TITULOS_SEM_BAIXAS}

  -- 2. A linha de cada pedido (F) e o status dela, na ordem das regras do comentário do topo
  SELECT F.*,
    CASE
      WHEN F.status_pedido IN ('Orçamento', 'Pendente Aprovação')           THEN 'ORCAMENTO'
      WHEN F.etapa = 'CANCELADO'                                            THEN 'CANCELADO'
      WHEN F.cupom IS NULL AND F.nota IS NULL AND F.cupom_cancelado IS NOT NULL
                                                                            THEN 'CUPOM_CANCELADO'
      WHEN F.nota IS NULL AND F.nota_cancelada IS NOT NULL                  THEN 'NOTA_CANCELADA'
      WHEN F.etapa IN ('ORCAMENTO', 'APROVACAO')                            THEN 'ORCAMENTO'
      WHEN F.bonificacao = 1                                                THEN 'BONIFICACAO'
      WHEN F.freezer = 1                                                    THEN 'FREEZER'
      WHEN F.cod_cliente IN (${CLIENTES_FILIAIS_NEY.join(', ')})            THEN 'FILIAIS_NEY'
      WHEN F.saldo <= 0.009 AND (F.nota IS NOT NULL OR F.cupom IS NOT NULL) THEN 'PAGO'
      WHEN F.saldo <= 0.009                                                 THEN 'SEM_NOTA'
      WHEN F.boletos_abertos > 0 AND F.boleto_vence < CAST(GETDATE() AS date) THEN 'BOLETO_VENCIDO'
      WHEN F.boletos_abertos > 0                                            THEN 'BOLETO'
      WHEN F.cod_entrega = ${ENTREGA_ROTA} AND F.despacho IS NOT NULL       THEN 'ROTA_CONFERENCIA'
      WHEN F.cod_entrega = ${ENTREGA_ROTA}                                  THEN 'ROTA_FORA_CONTROLE'
      ELSE                                                                       'SEM_COMPROVANTE'
    END AS status
  INTO #FU
  FROM (
    SELECT
        B.pedido, B.empresa, B.dia, B.dia_hora, B.cod_cliente, B.cliente, B.cod_vendedor, B.vendedor,
        B.etapa, B.status AS status_pedido, B.valor, B.nota, B.nota_cancelada, B.cupom, B.devolvido,
        PP.TIPO_FRETE                                     AS cod_entrega,
        ISNULL(PP.FRETE_PEDIDO_PREVENDA, 0)               AS frete,
        CC.ECF_CUPOM                                      AS cupom_cancelado,
        DS.carga                                          AS despacho,
        ISNULL(CF.bonificacao, 0)                         AS bonificacao,
        ISNULL(CF.freezer, 0)                             AS freezer,
        ISNULL(TS.titulos, 0)                             AS titulos,
        ISNULL(TS.titulos_cartao, 0)                      AS titulos_cartao,
        ISNULL(TS.recebido, 0)                            AS recebido,
        ISNULL(TS.boletos_abertos, 0)                     AS boletos_abertos,
        TS.boleto_vence                                   AS boleto_vence,
        TS.boleto_ultimo_vence                            AS boleto_ultimo_vence,
        ISNULL(TS.pendente, 0)                            AS saldo
    FROM #BASE B
    JOIN PEDIDOS_PREVENDAS PP WITH (NOLOCK) ON PP.PEDIDO_PREVENDA = B.pedido
    LEFT JOIN #TPS TS ON TS.pedido = B.pedido
    -- Cupom cancelado (o válido já vem da #BASE)
    OUTER APPLY (
      SELECT TOP 1 CS.ECF_CUPOM
      FROM #CUPS CS
      WHERE CS.pedido = B.pedido AND CS.STATUS LIKE 'C'
      ORDER BY CS.MOVIMENTO DESC
    ) CC
    -- Carga (despacho) em que o pedido saiu: pelo pedido ou pela nota do cliente
    OUTER APPLY (
      SELECT MAX(X.carga) AS carga
      FROM (
        SELECT FDN.FATURAMENTO_DESPACHO AS carga
        FROM FATURAMENTO_DESPACHO_NOTAS FDN WITH (NOLOCK)
        WHERE FDN.PEDIDO_PREVENDA = B.pedido
        UNION ALL
        SELECT FDN.FATURAMENTO_DESPACHO
        FROM FATURAMENTO_DESPACHO_NOTAS FDN WITH (NOLOCK)
        WHERE B.nota IS NOT NULL AND FDN.NF_NUMERO = B.nota AND FDN.ENTIDADE = B.cod_cliente
      ) X
    ) DS
    -- Tipo da nota pelo CFOP dos produtos: bonificação (x.910) e comodato de freezer (x.908)
    OUTER APPLY (
      SELECT MAX(CASE WHEN NP.CFOP IN ('5.910', '6.910') THEN 1 ELSE 0 END) AS bonificacao,
             MAX(CASE WHEN NP.CFOP IN ('5.908', '6.908') THEN 1 ELSE 0 END) AS freezer
      FROM NF_FATURAMENTO_PRODUTOS NP WITH (NOLOCK)
      WHERE B.nota_id IS NOT NULL AND NP.NF_FATURAMENTO = B.nota_id
    ) CF
  ) F;

  -- 3. Cliente prazo: uma vez por cliente (não por pedido)
  SELECT X.cod_cliente AS cliente_cod,
         CASE WHEN EXISTS (
                SELECT 1 FROM TITULOS_RECEBER T WITH (NOLOCK)
                WHERE T.ENTIDADE = X.cod_cliente AND T.MODALIDADE = 1
                  AND T.EMISSAO >= DATEADD(day, -${DIAS_CLIENTE_BOLETO}, CAST(GETDATE() AS date)))
              THEN 'Boleto' ELSE 'Sem prazo' END AS cliente_prazo
  INTO #CP
  FROM (SELECT DISTINCT cod_cliente FROM #FU WHERE cod_cliente IS NOT NULL) X;
  CREATE CLUSTERED INDEX IX_CP ON #CP (cliente_cod);
`;

// ---------- Rapidez (dez/2026) ----------
// Com a tela abrindo "desde o início", a consulta olha TODOS os pedidos da história, e antes ela
// rodava de novo no banco a cada pesquisa, clique num cartão de status ou troca de Entrega/Mostrar.
// Agora o banco calcula os pedidos do período UMA vez e o resultado fica guardado na memória da API.
// Pesquisa, loja, vendedor, status, entrega e "Mostrar" são filtrados em cima do que está guardado
// (milissegundos). O mesmo resultado serve para todas as pessoas e todas as lojas.
//
//   até FRESCO (2 min)       usa o guardado
//   até VELHO (30 min)       mostra o guardado na hora e recalcula no banco por trás (a próxima
//                            abertura já vem com o novo)
//   mais velho que isso      espera o banco (como antes)
//   botão "Atualizar"        espera o banco, sempre (dado de agora)
// Dá para mudar sem mexer no código: FOLLOWUP_FRESCO_MS e FOLLOWUP_VELHO_MS no .env / no Render.
// Dez/2026: com a atualização automática ligada (FOLLOWUP_AUTO_MIN, followup.service.js), o
// guardado vale até a próxima rodada automática + 2 min, para a tela não disparar outro cálculo
// no banco por cima do automático.
const AUTO_MIN = Number(process.env.FOLLOWUP_AUTO_MIN ?? 10);
const FRESCO_MS = Number(process.env.FOLLOWUP_FRESCO_MS) || (AUTO_MIN > 0 ? (AUTO_MIN + 2) : 2) * 60 * 1000;
const VELHO_MS = Number(process.env.FOLLOWUP_VELHO_MS) || 30 * 60 * 1000;
const MAXIMO_GUARDADOS = 6; // períodos diferentes guardados ao mesmo tempo (o mais antigo sai)

const guardados = new Map(); // "inicio|fim" -> { em, linhas } ou { calculando: Promise }

async function consultarBanco(filtros) {
  const pool = await getPool();
  const { recordsets } = await pool
    .request()
    .input('inicio', sql.VarChar(10), filtros.inicio ?? null)
    .input('fim', sql.VarChar(10), filtros.fim)
    // Loja e vendedor ficam de fora do banco: são filtrados no guardado (um cálculo serve a todas)
    .input('vendedor', sql.Int, null)
    .input('empresa', sql.Int, null)
    .query(`
      DECLARE @t0 datetime2 = SYSDATETIME();
      ${montarBase(PEDIDOS_DO_PERIODO)}
      DECLARE @t1 datetime2 = SYSDATETIME();
      ${MONTAR_FOLLOWUP}
      DECLARE @t2 datetime2 = SYSDATETIME();

      SELECT
        pedido, empresa, dia, cod_cliente, cliente, cod_vendedor, vendedor, cod_entrega, frete,
        valor, saldo, nota, cupom, cupom_cancelado, despacho, titulos, boletos_abertos,
        CONVERT(varchar(10), boleto_vence, 23) AS boleto_vence, devolvido,
        etapa, status,
        -- Dias de atraso do boleto em aberto mais antigo (só no status "atrasado")
        CASE WHEN status = 'BOLETO_VENCIDO'
             THEN DATEDIFF(day, boleto_vence, CAST(GETDATE() AS date)) END AS dias_atraso,
        -- Pedido com boleto: "Boleto" e a data dele; sem boleto: a regra do cliente (#CP)
        CASE WHEN boleto_ultimo_vence IS NOT NULL THEN 'Boleto' ELSE CP.cliente_prazo END AS cliente_prazo,
        CONVERT(varchar(10), COALESCE(boleto_vence, boleto_ultimo_vence), 23)          AS cliente_prazo_venc,
        recebido,
        -- Pagamento (dez/2026): o "—" no saldo não diz se foi pago ou se ainda não tem cobrança
        CASE
          WHEN cupom IS NOT NULL                                 THEN 'Pago no caixa'
          WHEN titulos = 0 AND titulos_cartao > 0                THEN 'Pago no cartão'
          WHEN titulos > 0 AND saldo <= 0.009 AND recebido > 0.009 THEN 'Pago'
          WHEN titulos > 0 AND saldo <= 0.009                    THEN 'Quitado sem recebimento'
          WHEN titulos > 0 AND recebido > 0.009                  THEN 'Pago em parte'
          WHEN titulos > 0                                       THEN 'Em aberto'
          ELSE                                                        'Sem título'
        END AS pagamento
      FROM #FU
      LEFT JOIN #CP CP ON CP.cliente_cod = #FU.cod_cliente
      ORDER BY dia_hora DESC, pedido DESC;

      -- Tempo de cada parte (dez/2026): para saber onde otimizar
      SELECT DATEDIFF(ms, @t0, @t1) AS base_ms, DATEDIFF(ms, @t1, @t2) AS titulos_ms,
             (SELECT COUNT(*) FROM #P) AS pedidos;
    `);
  const recordset = recordsets[0];
  const [tempo] = recordsets[recordsets.length - 1] ?? [];
  if (tempo) {
    console.log(`Follow-up calculado no banco: ${tempo.pedidos} pedidos · base (pedido, nota, cupom, devolução) `
      + `${tempo.base_ms} ms · títulos e status ${tempo.titulos_ms} ms`);
  }
  return recordset;
}

// Devolve { linhas, em, novo } do período. "aoCalcular(linhas)" roda quando o banco recalcula
// (é onde o histórico de status é gravado).
function pedidosDoPeriodo(filtros, { atualizar = false, aoCalcular } = {}) {
  const chave = `${filtros.inicio ?? ''}|${filtros.fim}`;
  const atual = guardados.get(chave);
  const idade = atual?.em ? Date.now() - atual.em : Infinity;

  const recalcular = () => {
    if (atual?.calculando) return atual.calculando; // já tem alguém esperando o banco: espera junto
    const calculando = consultarBanco(filtros)
      .then((linhas) => {
        const pronto = { em: Date.now(), linhas };
        guardados.set(chave, pronto);
        while (guardados.size > MAXIMO_GUARDADOS) guardados.delete(guardados.keys().next().value);
        if (aoCalcular) Promise.resolve().then(() => aoCalcular(linhas)).catch(() => {});
        return { ...pronto, novo: true };
      })
      .catch((err) => {
        // Falhou: volta o que estava guardado (se tinha), para a próxima tentar de novo
        if (atual?.linhas) guardados.set(chave, { em: atual.em, linhas: atual.linhas });
        else guardados.delete(chave);
        throw err;
      });
    guardados.set(chave, { em: atual?.em, linhas: atual?.linhas, calculando });
    return calculando;
  };

  if (atualizar || !atual?.linhas) return recalcular();
  if (idade <= FRESCO_MS) return Promise.resolve({ em: atual.em, linhas: atual.linhas, novo: false });
  if (idade <= VELHO_MS) {
    recalcular().catch((err) => console.error(`[${new Date().toLocaleString('pt-BR')}] Follow-up: recálculo por trás falhou:`, err.message));
    return Promise.resolve({ em: atual.em, linhas: atual.linhas, novo: false });
  }
  return recalcular();
}

// Pesquisa igual à de antes (pedido, nota, cupom ou código do cliente exatos; nome do cliente em
// qualquer parte), agora sem diferença de maiúscula e de acento ("joao" acha "JOÃO").
const semAcento = (texto) => String(texto ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const exato = (valor, busca) => valor !== null && valor !== undefined && String(valor).trim() === busca;

function filtroDaBusca(busca) {
  if (!busca) return () => true;
  const nome = semAcento(busca);
  return (l) => exato(l.pedido, busca) || exato(l.nota, busca) || exato(l.cupom, busca)
    || exato(l.cod_cliente, busca) || semAcento(l.cliente).includes(nome);
}

// Resumo por status (quantidade, valor e saldo), a lista de pedidos e o status de TODOS os pedidos
// do período. O resumo sempre mostra o período inteiro (com loja, vendedor e pesquisa), para a
// pessoa ver o todo; a lista ainda respeita Mostrar, status e entrega.
// "limite" protege a tela; o Excel pede um limite maior.
async function painel(filtros, { limite = 5000, atualizar = false, aoCalcular } = {}) {
  const { linhas, em, novo } = await pedidosDoPeriodo(filtros, { atualizar, aoCalcular });

  const buscaOk = filtroDaBusca(filtros.busca);
  const base = linhas.filter((l) => (!filtros.empresa || Number(l.empresa) === filtros.empresa)
    && (!filtros.vendedor || Number(l.cod_vendedor) === filtros.vendedor)
    && buscaOk(l));

  const grupos = new Map();
  for (const l of base) {
    const g = grupos.get(l.status) ?? { status: l.status, pedidos: 0, valor: 0, saldo: 0 };
    g.pedidos += 1;
    g.valor += Number(l.valor ?? 0);
    g.saldo += Number(l.saldo ?? 0);
    grupos.set(l.status, g);
  }

  const ehPendencia = (l) => PENDENCIAS.includes(l.status);
  const lista = [];
  for (const l of base) {
    if (filtros.pendencia === 'sim' && !ehPendencia(l)) continue;
    if (filtros.pendencia === 'nao' && ehPendencia(l)) continue;
    if (filtros.status && l.status !== filtros.status) continue;
    if (filtros.entrega && Number(l.cod_entrega) !== filtros.entrega) continue;
    lista.push(l);
    if (lista.length >= limite) break;
  }

  return { porStatus: [...grupos.values()], lista, todos: linhas, atualizadoEm: new Date(em), novo };
}

module.exports = {
  painel, STATUS, PENDENCIAS, CLIENTES_FILIAIS_NEY, ENTREGA_ROTA, ENTREGA_CLIENTE_EM_LOJA,
};
