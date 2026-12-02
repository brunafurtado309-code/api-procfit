// Parte MANUAL do Follow-up de pedidos, guardada no painel (Postgres no Neon, o mesmo banco dos usuários).
//
// O status do pedido vem do PROCFIT (followup.repository.js). O que a pessoa do financeiro anota
// fica aqui, porque a API só lê o PROCFIT. São as colunas manuais da planilha:
//   acompanhamento         coluna STATUS da planilha (Aguardando auditoria, Resolvido...)
//   acao                   coluna AÇÃO (BAIXAR, COBRAR...)
//   observacao             coluna ACOMPANHAMENTO (texto livre)
//   setor_origem           SETOR ORIGEM PROBLEMA
//   responsavel_origem     RESPONSÁVEL ORIGEM PROBLEMA
//   setor_resolucao        SETOR RESPONSÁVEL PELA RESOLUÇÃO
//   responsavel_resolucao  PESSOA RESPONSÁVEL PELA RESOLUÇÃO
// Toda mudança vira uma linha no histórico: o campo, o que era, o que ficou, quem mudou e quando.

const { db } = require('../config/usuariosDb');

const CAMPOS = [
  'acompanhamento', 'acao', 'observacao',
  'setor_origem', 'responsavel_origem', 'setor_resolucao', 'responsavel_resolucao',
];

let tabelasProntas = null;

async function conexao() {
  const pool = await db();
  if (!tabelasProntas) {
    tabelasProntas = pool.query(`
      CREATE TABLE IF NOT EXISTS followup_pedidos (
        pedido                 BIGINT PRIMARY KEY,
        acompanhamento         TEXT,
        acao                   TEXT,
        observacao             TEXT,
        setor_origem           TEXT,
        responsavel_origem     TEXT,
        setor_resolucao        TEXT,
        responsavel_resolucao  TEXT,
        alterado_por           TEXT,
        alterado_em            TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS followup_historico (
        id           SERIAL PRIMARY KEY,
        pedido       BIGINT NOT NULL,
        campo        TEXT NOT NULL,
        antes        TEXT,
        depois       TEXT,
        alterado_por TEXT,
        alterado_em  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS ix_followup_historico_pedido ON followup_historico (pedido);
    `).catch((err) => {
      tabelasProntas = null; // tenta de novo na próxima chamada
      throw err;
    });
  }
  await tabelasProntas;
  return pool;
}

// O que já foi anotado nestes pedidos, num Map: pedido -> { acompanhamento, acao, ... }
async function porPedidos(pedidos) {
  const mapa = new Map();
  if (!pedidos.length) return mapa;
  const pool = await conexao();
  const { rows } = await pool.query(
    `SELECT pedido, ${CAMPOS.join(', ')}, alterado_por, alterado_em
     FROM followup_pedidos WHERE pedido = ANY($1::bigint[])`,
    [pedidos],
  );
  for (const r of rows) mapa.set(Number(r.pedido), r);
  return mapa;
}

// Grava os campos recebidos (só os que mudaram) e registra cada mudança no histórico.
// "campos" já vem validado pelo service. Devolve a linha como ficou.
async function salvar(pedido, campos, usuario) {
  const pool = await conexao();
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    const { rows } = await cliente.query(
      `SELECT ${CAMPOS.join(', ')} FROM followup_pedidos WHERE pedido = $1 FOR UPDATE`, [pedido],
    );
    const antes = rows[0] ?? {};
    const mudou = Object.keys(campos).filter((c) => (antes[c] ?? null) !== (campos[c] ?? null));

    if (mudou.length) {
      const novo = { ...Object.fromEntries(CAMPOS.map((c) => [c, antes[c] ?? null])), ...campos };
      await cliente.query(
        `INSERT INTO followup_pedidos (pedido, ${CAMPOS.join(', ')}, alterado_por, alterado_em)
         VALUES ($1, ${CAMPOS.map((_, i) => `$${i + 2}`).join(', ')}, $${CAMPOS.length + 2}, now())
         ON CONFLICT (pedido) DO UPDATE SET
           ${CAMPOS.map((c) => `${c} = EXCLUDED.${c}`).join(', ')},
           alterado_por = EXCLUDED.alterado_por, alterado_em = now()`,
        [pedido, ...CAMPOS.map((c) => novo[c]), usuario],
      );
      for (const campo of mudou) {
        await cliente.query(
          `INSERT INTO followup_historico (pedido, campo, antes, depois, alterado_por)
           VALUES ($1, $2, $3, $4, $5)`,
          [pedido, campo, antes[campo] ?? null, campos[campo] ?? null, usuario],
        );
      }
    }
    await cliente.query('COMMIT');
  } catch (err) {
    await cliente.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    cliente.release();
  }
  return (await porPedidos([pedido])).get(pedido) ?? null;
}

// Histórico de um pedido, do mais recente para o mais antigo
async function historico(pedido) {
  const pool = await conexao();
  const { rows } = await pool.query(
    `SELECT campo, antes, depois, alterado_por, alterado_em
     FROM followup_historico WHERE pedido = $1 ORDER BY alterado_em DESC, id DESC`,
    [pedido],
  );
  return rows;
}

module.exports = { CAMPOS, porPedidos, salvar, historico };
