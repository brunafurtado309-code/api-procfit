// Regras da tela Boletos e prazos (dez/2026): valida os filtros, junta a observação do Follow-up
// de cada pedido, conta os cartões por situação do título e monta o Excel.

const AppError = require('../utils/AppError');
const repo = require('../repositories/boletos.repository');
const followupManual = require('../repositories/followup-acompanhamento.repository');
const excel = require('../utils/excel');

const DATA_ISO = /^\d{4}-\d{2}-\d{2}$/;
const dataBR = (valor) => String(valor).slice(0, 10).split('-').reverse().join('/');
// O dia é o do Brasil: o servidor roda em UTC (depois das 21h de Brasília já seria "amanhã")
const hojeBrasil = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

// Situações do título, na ordem dos cartões. "acao" = precisa de ação (aparece em laranja).
const SITUACOES = [
  { texto: 'Atrasado', acao: true },
  { texto: 'Atrasado, pago em parte', acao: true },
  { texto: 'Vence hoje', acao: true },
  { texto: 'A vencer', acao: false },
  { texto: 'A vencer, pago em parte', acao: false },
  { texto: 'Pago', acao: false },
  { texto: 'Quitado sem recebimento', acao: false },
];

function data(valor, nome) {
  if (valor === undefined || valor === null || valor === '') return null;
  if (!DATA_ISO.test(valor)) throw new AppError(`"${nome}" deve estar no formato AAAA-MM-DD`);
  return valor;
}

// Período = data de vencimento ATUAL do boleto. Sem datas = todos os vencimentos.
function montarFiltros(query) {
  const inicio = data(query.inicio, 'inicio');
  const fim = data(query.fim, 'fim');
  if (inicio && fim && inicio > fim) throw new AppError('A data inicial não pode ser depois da final');
  let empresa;
  if (query.empresa !== undefined && query.empresa !== '') {
    empresa = Number(query.empresa);
    if (!Number.isInteger(empresa) || empresa <= 0) throw new AppError('"empresa" deve ser um número');
  }
  const forma = query.forma ?? 'boleto';
  if (!['boleto', 'todas'].includes(forma)) throw new AppError('"forma" deve ser: boleto ou todas');
  const mostrar = query.mostrar ?? 'aberto';
  if (!['aberto', 'todos'].includes(mostrar)) throw new AppError('"mostrar" deve ser: aberto ou todos');
  return { inicio, fim, empresa, forma, mostrar, hoje: hojeBrasil() };
}

// Observação do Follow-up de pedidos (banco do painel). Fora do ar: a lista vem igual, sem ela.
async function comObservacao(lista) {
  const pedidos = [...new Set(lista.map((l) => Number(l.pedido)).filter((p) => p > 0))];
  if (!pedidos.length) return lista;
  try {
    const salvos = await followupManual.porPedidos(pedidos);
    return lista.map((l) => {
      const s = salvos.get(Number(l.pedido));
      return s?.observacao ? { ...l, observacao: s.observacao, observacao_por: s.alterado_por, observacao_em: s.alterado_em } : l;
    });
  } catch (err) {
    console.error(`[${new Date().toLocaleString('pt-BR')}] Boletos e prazos sem observações:`, err.message);
    return lista;
  }
}

// Busca no texto (pedido, nota, título, código ou nome do cliente)
function filtrarBusca(lista, busca) {
  const termo = String(busca ?? '').trim().toLowerCase();
  if (!termo) return lista;
  return lista.filter((l) => [l.pedido, l.nota, l.titulo, l.cod_cliente].some((v) => String(v ?? '').toLowerCase() === termo)
    || String(l.cliente ?? '').toLowerCase().includes(termo));
}

async function painel(query) {
  const filtros = montarFiltros(query);
  const linhas = filtrarBusca(await comObservacao(await repo.lista(filtros)), query.busca);

  const resumo = SITUACOES.map(({ texto, acao }) => {
    const dela = linhas.filter((l) => l.situacao === texto);
    return {
      situacao: texto, acao,
      titulos: dela.length,
      valor: dela.reduce((t, l) => t + Number(l.valor || 0), 0),
      saldo: dela.reduce((t, l) => t + Number(l.saldo || 0), 0),
    };
  });
  const abertos = linhas.filter((l) => Number(l.saldo) > 0.009);
  return {
    filtros,
    totais: {
      titulos: linhas.length,
      pedidos: new Set(linhas.map((l) => l.pedido).filter((p) => p != null)).size,
      clientes: new Set(linhas.map((l) => l.cod_cliente)).size,
      saldo: abertos.reduce((t, l) => t + Number(l.saldo || 0), 0),
      atrasado: abertos.filter((l) => Number(l.dias_atraso) > 0).reduce((t, l) => t + Number(l.saldo || 0), 0),
      prorrogados: linhas.filter((l) => Number(l.prorrogacoes) > 0).length,
    },
    resumo,
    lista: linhas,
  };
}

async function manutencao(params) {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) throw new AppError('Número do título inválido');
  const dados = await repo.manutencao(id);
  if (!dados) throw new AppError(`Título ${id} não encontrado`, 404);
  return dados;
}

// Excel: a mesma lista da tela. "ids" (opcional) = os títulos que sobraram nos filtros da tabela.
async function exportar(query, ids = null) {
  const { filtros, lista } = await painel(query);
  const escolhidos = Array.isArray(ids) ? new Set(ids.map(Number)) : null;
  const linhas = (escolhidos ? lista.filter((l) => escolhidos.has(Number(l.id))) : lista).map((l) => ({
    ...l,
    parcela: l.parcela_total > 1 ? `${l.parcela_num} de ${l.parcela_total}` : 'única',
    prorrogado_quando: l.prorrogado_em ? new Date(l.prorrogado_em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '',
  }));
  const periodo = filtros.inicio || filtros.fim
    ? `Vencimento ${filtros.inicio ? `de ${dataBR(filtros.inicio)}` : ''} ${filtros.fim ? `até ${dataBR(filtros.fim)}` : ''}`.trim()
    : 'Todos os vencimentos';

  const workbook = excel.novaPlanilha();
  excel.adicionarTabela(workbook, 'Boletos e prazos', {
    titulo: 'Boletos e prazos',
    subtitulo: `${periodo} · ${filtros.mostrar === 'todos' ? 'todos os títulos' : 'pedidos com título em aberto'}`
      + ` · ${filtros.forma === 'todas' ? 'todas as formas a prazo' : 'boleto'} · situação em ${dataBR(filtros.hoje)}`,
    totais: true,
    colunas: [
      { titulo: 'Situação', chave: 'situacao', largura: 22 },
      { titulo: 'Dias de atraso', chave: 'dias_atraso', tipo: 'inteiro', largura: 10 },
      { titulo: 'Pedido', chave: 'pedido', tipo: 'codigo', largura: 10 },
      { titulo: 'Empresa', chave: 'empresa', tipo: 'codigo', largura: 9 },
      { titulo: 'Data do pedido', chave: 'pedido_dia', tipo: 'data', largura: 12 },
      { titulo: 'Vendedor', chave: 'vendedor', largura: 24 },
      { titulo: 'Cód. cliente', chave: 'cod_cliente', tipo: 'codigo', largura: 10 },
      { titulo: 'Cliente', chave: 'cliente', largura: 34 },
      { titulo: 'NF-e', chave: 'nota', tipo: 'codigo', largura: 9 },
      { titulo: 'Título', chave: 'titulo', largura: 12 },
      { titulo: 'Parcela', chave: 'parcela', largura: 9 },
      { titulo: 'Forma', chave: 'forma', largura: 12 },
      { titulo: 'Origem', chave: 'origem', largura: 18 },
      { titulo: 'Emissão', chave: 'emissao', tipo: 'data', largura: 11 },
      { titulo: 'Venc. original', chave: 'venc_original', tipo: 'data', largura: 12 },
      { titulo: 'Venc. atual', chave: 'venc_atual', tipo: 'data', largura: 11 },
      { titulo: 'Prazo (dias)', chave: 'prazo_dias', tipo: 'inteiro', largura: 9 },
      { titulo: 'Prorrogações', chave: 'prorrogacoes', tipo: 'inteiro', largura: 10 },
      { titulo: 'Última prorrogação por', chave: 'prorrogado_por', largura: 24 },
      { titulo: 'Última prorrogação em', chave: 'prorrogado_quando', largura: 16 },
      { titulo: 'Motivo', chave: 'motivo', largura: 24 },
      { titulo: 'Valor', chave: 'valor', tipo: 'moeda', largura: 13, somar: true },
      { titulo: 'Recebido', chave: 'recebido', tipo: 'moeda', largura: 13, somar: true },
      { titulo: 'Saldo', chave: 'saldo', tipo: 'moeda', largura: 13, somar: true },
      { titulo: 'Última baixa', chave: 'baixa_dia', tipo: 'data', largura: 11 },
      { titulo: 'Onde baixou', chave: 'baixa_onde', largura: 22 },
      { titulo: 'Baixado por', chave: 'baixa_por', largura: 24 },
      { titulo: 'Observação (Follow-up)', chave: 'observacao', largura: 40 },
    ],
    linhas,
  });
  return { workbook, nomeArquivo: `boletos-e-prazos-${filtros.hoje}.xlsx` };
}

module.exports = { painel, manutencao, exportar, montarFiltros };
