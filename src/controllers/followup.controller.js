// Recebe o Follow-up de pedidos e devolve JSON ou a planilha; grava a parte manual de cada pedido.

const service = require('../services/followup.service');

const TIPO_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function painel(req, res, next) {
  try {
    res.json(await service.painel(req.query, req.usuarioNome));
  } catch (err) {
    next(err);
  }
}

async function excel(req, res, next) {
  try {
    // POST traz no corpo os pedidos filtrados na tabela; GET exporta tudo dos filtros de cima
    const { workbook, nomeArquivo } = await service.exportar(req.query, req.body?.pedidos ?? null);
    res.setHeader('Content-Type', TIPO_XLSX);
    res.setHeader('Content-Disposition', `attachment; filename="${nomeArquivo}"`);
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    next(err);
  }
}

// Grava a parte manual de um pedido (acompanhamento, ação, observação e responsáveis)
async function salvar(req, res, next) {
  try {
    res.json(await service.salvar(req.params.pedido, req.body, req.usuarioNome));
  } catch (err) {
    next(err);
  }
}

async function salvarLote(req, res, next) {
  try {
    res.json(await service.salvarLote(req.body, req.usuarioNome));
  } catch (err) {
    next(err);
  }
}

async function historico(req, res, next) {
  try {
    res.json(await service.historico(req.params.pedido));
  } catch (err) {
    next(err);
  }
}

module.exports = { painel, excel, salvar, salvarLote, historico };
