// Ponto de partida da API.

require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const helmet = require('helmet');
const compression = require('compression');
const { getPool, aquecer } = require('./config/db');
const { db: bancoDoPainel } = require('./config/usuariosDb');
const { medirTempo } = require('./middlewares/desempenho');
const { exigirChave, exigirMestra, exigirLoginNaPagina } = require('./middlewares/auth');
const errorHandler = require('./middlewares/errorHandler');
const vendasRoutes = require('./routes/vendas.routes');
const financeiroRoutes = require('./routes/financeiro.routes');
const adminRoutes = require('./routes/admin.routes');
const faturamentoRoutes = require('./routes/faturamento.routes');
// Sub-tela "Faturados por vendedor": carregada com proteção. Se o arquivo faltar ou tiver erro,
// só ela fica fora do ar; o resto da API sobe normalmente.
let faturamentoVendedoresRoutes = null;
try {
  faturamentoVendedoresRoutes = require('./routes/faturamento-vendedores.routes');
} catch (err) {
  console.error('Faturados por vendedor fora do ar (o resto da API sobe normal):', err.message);
}
const conciliacaoRoutes = require('./routes/conciliacao.routes'); // NOVO: Conciliação de títulos
const logisticaRoutes = require('./routes/logistica.routes');
const precosRoutes = require('./routes/precos.routes');
const precificacaoRoutes = require('./routes/precificacao.routes'); // NOVO: Painel da Precificação
const movimentosRoutes = require('./routes/movimentos.routes');
const authRoutes = require('./routes/auth.routes'); // NOVO: cadastro e login
const usuariosRoutes = require('./routes/usuarios.routes'); // NOVO: liberacao de usuarios
const lojasRepo = require('./repositories/lojas.repository'); // seletor de loja do painel

const app = express();
// Dez/2026 (rapidez): mede o tempo de cada pedido (log [LENTO] e cabeçalho Server-Timing) e
// comprime as respostas (as telas e os JSON grandes chegam 3 a 5 vezes menores).
app.use(medirTempo);
app.use(compression());
app.use(exigirLoginNaPagina); // NOVO: sem login, as telas do painel vao para o login

// Versão do painel: muda sempre que algum arquivo de src/public muda.
// As telas abertas comparam esse valor e recarregam sozinhas depois de uma atualização.
function calcularVersao(pasta) {
  const hash = crypto.createHash('sha1');
  const percorrer = (dir) => {
    const itens = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const item of itens) {
      const caminho = path.join(dir, item.name);
      if (item.isDirectory()) percorrer(caminho);
      else hash.update(item.name).update(fs.readFileSync(caminho));
    }
  };
  percorrer(pasta);
  return hash.digest('hex').slice(0, 12);
}
const VERSAO_PAINEL = calcularVersao(path.join(__dirname, 'public'));

app.use(helmet({
  // Permite abrir o painel pela rede (http) sem forçar https
  contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } },
}));
// 10 MB: a Conciliação envia o extrato do mês inteiro de uma vez (milhares de lançamentos)
app.use(express.json({ limit: '10mb' }));

// Rota de saúde (pública): confirma que a API está viva e conectada ao banco.
app.get('/health', async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool
      .request()
      .query('SELECT DB_NAME() AS banco, GETDATE() AS agora');

    res.json({ status: 'ok', ...result.recordset[0], versao: VERSAO_PAINEL });
  } catch (err) {
    console.error(err);
    res.status(500).json({ status: 'erro', mensagem: 'Falha ao conectar no banco', versao: VERSAO_PAINEL });
  }
});

// Diz ao painel quais setores a chave informada abre (usado na tela de entrada)
app.get('/acessos', exigirChave(), (req, res) => res.json({ setores: req.setores }));

// Lojas para o seletor de loja do painel (empresas com venda nos últimos 90 dias). Guardada por
// 10 minutos: a lista quase nunca muda e é pedida em toda tela.
let lojasGuardadas = null;
app.get('/lojas', exigirChave(), async (req, res, next) => {
  try {
    if (!lojasGuardadas || Date.now() - lojasGuardadas.em > 10 * 60 * 1000) {
      lojasGuardadas = { em: Date.now(), lista: await lojasRepo.lojas() };
    }
    res.json({ lojas: lojasGuardadas.lista });
  } catch (erro) {
    next(erro);
  }
});

// Rotas protegidas por chave, cada uma no seu setor
app.use('/vendas', exigirChave('vendas'), vendasRoutes);
// Financeiro: entra quem tem o financeiro inteiro ou uma das partes; cada rota confere a sua parte
// (financeiro.routes.js)
app.use('/financeiro', exigirChave(['financeiro', 'financeiro_receber', 'financeiro_pagar', 'financeiro_despachos']), financeiroRoutes);
app.use('/admin', exigirChave('admin'), adminRoutes);
// Sub-tela "Faturados por vendedor": permissão própria, por isso vem antes do /faturamento
app.use('/faturamento/notas-vendedor', exigirChave('faturamento_vendedores'), faturamentoVendedoresRoutes
  ?? ((req, res) => res.status(503).json({
    erro: 'A tela Faturados por vendedor está indisponível agora. O resto do painel funciona normalmente.',
  })));
app.use('/faturamento', exigirChave('faturamento'), faturamentoRoutes);
app.use('/logistica', exigirChave('logistica'), logisticaRoutes);
app.use('/precos', exigirChave('precos'), precosRoutes);
app.use('/precificacao', exigirChave('precificacao'), precificacaoRoutes); // NOVO
app.use('/movimentos', exigirChave('movimentos'), movimentosRoutes);
app.use('/conciliacao', exigirChave('financeiro'), conciliacaoRoutes); // NOVO: usa a chave do financeiro
app.use('/auth', authRoutes); // NOVO: publico (cadastro, login, sair)
app.use('/usuarios', exigirMestra(), usuariosRoutes); // NOVO: so a chave mestra

// NOVO: biblioteca que lê Excel no navegador, servida pela própria API
// (o helmet bloqueia scripts vindos da internet, então ela precisa sair daqui)
// A biblioteca não muda entre versões do painel: o navegador guarda por 7 dias
app.use('/painel/vendor', express.static(path.join(__dirname, '..', 'node_modules', 'xlsx', 'dist'), { maxAge: '7d' }));

// Painel visual (arquivos da pasta src/public)
app.use('/painel', express.static(path.join(__dirname, 'public')));

// Rota inexistente
app.use((req, res) => res.status(404).json({ erro: 'Rota não encontrada' }));

// Tratamento central de erros (sempre por último)
app.use(errorHandler);

const PORT = process.env.PORT || 3000;
const servidor = app.listen(PORT, () => {
  console.log(`API rodando na porta ${PORT}`);
  // Dez/2026 (rapidez): já conecta nos dois bancos e busca as lojas ao ligar, para a primeira
  // pessoa que abrir o painel não esperar por isso. Falhar aqui não derruba a API.
  aquecer();
  bancoDoPainel()
    .then(() => console.log('Banco do painel (usuários) conectado'))
    .catch((err) => console.error('Banco do painel não conectou ao ligar:', err.message));
  lojasRepo.lojas()
    .then((lista) => { lojasGuardadas = { em: Date.now(), lista }; })
    .catch(() => {});
  // Follow-up "desde o início" sempre calculado por trás (followup.service.js)
  require('./services/followup.service').manterAtualizado();
});

// Porta ocupada: explica o que fazer em vez de mostrar só o erro técnico
servidor.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\nA porta ${PORT} já está em uso: provavelmente a API já está rodando em outro terminal.`);
    console.error('Feche a outra instância (ou encerre o processo node da porta) e tente de novo.\n');
    process.exit(1);
  }
  throw err;
});

// Rede de segurança: um erro que escapou não derruba a API; fica registrado no terminal.
const agora = () => new Date().toLocaleString('pt-BR');
process.on('unhandledRejection', (motivo) => {
  console.error(`[${agora()}] Erro não tratado (a API continua no ar):`, motivo);
});
process.on('uncaughtException', (err) => {
  console.error(`[${agora()}] Erro inesperado:`, err);
  // Depois de um erro assim o processo pode ficar instável: encerra para ser reiniciado limpo
  // (quem reinicia é o PM2, que vamos configurar).
  process.exit(1);
});
