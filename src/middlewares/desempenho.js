// Medição de tempo de cada pedido (dez/2026).
//
// - Todo pedido sai com o cabeçalho "Server-Timing: total;dur=123": no navegador, F12 → Rede →
//   clique no pedido → aba "Tempo" mostra quanto a API levou (o resto é internet).
// - Pedido que passa de LENTO_MS (padrão 1,5 s) aparece no log do servidor (Render/Railway → Logs):
//     [LENTO] 4.812 ms  GET /financeiro/followup  200
//   Assim dá para saber exatamente qual tela está lenta, em vez de adivinhar.
// Dá para mudar sem mexer no código: LENTO_MS no .env / nas variáveis do servidor.

const LENTO_MS = Number(process.env.LENTO_MS) || 1500;

function medirTempo(req, res, next) {
  const inicio = process.hrtime.bigint();
  const ms = () => Number(process.hrtime.bigint() - inicio) / 1e6;

  // O cabeçalho precisa ser escrito antes da resposta começar a sair
  const writeHead = res.writeHead;
  res.writeHead = function (...args) {
    if (!res.headersSent) res.setHeader('Server-Timing', `total;dur=${ms().toFixed(0)}`);
    return writeHead.apply(this, args);
  };

  res.on('finish', () => {
    const tempo = ms();
    if (tempo >= LENTO_MS) {
      const caminho = req.originalUrl.split('?')[0]; // sem os filtros, para não poluir o log
      console.warn(`[LENTO] ${Math.round(tempo).toLocaleString('pt-BR')} ms  ${req.method} ${caminho}  ${res.statusCode}`);
    }
  });
  next();
}

module.exports = { medirTempo };
