// Recebe o Follow-up de pedidos e devolve JSON ou a planilha.

const service = require('../services/followup.service');

const TIPO_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function painel(req, res, next) {
  try {
    res.json(await service.painel(req.query));
  } catch (err) {
    next(err);
  }
}

async function excel(req, res, next) {
  try {
    const { workbook, nomeArquivo } = await service.exportar(req.query);
    res.setHeader('Content-Type', TIPO_XLSX);
    res.setHeader('Content-Disposition', `attachment; filename="${nomeArquivo}"`);
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    next(err);
  }
}

module.exports = { painel, excel };
