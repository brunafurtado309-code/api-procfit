// Financeiro > Contas a receber > Follow-up de pedidos (dez/2026).
// Uma chamada (/financeiro/follow-up) traz o resumo por status do período e a lista filtrada
// (padrão: só pendências). Clicar num cartão de status filtra a lista; a paginação é feita aqui na tela.
(function () {
  const el = (id) => document.getElementById(id);
  const n = (v) => Number(v) || 0;
  const moeda = (v) => n(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const inteiro = (v) => n(v).toLocaleString('pt-BR');
  const dataBR = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '—');
  const chave = () => sessionStorage.getItem('apiKey') || '';
  const PAGINA = 'followup';

  let dados = null;
  let statusEscolhido = null; // cartão clicado
  let pagina = 1;
  let porPagina = 20;

  const criar = (tag, classe, texto) => {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto != null) e.textContent = texto;
    return e;
  };
  // Toda célula em uma linha só (padrão ERP): a tabela rola para o lado se o status for longo
  function celula(valor, classe = '', pequena = '') {
    const td = criar('td', `sem-quebra ${classe}`.trim());
    if (valor instanceof Node) td.append(valor);
    else td.append(String(valor ?? '—'));
    if (pequena) td.append(criar('span', 'qtd', pequena));
    return td;
  }
  const status = (texto, erro = false) => {
    el('status').textContent = texto || '';
    el('status').classList.toggle('status--erro', erro);
  };

  // ---------- Período ----------
  const formatarData = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  function periodoPronto(nome) {
    const hoje = new Date();
    if (nome === 'mes') return { inicio: formatarData(new Date(hoje.getFullYear(), hoje.getMonth(), 1)), fim: formatarData(hoje) };
    const dias = Number(nome);
    return { inicio: formatarData(new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() - (dias - 1))), fim: formatarData(hoje) };
  }
  function marcarAtalho() {
    for (const b of el('atalhos').querySelectorAll('[data-dias]')) {
      const p = periodoPronto(b.dataset.dias);
      b.classList.toggle('atalho--ativo', p.inicio === el('inicio').value && p.fim === el('fim').value);
    }
  }

  function filtros() {
    return {
      inicio: el('inicio').value,
      fim: el('fim').value,
      busca: el('pesquisa-termo').value.trim(),
      pendencia: statusEscolhido ? 'todos' : el('filtro-pendencia').value,
      entrega: el('filtro-entrega').value,
      status: statusEscolhido,
    };
  }

  async function api(caminho, params = {}) {
    const url = new URL(caminho, location.origin);
    for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
    if (typeof modulos !== 'undefined') modulos.marcarLoja(url); // loja do menu
    const r = await fetch(url, { headers: { 'x-api-key': chave() } });
    if (r.status === 401) { sessionStorage.removeItem('apiKey'); location.href = 'financeiro.html'; throw new Error('Chave inválida'); }
    if (r.status === 403) throw new Error('Esta chave não tem acesso ao financeiro.');
    return r;
  }

  // ---------- Carregar ----------
  async function carregar() {
    const f = filtros();
    estado.salvar(PAGINA, {
      inicio: f.inicio, fim: f.fim, busca: f.busca, pendencia: el('filtro-pendencia').value, entrega: f.entrega,
    });
    status('Carregando o follow-up… (olha pedido, nota, cupom, títulos e carga de cada pedido)');
    try {
      const r = await api('/financeiro/follow-up', f);
      const corpo = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(corpo.erro || 'Não foi possível carregar o follow-up.');
      dados = corpo;
      preencherEntregas();
      pagina = 1;
      desenhar();
      el('painel').hidden = false;
      const loja = await modulos.nomeDaLoja?.();
      status(`${loja ? `${loja} · ` : 'Todas as lojas · '}pedidos de ${dataBR(corpo.filtros.inicio)} a ${dataBR(corpo.filtros.fim)}`
        + ` · atualizado às ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`);
    } catch (erro) {
      status(erro.message, true);
    }
  }

  function preencherEntregas() {
    const select = el('filtro-entrega');
    if (select.options.length > 1) return;
    const guardado = estado.ler(PAGINA).entrega ?? '';
    for (const [codigo, nome] of Object.entries(dados.entregas)) select.append(new Option(nome, codigo));
    select.value = guardado;
  }

  function desenhar() {
    desenharTotais();
    desenharCartoes();
    desenharLista();
  }

  function desenharTotais() {
    const t = dados.totais;
    el('total-saldo').textContent = moeda(t.saldo_pendente);
    el('total-explica').textContent = `saldo devedor dos ${inteiro(t.pendentes)} pedidos que precisam de ação`;
    el('ind-pedidos').textContent = inteiro(t.pedidos);
    el('ind-pendentes').textContent = inteiro(t.pendentes);
    // Mais antiga entre as pendências que vieram na lista
    const pendentes = dados.lista.filter((l) => l.pendencia === 'Sim').map((l) => l.dia).sort();
    el('ind-antiga').textContent = pendentes.length ? `${dataBR(pendentes[0])} · ${diasDesde(pendentes[0])} dias` : '—';
  }

  const diasDesde = (iso) => Math.max(0, Math.floor((Date.now() - new Date(`${String(iso).slice(0, 10)}T00:00:00`)) / 86400000));

  function desenharCartoes() {
    const itens = dados.resumo.filter((s) => s.pedidos > 0 || s.pendencia);
    el('cartoes').replaceChildren(...itens.map((s) => {
      const ativo = statusEscolhido === s.status;
      const b = criar('button', `cartao${ativo ? ' cartao--ativo' : ''}`);
      b.type = 'button';
      b.title = s.texto;
      b.setAttribute('aria-pressed', String(ativo));
      const v = criar('p', `cartao-valor${s.pendencia && s.pedidos > 0 ? ' negativo' : ''}`, inteiro(s.pedidos));
      const nota = s.saldo > 0.009 ? `saldo ${moeda(s.saldo)}` : `valor ${moeda(s.valor)}`;
      b.append(criar('h3', null, s.texto), v, criar('p', 'cartao-nota', nota));
      b.addEventListener('click', () => { statusEscolhido = ativo ? null : s.status; carregar(); });
      return b;
    }));
  }

  function desenharLista() {
    const lista = dados.lista;
    const escolhido = dados.resumo.find((s) => s.status === statusEscolhido);
    const rotulo = escolhido ? escolhido.texto
      : { sim: 'só pendências', todos: 'todos os pedidos', nao: 'sem pendência' }[el('filtro-pendencia').value];
    el('titulo-lista').textContent = `Pedidos · ${rotulo} (${inteiro(lista.length)})`;
    el('explica-lista').textContent = 'Mesmas colunas da planilha de follow-up. "Dias" = dias desde o pedido. '
      + 'Clique no nº do pedido para ver produtos, nota, cupom e títulos.'
      + (lista.length >= 5000 ? ' A lista mostra os 5.000 mais recentes; o Excel traz todos.' : '');

    const inicio = (pagina - 1) * porPagina;
    pagina = paginacao.desenhar(el('paginador'), {
      total: lista.length, pagina, porPagina,
      aoMudar: (p) => { pagina = p.pagina; porPagina = p.porPagina; paginacao.guardar(PAGINA, porPagina); desenharLista(); },
    });

    const linhas = lista.slice(inicio, inicio + porPagina).map((l) => {
      const tr = criar('tr');
      if (l.pendencia === 'Sim') tr.className = 'linha-vencida';
      tr.append(
        celula(l.status_texto, 'esquerda'),
        celula(l.pendencia, l.pendencia === 'Sim' ? 'negativo' : ''),
        celula(inteiro(diasDesde(l.dia))),
        celula(l.vendedor || '—', 'esquerda'),
        celula(pedidoJanela.link(l.pedido)),
        celula(l.empresa),
        celula(dataBR(l.dia)),
        celula(l.entrega || '—', 'esquerda'),
        celula(`${l.cod_cliente ?? ''} · ${l.cliente || '—'}`, 'esquerda'),
        celula(n(l.frete) ? moeda(l.frete) : '—'),
        celula(moeda(l.valor)),
        celula(n(l.saldo) > 0.009 ? moeda(l.saldo) : '—', n(l.saldo) > 0.009 ? 'negativo' : ''),
        celula(l.nota ?? '—'),
        celula(l.cupom_fiscal || '—', 'esquerda'),
        celula(l.despacho ?? '—'),
      );
      return tr;
    });
    if (!linhas.length) {
      const tr = criar('tr');
      const td = celula('Nenhum pedido com esses filtros.', 'vazio');
      td.colSpan = 15;
      tr.append(td);
      linhas.push(tr);
    }
    el('tabela').tBodies[0].replaceChildren(...linhas);
  }

  async function baixarExcel() {
    const botao = el('baixar-excel');
    botao.disabled = true;
    status('Gerando o Excel…');
    try {
      const r = await api('/financeiro/follow-up/excel', filtros());
      if (!r.ok) { const c = await r.json().catch(() => ({})); throw new Error(c.erro || 'Não foi possível gerar a planilha.'); }
      const nome = ((r.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/) || [])[1] || 'follow-up-pedidos.xlsx';
      const link = document.createElement('a');
      link.href = URL.createObjectURL(await r.blob());
      link.download = nome;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      status(`Excel baixado: ${nome}`);
    } catch (erro) {
      status(erro.message, true);
    } finally {
      botao.disabled = false;
    }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    if (!chave()) { location.href = 'financeiro.html'; return; }
    try {
      modulos.desenharMenu(await modulos.setoresDaChave(), 'financeiro');
      modulos.aoMudarLoja(() => carregar()); // trocar a loja no menu atualiza sem recarregar a página
    } catch (erro) {
      if (erro.chaveInvalida) { sessionStorage.removeItem('apiKey'); location.href = 'financeiro.html'; return; }
    }
    pedidoJanela.configurar({ setor: 'financeiro' });
    porPagina = paginacao.lembrar(PAGINA, 20);

    // Período padrão: últimos 60 dias (pendência costuma ficar semanas em aberto)
    const padrao = periodoPronto('60');
    el('inicio').value = padrao.inicio;
    el('fim').value = padrao.fim;
    const guardado = estado.aplicarCampos(PAGINA, {
      inicio: 'inicio', fim: 'fim', busca: 'pesquisa-termo', pendencia: 'filtro-pendencia',
    });
    el('limpar-pesquisa').hidden = !guardado.busca;
    marcarAtalho();

    el('trocar-chave').addEventListener('click', () => { sessionStorage.removeItem('apiKey'); location.href = 'financeiro.html'; });
    el('form-pesquisa').addEventListener('submit', (ev) => {
      ev.preventDefault();
      el('limpar-pesquisa').hidden = !el('pesquisa-termo').value.trim();
      carregar();
    });
    el('limpar-pesquisa').addEventListener('click', () => {
      el('pesquisa-termo').value = '';
      el('limpar-pesquisa').hidden = true;
      carregar();
    });
    el('atalhos').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-dias]');
      if (!b) return;
      const p = periodoPronto(b.dataset.dias);
      el('inicio').value = p.inicio;
      el('fim').value = p.fim;
      marcarAtalho();
      carregar();
    });
    el('inicio').addEventListener('change', marcarAtalho);
    el('fim').addEventListener('change', marcarAtalho);
    el('filtros').addEventListener('submit', (ev) => { ev.preventDefault(); carregar(); });
    // Trocar "Mostrar" ou "Entrega" tira o cartão escolhido e já atualiza
    for (const id of ['filtro-pendencia', 'filtro-entrega']) {
      el(id).addEventListener('change', () => { statusEscolhido = null; carregar(); });
    }
    el('baixar-excel').addEventListener('click', baixarExcel);
    carregar();
  });
})();
