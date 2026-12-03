// Tabela de preços.
//
// Duas abas (os botões ficam no menu da esquerda, modulos.js):
//   Todos os produtos    código, produto, varejo e, para quem tem precos_historico, o atacado.
//                        A lista inteira vem da API e a pesquisa filtra na própria tela.
//   Já vendidos na loja  (dez/2026, só com precos_historico) os produtos que já venderam na loja
//                        escolhida no menu. A API olha as vendas a cada carga, então um produto que
//                        vende pela primeira vez entra sozinho. Clicar no produto abre o histórico:
//                        desde quando vende, de quanto em quanto tempo, mês a mês, dia da semana e
//                        as devoluções — sempre com caixa e nota separados.

const el = (id) => document.getElementById(id);
const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const dinheiro = (v) => (v == null ? '—' : moeda.format(Number(v) || 0));
const inteiro = (v) => (Number(v) || 0).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
const decimal = (v) => Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const porcento = (v) => (v == null ? '—' : `${(Number(v) * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`);
const dataBR = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '—');
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const mesBR = (aaaamm) => `${MESES[Number(aaaamm.slice(5, 7)) - 1]}/${aaaamm.slice(0, 4)}`;
const plural = (n, um, varios) => `${inteiro(n)} ${Number(n) === 1 ? um : varios}`;

// Régua de giro: uma semana (a mesma da Precificação)
const REGUA_DIAS = 7;

const chave = {
  ler: () => sessionStorage.getItem('apiKey'),
  guardar: (valor) => sessionStorage.setItem('apiKey', valor),
  apagar: () => sessionStorage.removeItem('apiKey'),
};

let aba = window.location.hash === '#vendidos' ? 'vendidos' : 'todos';
let podeHistorico = false;   // permissão precos_historico (atacado + já vendidos + histórico)
const dados = { todos: null, vendidos: null };
let atualizadoEm = null;
let carga = 0; // trocar de aba ou de loja no meio de uma carga descarta a resposta antiga

// Sem acento e em minúsculas, para "acai" achar "AÇAÍ"
const normalizar = (texto) => String(texto ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function mostrarStatus(texto, erro = false, id = 'status') {
  el(id).textContent = texto;
  el(id).classList.toggle('status--erro', erro);
}

function span(texto, classe) {
  const s = document.createElement('span');
  s.textContent = texto;
  if (classe) s.className = classe;
  return s;
}

function td(conteudo, classe) {
  const celula = document.createElement('td');
  if (classe) celula.className = classe;
  if (conteudo instanceof Node) celula.append(conteudo);
  else celula.textContent = conteudo ?? '—';
  return celula;
}

function comAuxiliar(texto, auxiliar, classe, classeAuxiliar = 'qtd') {
  const celula = td(texto, classe);
  if (auxiliar) celula.append(span(auxiliar, classeAuxiliar));
  return celula;
}

async function chamar(caminho) {
  const resposta = await fetch(caminho, { headers: { 'x-api-key': chave.ler() ?? '' } });
  if (resposta.status === 401) {
    chave.apagar();
    window.location.reload();
    throw new Error('Chave inválida');
  }
  if (resposta.status === 403) throw new Error('Este acesso não tem esta parte da tabela de preços liberada.');
  return resposta;
}

async function buscarJson(caminho) {
  const resposta = await chamar(caminho);
  const corpo = await resposta.json().catch(() => ({}));
  if (!resposta.ok) throw new Error(corpo.erro ?? 'Não foi possível carregar.');
  return corpo;
}

// Caminho com a loja escolhida no menu (?empresa=)
function comLoja(caminho) {
  const url = new URL(caminho, window.location.origin);
  modulos.marcarLoja(url);
  return url.pathname + url.search;
}

// ---------- Carga ----------
async function carregar() {
  const minha = ++carga;
  const abaDaCarga = aba;
  mostrarStatus(abaDaCarga === 'todos' ? 'Carregando os preços…' : 'Carregando os produtos vendidos…');
  try {
    const corpo = abaDaCarga === 'todos'
      ? await buscarJson('/precos/varejo')
      : await buscarJson(comLoja('/precos/vendidos'));
    if (minha !== carga) return;
    dados[abaDaCarga] = corpo;
    atualizadoEm = new Date();
    el('painel').hidden = false;
    await mostrarLista();
  } catch (erro) {
    if (minha === carga) mostrarStatus(erro.message, true);
  }
}

// ---------- Lista ----------
function colunas() {
  if (aba === 'todos') {
    return podeHistorico
      ? [['Código', true], ['Produto', true], ['Valor varejo'], ['Valor atacado']]
      : [['Código', true], ['Produto', true], ['Valor varejo']];
  }
  return [['Código', true], ['Produto', true], ['Varejo'], ['Atacado'], ['Vende desde'], ['Última venda'],
    ['Frequência'], ['Vendido'], ['Devolvido']];
}

function desenharCabecalho() {
  const linha = el('tabela-precos').tHead.rows[0];
  linha.replaceChildren(...colunas().map(([texto, esquerda]) => {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = texto;
    if (esquerda) th.className = 'esquerda';
    return th;
  }));
}

function linhaTodos(p) {
  const linha = document.createElement('tr');
  linha.append(td(String(p.codigo), 'esquerda'), td(p.produto, 'esquerda'),
    td(dinheiro(p.preco), podeHistorico ? null : 'coluna-final'));
  if (podeHistorico) linha.append(td(dinheiro(p.atacado), 'coluna-final'));
  return linha;
}

function textoFrequencia(p) {
  if (p.vende_a_cada == null) return ['vendeu em 1 dia só', null];
  return [`a cada ${decimal(p.vende_a_cada)} ${Number(p.vende_a_cada) === 1 ? 'dia' : 'dias'}`,
    `${decimal(p.dias_por_semana)} dias/semana`];
}

function linhaVendido(p) {
  const linha = document.createElement('tr');
  linha.tabIndex = 0;
  linha.className = 'linha-dia';
  linha.title = 'Abrir o histórico do produto';
  const [frequencia, porSemana] = textoFrequencia(p);
  const parado = Number(p.parado_ha);
  const vendido = [
    Number(p.qtd_caixa) ? `caixa ${inteiro(p.qtd_caixa)}` : null,
    Number(p.qtd_nota) ? `nota ${inteiro(p.qtd_nota)}` : null,
  ].filter(Boolean).join(' · ');
  const devolvido = Number(p.devolucoes)
    ? comAuxiliar(`${inteiro(p.qtd_devolvida)} (${porcento(p.pct_devolvido)})`,
      plural(p.devolucoes, 'devolução', 'devoluções'), 'coluna-final')
    : td('—', 'coluna-final');
  linha.append(
    td(String(p.codigo), 'esquerda'),
    td(p.produto, 'esquerda'),
    td(dinheiro(p.varejo)),
    td(dinheiro(p.atacado)),
    td(dataBR(p.primeira_venda)),
    comAuxiliar(dataBR(p.ultima_venda), parado === 0 ? 'hoje' : `há ${plural(parado, 'dia', 'dias')}`,
      null, parado > REGUA_DIAS ? 'qtd negativo' : 'qtd'),
    comAuxiliar(frequencia, porSemana),
    comAuxiliar(inteiro(p.qtd_vendida), vendido),
    devolvido,
  );
  linha.addEventListener('click', () => abrirFicha(p.codigo));
  linha.addEventListener('keydown', (evento) => {
    if (evento.key === 'Enter') abrirFicha(p.codigo);
  });
  return linha;
}

async function mostrarLista() {
  const corpo = dados[aba];
  if (!corpo) return;
  const produtos = aba === 'todos' ? corpo : corpo.produtos;
  const termo = normalizar(el('pesquisa-termo').value.trim());
  const itens = termo
    ? produtos.filter((p) => String(p.codigo) === termo || normalizar(p.produto).includes(termo))
    : produtos;

  desenharCabecalho();
  const linhas = itens.map(aba === 'todos' ? linhaTodos : linhaVendido);
  if (!linhas.length) {
    const linha = document.createElement('tr');
    const vazio = td(termo ? 'Nenhum produto encontrado.' : 'Nenhum produto vendido nesta loja.', 'vazio');
    vazio.colSpan = colunas().length;
    linha.append(vazio);
    linhas.push(linha);
  }
  el('tabela-precos').tBodies[0].replaceChildren(...linhas);

  const total = produtos.length.toLocaleString('pt-BR');
  const contagem = termo ? `${itens.length.toLocaleString('pt-BR')} de ${total}` : total;
  if (aba === 'todos') {
    el('titulo-lista').textContent = `Produtos (${contagem})`;
    el('descricao-lista').textContent = podeHistorico
      ? 'Preço de venda no varejo e no atacado, como está cadastrado agora no PROCFIT.'
      : 'Preço de venda no varejo, como está cadastrado agora no PROCFIT.';
  } else {
    const loja = (await modulos.nomeDaLoja()) ?? 'todas as lojas';
    el('titulo-lista').textContent = `Já vendidos na loja (${contagem}) · ${loja}`;
    el('descricao-lista').textContent = `Produtos com pelo menos uma venda desde ${dataBR(corpo.desde)} `
      + '(caixa ou nota). Produto novo vendido entra sozinho. Clique no produto para ver o histórico. '
      + `Última venda em vermelho = mais de ${REGUA_DIAS} dias sem vender.`;
  }
  const hora = atualizadoEm.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  mostrarStatus(`atualizado às ${hora}`);
}

// ---------- Histórico do produto ----------
function tabelaSimples(cabecalho, linhas, vazio) {
  const rolagem = document.createElement('div');
  rolagem.className = 'tabela-rolagem';
  const tabela = document.createElement('table');
  tabela.className = 'tabela tabela--detalhe';
  const cab = document.createElement('tr');
  for (const [texto, esquerda] of cabecalho) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = texto;
    if (esquerda) th.className = 'esquerda';
    cab.append(th);
  }
  tabela.createTHead().append(cab);
  const corpo = tabela.createTBody();
  if (!linhas.length) {
    const linha = corpo.insertRow();
    const celula = td(vazio, 'vazio');
    celula.colSpan = cabecalho.length;
    linha.append(celula);
  }
  for (const celulas of linhas) corpo.insertRow().append(...celulas);
  rolagem.append(tabela);
  return rolagem;
}

function titulo(texto, explica) {
  const partes = [Object.assign(document.createElement('h3'), { textContent: texto })];
  if (explica) partes.push(Object.assign(document.createElement('p'), { className: 'explica', textContent: explica }));
  return partes;
}

function numeros(lista) {
  const dl = document.createElement('dl');
  dl.className = 'numeros';
  for (const [rotulo, valor, nota] of lista) {
    const bloco = document.createElement('div');
    bloco.className = 'numero';
    const dd = Object.assign(document.createElement('dd'), { textContent: valor });
    if (nota) dd.append(Object.assign(document.createElement('div'), { className: 'nota', textContent: nota }));
    bloco.append(Object.assign(document.createElement('dt'), { textContent: rotulo }), dd);
    dl.append(bloco);
  }
  return dl;
}

async function abrirFicha(codigo) {
  const dialogo = el('ficha');
  el('ficha-titulo').textContent = `Produto ${codigo}`;
  el('ficha-resumo').textContent = '';
  el('ficha-corpo').replaceChildren();
  mostrarStatus('Carregando o histórico…', false, 'ficha-status');
  if (!dialogo.open) dialogo.showModal();
  try {
    const f = await buscarJson(comLoja(`/precos/historico/${encodeURIComponent(codigo)}`));
    const loja = (await modulos.nomeDaLoja()) ?? 'todas as lojas';
    const r = f.resumo;
    el('ficha-titulo').textContent = f.produto.produto;
    el('ficha-resumo').textContent = `código ${f.produto.codigo} · ${loja} · vendas desde ${dataBR(f.desde)}`;
    mostrarStatus('', false, 'ficha-status');

    if (!r) {
      el('ficha-corpo').replaceChildren(
        numeros([['Preço varejo', dinheiro(f.produto.varejo)], ['Preço atacado', dinheiro(f.produto.atacado)]]),
        ...titulo('Sem vendas', `Este produto ainda não vendeu em ${loja}.`),
      );
      return;
    }

    const [frequencia, porSemana] = textoFrequencia(r);
    const resumo = numeros([
      ['Preço varejo', dinheiro(f.produto.varejo)],
      ['Preço atacado', dinheiro(f.produto.atacado)],
      ['Vende desde', dataBR(r.primeira_venda), `${plural(r.dias_com_venda, 'dia', 'dias')} com venda`],
      ['Última venda', dataBR(r.ultima_venda), Number(r.parado_ha) === 0 ? 'hoje' : `há ${plural(r.parado_ha, 'dia', 'dias')}`],
      ['Frequência', frequencia, [porSemana, f.melhor_dia ? `vende mais na ${f.melhor_dia}` : null].filter(Boolean).join(' · ')],
      ['Devolvido', Number(r.devolucoes) ? porcento(r.pct_devolvido) : 'nenhuma',
        Number(r.devolucoes) ? `${inteiro(r.qtd_devolvida)} un. em ${plural(r.devolucoes, 'devolução', 'devoluções')} · última em ${dataBR(r.ultima_devolucao)}` : null],
    ]);

    // Caixa e nota sempre separados
    const canais = tabelaSimples(
      [['', true], ['Vendas'], ['Quantidade vendida'], ['Valor vendido'], ['Devoluções'], ['Quantidade devolvida']],
      [
        ['Caixa (balcão)', r.vendas_caixa, r.qtd_caixa, r.valor_caixa, r.devolucoes_caixa, r.qtd_dev_caixa],
        ['Nota (pedido)', r.vendas_nota, r.qtd_nota, r.valor_nota, r.devolucoes_nota, r.qtd_dev_nota],
      ].map(([nome, vendas, qtd, valor, devs, qtdDev]) => [
        td(nome, 'esquerda'), td(inteiro(vendas)), td(inteiro(qtd)), td(dinheiro(valor)),
        td(inteiro(devs)), td(inteiro(qtdDev), Number(qtdDev) ? 'negativo' : null),
      ]),
      '',
    );

    const meses = tabelaSimples(
      [['Mês', true], ['Dias com venda'], ['Caixa'], ['Nota'], ['Valor vendido'], ['Devoluções'], ['Qtd. devolvida']],
      [...f.meses].reverse().map((m) => [
        td(mesBR(m.mes), 'esquerda'),
        td(inteiro(m.dias_com_venda)),
        td(inteiro(m.qtd_caixa)),
        td(inteiro(m.qtd_nota)),
        td(dinheiro(m.valor)),
        td(Number(m.devolucoes) ? inteiro(m.devolucoes) : '—'),
        td(Number(m.qtd_devolvida) ? inteiro(m.qtd_devolvida) : '—', Number(m.qtd_devolvida) ? 'negativo' : null),
      ]),
      'Sem movimento.',
    );

    const semana = tabelaSimples(
      [['Dia', true], ['Dias com venda'], ['Quantidade vendida']],
      f.dias_da_semana.map((d) => [
        td(d.dia, 'esquerda'),
        td(inteiro(d.dias_com_venda), d.dia === f.melhor_dia ? 'coluna-final' : null),
        td(inteiro(d.quantidade)),
      ]),
      '',
    );

    const devolucoes = tabelaSimples(
      [['Data', true], ['Tipo', true], ['Documento', true], ['Quantidade'], ['Valor']],
      f.devolucoes.map((d) => [
        comAuxiliar(dataBR(d.dia), `empresa ${d.empresa}`, 'esquerda sem-quebra'),
        td(d.tipo, 'esquerda'),
        td(d.numero ? String(d.numero) : '—', 'esquerda'),
        td(inteiro(d.quantidade), 'negativo'),
        td(dinheiro(d.valor)),
      ]),
      'Nenhuma devolução deste produto.',
    );

    el('ficha-corpo').replaceChildren(
      resumo,
      ...titulo('Caixa e nota', 'Venda no caixa (cupom) e venda por nota (pedido), cada uma com as suas devoluções. Cupom ou nota cancelado inteiro não conta.'),
      canais,
      ...titulo('Mês a mês', 'Quantidade vendida no caixa e por nota, e o que voltou em devolução. O mês mais novo primeiro.'),
      meses,
      ...titulo('Dia da semana', 'Em quantos dias de cada dia da semana o produto vendeu.'),
      semana,
      ...titulo('Últimas devoluções', 'Até 30, da mais nova para a mais antiga. Na devolução por nota, o documento é a nota original da venda.'),
      devolucoes,
    );
  } catch (erro) {
    mostrarStatus(erro.message, true, 'ficha-status');
  }
}

// ---------- Excel ----------
async function baixarExcel() {
  const botao = el('baixar-excel');
  botao.disabled = true;
  try {
    const resposta = await chamar('/precos/varejo/excel');
    if (!resposta.ok) {
      const corpo = await resposta.json().catch(() => ({}));
      throw new Error(corpo.erro || 'Não foi possível gerar a planilha.');
    }
    const nome = ((resposta.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/) || [])[1]
      || 'tabela_de_precos.xlsx';
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await resposta.blob());
    link.download = nome;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  } catch (erro) {
    mostrarStatus(`Excel: ${erro.message}`, true);
  } finally {
    botao.disabled = false;
  }
}

// ---------- Abas ----------
// Só marca os botões (na abertura, antes do menu e da primeira carga)
function marcarAba(nova) {
  aba = nova;
  for (const botao of el('abas').querySelectorAll('[data-aba]')) {
    const ativa = botao.dataset.aba === aba;
    botao.classList.toggle('aba--ativa', ativa);
    botao.setAttribute('aria-pressed', String(ativa));
  }
  // O Excel é da tabela de preços (todos os produtos)
  el('baixar-excel').hidden = aba !== 'todos';
}

function trocarAba(nova) {
  marcarAba(nova);
  if (dados[aba]) mostrarLista();
  else carregar();
}

document.addEventListener('DOMContentLoaded', async () => {
  if (!chave.ler()) {
    const informada = window.prompt('Informe a chave de acesso:');
    if (!informada) {
      mostrarStatus('É preciso entrar no painel para ver esta tela.', true);
      return;
    }
    chave.guardar(informada.trim());
  }
  try {
    const setores = await modulos.setoresDaChave();
    podeHistorico = modulos.temPermissao('precos_historico');
    el('abas').querySelector('[data-aba="vendidos"]').hidden = !podeHistorico;
    if (!podeHistorico) aba = 'todos';
    // Marca a aba certa antes de desenhar o menu (o menu lê a aba ativa da tela)
    marcarAba(aba);
    modulos.desenharMenu(setores, 'precos');
  } catch (erro) {
    if (erro.chaveInvalida) {
      chave.apagar();
      window.location.reload();
      return;
    }
  }

  el('trocar-chave').addEventListener('click', () => {
    chave.apagar();
    window.location.reload();
  });
  el('abas').addEventListener('click', (evento) => {
    const botao = evento.target.closest('[data-aba]');
    if (!botao || botao.dataset.aba === aba) return;
    trocarAba(botao.dataset.aba);
  });
  el('form-pesquisa').addEventListener('submit', (evento) => evento.preventDefault());
  el('pesquisa-termo').addEventListener('input', () => {
    el('limpar-pesquisa').hidden = el('pesquisa-termo').value.trim() === '';
    if (atualizadoEm) mostrarLista();
  });
  el('limpar-pesquisa').addEventListener('click', () => {
    el('pesquisa-termo').value = '';
    el('limpar-pesquisa').hidden = true;
    mostrarLista();
  });
  el('atualizar').addEventListener('click', carregar);
  el('baixar-excel').addEventListener('click', baixarExcel);
  el('ficha-fechar').addEventListener('click', () => el('ficha').close());
  // Trocou a loja no menu: os preços não mudam por loja, mas os vendidos sim
  modulos.aoMudarLoja(() => {
    dados.vendidos = null;
    if (aba === 'vendidos') carregar();
  });

  carregar();
});
