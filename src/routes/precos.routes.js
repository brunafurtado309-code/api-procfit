// Rotas da tabela de preços.
// Entrar no /precos exige a tela "Tabela de preços" (server.js). As rotas de produtos vendidos e do
// histórico exigem também a permissão "Tabela de preços: atacado e histórico" (precos_historico).

const express = require('express');
const controller = require('../controllers/precos.controller');
const { exigirChave } = require('../middlewares/auth');

const router = express.Router();

router.get('/varejo', controller.lista);         // varejo (e atacado, para quem tem precos_historico)
router.get('/varejo/excel', controller.excel);
router.get('/vendidos', exigirChave('precos_historico'), controller.vendidos);
router.get('/historico/:produto', exigirChave('precos_historico'), controller.historico);

module.exports = router;
