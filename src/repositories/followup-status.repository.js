// HISTÓRICO DE STATUS do Follow-up de pedidos (dez/2026), guardado no painel (Postgres no Neon).
//
// O status de cada pedido é calculado na hora, direto do PROCFIT (followup.repository.js). Quando o
// pedido é resolvido no sistema (baixa, nota emitida, entrou num despacho...), o status muda sozinho.
// Aqui fica o REGISTRO dessas mudanças, para saber QUANDO cada pedido mudou e quanto tempo ficou
// em cada status.
//
// Quando grava: toda vez que alguém abre a tela do Follow-up. A API compara o status calculado de
// cada pedido do período com o último status guardado e grava SÓ os pedidos que mudaram.
//
// Duas tabelas:
//   followup_status_atual      uma linha por pedido: o último status visto e DESDE quando
//   followup_status_historico  uma linha por mudança: status anterior, status novo, saldo naquele
//                              momento, quem estava com a tela aberta e quando
// A primeira vez que um pedido aparece entra no histórico com status_anterior vazio
// ("primeiro registro"). Por isso a data dele é a data da primeira abertura da tela, não a do pedido.
//
// Duas pessoas abrindo a tela ao mesmo tempo: a gravação roda com uma TRAVA do Postgres
// (pg_advisory_xact_lock). A segunda espera a primeira terminar e, quando lê o status guardado, ele
// já está atualizado; então ela não grava a mesma mudança de novo.

const { db } = require('../config/usuariosDb');

// Número fixo da trava (qualquer número serve, desde que só esta rotina use)
const TRAVA_HISTORICO_STATUS = 20261202;

let tabelasProntas = null;

async function conexao() {
  const pool = await db();
  if (!tabelasProntas) {
    tabelasProntas = pool.query(`
      CREATE TABLE IF NOT EXISTS followup_status_atual (
        pedido  BIGINT PRIMARY KEY,
        status  TEXT NOT NULL,
        desde   TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS followup_status_historico (
        id               BIGSERIAL PRIMARY KEY,
        pedido           BIGINT NOT NULL,
        status_anterior  TEXT,
        status_novo      TEXT NOT NULL,
        saldo            NUMERIC(14, 2),
        visto_por        TEXT,
        registrado_em    TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS ix_followup_status_historico_pedido
        ON followup_status_historico (pedido);
    `).catch((err) => {
      tabelasProntas = null; // tenta de novo na próxima chamada
      throw err;
    });
  }
  await tabelasProntas;
  return pool;
}

// Compara o status de agora com o guardado e grava só o que mudou.
// "pedidos" = [{ pedido, status, saldo }] (status = código: PAGO, BOLETO, ROTA_CONFERENCIA...).
// Devolve quantos pedidos mudaram de status e quantos apareceram pela primeira vez.
async function sincronizar(listaRecebida, usuario) {
  // Um pedido por vez: se a consulta trouxer o mesmo pedido duas vezes, fica o último. Sem isso o
  // Postgres recusa a gravação inteira ("ON CONFLICT ... cannot affect row a second time").
  const porPedido = new Map(listaRecebida.map((p) => [Number(p.pedido), p]));
  if (porPedido.size < listaRecebida.length) {
    console.warn(`[${new Date().toLocaleString('pt-BR')}] Follow-up: ${listaRecebida.length - porPedido.size} pedido(s) repetido(s) na consulta`);
  }
  const pedidos = [...porPedido.values()];
  if (!pedidos.length) return { mudaram: 0, novos: 0 };
  const pool = await conexao();
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    // Uma gravação por vez; a trava se solta sozinha no COMMIT ou no ROLLBACK
    await cliente.query('SELECT pg_advisory_xact_lock($1)', [TRAVA_HISTORICO_STATUS]);

    const { rows } = await cliente.query(
      'SELECT pedido, status FROM followup_status_atual WHERE pedido = ANY($1::bigint[])',
      [pedidos.map((p) => Number(p.pedido))],
    );
    const guardado = new Map(rows.map((r) => [Number(r.pedido), r.status]));

    // Só os que mudaram (ou que nunca foram vistos)
    const mudancas = pedidos
      .map((p) => ({
        pedido: Number(p.pedido),
        anterior: guardado.get(Number(p.pedido)) ?? null,
        novo: p.status,
        saldo: p.saldo == null ? null : Number(p.saldo),
      }))
      .filter((m) => m.novo && m.anterior !== m.novo);

    if (mudancas.length) {
      // Tudo de uma vez (unnest = transforma as listas em linhas), não um INSERT por pedido
      const colunas = [
        mudancas.map((m) => m.pedido),
        mudancas.map((m) => m.anterior),
        mudancas.map((m) => m.novo),
        mudancas.map((m) => m.saldo),
      ];
      await cliente.query(
        `INSERT INTO followup_status_historico (pedido, status_anterior, status_novo, saldo, visto_por)
         SELECT pedido, anterior, novo, saldo, $5
         FROM unnest($1::bigint[], $2::text[], $3::text[], $4::numeric[]) AS m(pedido, anterior, novo, saldo)`,
        [...colunas, usuario || 'sem nome'],
      );
      await cliente.query(
        `INSERT INTO followup_status_atual (pedido, status, desde)
         SELECT pedido, novo, now()
         FROM unnest($1::bigint[], $2::text[]) AS m(pedido, novo)
         ON CONFLICT (pedido) DO UPDATE SET status = EXCLUDED.status, desde = now()`,
        [colunas[0], colunas[2]],
      );
    }
    await cliente.query('COMMIT');
    const novos = mudancas.filter((m) => m.anterior === null).length;
    return { mudaram: mudancas.length - novos, novos };
  } catch (err) {
    await cliente.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    cliente.release();
  }
}

// Mudanças de status de um pedido, da mais recente para a mais antiga
async function historico(pedido) {
  const pool = await conexao();
  const { rows } = await pool.query(
    `SELECT status_anterior, status_novo, saldo, visto_por, registrado_em
     FROM followup_status_historico WHERE pedido = $1 ORDER BY registrado_em DESC, id DESC`,
    [pedido],
  );
  return rows;
}

module.exports = { sincronizar, historico };
