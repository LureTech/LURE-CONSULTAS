// Entrada da Vercel: todas as rotas /api/* caem aqui (veja o vercel.json) e usam o mesmo código do server.js.
const { rotas } = require('../server');

module.exports = async (req, res) => {
  // O vercel.json reescreve /api/<rota> para /api/index?__rota=<rota>: volta para o caminho original.
  const url = new URL(req.url, 'http://x');
  const rota = url.searchParams.get('__rota');
  if (rota != null) {
    url.searchParams.delete('__rota');
    const q = url.searchParams.toString();
    req.url = `/api/${rota}${q ? `?${q}` : ''}`;
  }
  try { await rotas(req, res); } catch (e) {
    console.error('Erro:', e);
    if (!res.headersSent) { res.statusCode = 500; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify({ erro: 'Erro interno' })); }
    else res.end();
  }
};
