// URLs do financeiro. Todas ficam sob /financeiro (definido no server.js).

const { Router } = require('express');
const controller = require('../controllers/financeiro.controller');
const pedidos = require('../controllers/pedidos.controller');
const despachos = require('../controllers/despachos.controller');
const pagar = require('../controllers/pagar.controller');
const clientesCredito = require('../controllers/clientes-credito.controller');
const visaoGeral = require('../controllers/visao-geral.controller');
const followup = require('../controllers/followup.controller');

const router = Router();

// Visão geral do financeiro: posição de hoje, entradas x saídas, saúde dos números e prazos
router.get('/visao-geral', visaoGeral.painel);

// Follow-up de pedidos (a planilha "Pedidos Follow-Up"): status de cada pedido e o Excel
router.get('/follow-up', followup.painel);
router.get('/follow-up/excel', followup.excel);
router.post('/follow-up/excel', followup.excel); // só os pedidos filtrados na tabela (lista no corpo)
// Parte manual de cada pedido (fica no banco do painel): grava e mostra o histórico de mudanças.
// /lote vem antes de /:pedido (o Express testa na ordem)
router.put('/follow-up/lote', followup.salvarLote);
router.put('/follow-up/:pedido', followup.salvar);
router.get('/follow-up/:pedido/historico', followup.historico);

router.get('/resumo', controller.resumo);
// Pedidos não pagos ainda sem título (somam no Total a receber)
router.get('/pedidos-pendentes', controller.pedidosPendentes);
router.get('/cartoes', controller.cartoes);
router.get('/indicadores', controller.indicadores);
router.get('/previsao', controller.previsao);
router.get('/clientes', controller.porCliente);
router.get('/faixas-atraso', controller.porFaixaAtraso);
router.get('/titulos', controller.titulos);
router.get('/baixas-mes', controller.baixasPorMes);
// Formas de pagamento que aparecem nos títulos da tela (caixinha "Forma" da lista)
router.get('/formas', controller.formas);
router.get('/recebimentos', controller.recebimentos);
router.get('/recebimentos/excel', controller.recebimentosExcel);
// Excel do que está filtrado na tela (mesmos filtros da lista)
router.get('/excel', controller.excel);
// Detalhe do pedido (produtos, nota e cupom gerados)
router.get('/pedidos/:pedido', pedidos.detalhe);

// Aba Despachos: acertos de carga (a rota do Excel vem antes da rota com :acerto)
router.get('/despachos', despachos.lista);
router.get('/despachos/excel', despachos.excel);
router.get('/despachos/cargas', despachos.cargas);
router.get('/despachos/cargas/excel', despachos.cargasExcel);
router.get('/despachos/cargas/:carga', despachos.notasDaCarga);
router.get('/despachos/:acerto', despachos.detalhe);

// Contas a pagar (mesma chave do financeiro)
router.get('/pagar', pagar.painel);
router.get('/pagar/excel', pagar.excel);
router.get('/pagar/pagamentos', pagar.pagamentos);
router.get('/pagar/fornecedores', pagar.fornecedores);
router.get('/pagar/fornecedores/excel', pagar.fornecedoresExcel);

// Clientes e crédito (contas a receber)
router.get('/clientes-credito', clientesCredito.analise);
router.get('/clientes-credito/excel', clientesCredito.excel);
// Precisa ficar DEPOIS de /clientes: o Express testa na ordem, e uma rota
// com parâmetro captura tudo que vier antes dela.
router.get('/clientes/:entidade', controller.fichaCliente);

module.exports = router;
