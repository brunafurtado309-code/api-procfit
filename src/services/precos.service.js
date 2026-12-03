// Regras da tabela de preços.
//
// - lista / exportar: código, produto e varejo para todo mundo que tem a tela; o ATACADO só vai para
//   quem tem a permissão "Tabela de preços: atacado e histórico" (precos_historico). Assim o
//   colaborador que só consulta preço continua vendo exatamente o que via antes.
// - vendidos / historico (dez/2026, só com precos_historico): os produtos que já venderam na loja e a
//   ficha de cada um. As contas de frequência ficam aqui (o repository só traz os números do banco).
//
// Frequência (régua de giro de uma semana, a mesma da Precificação):
//   vende a cada    = dias entre a primeira e a última venda ÷ (dias com venda − 1)
//                     (ex.: vendeu em 5 dias espalhados por 40 dias → vende a cada 10 dias)
//   dias por semana = dias com venda ÷ semanas desde a primeira venda até hoje
//   parado há       = dias desde a última venda
//   % devolvido     = quantidade devolvida ÷ quantidade vendida

const repo = require('../repositories/precos.repository');
const excel = require('../utils/excel');

const DIAS_DA_SEMANA = ['segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo'];

const num = (v) => Number(v) || 0;
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const r4 = (v) => (v == null ? null : Math.round(v * 10000) / 10000);
const diasEntre = (de, ate) => Math.round((Date.parse(ate) - Date.parse(de)) / 86400000);

function comFrequencia(r, hoje) {
  const diasVenda = num(r.dias_com_venda);
  const qtdVendida = num(r.qtd_caixa) + num(r.qtd_nota);
  const qtdDevolvida = num(r.qtd_dev_caixa) + num(r.qtd_dev_nota);
  const desdeAPrimeira = diasEntre(r.primeira_venda, hoje) + 1;
  return {
    ...r,
    vendas: num(r.vendas_caixa) + num(r.vendas_nota),
    devolucoes: num(r.devolucoes_caixa) + num(r.devolucoes_nota),
    qtd_vendida: qtdVendida,
    qtd_devolvida: qtdDevolvida,
    valor_vendido: num(r.valor_caixa) + num(r.valor_nota),
    vende_a_cada: diasVenda > 1 ? r1(diasEntre(r.primeira_venda, r.ultima_venda) / (diasVenda - 1)) : null,
    dias_por_semana: r1(diasVenda / Math.max(1, desdeAPrimeira / 7)),
    parado_ha: diasEntre(r.ultima_venda, hoje),
    pct_devolvido: qtdVendida > 0 ? r4(qtdDevolvida / qtdVendida) : null,
  };
}

async function lista({ comAtacado }) {
  const linhas = await repo.lista();
  return comAtacado ? linhas : linhas.map(({ atacado, ...resto }) => resto);
}

async function exportar({ comAtacado }) {
  const linhas = await lista({ comAtacado });
  // Horário de Brasília (o servidor do Render roda em outro fuso)
  const agora = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const colunas = [
    { titulo: 'Código', chave: 'codigo', tipo: 'codigo', largura: 10 },
    { titulo: 'Produto', chave: 'produto', largura: 55 },
    { titulo: 'Valor varejo', chave: 'preco', tipo: 'moeda', largura: 15 },
  ];
  if (comAtacado) colunas.push({ titulo: 'Valor atacado', chave: 'atacado', tipo: 'moeda', largura: 15 });
  const workbook = excel.novaPlanilha();
  excel.adicionarTabela(workbook, 'Preços', {
    titulo: `Tabela de preços (${comAtacado ? 'varejo e atacado' : 'varejo'}) | Belo Norte`,
    subtitulo: `${linhas.length} produtos · preços de ${agora}`,
    colunas,
    linhas,
  });
  const dia = agora.slice(0, 10).split('/').reverse().join('-');
  return { workbook, nomeArquivo: `tabela_de_precos_${dia}.xlsx` };
}

async function vendidos({ empresa }) {
  const { produtos, hoje, desde } = await repo.vendidos({ empresa });
  return { hoje, desde, produtos: produtos.map((r) => comFrequencia(r, hoje)) };
}

async function historico({ produto, empresa }) {
  const { cadastro, resumo, meses, semana, devolucoes, hoje, desde } = await repo.historico({ produto, empresa });
  if (!cadastro) {
    const erro = new Error('Produto não encontrado.');
    erro.status = 404;
    throw erro;
  }
  // Os 7 dias sempre aparecem, mesmo os que nunca venderam
  const porDia = new Map(semana.map((s) => [Number(s.dia_semana), s]));
  const diasDaSemana = DIAS_DA_SEMANA.map((nome, i) => ({
    dia: nome,
    dias_com_venda: num(porDia.get(i)?.dias_com_venda),
    quantidade: num(porDia.get(i)?.quantidade),
  }));
  const melhor = diasDaSemana.reduce((a, b) => (b.dias_com_venda > a.dias_com_venda ? b : a));
  return {
    hoje,
    desde,
    produto: cadastro,
    resumo: resumo ? comFrequencia(resumo, hoje) : null,
    melhor_dia: melhor.dias_com_venda > 0 ? melhor.dia : null,
    dias_da_semana: diasDaSemana,
    meses,
    devolucoes,
  };
}

module.exports = { lista, exportar, vendidos, historico };
