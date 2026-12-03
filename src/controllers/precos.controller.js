// Recebe os pedidos da tabela de preços e devolve JSON ou a planilha.
// O atacado e o histórico só saem para quem tem a permissão precos_historico
// (req.setores vem do exigirChave, middlewares/auth.js).

const service = require('../services/precos.service');

const TIPO_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const comAtacado = (req) => (req.setores ?? []).includes('precos_historico');

// ?empresa=<código da loja> (vazio = todas). Só número; qualquer outra coisa é recusada.
function lerEmpresa(req) {
  const valor = req.query.empresa;
  if (valor == null || valor === '') return null;
  if (!/^\d+$/.test(String(valor))) {
    const erro = new Error('Loja inválida.');
    erro.status = 400;
    throw erro;
  }
  return Number(valor);
}

module.exports = {
  lista: async (req, res, next) => {
    try {
      res.json(await service.lista({ comAtacado: comAtacado(req) }));
    } catch (err) {
      next(err);
    }
  },
  excel: async (req, res, next) => {
    try {
      const { workbook, nomeArquivo } = await service.exportar({ comAtacado: comAtacado(req) });
      res.setHeader('Content-Type', TIPO_XLSX);
      res.setHeader('Content-Disposition', `attachment; filename="${nomeArquivo}"`);
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
      await workbook.xlsx.write(res);
      res.end();
    } catch (err) {
      next(err);
    }
  },
  vendidos: async (req, res, next) => {
    try {
      res.json(await service.vendidos({ empresa: lerEmpresa(req) }));
    } catch (err) {
      next(err);
    }
  },
  historico: async (req, res, next) => {
    try {
      if (!/^\d+$/.test(req.params.produto)) {
        return res.status(400).json({ erro: 'Código de produto inválido.' });
      }
      res.json(await service.historico({ produto: Number(req.params.produto), empresa: lerEmpresa(req) }));
    } catch (err) {
      next(err);
    }
  },
};
