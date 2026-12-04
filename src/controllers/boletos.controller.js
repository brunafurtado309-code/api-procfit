// Recebe a tela Boletos e prazos e devolve JSON ou a planilha.

const service = require('../services/boletos.service');

const TIPO_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function painel(req, res, next) {
  try {
    res.json(await service.painel(req.query));
  } catch (err) {
    next(err);
  }
}

// Tudo o que aconteceu com um título: prorrogações e extrato (baixas, descontos, juros)
async function manutencao(req, res, next) {
  try {
    res.json(await service.manutencao(req.params));
  } catch (err) {
    next(err);
  }
}

async function excel(req, res, next) {
  try {
    // POST traz no corpo os títulos filtrados na tabela; GET exporta tudo dos filtros de cima
    const { workbook, nomeArquivo } = await service.exportar(req.query, req.body?.ids ?? null);
    res.setHeader('Content-Type', TIPO_XLSX);
    res.setHeader('Content-Disposition', `attachment; filename="${nomeArquivo}"`);
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    next(err);
  }
}

module.exports = { painel, manutencao, excel };
