// Regras do Follow-up de pedidos: valida os filtros, põe o texto da planilha em cada linha
// e monta o Excel com as colunas na MESMA ordem da aba BASE da planilha (status primeiro).

const AppError = require('../utils/AppError');
const repo = require('../repositories/followup.repository');
const excel = require('../utils/excel');

const DATA_ISO = /^\d{4}-\d{2}-\d{2}$/;
const UM_DIA = 24 * 60 * 60 * 1000;
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// PEDIDOS_PREVENDAS.TIPO_FRETE (validado em dez/2026 com pedidos da planilha)
const ENTREGAS = { 7: 'UBER', 8: 'RETIRADA EM LOJA', 9: 'ROTA', 10: 'CLIENTE EM LOJA', 11: 'MOTOBOY' };

function data(valor, nome) {
  if (valor === undefined || valor === null || valor === '') return null;
  if (!DATA_ISO.test(valor)) throw new AppError(`"${nome}" deve estar no formato AAAA-MM-DD`);
  return valor;
}

function inteiro(valor, nome) {
  if (valor === undefined || valor === null || valor === '') return undefined;
  const numero = Number(valor);
  if (!Number.isInteger(numero) || numero <= 0) throw new AppError(`"${nome}" deve ser um número`);
  return numero;
}

// Período padrão: últimos 30 dias; no máximo 1 ano (a consulta olha pedido, nota, cupom, título e carga)
function montarFiltros(query) {
  let inicio = data(query.inicio, 'inicio');
  let fim = data(query.fim, 'fim');
  if (!fim) fim = iso(new Date());
  if (!inicio) inicio = iso(new Date(new Date(`${fim}T12:00:00`).getTime() - 29 * UM_DIA));
  if (inicio > fim) throw new AppError('A data inicial não pode ser depois da final');
  const dias = Math.round((new Date(`${fim}T12:00:00`) - new Date(`${inicio}T12:00:00`)) / UM_DIA) + 1;
  if (dias > 366) throw new AppError('Escolha um período de no máximo 1 ano');

  const filtros = { inicio, fim };
  filtros.empresa = inteiro(query.empresa, 'empresa'); // loja escolhida no menu; vazio = todas
  filtros.vendedor = inteiro(query.vendedor, 'vendedor');
  filtros.entrega = inteiro(query.entrega, 'entrega');
  if (filtros.entrega && !ENTREGAS[filtros.entrega]) {
    throw new AppError(`"entrega" deve ser: ${Object.keys(ENTREGAS).join(', ')}`);
  }
  if (query.busca) {
    const busca = String(query.busca).trim().slice(0, 60);
    if (busca) filtros.busca = busca;
  }
  if (query.status) {
    if (!repo.STATUS[query.status]) throw new AppError(`"status" deve ser: ${Object.keys(repo.STATUS).join(', ')}`);
    filtros.status = query.status;
  }
  // Padrão da tela: só o que precisa de ação
  const pendencia = query.pendencia ?? 'sim';
  if (!['sim', 'nao', 'todos'].includes(pendencia)) throw new AppError('"pendencia" deve ser: sim, nao ou todos');
  filtros.pendencia = pendencia;
  return filtros;
}

// Coluna "CUPOM FISCAL" da planilha
function textoCupom(linha) {
  if (linha.cupom) return `STATUS: A - CUPOM: ${linha.cupom}`;
  if (linha.cupom_cancelado) return `STATUS: C - CUPOM: ${linha.cupom_cancelado}`;
  if (linha.cod_entrega === repo.ENTREGA_CLIENTE_EM_LOJA) return 'PENDENTE EMITIR CUPOM';
  return '';
}

function completar(linha) {
  const status = repo.STATUS[linha.status];
  return {
    ...linha,
    entrega: ENTREGAS[linha.cod_entrega] ?? (linha.cod_entrega == null ? '' : `TIPO ${linha.cod_entrega}`),
    cupom_fiscal: textoCupom(linha),
    status_texto: status?.texto ?? linha.status,
    pendencia: status?.pendencia ? 'Sim' : 'Não',
  };
}

async function painel(query) {
  const filtros = montarFiltros(query);
  const { porStatus, lista } = await repo.painel(filtros);

  // Resumo na ordem das regras, com os status que não apareceram zerados
  const resumo = Object.entries(repo.STATUS).map(([codigo, { texto, pendencia }]) => {
    const achado = porStatus.find((s) => s.status === codigo) ?? {};
    return {
      status: codigo, texto, pendencia,
      pedidos: achado.pedidos ?? 0, valor: Number(achado.valor ?? 0), saldo: Number(achado.saldo ?? 0),
    };
  });
  const pendentes = resumo.filter((s) => s.pendencia);
  return {
    filtros,
    totais: {
      pedidos: resumo.reduce((t, s) => t + s.pedidos, 0),
      pendentes: pendentes.reduce((t, s) => t + s.pedidos, 0),
      saldo_pendente: pendentes.reduce((t, s) => t + s.saldo, 0),
    },
    resumo,
    entregas: ENTREGAS,
    lista: lista.map(completar),
  };
}

// Excel: como a aba BASE da planilha: STATUS e PENDÊNCIA? primeiro, depois os dados do pedido
async function exportar(query) {
  const filtros = montarFiltros({ pendencia: 'todos', ...query });
  const { lista } = await repo.painel(filtros, 30000);
  const linhas = lista.map(completar);

  const workbook = excel.novaPlanilha();
  excel.adicionarTabela(workbook, 'Follow-up', {
    titulo: 'Follow-up de pedidos',
    subtitulo: `Pedidos de ${filtros.inicio.split('-').reverse().join('/')} a ${filtros.fim.split('-').reverse().join('/')}`,
    totais: true,
    colunas: [
      { titulo: 'STATUS', chave: 'status_texto', largura: 60 },
      { titulo: 'PENDÊNCIA?', chave: 'pendencia', largura: 11 },
      { titulo: 'VENDEDOR', chave: 'vendedor', largura: 22 },
      { titulo: 'PEDIDO', chave: 'pedido', tipo: 'codigo', largura: 10 },
      { titulo: 'EMPRESA', chave: 'empresa', tipo: 'codigo', largura: 9 },
      { titulo: 'DATA', chave: 'dia', tipo: 'data', largura: 11 },
      { titulo: 'TIPO DE ENTREGA', chave: 'entrega', largura: 17 },
      { titulo: 'N.º DO CLIENTE', chave: 'cod_cliente', tipo: 'codigo', largura: 11 },
      { titulo: 'NOME CLIENTE', chave: 'cliente', largura: 38 },
      { titulo: 'VALOR FRETE', chave: 'frete', tipo: 'moeda', largura: 12, somar: true },
      { titulo: 'VALOR PEDIDO', chave: 'valor', tipo: 'moeda', largura: 14, somar: true },
      { titulo: 'SALDO DEVEDOR', chave: 'saldo', tipo: 'moeda', largura: 14, somar: true },
      { titulo: 'N.º NFE', chave: 'nota', tipo: 'codigo', largura: 10 },
      { titulo: 'CUPOM FISCAL', chave: 'cupom_fiscal', largura: 24 },
      { titulo: 'DESPACHO', chave: 'despacho', tipo: 'codigo', largura: 10 },
    ],
    linhas,
  });

  const nomeArquivo = `follow-up-pedidos_${filtros.inicio}_a_${filtros.fim}.xlsx`;
  return { workbook, nomeArquivo };
}

module.exports = { painel, exportar };
