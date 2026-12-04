// Financeiro > Contas a receber > Follow-up de pedidos (dez/2026).
// Uma chamada (/financeiro/follow-up) traz o resumo por status do período e a lista filtrada
// (padrão: só pendências). Clicar num cartão de status filtra a lista. Os filtros de cada coluna
// (linha embaixo do cabeçalho) e a paginação são feitos aqui na tela, sem ir de novo ao banco.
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
  const colunas = {}; // filtros da linha embaixo do cabeçalho: { chave: valor }
  const marcados = new Set(); // pedidos marcados para a edição em lote
  let listaVisivel = []; // pedidos que passaram nos filtros da tabela (todas as páginas)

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
  // "tudo" = desde o início: data inicial vazia (a API traz todos os pedidos até a data final)
  function periodoPronto(nome) {
    const hoje = new Date();
    if (nome === 'tudo') return { inicio: '', fim: formatarData(hoje) };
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
    estado.salvar(PAGINA, { busca: f.busca, pendencia: el('filtro-pendencia').value, entrega: f.entrega });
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
      const periodo = corpo.filtros.inicio
        ? `pedidos de ${dataBR(corpo.filtros.inicio)} a ${dataBR(corpo.filtros.fim)}`
        : `pedidos desde o início até ${dataBR(corpo.filtros.fim)}`;
      status(`${loja ? `${loja} · ` : 'Todas as lojas · '}${periodo}`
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
    montarFiltrosColuna();
    preencherPessoas();
    preencherLote();
    el('aviso-edicao').hidden = dados.editavel;
    el('aviso-edicao').textContent = dados.editavel ? ''
      : 'O banco do painel não respondeu: as anotações não aparecem e não dá para editar agora. Atualize em instantes.';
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

  // Boleto em aberto com vencimento antes de hoje (mesma regra da API: status "vencido e não pago")
  const boletoVencido = (l) => !!l.boleto_vence && String(l.boleto_vence).slice(0, 10) < formatarData(new Date());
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


  // ---------- Filtros de cada coluna (linha embaixo do cabeçalho) ----------
  // Mesma ordem das colunas da tabela. tipo: 'lista' (valores que aparecem), 'opcoes' (fixas),
  // 'texto' (contém) ou null (coluna sem filtro). teste(linha, valor) diz se a linha passa.
  const temValor = (v) => v !== null && v !== undefined && v !== '';
  const FILTROS_COLUNA = [
    { chave: 'marcar', tipo: null },
    { chave: 'status', tipo: 'lista', valor: (l) => l.status_texto },
    { chave: 'pendencia', tipo: 'opcoes', opcoes: [['Sim', 'Sim'], ['Não', 'Não']], teste: (l, v) => l.pendencia === v },
    { chave: 'dias', tipo: 'opcoes', opcoes: [['7', 'até 7'], ['15', '8 a 15'], ['30', '16 a 30'], ['31', 'mais de 30']],
      teste: (l, v) => {
        const d = diasDesde(l.dia);
        return { 7: d <= 7, 15: d >= 8 && d <= 15, 30: d >= 16 && d <= 30, 31: d > 30 }[v];
      } },
    { chave: 'observacao', tipo: 'texto', valor: (l) => l.observacao },
    { chave: 'acompanhamento', tipo: 'lista', valor: (l) => l.acompanhamento },
    { chave: 'acao', tipo: 'lista', valor: (l) => l.acao },
    { chave: 'setor_origem', tipo: 'lista', valor: (l) => l.setor_origem },
    { chave: 'responsavel_origem', tipo: 'texto', valor: (l) => l.responsavel_origem },
    { chave: 'setor_resolucao', tipo: 'lista', valor: (l) => l.setor_resolucao },
    { chave: 'responsavel_resolucao', tipo: 'texto', valor: (l) => l.responsavel_resolucao },
    { chave: 'historico', tipo: null },
    { chave: 'vendedor', tipo: 'lista', valor: (l) => l.vendedor },
    { chave: 'pedido', tipo: 'texto', valor: (l) => String(l.pedido) },
    { chave: 'empresa', tipo: 'lista', valor: (l) => (temValor(l.empresa) ? String(l.empresa) : '') },
    // "dia": a coluna é uma data e o filtro tem calendário (dez/2026)
    { chave: 'data', tipo: null, dia: (l) => String(l.dia || '').slice(0, 10) },
    { chave: 'entrega', tipo: 'lista', valor: (l) => l.entrega },
    { chave: 'cliente', tipo: 'texto', valor: (l) => `${l.cod_cliente ?? ''} ${l.cliente ?? ''}` },
    { chave: 'frete', tipo: 'opcoes', opcoes: [['com', 'Com frete'], ['sem', 'Sem frete']],
      teste: (l, v) => (n(l.frete) > 0) === (v === 'com') },
    { chave: 'valor', tipo: null },
    { chave: 'saldo', tipo: 'opcoes', opcoes: [['com', 'Com saldo'], ['sem', 'Sem saldo']],
      teste: (l, v) => (n(l.saldo) > 0.009) === (v === 'com') },
    { chave: 'pagamento', tipo: 'lista', valor: (l) => l.pagamento },
    // Vencido / A vencer / Sem boleto e, embaixo, o calendário para escolher o dia do vencimento
    { chave: 'boleto_vence', tipo: 'opcoes', opcoes: [['vencido', 'Vencido'], ['avencer', 'A vencer'], ['sem', 'Sem boleto']],
      dia: (l) => String(l.boleto_vence || '').slice(0, 10),
      teste: (l, v) => {
        if (!l.boleto_vence) return v === 'sem';
        return boletoVencido(l) === (v === 'vencido');
      } },
    // Dias de atraso do boleto (só vem no status "Boleto emitido e enviado, atrasado")
    { chave: 'atraso', tipo: 'opcoes',
      opcoes: [['7', 'até 7 dias'], ['15', '8 a 15'], ['30', '16 a 30'], ['31', 'mais de 30'], ['sem', 'Sem atraso']],
      teste: (l, v) => {
        const d = n(l.dias_atraso);
        if (v === 'sem') return d <= 0;
        return { 7: d >= 1 && d <= 7, 15: d >= 8 && d <= 15, 30: d >= 16 && d <= 30, 31: d > 30 }[v];
      } },
    { chave: 'nota', tipo: 'opcoes', opcoes: [['com', 'Com NF-e'], ['sem', 'Sem NF-e']],
      teste: (l, v) => temValor(l.nota) === (v === 'com') },
    { chave: 'cupom', tipo: 'opcoes',
      opcoes: [['A', 'Cupom ativo'], ['C', 'Cupom cancelado'], ['P', 'Pendente emitir'], ['-', 'Sem cupom']],
      teste: (l, v) => {
        const c = l.cupom_fiscal || '';
        if (v === 'A') return c.startsWith('STATUS: A');
        if (v === 'C') return c.startsWith('STATUS: C');
        if (v === 'P') return c === 'PENDENTE EMITIR CUPOM';
        return c === '';
      } },
    { chave: 'despacho', tipo: 'opcoes', opcoes: [['com', 'Em carga'], ['sem', 'Sem carga']],
      teste: (l, v) => temValor(l.despacho) === (v === 'com') },
    { chave: 'cliente_prazo', tipo: 'lista', valor: (l) => l.cliente_prazo },
  ];

  function passaNosFiltros(l) {
    return FILTROS_COLUNA.every((f) => {
      const dia = colunas[`${f.chave}:dia`];
      if (f.dia && temValor(dia) && f.dia(l) !== dia) return false;
      const v = colunas[f.chave];
      if (!f.tipo || !temValor(v)) return true;
      if (f.teste) return f.teste(l, v);
      const texto = String(f.valor(l) ?? '');
      if (f.tipo === 'texto') return texto.toLowerCase().includes(String(v).toLowerCase());
      return texto === v;
    });
  }

  // Monta (ou remonta, a cada carga) a linha de filtros, mantendo o que já estava escolhido
  function montarFiltrosColuna() {
    el('linha-filtros').replaceChildren(...FILTROS_COLUNA.map((f) => {
      const th = criar('th');
      if (f.tipo === 'texto') {
        const campo = criar('input');
        campo.type = 'search';
        campo.placeholder = 'contém…';
        campo.value = colunas[f.chave] ?? '';
        campo.addEventListener('input', () => { colunas[f.chave] = campo.value.trim(); pagina = 1; desenharLista(); });
        campo.setAttribute('aria-label', `Filtrar coluna ${f.chave}`);
        th.append(campo);
      } else if (f.tipo) {
        const campo = criar('select');
        campo.append(new Option('Todos', ''));
        const opcoes = f.tipo === 'opcoes' ? (typeof f.opcoes === 'function' ? f.opcoes() : f.opcoes)
          : [...new Set(dados.lista.map((l) => f.valor(l)).filter(temValor))]
            .sort((a, b) => String(a).localeCompare(String(b), 'pt-BR', { numeric: true }))
            .map((v) => [v, v]);
        for (const [valor, rotulo] of opcoes) campo.append(new Option(rotulo, valor));
        // O que estava escolhido some da lista (ex.: mudou o período): volta para "Todos"
        if (opcoes.some(([valor]) => valor === colunas[f.chave])) campo.value = colunas[f.chave];
        else delete colunas[f.chave];
        campo.addEventListener('change', () => { colunas[f.chave] = campo.value; pagina = 1; desenharLista(); });
        campo.setAttribute('aria-label', `Filtrar coluna ${f.chave}`);
        th.append(campo);
      }
      // Coluna de data: calendário para escolher o dia (dez/2026). Vazio = todos os dias.
      if (f.dia) {
        const calendario = criar('input', 'filtro-dia');
        calendario.type = 'date';
        calendario.value = colunas[`${f.chave}:dia`] ?? '';
        calendario.title = 'Escolher o dia (apague para ver todos)';
        calendario.addEventListener('change', () => { colunas[`${f.chave}:dia`] = calendario.value; pagina = 1; desenharLista(); });
        calendario.setAttribute('aria-label', `Filtrar coluna ${f.chave} por dia`);
        th.append(calendario);
      }
      return th;
    }));
  }

  function limparFiltrosColuna() {
    for (const k of Object.keys(colunas)) delete colunas[k];
    montarFiltrosColuna();
    pagina = 1;
    desenharLista();
  }

  // ---------- Parte manual: campos editáveis na própria linha ----------
  // Cada mudança vai na hora para /financeiro/follow-up/:pedido (banco do painel) e fica no histórico.
  const QUANDO = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '');

  async function gravar(linha, campo, valor, td) {
    td.classList.remove('salvo', 'erro-salvar');
    td.classList.add('salvando');
    try {
      const url = new URL(`/financeiro/follow-up/${linha.pedido}`, location.origin);
      const r = await fetch(url, {
        method: 'PUT',
        headers: { 'x-api-key': chave(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ [campo]: valor }),
      });
      const corpo = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(corpo.erro || 'Não foi possível salvar.');
      linha[campo] = corpo[campo] ?? null;
      if (campo === 'acompanhamento') linha.acompanhamento = corpo.acompanhamento || 'Aguardando auditoria';
      linha.alterado_por = corpo.alterado_por;
      linha.alterado_em = corpo.alterado_em;
      td.closest('tr').title = textoAlteracao(linha);
      td.classList.add('salvo');
      setTimeout(() => td.classList.remove('salvo'), 1500);
      status(`Pedido ${linha.pedido} salvo.`);
    } catch (erro) {
      td.classList.add('erro-salvar');
      status(`Pedido ${linha.pedido}: ${erro.message}`, true);
    } finally {
      td.classList.remove('salvando');
    }
  }

  const textoAlteracao = (l) => (l.alterado_por ? `Última anotação: ${l.alterado_por} em ${QUANDO(l.alterado_em)}` : '');

  function campoLista(linha, campo, opcoes, { travado = false, motivo = '' } = {}) {
    const td = criar('td', 'sem-quebra esquerda coluna-manual');
    const select = criar('select', 'campo-linha');
    select.append(new Option('—', ''));
    for (const o of opcoes) select.append(new Option(o, o));
    select.value = linha[campo] ?? '';
    select.disabled = travado || !dados.editavel;
    if (motivo) select.title = motivo;
    select.setAttribute('aria-label', `${campo} do pedido ${linha.pedido}`);
    select.addEventListener('change', () => gravar(linha, campo, select.value, td));
    td.append(select);
    return td;
  }

  function campoTexto(linha, campo, { largo = false, lista = '' } = {}) {
    const td = criar('td', 'sem-quebra esquerda coluna-manual');
    const input = criar('input', `campo-linha${largo ? ' campo-linha--largo' : ''}`);
    input.type = 'text';
    input.value = linha[campo] ?? '';
    input.maxLength = largo ? 1000 : 80;
    input.disabled = !dados.editavel;
    input.placeholder = dados.editavel ? (largo ? 'escrever o que ocorreu…' : 'escrever…') : '';
    if (lista) input.setAttribute('list', lista);
    if (largo && input.value) input.title = input.value;
    input.setAttribute('aria-label', `${campo} do pedido ${linha.pedido}`);
    // Salva ao sair do campo ou com Enter (só se mudou)
    const salvarSeMudou = () => {
      const valor = input.value.trim();
      if (valor === (linha[campo] ?? '')) return;
      if (largo) input.title = valor;
      gravar(linha, campo, valor, td);
    };
    input.addEventListener('blur', salvarSeMudou);
    input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); input.blur(); } });
    td.append(input);
    return td;
  }

  function preencherPessoas() {
    const nomes = [...new Set(dados.lista.flatMap((l) => [l.vendedor, l.responsavel_origem, l.responsavel_resolucao])
      .filter(temValor))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    el('lista-pessoas').replaceChildren(...nomes.map((nome) => new Option(nome, nome)));
  }

  function desenharLista() {
    const filtrando = Object.values(colunas).some(temValor);
    const lista = filtrando ? dados.lista.filter(passaNosFiltros) : dados.lista;
    listaVisivel = lista;
    el('limpar-colunas').hidden = !filtrando;
    const escolhido = dados.resumo.find((s) => s.status === statusEscolhido);
    const rotulo = escolhido ? escolhido.texto
      : { sim: 'só pendências', todos: 'todos os pedidos', nao: 'sem pendência' }[el('filtro-pendencia').value];
    const saldo = lista.reduce((t, l) => t + n(l.saldo), 0);
    el('titulo-lista').textContent = `Pedidos · ${rotulo} (${inteiro(lista.length)}`
      + `${filtrando ? ` de ${inteiro(dados.lista.length)}, filtrados na tabela` : ''})`
      + `${saldo > 0.009 ? ` · saldo ${moeda(saldo)}` : ''}`;
    el('explica-lista').textContent = 'Mesmas colunas da planilha de follow-up. "Dias" = dias desde o pedido. '
      + 'As colunas em destaque são editáveis: escolha ou escreva e o painel salva na hora. '
      + 'Para mudar vários de uma vez, marque na primeira coluna (a de cima marca todos os filtrados). '
      + '"ver" mostra o histórico do pedido. Clique no nº do pedido para ver produtos, nota, cupom e títulos.'
      + (lista.length >= 5000 ? ' A lista mostra os 5.000 mais recentes; o Excel traz todos.' : '');

    const inicio = (pagina - 1) * porPagina;
    pagina = paginacao.desenhar(el('paginador'), {
      total: lista.length, pagina, porPagina,
      aoMudar: (p) => { pagina = p.pagina; porPagina = p.porPagina; paginacao.guardar(PAGINA, porPagina); desenharLista(); },
    });

    const linhas = lista.slice(inicio, inicio + porPagina).map((l) => {
      const tr = criar('tr');
      if (l.pendencia === 'Sim') tr.className = 'linha-vencida';
      tr.title = textoAlteracao(l);
      const marcar = criar('input');
      marcar.type = 'checkbox';
      marcar.checked = marcados.has(l.pedido);
      marcar.disabled = !dados.editavel;
      marcar.setAttribute('aria-label', `Marcar pedido ${l.pedido}`);
      marcar.addEventListener('change', () => {
        if (marcar.checked) marcados.add(l.pedido); else marcados.delete(l.pedido);
        atualizarLote();
      });
      const verHistorico = criar('button', 'botao-texto', 'ver');
      verHistorico.type = 'button';
      verHistorico.setAttribute('aria-label', `Histórico do pedido ${l.pedido}`);
      verHistorico.addEventListener('click', () => abrirHistorico(l));
      tr.append(
        celula(marcar, 'coluna-marcar'),
        celula(l.status_texto, 'esquerda'),
        celula(l.pendencia, l.pendencia === 'Sim' ? 'negativo' : ''),
        celula(inteiro(diasDesde(l.dia))),
        campoTexto(l, 'observacao', { largo: true }),
        campoLista(l, 'acompanhamento', dados.opcoes.acompanhamentos, {
          travado: l.pendencia !== 'Sim', motivo: l.pendencia !== 'Sim' ? 'Sem pendência no sistema: resolvido' : '',
        }),
        campoLista(l, 'acao', dados.opcoes.acoes),
        campoLista(l, 'setor_origem', dados.opcoes.setores),
        campoTexto(l, 'responsavel_origem', { lista: 'lista-pessoas' }),
        campoLista(l, 'setor_resolucao', dados.opcoes.setores),
        campoTexto(l, 'responsavel_resolucao', { lista: 'lista-pessoas' }),
        celula(verHistorico),
        celula(l.vendedor || '—', 'esquerda'),
        celula(pedidoJanela.link(l.pedido)),
        celula(l.empresa),
        celula(dataBR(l.dia)),
        celula(l.entrega || '—', 'esquerda'),
        celula(`${l.cod_cliente ?? ''} · ${l.cliente || '—'}`, 'esquerda'),
        celula(n(l.frete) ? moeda(l.frete) : '—'),
        celula(moeda(l.valor)),
        celula(n(l.saldo) > 0.009 ? moeda(l.saldo) : '—', n(l.saldo) > 0.009 ? 'negativo' : ''),
        celula(l.pagamento || '—', ['Em aberto', 'Pago em parte'].includes(l.pagamento) ? 'esquerda negativo' : 'esquerda'),
        celula(l.boleto_vence ? dataBR(l.boleto_vence) : '—', boletoVencido(l) ? 'negativo' : ''),
        celula(n(l.dias_atraso) > 0 ? `${inteiro(l.dias_atraso)} ${n(l.dias_atraso) === 1 ? 'dia' : 'dias'}` : '—',
          n(l.dias_atraso) > 0 ? 'negativo' : ''),
        celula(l.nota ?? '—'),
        celula(l.cupom_fiscal || '—', 'esquerda'),
        celula(l.despacho ?? '—'),
        // Pedido com boleto: "Boleto · data" (a data do título, já com o ajuste do financeiro)
        celula(l.cliente_prazo_venc ? `${l.cliente_prazo} · ${dataBR(l.cliente_prazo_venc)}` : (l.cliente_prazo || '—'),
          n(l.dias_atraso) > 0 ? 'esquerda negativo' : 'esquerda'),
      );
      return tr;
    });
    if (!linhas.length) {
      const tr = criar('tr');
      const td = celula(filtrando ? 'Nenhum pedido com os filtros da tabela.' : 'Nenhum pedido com esses filtros.', 'vazio');
      td.colSpan = 28;
      tr.append(td);
      linhas.push(tr);
    }
    el('tabela').tBodies[0].replaceChildren(...linhas);
    atualizarLote();
  }

  // ---------- Edição em lote ----------
  const CAMPOS_LOTE = ['acompanhamento', 'acao', 'setor_origem', 'setor_resolucao', 'responsavel_resolucao'];

  function preencherLote() {
    const listas = {
      acompanhamento: dados.opcoes.acompanhamentos, acao: dados.opcoes.acoes,
      setor_origem: dados.opcoes.setores, setor_resolucao: dados.opcoes.setores,
    };
    for (const [campo, opcoes] of Object.entries(listas)) {
      const select = el(`lote-${campo}`);
      if (select.options.length) continue;
      select.append(new Option('não mudar', ''), new Option('(apagar)', '__apagar__'));
      for (const o of opcoes) select.append(new Option(o, o));
    }
  }

  function atualizarLote() {
    // Some da marcação o que não está mais na lista (ex.: mudou o período)
    const existentes = new Set(dados.lista.map((l) => l.pedido));
    for (const p of [...marcados]) if (!existentes.has(p)) marcados.delete(p);
    el('barra-lote').hidden = marcados.size === 0;
    el('lote-contagem').textContent = `${inteiro(marcados.size)} ${marcados.size === 1 ? 'pedido marcado' : 'pedidos marcados'}`;
    const todos = el('marcar-todos');
    const visiveisMarcados = listaVisivel.filter((l) => marcados.has(l.pedido)).length;
    todos.checked = listaVisivel.length > 0 && visiveisMarcados === listaVisivel.length;
    todos.indeterminate = visiveisMarcados > 0 && visiveisMarcados < listaVisivel.length;
    todos.disabled = !dados.editavel || !listaVisivel.length;
  }

  // Marca ou desmarca TODOS os pedidos filtrados na tabela (de todas as páginas)
  function marcarTodos() {
    const marcar = el('marcar-todos').checked;
    for (const l of listaVisivel) if (marcar) marcados.add(l.pedido); else marcados.delete(l.pedido);
    desenharLista();
  }

  async function aplicarLote() {
    const campos = {};
    for (const campo of CAMPOS_LOTE) {
      const valor = el(`lote-${campo}`).value.trim();
      if (!valor) continue;
      campos[campo] = valor === '__apagar__' ? '' : valor;
    }
    if (!Object.keys(campos).length) { status('Escolha pelo menos um campo para aplicar.', true); return; }
    const total = marcados.size;
    const resumo = Object.entries(campos).map(([c, v]) => `${ROTULOS[c]}: ${v || '(apagar)'}`).join(' · ');
    if (!window.confirm(`Aplicar em ${total} ${total === 1 ? 'pedido' : 'pedidos'}?\n\n${resumo}`)) return;

    const botao = el('lote-aplicar');
    botao.disabled = true;
    status(`Salvando ${total} pedidos…`);
    try {
      const r = await fetch(new URL('/financeiro/follow-up/lote', location.origin), {
        method: 'PUT',
        headers: { 'x-api-key': chave(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ pedidos: [...marcados], campos }),
      });
      const corpo = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(corpo.erro || 'Não foi possível salvar.');
      const porPedido = new Map(corpo.linhas.map((x) => [Number(x.pedido), x]));
      for (const l of dados.lista) {
        const novo = porPedido.get(Number(l.pedido));
        if (!novo) continue;
        for (const c of Object.keys(ROTULOS)) if (c in novo) l[c] = novo[c] ?? null;
        if (l.pendencia === 'Sim') l.acompanhamento = novo.acompanhamento || 'Aguardando auditoria';
        else l.acompanhamento = 'Resolvido';
        l.alterado_por = novo.alterado_por;
        l.alterado_em = novo.alterado_em;
      }
      marcados.clear();
      for (const campo of CAMPOS_LOTE) el(`lote-${campo}`).value = '';
      montarFiltrosColuna();
      desenharLista();
      status(`${inteiro(corpo.salvos)} pedidos salvos.`);
    } catch (erro) {
      status(erro.message, true);
    } finally {
      botao.disabled = false;
    }
  }

  // ---------- Histórico de um pedido ----------
  const ROTULOS = {
    acompanhamento: 'Acompanhamento', acao: 'Ação', observacao: 'Observação',
    setor_origem: 'Setor origem', responsavel_origem: 'Responsável origem',
    setor_resolucao: 'Setor da resolução', responsavel_resolucao: 'Pessoa da resolução',
  };

  async function abrirHistorico(linha) {
    const janela = el('janela-historico');
    el('historico-titulo').textContent = `Histórico do pedido ${linha.pedido}`;
    el('historico-explica').textContent = `${linha.cod_cliente ?? ''} · ${linha.cliente || ''} — carregando…`;
    el('historico-linhas').replaceChildren();
    janela.showModal();
    try {
      const r = await fetch(new URL(`/financeiro/follow-up/${linha.pedido}/historico`, location.origin), {
        headers: { 'x-api-key': chave() },
      });
      const corpo = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(corpo.erro || 'Não foi possível carregar o histórico.');
      const itens = corpo.historico ?? [];
      el('historico-explica').textContent = `${linha.cod_cliente ?? ''} · ${linha.cliente || ''} — `
        + (itens.length ? `${itens.length} ${itens.length === 1 ? 'mudança' : 'mudanças'}, da mais recente para a mais antiga.`
          : 'nenhuma anotação ainda.');
      el('historico-linhas').replaceChildren(...itens.map((h) => {
        const tr = criar('tr');
        const importacao = h.campo === 'importacao';
        tr.append(
          celula(QUANDO(h.alterado_em), 'esquerda'),
          celula(h.alterado_por || '—', 'esquerda'),
          celula(importacao ? 'Importação' : (ROTULOS[h.campo] ?? h.campo), 'esquerda'),
          celula(importacao ? '' : (h.antes || '—'), 'esquerda'),
          celula(h.depois || '—', 'esquerda'),
        );
        return tr;
      }));
    } catch (erro) {
      el('historico-explica').textContent = erro.message;
    }
  }

  async function baixarExcel() {
    const botao = el('baixar-excel');
    botao.disabled = true;
    status('Gerando o Excel…');
    try {
      // Com filtro na tabela, manda os pedidos que sobraram (POST); sem filtro, os filtros de cima bastam
      const filtrando = listaVisivel.length !== dados?.lista.length;
      let r;
      if (filtrando) {
        const url = new URL('/financeiro/follow-up/excel', location.origin);
        for (const [k, v] of Object.entries(filtros())) if (v) url.searchParams.set(k, v);
        if (typeof modulos !== 'undefined') modulos.marcarLoja(url);
        r = await fetch(url, {
          method: 'POST',
          headers: { 'x-api-key': chave(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ pedidos: listaVisivel.map((l) => l.pedido) }),
        });
      } else {
        r = await api('/financeiro/follow-up/excel', filtros());
      }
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

    // Período padrão: desde o início (dez/2026), para nenhuma pendência antiga ficar de fora.
    // O período não é lembrado entre visitas: a tela sempre abre com todas as pendências.
    const padrao = periodoPronto('tudo');
    el('inicio').value = padrao.inicio;
    el('fim').value = padrao.fim;
    const guardado = estado.aplicarCampos(PAGINA, { busca: 'pesquisa-termo', pendencia: 'filtro-pendencia' });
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
    el('limpar-colunas').addEventListener('click', limparFiltrosColuna);
    el('marcar-todos').addEventListener('change', marcarTodos);
    el('lote-aplicar').addEventListener('click', aplicarLote);
    el('lote-desmarcar').addEventListener('click', () => { marcados.clear(); desenharLista(); });
    el('historico-fechar').addEventListener('click', () => el('janela-historico').close());
    carregar();
  });
})();
