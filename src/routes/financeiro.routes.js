// URLs do financeiro. Todas ficam sob /financeiro (definido no server.js).

const { Router } = require('express');
const controller = require('../controllers/financeiro.controller');
const pedidos = require('../controllers/pedidos.controller');
const despachos = require('../controllers/despachos.controller');
const pagar = require('../controllers/pagar.controller');
const clientesCredito = require('../controllers/clientes-credito.controller');
const visaoGeral = require('../controllers/visao-geral.controller');
const followup = require('../controllers/followup.controller');
const boletos = require('../controllers/boletos.controller');

const router = Router();

// Partes do financeiro (dez/2026). O server.js deixa entrar quem tem o financeiro inteiro OU uma das
// partes; aqui cada rota confere a parte dela. Quem tem "financeiro" (inteiro) passa em todas.
const parte = (...aceitos) => (req, res, next) => {
  const setores = req.setores || [];
  if (setores.includes('financeiro') || aceitos.some((s) => setores.includes(s))) return next();
  return res.status(403).json({ erro: 'Você não tem acesso a esta parte do financeiro' });
};
const INTEIRO = parte(); // só o financeiro inteiro
const RECEBER = parte('financeiro_receber');
const PAGAR = parte('financeiro_pagar');
const DESPACHOS = parte('financeiro_despachos');
const QUALQUER_PARTE = parte('financeiro_receber', 'financeiro_pagar', 'financeiro_despachos');

// Visão geral do financeiro: posição de hoje, entradas x saídas, saúde dos números e prazos
router.get('/visao-geral', INTEIRO, visaoGeral.painel);

// Follow-up de pedidos (a planilha "Pedidos Follow-Up"): status de cada pedido e o Excel
router.get('/follow-up', RECEBER, followup.painel);
router.get('/follow-up/excel', RECEBER, followup.excel);
router.post('/follow-up/excel', RECEBER, followup.excel); // só os pedidos filtrados na tabela (lista no corpo)
// Parte manual de cada pedido (fica no banco do painel): grava e mostra o histórico de mudanças.
// /lote vem antes de /:pedido (o Express testa na ordem)
router.put('/follow-up/lote', RECEBER, followup.salvarLote);
router.put('/follow-up/:pedido', RECEBER, followup.salvar);
router.get('/follow-up/:pedido/historico', RECEBER, followup.historico);

// Boletos e prazos (dez/2026): cada título dos pedidos com boleto, com todas as datas e quem mexeu
router.get('/boletos-prazos', RECEBER, boletos.painel);
router.get('/boletos-prazos/excel', RECEBER, boletos.excel);
router.post('/boletos-prazos/excel', RECEBER, boletos.excel); // só os títulos filtrados na tabela (lista no corpo)
router.get('/boletos-prazos/titulos/:id', RECEBER, boletos.manutencao);

router.get('/resumo', RECEBER, controller.resumo);
// Pedidos não pagos ainda sem título (somam no Total a receber)
router.get('/pedidos-pendentes', RECEBER, controller.pedidosPendentes);
router.get('/cartoes', RECEBER, controller.cartoes);
router.get('/indicadores', RECEBER, controller.indicadores);
router.get('/previsao', RECEBER, controller.previsao);
router.get('/clientes', RECEBER, controller.porCliente);
router.get('/faixas-atraso', RECEBER, controller.porFaixaAtraso);
router.get('/titulos', RECEBER, controller.titulos);
router.get('/baixas-mes', RECEBER, controller.baixasPorMes);
// Formas de pagamento que aparecem nos títulos da tela (caixinha "Forma" da lista)
router.get('/formas', RECEBER, controller.formas);
router.get('/recebimentos', RECEBER, controller.recebimentos);
router.get('/recebimentos/excel', RECEBER, controller.recebimentosExcel);
// Excel do que está filtrado na tela (mesmos filtros da lista)
router.get('/excel', RECEBER, controller.excel);
// Detalhe do pedido (produtos, nota e cupom gerados): a janela do pedido abre em todas as partes
router.get('/pedidos/:pedido', QUALQUER_PARTE, pedidos.detalhe);

// Aba Despachos: acertos de carga (a rota do Excel vem antes da rota com :acerto)
router.get('/despachos', DESPACHOS, despachos.lista);
router.get('/despachos/excel', DESPACHOS, despachos.excel);
router.get('/despachos/cargas', DESPACHOS, despachos.cargas);
router.get('/despachos/cargas/excel', DESPACHOS, despachos.cargasExcel);
router.get('/despachos/cargas/:carga', DESPACHOS, despachos.notasDaCarga);
router.get('/despachos/:acerto', DESPACHOS, despachos.detalhe);

// Contas a pagar (e o Caixa por pessoa da Tesouraria, que usa /pagar/pagamentos)
router.get('/pagar', PAGAR, pagar.painel);
router.get('/pagar/excel', PAGAR, pagar.excel);
router.get('/pagar/pagamentos', PAGAR, pagar.pagamentos);
router.get('/pagar/fornecedores', PAGAR, pagar.fornecedores);
router.get('/pagar/fornecedores/excel', PAGAR, pagar.fornecedoresExcel);

// Clientes e crédito (contas a receber)
router.get('/clientes-credito', RECEBER, clientesCredito.analise);
router.get('/clientes-credito/excel', RECEBER, clientesCredito.excel);
// Precisa ficar DEPOIS de /clientes: o Express testa na ordem, e uma rota
// com parâmetro captura tudo que vier antes dela.
router.get('/clientes/:entidade', RECEBER, controller.fichaCliente);

module.exports = router;
