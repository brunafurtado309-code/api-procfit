// Financeiro > Contas a receber > Boletos e prazos (dez/2026).
// No mesmo jeito do Follow-up de pedidos: uma chamada (/financeiro/boletos-prazos) traz todos os
// títulos do recorte; os cartões de situação, os filtros de cada coluna e a paginação são feitos aqui
// na tela, sem ir de novo ao banco. Uma linha por título (parcela); os títulos do mesmo pedido ficam
// juntos. "ver" abre tudo o que aconteceu com o título (prorrogações e extrato).
(function () {
  const el = (id) => document.getElementById(id);
  const n = (v) => Number(v) || 0;
  const moeda = (v) => n(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const inteiro = (v) => n(v).toLocaleString('pt-BR');
  const dataBR = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '—');
  const quando = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '');
  const chave = () => sessionStorage.getItem('apiKey') || '';
  const PAGINA = 'boletos';

  let dados = null;
  let situacaoEscolhida = null; // cartão clicado
  let pagina = 1;
  let porPagina = 20;
  const colunas = {}; // filtros da linha embaixo do cabeçalho: { chave: valor }
  let listaVisivel = [];

  const criar = (tag, classe, texto) => {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto != null) e.textContent = texto;
    return e;
  };
  // Toda célula em uma linha só (padrão ERP); "pequena" vai embaixo, em letra menor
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

  // ---------- Período (data de vencimento) ----------
  const formatarData = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const somarDias = (d, dias) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + dias);
  function periodoPronto(nome) {
    const hoje = new Date();
    if (nome === 'tudo') return { inicio: '', fim: '' };
    if (nome === 'mes') {
      return { inicio: formatarData(new Date(hoje.getFullYear(), hoje.getMonth(), 1)),
        fim: formatarData(new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0)) };
    }
    if (nome === 'ult30') return { inicio: formatarData(somarDias(hoje, -30)), fim: formatarData(somarDias(hoje, -1)) };
    if (nome === 'prox7') return { inicio: formatarData(hoje), fim: formatarData(somarDias(hoje, 6)) };
    return { inicio: formatarData(hoje), fim: formatarData(somarDias(hoje, 29)) }; // prox30
  }
  function marcarAtalho() {
    for (const b of el('atalhos').querySelectorAll('[data-periodo]')) {
      const p = periodoPronto(b.dataset.periodo);
      b.classList.toggle('atalho--ativo', p.inicio === el('inicio').value && p.fim === el('fim').value);
    }
  }

  function filtros() {
    return {
      inicio: el('inicio').value,
      fim: el('fim').value,
      busca: el('pesquisa-termo').value.trim(),
      mostrar: el('filtro-mostrar').value,
      forma: el('filtro-forma').value,
    };
  }

  async function api(caminho, params = {}, opcoes = {}) {
    const url = new URL(caminho, location.origin);
    for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
    if (typeof modulos !== 'undefined') modulos.marcarLoja(url); // loja do menu
    const r = await fetch(url, { ...opcoes, headers: { 'x-api-key': chave(), ...(opcoes.headers || {}) } });
    if (r.status === 401) { sessionStorage.removeItem('apiKey'); location.href = 'financeiro.html'; throw new Error('Chave inválida'); }
    if (r.status === 403) throw new Error('Esta chave não tem acesso ao contas a receber.');
    return r;
  }

  // ---------- Carregar ----------
  async function carregar() {
    const f = filtros();
    estado.salvar(PAGINA, { busca: f.busca, mostrar: f.mostrar, forma: f.forma });
    status('Carregando os boletos… (títulos de cada pedido, prorrogações e baixas)');
    try {
      const r = await api('/financeiro/boletos-prazos', f);
      const corpo = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(corpo.erro || 'Não foi possível carregar os boletos.');
      dados = corpo;
      pagina = 1;
      desenhar();
      el('painel').hidden = false;
      const loja = await modulos.nomeDaLoja?.();
      const p = corpo.filtros;
      const periodo = p.inicio || p.fim
        ? `vencimento ${p.inicio ? `de ${dataBR(p.inicio)} ` : ''}${p.fim ? `até ${dataBR(p.fim)}` : ''}`.trim()
        : 'todos os vencimentos';
      status(`${loja ? `${loja} · ` : 'Todas as lojas · '}${periodo}`
        + ` · atualizado às ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`);
    } catch (erro) {
      status(erro.message, true);
    }
  }

  function desenhar() {
    desenharTotais();
    desenharCartoes();
    montarFiltrosColuna();
    desenharLista();
  }

  function desenharTotais() {
    const t = dados.totais;
    el('etiqueta-hoje').textContent = `situação em ${dataBR(dados.filtros.hoje)}`;
    el('total-saldo').textContent = moeda(t.saldo);
    el('total-explica').textContent = `saldo em aberto de ${inteiro(t.titulos)} títulos de ${inteiro(t.clientes)} clientes`;
    el('ind-atrasado').textContent = moeda(t.atrasado);
    el('ind-pedidos').textContent = inteiro(t.pedidos);
    el('ind-prorrogados').textContent = inteiro(t.prorrogados);
  }

  function desenharCartoes() {
    el('cartoes').replaceChildren(...dados.resumo.filter((s) => s.titulos > 0 || s.acao).map((s) => {
      const ativo = situacaoEscolhida === s.situacao;
      const b = criar('button', `cartao${ativo ? ' cartao--ativo' : ''}`);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(ativo));
      const v = criar('p', `cartao-valor${s.acao && s.titulos > 0 ? ' negativo' : ''}`, inteiro(s.titulos));
      const nota = s.saldo > 0.009 ? `saldo ${moeda(s.saldo)}` : `valor ${moeda(s.valor)}`;
      b.append(criar('h3', null, s.situacao), v, criar('p', 'cartao-nota', nota));
      b.addEventListener('click', () => {
        situacaoEscolhida = ativo ? null : s.situacao;
        pagina = 1;
        desenharCartoes();
        desenharLista();
      });
      return b;
    }));
  }

  // ---------- Filtros de cada coluna (linha embaixo do cabeçalho) ----------
  // Mesma ordem das colunas. tipo: 'lista' (valores que aparecem), 'opcoes' (fixas), 'texto' (contém)
  // ou null (sem filtro). teste(linha, valor) diz se a linha passa.
  const temValor = (v) => v !== null && v !== undefined && v !== '';
  const datasDa = (campo) => () => [...new Set(dados.lista.map((l) => String(l[campo] || '').slice(0, 10)).filter(Boolean))]
    .sort().map((d) => [d, dataBR(d)]);
  const FILTROS_COLUNA = [
    { chave: 'situacao', tipo: 'lista', valor: (l) => l.situacao },
    { chave: 'atraso', tipo: 'opcoes',
      opcoes: [['7', 'até 7 dias'], ['15', '8 a 15'], ['30', '16 a 30'], ['31', 'mais de 30'], ['sem', 'Sem atraso']],
      teste: (l, v) => {
        const d = n(l.dias_atraso);
        if (v === 'sem') return d <= 0;
        return { 7: d >= 1 && d <= 7, 15: d >= 8 && d <= 15, 30: d >= 16 && d <= 30, 31: d > 30 }[v];
      } },
    { chave: 'pedido', tipo: 'texto', valor: (l) => String(l.pedido ?? '') },
    { chave: 'empresa', tipo: 'lista', valor: (l) => (temValor(l.empresa) ? String(l.empresa) : '') },
    { chave: 'pedido_dia', tipo: 'texto', valor: (l) => dataBR(l.pedido_dia) },
    { chave: 'vendedor', tipo: 'lista', valor: (l) => l.vendedor },
    { chave: 'cliente', tipo: 'texto', valor: (l) => `${l.cod_cliente ?? ''} ${l.cliente ?? ''}` },
    { chave: 'nota', tipo: 'texto', valor: (l) => String(l.nota ?? '') },
    { chave: 'titulo', tipo: 'texto', valor: (l) => l.titulo },
    { chave: 'parcela', tipo: 'opcoes', opcoes: [['unica', 'Única'], ['varias', 'Parcelado']],
      teste: (l, v) => (n(l.parcela_total) > 1) === (v === 'varias') },
    { chave: 'forma', tipo: 'lista', valor: (l) => l.forma },
    { chave: 'emissao', tipo: 'opcoes', opcoes: datasDa('emissao'), teste: (l, v) => String(l.emissao || '').slice(0, 10) === v },
    { chave: 'venc_original', tipo: 'opcoes', opcoes: datasDa('venc_original'),
      teste: (l, v) => String(l.venc_original || '').slice(0, 10) === v },
    { chave: 'venc_atual', tipo: 'opcoes', opcoes: datasDa('venc_atual'), teste: (l, v) => String(l.venc_atual || '').slice(0, 10) === v },
    { chave: 'prorrogacoes', tipo: 'opcoes', opcoes: [['com', 'Data mudada'], ['sem', 'Sem mudança'], ['2', 'Mudada 2 vezes ou mais']],
      teste: (l, v) => (v === '2' ? n(l.prorrogacoes) >= 2 : (n(l.prorrogacoes) > 0) === (v === 'com')) },
    { chave: 'prorrogado_por', tipo: 'lista', valor: (l) => l.prorrogado_por },
    { chave: 'valor', tipo: null },
    { chave: 'recebido', tipo: 'opcoes', opcoes: [['com', 'Com recebimento'], ['sem', 'Nada recebido']],
      teste: (l, v) => (n(l.recebido) > 0.009) === (v === 'com') },
    { chave: 'saldo', tipo: 'opcoes', opcoes: [['com', 'Com saldo'], ['sem', 'Sem saldo']],
      teste: (l, v) => (n(l.saldo) > 0.009) === (v === 'com') },
    { chave: 'baixa_por', tipo: 'lista', valor: (l) => l.baixa_por },
    { chave: 'observacao', tipo: 'texto', valor: (l) => l.observacao },
    { chave: 'historico', tipo: null },
  ];

  function passaNosFiltros(l) {
    if (situacaoEscolhida && l.situacao !== situacaoEscolhida) return false;
    return FILTROS_COLUNA.every((f) => {
      const v = colunas[f.chave];
      if (!f.tipo || !temValor(v)) return true;
      if (f.teste) return f.teste(l, v);
      const texto = String(f.valor(l) ?? '');
      if (f.tipo === 'texto') return texto.toLowerCase().includes(String(v).toLowerCase());
      return texto === v;
    });
  }

  function montarFiltrosColuna() {
    el('linha-filtros').replaceChildren(...FILTROS_COLUNA.map((f) => {
      const th = criar('th');
      if (!f.tipo) return th;
      let campo;
      if (f.tipo === 'texto') {
        campo = criar('input');
        campo.type = 'search';
        campo.placeholder = 'contém…';
        campo.value = colunas[f.chave] ?? '';
        campo.addEventListener('input', () => { colunas[f.chave] = campo.value.trim(); pagina = 1; desenharLista(); });
      } else {
        campo = criar('select');
        campo.append(new Option('Todos', ''));
        const opcoes = f.tipo === 'opcoes' ? (typeof f.opcoes === 'function' ? f.opcoes() : f.opcoes)
          : [...new Set(dados.lista.map((l) => f.valor(l)).filter(temValor))]
            .sort((a, b) => String(a).localeCompare(String(b), 'pt-BR', { numeric: true }))
            .map((v) => [v, v]);
        for (const [valor, rotulo] of opcoes) campo.append(new Option(rotulo, valor));
        if (opcoes.some(([valor]) => valor === colunas[f.chave])) campo.value = colunas[f.chave];
        else delete colunas[f.chave];
        campo.addEventListener('change', () => { colunas[f.chave] = campo.value; pagina = 1; desenharLista(); });
      }
      campo.setAttribute('aria-label', `Filtrar coluna ${f.chave}`);
      th.append(campo);
      return th;
    }));
  }

  function limparFiltrosColuna() {
    for (const k of Object.keys(colunas)) delete colunas[k];
    situacaoEscolhida = null;
    desenharCartoes();
    montarFiltrosColuna();
    pagina = 1;
    desenharLista();
  }

  const ATRASO = new Set(['Atrasado', 'Atrasado, pago em parte', 'Vence hoje']);

  function desenharLista() {
    const filtrando = !!situacaoEscolhida || FILTROS_COLUNA.some((f) => f.tipo && temValor(colunas[f.chave]));
    const lista = filtrando ? dados.lista.filter(passaNosFiltros) : dados.lista;
    listaVisivel = lista;
    el('limpar-colunas').hidden = !filtrando;
    const saldo = lista.reduce((t, l) => t + Math.max(0, n(l.saldo)), 0);
    const pedidos = new Set(lista.map((l) => l.pedido).filter((p) => p != null)).size;
    el('titulo-lista').textContent = `Títulos${situacaoEscolhida ? ` · ${situacaoEscolhida}` : ''} (${inteiro(lista.length)}`
      + `${filtrando ? ` de ${inteiro(dados.lista.length)}` : ''} · ${inteiro(pedidos)} pedidos)`
      + `${saldo > 0.009 ? ` · saldo ${moeda(saldo)}` : ''}`;
    el('explica-lista').textContent = 'Uma linha por título (parcela). Os títulos do mesmo pedido ficam juntos, inclusive os já pagos '
      + 'e os de outra forma (ex.: parte em PIX). "Venc. original" é a data com que o título nasceu; "Venc. atual" é a que vale hoje, '
      + 'depois das prorrogações. "ver" mostra cada mudança de data e cada baixa, com quem fez. Clique no nº do pedido para ver o pedido.'
      + (dados.lista.length >= 20000 ? ' A lista mostra no máximo 20.000 títulos; use o período para ver o resto.' : '');

    const inicio = (pagina - 1) * porPagina;
    pagina = paginacao.desenhar(el('paginador'), {
      total: lista.length, pagina, porPagina,
      aoMudar: (p) => { pagina = p.pagina; porPagina = p.porPagina; paginacao.guardar(PAGINA, porPagina); desenharLista(); },
    });

    let pedidoAnterior;
    const linhas = lista.slice(inicio, inicio + porPagina).map((l) => {
      const tr = criar('tr');
      const classes = [];
      if (ATRASO.has(l.situacao)) classes.push('linha-vencida');
      if (l.pedido !== pedidoAnterior) classes.push('inicio-pedido');
      if (n(l.saldo) <= 0.009) classes.push('linha-paga');
      tr.className = classes.join(' ');
      pedidoAnterior = l.pedido;

      const ver = criar('button', 'botao-texto', 'ver');
      ver.type = 'button';
      ver.setAttribute('aria-label', `Histórico do título ${l.titulo}`);
      ver.addEventListener('click', () => abrirTitulo(l));

      const mudou = n(l.prorrogacoes) > 0;
      const manutencao = l.prorrogado_por
        ? celula(`${l.prorrogado_por} · ${quando(l.prorrogado_em)}`, 'esquerda', l.motivo ? ` ${l.motivo}` : '')
        : celula('—', 'esquerda');
      const baixa = l.baixa_dia
        ? celula(`${dataBR(l.baixa_dia)} · ${l.baixa_onde || '—'}`, 'esquerda',
          ` ${[l.baixa_forma, l.baixa_por].filter(Boolean).join(' · ')}`)
        : celula('—', 'esquerda');
      const obs = l.observacao
        ? celula(l.observacao, 'esquerda celula-observacao', l.observacao_por ? ` ${l.observacao_por} · ${quando(l.observacao_em)}` : '')
        : celula('—', 'esquerda');
      if (l.observacao) obs.title = l.observacao;

      tr.append(
        celula(l.situacao, `esquerda${ATRASO.has(l.situacao) ? ' negativo' : ''}`),
        celula(n(l.dias_atraso) > 0 ? `${inteiro(l.dias_atraso)} ${n(l.dias_atraso) === 1 ? 'dia' : 'dias'}` : '—',
          n(l.dias_atraso) > 0 ? 'negativo' : ''),
        celula(l.pedido ? pedidoJanela.link(l.pedido) : '—'),
        celula(l.empresa ?? '—'),
        celula(dataBR(l.pedido_dia)),
        celula(l.vendedor || '—', 'esquerda'),
        celula(`${l.cod_cliente ?? ''} · ${l.cliente || '—'}`, 'esquerda'),
        celula(l.nota ?? '—'),
        celula(l.titulo || '—', 'esquerda', l.origem && l.origem !== 'Nota fiscal' ? ` ${l.origem}` : ''),
        celula(n(l.parcela_total) > 1 ? `${l.parcela_num} de ${l.parcela_total}` : 'única'),
        celula(l.forma || '—', 'esquerda'),
        celula(dataBR(l.emissao)),
        celula(dataBR(l.venc_original), mudou ? 'riscado' : ''),
        celula(dataBR(l.venc_atual), n(l.dias_atraso) > 0 ? 'negativo' : '', n(l.prazo_dias) ? ` ${inteiro(l.prazo_dias)} dias de prazo` : ''),
        celula(mudou ? `${inteiro(l.prorrogacoes)}×` : '—', mudou ? 'destaque-texto' : ''),
        manutencao,
        celula(moeda(l.valor)),
        celula(n(l.recebido) > 0.009 ? moeda(l.recebido) : '—'),
        celula(n(l.saldo) > 0.009 ? moeda(l.saldo) : '—', n(l.saldo) > 0.009 && n(l.dias_atraso) > 0 ? 'negativo' : ''),
        baixa,
        obs,
        celula(ver),
      );
      return tr;
    });
    if (!linhas.length) {
      const tr = criar('tr');
      const td = celula(filtrando ? 'Nenhum título com os filtros da tabela.' : 'Nenhum título com esses filtros.', 'vazio');
      td.colSpan = FILTROS_COLUNA.length;
      tr.append(td);
      linhas.push(tr);
    }
    el('tabela').tBodies[0].replaceChildren(...linhas);
  }

  // ---------- Tudo o que aconteceu com um título ----------
  async function abrirTitulo(l) {
    const janela = el('janela-titulo');
    el('titulo-janela').textContent = `Título ${l.titulo}${l.pedido ? ` · pedido ${l.pedido}` : ''}`;
    el('janela-explica').textContent = `${l.cod_cliente ?? ''} · ${l.cliente || ''} — carregando…`;
    el('janela-prorrogacoes').replaceChildren();
    el('janela-extrato').replaceChildren();
    janela.showModal();
    try {
      const r = await api(`/financeiro/boletos-prazos/titulos/${l.id}`);
      const corpo = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(corpo.erro || 'Não foi possível carregar o título.');
      const t = corpo.titulo;
      el('janela-explica').textContent = `${t.cod_cliente ?? ''} · ${t.cliente || ''} — valor ${moeda(t.valor)}, `
        + `emitido em ${dataBR(t.emissao)}, vence em ${dataBR(t.venc_atual)}.`;

      const prorrog = corpo.prorrogacoes.map((p) => {
        const tr = criar('tr');
        const semMudanca = p.venc_antes === p.venc_depois;
        tr.append(
          celula(quando(p.quando), 'esquerda'),
          celula(p.usuario || '—', 'esquerda'),
          celula(dataBR(p.venc_antes)),
          celula(dataBR(p.venc_depois)),
          celula(semMudanca ? 'sem mudança' : `${n(p.dias) > 0 ? '+' : ''}${inteiro(p.dias)}`, semMudanca ? 'explica' : ''),
          celula(p.motivo || '—', 'esquerda'),
        );
        return tr;
      });
      if (!prorrog.length) {
        const tr = criar('tr');
        const td = celula('O vencimento nunca foi mudado.', 'vazio');
        td.colSpan = 6;
        tr.append(td);
        prorrog.push(tr);
      }
      el('janela-prorrogacoes').replaceChildren(...prorrog);

      el('janela-extrato').replaceChildren(...corpo.extrato.map((x) => {
        const tr = criar('tr');
        const valor = n(x.credito) - n(x.debito); // crédito aumenta a dívida, débito diminui
        tr.append(
          celula(dataBR(x.dia)),
          celula(x.tipo, 'esquerda'),
          celula(`${valor < 0 ? '−' : '+'} ${moeda(Math.abs(valor))}`, valor < 0 ? '' : 'negativo'),
          celula(x.onde || '—', 'esquerda'),
          celula(x.forma || '—', 'esquerda'),
          celula(x.usuario || '—', 'esquerda'),
        );
        return tr;
      }));
    } catch (erro) {
      el('janela-explica').textContent = erro.message;
    }
  }

  async function baixarExcel() {
    const botao = el('baixar-excel');
    botao.disabled = true;
    status('Gerando o Excel…');
    try {
      // Com filtro na tabela (ou cartão), manda os títulos que sobraram (POST); sem filtro, os filtros de cima bastam
      const filtrando = listaVisivel.length !== dados?.lista.length;
      const r = filtrando
        ? await api('/financeiro/boletos-prazos/excel', filtros(), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: listaVisivel.map((l) => l.id) }),
        })
        : await api('/financeiro/boletos-prazos/excel', filtros());
      if (!r.ok) { const c = await r.json().catch(() => ({})); throw new Error(c.erro || 'Não foi possível gerar a planilha.'); }
      const nome = ((r.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/) || [])[1] || 'boletos-e-prazos.xlsx';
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
      modulos.aoMudarLoja(() => carregar());
    } catch (erro) {
      if (erro.chaveInvalida) { sessionStorage.removeItem('apiKey'); location.href = 'financeiro.html'; return; }
    }
    pedidoJanela.configurar({ setor: 'financeiro' });
    porPagina = paginacao.lembrar(PAGINA, 20);

    // Padrão: todos os vencimentos dos pedidos com título em aberto
    const guardado = estado.aplicarCampos(PAGINA, { busca: 'pesquisa-termo', mostrar: 'filtro-mostrar', forma: 'filtro-forma' });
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
      const b = ev.target.closest('[data-periodo]');
      if (!b) return;
      const p = periodoPronto(b.dataset.periodo);
      el('inicio').value = p.inicio;
      el('fim').value = p.fim;
      marcarAtalho();
      carregar();
    });
    el('inicio').addEventListener('change', marcarAtalho);
    el('fim').addEventListener('change', marcarAtalho);
    el('filtros').addEventListener('submit', (ev) => { ev.preventDefault(); carregar(); });
    for (const id of ['filtro-mostrar', 'filtro-forma']) el(id).addEventListener('change', () => carregar());
    el('baixar-excel').addEventListener('click', baixarExcel);
    el('limpar-colunas').addEventListener('click', limparFiltrosColuna);
    el('janela-fechar').addEventListener('click', () => el('janela-titulo').close());
    carregar();
  });
})();
