// Regras do Follow-up de pedidos: valida os filtros, põe o texto da planilha em cada linha
// e monta o Excel com as colunas na MESMA ordem da aba BASE da planilha (status primeiro).

const AppError = require('../utils/AppError');
const repo = require('../repositories/followup.repository');
const manual = require('../repositories/followup-acompanhamento.repository');
const historicoStatus = require('../repositories/followup-status.repository');
const excel = require('../utils/excel');

const DATA_ISO = /^\d{4}-\d{2}-\d{2}$/;
const dataBR = (valor) => valor.split('-').reverse().join('/');
const UM_DIA = 24 * 60 * 60 * 1000;
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// PEDIDOS_PREVENDAS.TIPO_FRETE (validado em dez/2026 com pedidos da planilha)
const ENTREGAS = { 7: 'UBER', 8: 'RETIRADA EM LOJA', 9: 'ROTA', 10: 'CLIENTE EM LOJA', 11: 'MOTOBOY' };

// ---------- Parte manual (as colunas que a pessoa preenche na planilha) ----------
// Listas tiradas das planilhas de ago-nov/2026. "Baixar na Permuta", "RKL Pago (Sem NF)" e
// "Pago, mas tem erro de baixa do Procfit" eram status manuais da planilha: aqui viraram AÇÃO.
const ACOMPANHAMENTOS = [
  'Aguardando auditoria', 'Aguardando terceiros', 'Pendente encaminhar demanda',
  'Retorno recebido - Não resolvido', 'Resolvido',
];
const ACOES = [
  'BAIXAR', 'COBRAR', 'CANCELAR/DEVOLVER', 'CANCELAR E EMITIR BONIFICAÇÃO', 'CONFIRMAR DEVOLUÇÃO',
  'CONFERIR SE É DEVOLUÇÃO', 'INSERIR DEVOLUÇÃO', 'CONSERTAR / BAIXAR', 'VERIFICAR ESPÉCIE RECEBIDO',
  'PAGOU MENOS', 'CRÉDITO P/ DESCOBRIR REF.', 'LOCALIZAR PEDIDO/NF', 'CONFERIR ASSINATURA NF',
  'VERIFICAR PROCFIT RESOLUÇÃO', 'BOLETO EMITIDO', 'CARTÓRIO', 'BAIXAR NA PERMUTA (VALE-FUNCIONÁRIO)',
  'RKL PAGO (SEM NF)', 'ERRO DE BAIXA DO PROCFIT',
];
const SETORES = [
  'COMERCIAL', 'LOGÍSTICA', 'EXPEDIÇÃO', 'FINANCEIRO', 'TESOURARIA', 'CAIXA', 'LOJA', 'FISCAL',
  'CLIENTE', 'PROCFIT (SISTEMA)', 'TI',
];
const OPCOES = { acompanhamentos: ACOMPANHAMENTOS, acoes: ACOES, setores: SETORES };

// Campo -> regra: lista fechada ou texto com tamanho máximo
const REGRAS_CAMPOS = {
  acompanhamento: { lista: ACOMPANHAMENTOS },
  acao: { lista: ACOES },
  setor_origem: { lista: SETORES },
  setor_resolucao: { lista: SETORES },
  observacao: { maximo: 1000 },
  responsavel_origem: { maximo: 80 },
  responsavel_resolucao: { maximo: 80 },
};

// Acompanhamento que a tela mostra: pedido sem pendência no sistema está resolvido (não fica
// "Aguardando auditoria" esquecido, como acontecia na planilha); pendência sem nada anotado
// começa como "Aguardando auditoria".
function acompanhamentoDaLinha(pendencia, salvo) {
  if (!pendencia) return 'Resolvido';
  return salvo || 'Aguardando auditoria';
}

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

// Período: SEM data inicial = desde o início (todos os pedidos até a data final). Dez/2026: é o
// padrão da tela, para nenhuma pendência antiga sumir só porque saiu dos últimos 30/60 dias.
// Com data inicial escolhida, no máximo 1 ano (a consulta olha pedido, nota, cupom, título e carga).
function montarFiltros(query) {
  const inicio = data(query.inicio, 'inicio');
  let fim = data(query.fim, 'fim');
  if (!fim) fim = iso(new Date());
  if (inicio) {
    if (inicio > fim) throw new AppError('A data inicial não pode ser depois da final');
    const dias = Math.round((new Date(`${fim}T12:00:00`) - new Date(`${inicio}T12:00:00`)) / UM_DIA) + 1;
    if (dias > 366) throw new AppError('Escolha um período de no máximo 1 ano, ou deixe a data inicial vazia (desde o início)');
  }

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

function completar(linha, anotado = {}) {
  const status = repo.STATUS[linha.status];
  return {
    ...linha,
    ...Object.fromEntries(manual.CAMPOS.map((c) => [c, anotado[c] ?? null])),
    acompanhamento_salvo: anotado.acompanhamento ?? null,
    acompanhamento: acompanhamentoDaLinha(!!status?.pendencia, anotado.acompanhamento),
    alterado_por: anotado.alterado_por ?? null,
    alterado_em: anotado.alterado_em ?? null,
    entrega: ENTREGAS[linha.cod_entrega] ?? (linha.cod_entrega == null ? '' : `TIPO ${linha.cod_entrega}`),
    cupom_fiscal: textoCupom(linha),
    // Excel: "Boleto · 09/12/2026" quando o pedido tem boleto (na tela, o followup.js monta igual)
    cliente_prazo_texto: linha.cliente_prazo_venc
      ? `${linha.cliente_prazo} · ${dataBR(linha.cliente_prazo_venc)}` : (linha.cliente_prazo ?? ''),
    status_texto: status?.texto ?? linha.status,
    pendencia: status?.pendencia ? 'Sim' : 'Não',
  };
}

// Junta a parte manual (Neon) à lista. Se o banco do painel estiver fora, a lista vem igual,
// só sem as anotações, e a tela avisa que não dá para editar agora.
async function comAnotacoes(lista) {
  try {
    const anotados = await manual.porPedidos(lista.map((l) => Number(l.pedido)));
    return { linhas: lista.map((l) => completar(l, anotados.get(Number(l.pedido)))), editavel: true };
  } catch (err) {
    console.error(`[${new Date().toLocaleString('pt-BR')}] Follow-up sem anotações:`, err.message);
    return { linhas: lista.map((l) => completar(l)), editavel: false };
  }
}

// Histórico de status: toda vez que o banco recalcula o Follow-up (ao abrir a tela ou no "Atualizar"),
// grava no Neon os pedidos que mudaram de status (followup-status.repository.js). Dez/2026: roda POR
// TRÁS, depois da tela já ter recebido a lista (antes a tela esperava o Neon gravar). Se o banco do
// painel estiver fora, só essa vez não fica registrada (a próxima registra a mudança).
function registrarStatus(todos, usuario) {
  historicoStatus.sincronizar(todos, usuario).catch((err) => {
    console.error(`[${new Date().toLocaleString('pt-BR')}] Follow-up sem histórico de status:`, err.message);
  });
}

// ---------- Atualização automática (dez/2026, rapidez) ----------
// A consulta "desde o início" leva uns 20 s no banco (todo o histórico de pedidos). Para ninguém
// esperar, a API recalcula por trás a cada FOLLOWUP_AUTO_MIN minutos (padrão 10) e logo que liga.
// Quem abre a tela recebe na hora o último cálculo; o botão "Atualizar" continua buscando o de agora.
// FOLLOWUP_AUTO_MIN=0 nas variáveis desliga.
// O dia é o do Brasil: o servidor roda em UTC, e a tela manda a data final no horário de Brasília
// (tem que ser a mesma chave do resultado guardado).
const hojeBrasil = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

function manterAtualizado() {
  const minutos = Number(process.env.FOLLOWUP_AUTO_MIN ?? 10);
  if (!(minutos > 0)) return;
  let rodando = false;
  const rodar = async () => {
    if (rodando) return; // a rodada anterior ainda não terminou
    rodando = true;
    const inicio = Date.now();
    try {
      await repo.painel(montarFiltros({ fim: hojeBrasil(), pendencia: 'todos' }), {
        atualizar: true,
        aoCalcular: (todos) => registrarStatus(todos, 'Atualização automática'),
      });
      console.log(`Follow-up atualizado por trás em ${Math.round((Date.now() - inicio) / 1000)} s`);
    } catch (err) {
      console.error(`[${new Date().toLocaleString('pt-BR')}] Follow-up: atualização automática falhou:`, err.message);
    } finally {
      rodando = false;
    }
  };
  setTimeout(rodar, 10 * 1000).unref(); // 10 s depois de ligar (dá tempo de conectar no banco)
  setInterval(rodar, minutos * 60 * 1000).unref();
}

async function painel(query, usuario) {
  const filtros = montarFiltros(query);
  const atualizar = query.atualizar === '1'; // botão "Atualizar": dado de agora, direto do banco
  const { porStatus, lista, atualizadoEm } = await repo.painel(filtros, {
    atualizar,
    aoCalcular: (todos) => registrarStatus(todos, usuario),
  });
  const { linhas, editavel } = await comAnotacoes(lista);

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
    atualizado_em: atualizadoEm, // hora em que o banco calculou estes dados
    totais: {
      pedidos: resumo.reduce((t, s) => t + s.pedidos, 0),
      pendentes: pendentes.reduce((t, s) => t + s.pedidos, 0),
      saldo_pendente: pendentes.reduce((t, s) => t + s.saldo, 0),
    },
    resumo,
    entregas: ENTREGAS,
    opcoes: OPCOES,
    editavel,
    lista: linhas,
  };
}

// Excel: como a aba BASE da planilha: STATUS e PENDÊNCIA? primeiro, depois os dados do pedido.
// "pedidos" (opcional) = os pedidos que sobraram nos filtros da tabela: o Excel traz só eles.
async function exportar(query, pedidos = null) {
  const filtros = montarFiltros({ pendencia: 'todos', ...query });
  const { lista } = await repo.painel(filtros, { limite: 30000 });
  const escolhidos = Array.isArray(pedidos) ? new Set(pedidos.map(Number)) : null;
  const { linhas } = await comAnotacoes(escolhidos ? lista.filter((l) => escolhidos.has(Number(l.pedido))) : lista);

  const workbook = excel.novaPlanilha();
  excel.adicionarTabela(workbook, 'Follow-up', {
    titulo: 'Follow-up de pedidos',
    subtitulo: filtros.inicio ? `Pedidos de ${dataBR(filtros.inicio)} a ${dataBR(filtros.fim)}`
      : `Pedidos desde o início até ${dataBR(filtros.fim)}`,
    totais: true,
    colunas: [
      { titulo: 'STATUS', chave: 'status_texto', largura: 60 },
      { titulo: 'PENDÊNCIA?', chave: 'pendencia', largura: 11 },
      { titulo: 'SETOR ORIGEM PROBLEMA', chave: 'setor_origem', largura: 16 },
      { titulo: 'RESPONSÁVEL ORIGEM PROBLEMA', chave: 'responsavel_origem', largura: 20 },
      { titulo: 'SETOR RESPONSÁVEL PELA RESOLUÇÃO', chave: 'setor_resolucao', largura: 16 },
      { titulo: 'PESSOA RESPONSÁVEL PELA RESOLUÇÃO', chave: 'responsavel_resolucao', largura: 20 },
      { titulo: 'ACOMPANHAMENTO', chave: 'acompanhamento', largura: 26 },
      { titulo: 'AÇÃO', chave: 'acao', largura: 22 },
      { titulo: 'OBSERVAÇÃO', chave: 'observacao', largura: 50 },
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
      { titulo: 'PAGAMENTO', chave: 'pagamento', largura: 18 },
      { titulo: 'VALOR RECEBIDO', chave: 'recebido', tipo: 'moeda', largura: 14, somar: true },
      { titulo: 'VENCIMENTO BOLETO', chave: 'boleto_vence', tipo: 'data', largura: 12 },
      { titulo: 'DIAS DE ATRASO', chave: 'dias_atraso', tipo: 'inteiro', largura: 10 },
      { titulo: 'N.º NFE', chave: 'nota', tipo: 'codigo', largura: 10 },
      { titulo: 'CUPOM FISCAL', chave: 'cupom_fiscal', largura: 24 },
      { titulo: 'DESPACHO', chave: 'despacho', tipo: 'codigo', largura: 10 },
      { titulo: 'Cliente Prazo', chave: 'cliente_prazo_texto', largura: 20 },
    ],
    linhas,
  });

  const nomeArquivo = `follow-up-pedidos_${filtros.inicio || 'inicio'}_a_${filtros.fim}.xlsx`;
  return { workbook, nomeArquivo };
}

const numeroPedido = (valor) => {
  const pedido = Number(valor);
  if (!Number.isInteger(pedido) || pedido <= 0) throw new AppError('Número do pedido inválido');
  return pedido;
};

// Confere os campos recebidos (lista fechada ou tamanho do texto). Vazio = apagar o campo.
function validarCampos(corpo) {
  const campos = {};
  for (const [campo, valor] of Object.entries(corpo || {})) {
    const regra = REGRAS_CAMPOS[campo];
    if (!regra) throw new AppError(`Campo "${campo}" não pode ser editado`);
    const texto = valor === null || valor === undefined ? '' : String(valor).trim();
    if (texto && regra.lista && !regra.lista.includes(texto)) {
      throw new AppError(`"${texto}" não é uma opção de ${campo}`);
    }
    if (regra.maximo && texto.length > regra.maximo) {
      throw new AppError(`${campo}: no máximo ${regra.maximo} caracteres`);
    }
    campos[campo] = texto || null;
  }
  if (!Object.keys(campos).length) throw new AppError('Nada para salvar');
  return campos;
}

// Grava o que a pessoa mudou numa linha. Só os campos enviados.
async function salvar(pedidoTexto, corpo, usuario) {
  const pedido = numeroPedido(pedidoTexto);
  const linha = await manual.salvar(pedido, validarCampos(corpo), usuario || 'sem nome');
  return { ...linha, pedido };
}

// Edição em lote: os mesmos campos em vários pedidos marcados na tela.
// Cada pedido é gravado à parte (com o seu histórico), um depois do outro.
const MAXIMO_LOTE = 1000;
async function salvarLote(corpo, usuario) {
  const pedidos = [...new Set((corpo?.pedidos ?? []).map(numeroPedido))];
  if (!pedidos.length) throw new AppError('Marque pelo menos um pedido');
  if (pedidos.length > MAXIMO_LOTE) throw new AppError(`No máximo ${MAXIMO_LOTE} pedidos de uma vez`);
  const campos = validarCampos(corpo?.campos);
  for (const pedido of pedidos) await manual.salvar(pedido, campos, usuario || 'sem nome');
  const salvos = await manual.porPedidos(pedidos);
  return { salvos: pedidos.length, linhas: pedidos.map((p) => ({ ...salvos.get(p), pedido: p })) };
}

// Histórico do pedido: as anotações (quem mudou o quê) e as mudanças de status no sistema, juntas,
// da mais recente para a mais antiga. A mudança de status aparece como o campo "Status no sistema",
// com o texto da planilha, e "Sistema" como autor (com o nome de quem estava com a tela aberta).
const textoStatus = (codigo) => (codigo ? repo.STATUS[codigo]?.texto ?? codigo : null);

async function historico(pedidoTexto) {
  const pedido = numeroPedido(pedidoTexto);
  const [anotacoes, status] = await Promise.all([
    manual.historico(pedido),
    historicoStatus.historico(pedido).catch(() => []),
  ]);
  const mudancasStatus = status.map((s) => ({
    campo: 'Status no sistema',
    antes: s.status_anterior ? textoStatus(s.status_anterior) : '(primeiro registro)',
    depois: textoStatus(s.status_novo),
    alterado_por: s.visto_por ? `Sistema (tela aberta por ${s.visto_por})` : 'Sistema',
    alterado_em: s.registrado_em,
  }));
  const tudo = [...anotacoes, ...mudancasStatus]
    .sort((a, b) => new Date(b.alterado_em) - new Date(a.alterado_em));
  return { pedido, historico: tudo };
}

module.exports = { manterAtualizado, painel, exportar, salvar, salvarLote, historico };
