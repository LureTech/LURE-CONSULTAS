// LURE Consultas — servidor local (Node 20.12+, sem dependências)
// Pagas (Dabra): negativações, score, processos, PGFN.
// Grátis: cadastro da Receita (BrasilAPI / Minha Receita), inscrições estaduais e Simples (CNPJ.ws),
//         localização (BrasilAPI CEP), sanções CGU (Portal da Transparência, com chave gratuita).

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { gerarDemo } = require('./demo');

try { process.loadEnvFile(path.join(__dirname, '.env')); } catch { /* sem .env */ }

const PORT = Number(process.env.PORT) || 3333;
const API_KEY = (process.env.DABRA_API_KEY || '').trim();
const TRANSPARENCIA_KEY = (process.env.TRANSPARENCIA_API_KEY || '').trim();
const BASE = (process.env.DABRA_BASE_URL || 'https://app.dabradata.com/api/v1').replace(/\/$/, '');
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const HIST_FILE = path.join(DATA_DIR, 'historico.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
// Na Vercel o disco é só leitura e apaga a cada deploy: lá o histórico vive só no Supabase.
const NA_VERCEL = !!process.env.VERCEL;
const ARQUIVO_LOCAL = !NA_VERCEL;

// ---------- Login ----------
// O administrador principal vem do .env (LOGIN_EMAIL + LOGIN_SENHA_HASH). As outras pessoas são
// cadastradas pelas Configurações do app e ficam no Supabase (ou em data/usuarios.json sem banco).
const LOGIN_EMAIL = (process.env.LOGIN_EMAIL || '').trim().toLowerCase();
const LOGIN_HASH = (process.env.LOGIN_SENHA_HASH || '').trim();
const LOGIN_NOME = (process.env.LOGIN_NOME || 'Lure Digital Equipe').trim();
const SEGREDO_ENV = (process.env.SESSAO_SEGREDO || '').trim();
// Sem segredo fixo, cada servidor sorteia um: no PC funciona, mas na Vercel (vários servidores) o login cairia toda hora.
const SEGREDO = SEGREDO_ENV || crypto.randomBytes(32).toString('hex');
const SESSAO_DIAS = 30;
const loginLigado = !!(LOGIN_EMAIL && LOGIN_HASH);

function hashSenha(senha) {
  const sal = crypto.randomBytes(16).toString('hex');
  return `scrypt$${sal}$${crypto.scryptSync(String(senha), sal, 64).toString('hex')}`;
}
function senhaConfere(hashGuardado, senha) {
  const [alg, sal, hash] = String(hashGuardado || '').split('$');
  if (alg !== 'scrypt' || !sal || !hash) return false;
  const calc = crypto.scryptSync(String(senha), sal, 64);
  const esperado = Buffer.from(hash, 'hex');
  return esperado.length === calc.length && crypto.timingSafeEqual(calc, esperado);
}
// A sessão leva uma "versão" da senha: trocar a senha derruba as sessões antigas daquela pessoa.
const versaoSenha = (h) => crypto.createHash('sha256').update(String(h || '')).digest('base64url').slice(0, 12);
const assinar = (txt) => crypto.createHmac('sha256', SEGREDO).update(txt).digest('base64url');
function criarSessao(u) {
  const corpo = Buffer.from(JSON.stringify({ email: u.email, v: versaoSenha(u.senha_hash), exp: Date.now() + SESSAO_DIAS * 864e5 })).toString('base64url');
  return `${corpo}.${assinar(corpo)}`;
}
async function lerSessao(req) {
  const m = /(?:^|;\s*)lc_sessao=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const [corpo, ass] = m[1].split('.');
  if (!corpo || !ass) return null;
  const a = Buffer.from(ass), b = Buffer.from(assinar(corpo));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let s; try { s = JSON.parse(Buffer.from(corpo, 'base64url').toString()); } catch { return null; }
  if (!(s.exp > Date.now())) return null;
  const u = await acharUsuario(s.email);
  if (!u || versaoSenha(u.senha_hash) !== s.v) return null;
  return publico(u);
}
const https = (req) => /https/i.test(req.headers['x-forwarded-proto'] || '') || !!req.socket.encrypted;
const cookie = (req, valor, maxAge) => `lc_sessao=${valor}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${https(req) ? '; Secure' : ''}`;
const ipDe = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
// Trava tentativas: 8 erros em 15 minutos bloqueiam o IP por 15 minutos.
const tentativas = new Map();
function bloqueado(ip) { const t = tentativas.get(ip); return t && t.n >= 8 && Date.now() - t.ini < 15 * 60e3; }
function errou(ip) { const t = tentativas.get(ip); if (!t || Date.now() - t.ini > 15 * 60e3) tentativas.set(ip, { n: 1, ini: Date.now() }); else t.n++; }

const PAGAS = {
  negativacoes: { slug: 'detalhamento-negativo', nome: 'Restrições e negativações', preco: 2.83 },
  score:        { slug: 'score-credito-quod',    nome: 'Score de crédito',          preco: 2.34 },
  processos:    { slug: 'processos-agrupada',    nome: 'Processos judiciais',       preco: 1.65 },
  pgfn:         { slug: 'pgfn-devedores',        nome: 'Dívida com a União (PGFN)', preco: 0.43 },
};

// Quais consultas pagas rodam (padrão: todas). Ex.: CONSULTAS_PAGAS=negativacoes,processos,pgfn
const ATIVAS = (() => {
  const l = (process.env.CONSULTAS_PAGAS || '').split(',').map((s) => s.trim().toLowerCase()).filter((k) => PAGAS[k]);
  return l.length ? l : Object.keys(PAGAS);
})();

const chaveValida = API_KEY && !/COLE_SUA_CHAVE/i.test(API_KEY);
const modo = () => (process.env.DEMO === '1' || !chaveValida ? 'demo' : /^(dabra|fd)_test_/.test(API_KEY) ? 'teste' : 'producao');

// ---------- CNPJ ----------
const limparCnpj = (v) => String(v || '').replace(/\D/g, '');
function cnpjValido(c) {
  if (!/^\d{14}$/.test(c) || /^(\d)\1{13}$/.test(c)) return false;
  const dv = (b) => { const p = b.length === 12 ? [5,4,3,2,9,8,7,6,5,4,3,2] : [6,5,4,3,2,9,8,7,6,5,4,3,2];
    const r = b.split('').reduce((s, n, i) => s + Number(n) * p[i], 0) % 11; return r < 2 ? 0 : 11 - r; };
  const d1 = dv(c.slice(0, 12));
  return c.endsWith(`${d1}${dv(c.slice(0, 12) + d1)}`);
}

// ---------- HTTP genérico ----------
async function getJson(url, { headers = {}, timeout = 20000 } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'lure-consultas/1.0', ...headers }, signal: ctrl.signal });
    const txt = await res.text();
    let data; try { data = JSON.parse(txt); } catch { data = txt; }
    return { ok: res.ok, status: res.status, headers: res.headers, data };
  } catch (e) {
    return { ok: false, status: 0, data: null, erro: e.name === 'AbortError' ? 'Tempo esgotado' : `Falha de conexão: ${e.message}` };
  } finally { clearTimeout(t); }
}
const msgErro = (r) => r.erro || r.data?.error?.message || r.data?.message || (typeof r.data === 'string' && r.data.slice(0, 160)) || `Erro HTTP ${r.status}`;

// ---------- Dabra (pagas) ----------
async function chamarDabra(slug, cnpj, uf) {
  if (modo() === 'demo') {
    await new Promise((r) => setTimeout(r, 500 + Math.random() * 1200));
    return { ok: true, status: 200, custo: 0, demo: true, data: gerarDemo(slug, cnpj, uf) };
  }
  const r = await getJson(`${BASE}/consulta/${slug}?cnpj=${cnpj}`, { headers: { 'X-API-Key': API_KEY }, timeout: 60000 });
  const custo = parseFloat(r.headers?.get('x-request-cost')) || 0;
  if (!r.ok) return { ok: false, status: r.status, custo, erro: msgErro(r), codigo: r.data?.error?.code || null };
  return { ok: true, status: r.status, custo, exemplo: r.headers.get('x-example') === 'true', data: r.data };
}

// ---------- Fontes gratuitas ----------
async function buscarCadastro(cnpj) {
  // BrasilAPI e Minha Receita devolvem o mesmo formato (o mesmo da consulta Receita PJ da Dabra).
  for (const [fonte, url] of [['BrasilAPI', `https://brasilapi.com.br/api/cnpj/v1/${cnpj}`], ['Minha Receita', `https://minhareceita.org/${cnpj}`]]) {
    const r = await getJson(url);
    if (r.ok && r.data?.razao_social) return { ok: true, fonte, data: r.data };
    if (r.status === 404) return { ok: false, naoExiste: true, erro: 'CNPJ não encontrado na Receita Federal' };
  }
  return { ok: false, erro: 'Fontes da Receita indisponíveis no momento' };
}

async function buscarInscricoes(cnpj) {
  const r = await getJson(`https://publica.cnpj.ws/cnpj/${cnpj}`);
  if (!r.ok) return { ok: false, erro: r.status === 429 ? 'Limite de consultas por minuto atingido. Tente de novo em 1 minuto.' : msgErro(r) };
  const e = r.data.estabelecimento || {};
  return { ok: true, fonte: 'CNPJ.ws', data: {
    inscricoes: (e.inscricoes_estaduais || []).map((i) => ({ ie: i.inscricao_estadual, ativo: i.ativo, uf: i.estado?.sigla, estado: i.estado?.nome, atualizado: i.atualizado_em })),
    simples: r.data.simples || null,
    atualizado: r.data.atualizado_em || null,
  } };
}

async function buscarLocalizacao(cad) {
  if (!cad?.cep) return { ok: false, erro: 'Sem CEP no cadastro' };
  const r = await getJson(`https://brasilapi.com.br/api/cep/v2/${String(cad.cep).replace(/\D/g, '')}`, { timeout: 12000 });
  const c = r.data?.location?.coordinates;
  const lat = parseFloat(c?.latitude), lon = parseFloat(c?.longitude);
  const endereco = [[cad.descricao_tipo_de_logradouro, cad.logradouro].filter(Boolean).join(' '), cad.numero, cad.bairro, cad.municipio, cad.uf].filter(Boolean).join(', ');
  return { ok: true, fonte: 'BrasilAPI CEP', data: { lat: isNaN(lat) ? null : lat, lon: isNaN(lon) ? null : lon, endereco } };
}

async function buscarSancoes(cnpj) {
  if (!TRANSPARENCIA_KEY) return { ok: false, semChave: true, erro: 'Configure TRANSPARENCIA_API_KEY (gratuita) no .env para consultar sanções' };
  const base = 'https://api.portaldatransparencia.gov.br/api-de-dados';
  const h = { headers: { 'chave-api-dados': TRANSPARENCIA_KEY } };
  const [ceis, cnep, cepim, leniencia] = await Promise.all([
    getJson(`${base}/ceis?codigoSancionado=${cnpj}&pagina=1`, h),
    getJson(`${base}/cnep?codigoSancionado=${cnpj}&pagina=1`, h),
    getJson(`${base}/cepim?cnpjSancionado=${cnpj}&pagina=1`, h),
    getJson(`${base}/acordos-leniencia?cnpjSancionado=${cnpj}&pagina=1`, h),
  ]);
  const falhas = [ceis, cnep, cepim, leniencia].filter((x) => !x.ok);
  if (falhas.length === 4) return { ok: false, erro: msgErro(falhas[0]) };
  const lista = (x) => (x.ok && Array.isArray(x.data) ? x.data : []);
  return { ok: true, fonte: 'Portal da Transparência (CGU)', parcial: falhas.length > 0,
    data: { ceis: lista(ceis), cnep: lista(cnep), cepim: lista(cepim), leniencia: lista(leniencia) } };
}

// ---------- Risco (mesmas regras de analisar() no front) ----------
function nivelRisco(r) {
  const b = (d) => (d && (d.pessoaJuridica || d.pessoaFisica)) || d || {};
  let nivel = 'ok';
  const sobe = (n) => { if (n === 'bad' || (n === 'warn' && nivel === 'ok')) nivel = n; };
  const pf = r.negativacoes?.ok ? b(r.negativacoes.data).pendenciaFinanceira || {} : null;
  if (pf && (/^consta/i.test(pf.status || '') || ['negativacoes', 'protestos', 'acoesJudiciais', 'recuperacoesJudiciaisFalencias', 'chequesSemFundo'].some((k) => (pf[k] || []).length))) sobe('bad');
  const pg = r.pgfn?.ok ? r.pgfn.data || {} : null;
  if (pg && (pg.possuiDivida === true || Number(pg.totalDivida) > 0)) sobe('bad');
  const sc = r.score?.ok ? Number(b(r.score.data).score) : NaN;
  if (!isNaN(sc)) sobe(sc <= 600 ? 'bad' : sc <= 700 ? 'warn' : 'ok');
  if (r.processos?.ok && Number(r.processos.data?.resumoProcessos?.comoReu) > 0) sobe('warn');
  if (r.sancoes?.ok && Object.values(r.sancoes.data).some((l) => l.length)) sobe('bad');
  const sit = r.cadastro?.data?.descricao_situacao_cadastral;
  if (sit && !/ativa/i.test(sit)) sobe('bad');
  if (['negativacoes', 'score', 'processos', 'pgfn'].some((k) => r[k] && !r[k].ok && !r[k].pulada)) sobe('warn');
  return nivel;
}

// ---------- Histórico ----------
function lerHistorico() {
  if (!ARQUIVO_LOCAL) return [];
  try { return JSON.parse(fs.readFileSync(HIST_FILE, 'utf8')); } catch (e) {
    if (e.code === 'ENOENT') return [];
    // Arquivo corrompido: guarda uma cópia e não sobrescreve nada.
    throw new Error('Histórico ilegível: ' + e.message);
  }
}
// Grava o histórico com segurança: cópia do dia em data/backups (guarda 60 dias) e escrita atômica.
function gravarHistorico(lista) {
  if (!ARQUIVO_LOCAL) return;
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  if (fs.existsSync(HIST_FILE)) {
    const dia = new Date().toISOString().slice(0, 10);
    const bk = path.join(BACKUP_DIR, `historico-${dia}.json`);
    fs.copyFileSync(HIST_FILE, bk);
    const velhos = fs.readdirSync(BACKUP_DIR).filter((f) => /^historico-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().slice(0, -60);
    for (const f of velhos) fs.unlinkSync(path.join(BACKUP_DIR, f));
  }
  const tmp = HIST_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(lista, null, 2));
  fs.renameSync(tmp, HIST_FILE);
}
function salvarLocal(item) {
  if (!ARQUIVO_LOCAL) return;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  gravarHistorico([item, ...lerHistorico()]); // sem limite: nada é apagado automaticamente
}

// ---------- Supabase (banco principal, quando configurado) ----------
// O arquivo local continua sendo gravado sempre, como cópia de segurança.
const SB_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/$/, '');
const SB_KEY = (process.env.SUPABASE_SECRET_KEY || '').trim();
const bancoLigado = !!(SB_URL && SB_KEY);
async function sb(caminho, { method = 'GET', body, prefer } = {}) {
  const headers = { apikey: SB_KEY, 'Content-Type': 'application/json' };
  if (SB_KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${SB_KEY}`;
  if (prefer) headers.Prefer = prefer;
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(`${SB_URL}/rest/v1/${caminho}`, { method, headers, body: body && JSON.stringify(body), signal: ctrl.signal });
    const txt = await r.text();
    if (!r.ok) throw new Error(`Supabase ${r.status}: ${txt.slice(0, 200)}`);
    return txt ? JSON.parse(txt) : null;
  } finally { clearTimeout(t); }
}
const linha = (i) => ({ cnpj: i.cnpj, nome: i.nome, data: i.data, nivel: i.nivel, modo: i.modo, custo: i.custo || 0, usuario: i.usuario || null, resultados: i.resultados || {} });
const doBanco = (l) => ({ ...l, custo: Number(l.custo) || 0, data: new Date(l.data).toISOString() });

// Manda para o banco tudo o que está no arquivo e ainda não está lá (ignora repetidos).
async function sincronizar() {
  if (!bancoLigado) return;
  const local = lerHistorico();
  for (let i = 0; i < local.length; i += 200) {
    await sb('consultas?on_conflict=data,cnpj', { method: 'POST', body: local.slice(i, i + 200).map(linha), prefer: 'resolution=ignore-duplicates,return=minimal' });
  }
  return local.length;
}

async function salvarHistorico(item) {
  salvarLocal(item);
  if (!bancoLigado) return;
  try { await sb('consultas?on_conflict=data,cnpj', { method: 'POST', body: [linha(item)], prefer: 'resolution=ignore-duplicates,return=minimal' }); }
  catch (e) {
    console.error('  ⚠  Não gravou no banco (fica no arquivo e sobe na próxima sincronização):', e.message);
    if (!ARQUIVO_LOCAL) throw e;
  }
}
async function listarHistorico() {
  if (bancoLigado) {
    try { return (await sb('consultas?select=cnpj,nome,data,nivel&order=data.desc&limit=10000')).map(doBanco); }
    catch (e) { console.error('  ⚠  Banco indisponível, lendo do arquivo:', e.message); }
  }
  return lerHistorico().map(({ cnpj, nome, data, nivel }) => ({ cnpj, nome, data, nivel }));
}
async function obterHistorico(data) {
  if (bancoLigado) {
    try {
      const l = await sb(`consultas?select=*&data=eq.${encodeURIComponent(new Date(data).toISOString())}&limit=1`);
      if (l[0]) return doBanco(l[0]);
    } catch (e) { console.error('  ⚠  Banco indisponível, lendo do arquivo:', e.message); }
  }
  return lerHistorico().find((h) => h.data === data) || null;
}
async function excluirHistorico(cnpj) {
  const lista = lerHistorico();
  const resto = lista.filter((h) => h.cnpj !== cnpj);
  if (resto.length !== lista.length) gravarHistorico(resto);
  let removidas = lista.length - resto.length;
  if (bancoLigado) {
    const r = await sb(`consultas?cnpj=eq.${cnpj}`, { method: 'DELETE', prefer: 'return=representation' });
    removidas = Math.max(removidas, r?.length || 0);
  }
  return removidas;
}

// ---------- Saldo de créditos ----------
// O administrador informa o saldo; cada consulta desconta o que foi cobrado (cabeçalho x-request-cost).
// Se o fornecedor responder "saldo insuficiente", o saldo vai a zero sozinho.
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const lerConfigArquivo = () => { try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { return {}; } };
function gravarConfigArquivo(c) {
  if (!ARQUIVO_LOCAL) return;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE + '.tmp', JSON.stringify(c, null, 2)); fs.renameSync(CONFIG_FILE + '.tmp', CONFIG_FILE);
}
const SALDO_BAIXO = Number(process.env.SALDO_ALERTA) || 20;
async function lerSaldo() {
  if (bancoLigado) {
    try { const l = await sb('config?select=valor&chave=eq.saldo'); return l[0]?.valor || null; }
    catch (e) { console.error('  ⚠  Saldo: banco indisponível:', e.message); return null; }
  }
  return lerConfigArquivo().saldo || null;
}
async function definirSaldo(valor, quem) {
  const s = { valor: Math.round(valor * 100) / 100, definido: Math.round(valor * 100) / 100, definido_em: new Date().toISOString(), definido_por: quem };
  if (bancoLigado) await sb('config?on_conflict=chave', { method: 'POST', body: [{ chave: 'saldo', valor: s, atualizado_em: s.definido_em }], prefer: 'resolution=merge-duplicates,return=minimal' });
  else if (ARQUIVO_LOCAL) gravarConfigArquivo({ ...lerConfigArquivo(), saldo: s });
  else throw new Error('Sem banco configurado para guardar o saldo.');
  return s;
}
async function gastarSaldo(v) {
  if (!(v > 0)) return;
  try {
    if (bancoLigado) return await sb('rpc/gastar_saldo', { method: 'POST', body: { v } });
    const c = lerConfigArquivo(); if (!c.saldo) return;
    c.saldo.valor = Math.max(0, Math.round((c.saldo.valor - v) * 100) / 100); gravarConfigArquivo(c);
  } catch (e) { console.error('  ⚠  Saldo não descontado:', e.message); }
}
async function zerarSaldo() {
  const s = await lerSaldo();
  if (s && s.valor > 0) await gastarSaldo(s.valor);
}
const precoConsulta = () => Math.round(ATIVAS.reduce((s, k) => s + PAGAS[k].preco, 0) * 100) / 100;
async function resumoSaldo() {
  const s = await lerSaldo();
  if (!s) return { configurado: false, preco: precoConsulta() };
  const preco = precoConsulta();
  return { configurado: true, valor: s.valor, preco, restantes: preco ? Math.floor(s.valor / preco) : null,
    baixo: s.valor < SALDO_BAIXO, acabou: preco > 0 && s.valor < preco, definido_em: s.definido_em, definido: s.definido };
}

// ---------- Usuários ----------
const USERS_FILE = path.join(DATA_DIR, 'usuarios.json');
const normEmail = (e) => String(e || '').trim().toLowerCase();
const emailValido = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const publico = (u) => ({ email: u.email, nome: u.nome || u.email.split('@')[0], admin: !!u.admin, principal: u.email === LOGIN_EMAIL, criado_em: u.criado_em || null });
let cacheUsuarios = null, cacheEm = 0;
const limparCache = () => { cacheUsuarios = null; };

async function carregarUsuarios() {
  if (cacheUsuarios && Date.now() - cacheEm < 30e3) return cacheUsuarios;
  let l = [];
  if (bancoLigado) l = await sb('usuarios?select=email,nome,senha_hash,admin,criado_em&order=criado_em.asc');
  else if (ARQUIVO_LOCAL) {
    try { l = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  cacheUsuarios = l; cacheEm = Date.now();
  return l;
}
function gravarUsuariosArquivo(l) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = USERS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(l, null, 2));
  fs.renameSync(tmp, USERS_FILE);
}
const semOndeGuardar = () => !bancoLigado && !ARQUIVO_LOCAL;
// O administrador do .env vale enquanto não tiver um cadastro próprio (que nasce quando ele troca a senha pelo app).
const doEnv = () => ({ email: LOGIN_EMAIL, nome: LOGIN_NOME, senha_hash: LOGIN_HASH, admin: true });
async function acharUsuario(email) {
  email = normEmail(email);
  if (!email) return null;
  let l = [];
  try { l = await carregarUsuarios(); } catch (e) { console.error('  ⚠  Não leu os usuários:', e.message); }
  return l.find((u) => u.email === email) || (loginLigado && email === LOGIN_EMAIL ? doEnv() : null);
}
async function listarUsuarios() {
  const l = await carregarUsuarios();
  const todos = loginLigado && !l.some((u) => u.email === LOGIN_EMAIL) ? [doEnv(), ...l] : l;
  return todos.map(publico);
}
async function criarUsuario({ nome, email, senha, admin }) {
  email = normEmail(email); nome = String(nome || '').trim().slice(0, 80);
  if (!emailValido(email)) throw Object.assign(new Error('E-mail inválido.'), { status: 400 });
  if (String(senha || '').length < 6) throw Object.assign(new Error('A senha precisa ter pelo menos 6 caracteres.'), { status: 400 });
  if (await acharUsuario(email)) throw Object.assign(new Error('Já existe uma pessoa com esse e-mail.'), { status: 409 });
  if (semOndeGuardar()) throw Object.assign(new Error('Configure o Supabase para cadastrar pessoas.'), { status: 503 });
  const u = { email, nome: nome || null, senha_hash: hashSenha(senha), admin: !!admin, criado_em: new Date().toISOString() };
  if (bancoLigado) await sb('usuarios', { method: 'POST', body: u, prefer: 'return=minimal' });
  else gravarUsuariosArquivo([...(await carregarUsuarios()), u]);
  limparCache();
  return publico(u);
}
async function atualizarUsuario(email, campos) {
  email = normEmail(email);
  const atual = await acharUsuario(email);
  if (!atual) throw Object.assign(new Error('Pessoa não encontrada.'), { status: 404 });
  if (semOndeGuardar()) throw Object.assign(new Error('Configure o Supabase para alterar cadastros.'), { status: 503 });
  const novo = { ...atual, ...campos };
  const lista = await carregarUsuarios();
  const guardado = lista.some((u) => u.email === email);
  if (bancoLigado) {
    if (guardado) await sb(`usuarios?email=eq.${encodeURIComponent(email)}`, { method: 'PATCH', body: campos, prefer: 'return=minimal' });
    else await sb('usuarios', { method: 'POST', body: { ...novo, criado_em: new Date().toISOString() }, prefer: 'return=minimal' });
  } else {
    gravarUsuariosArquivo(guardado ? lista.map((u) => (u.email === email ? novo : u)) : [...lista, { ...novo, criado_em: new Date().toISOString() }]);
  }
  limparCache();
  return publico(novo);
}
async function removerUsuario(email, quem) {
  email = normEmail(email);
  if (email === quem.email) throw Object.assign(new Error('Você não pode remover a si mesmo.'), { status: 400 });
  if (email === LOGIN_EMAIL) throw Object.assign(new Error('O administrador principal não pode ser removido.'), { status: 400 });
  const lista = await carregarUsuarios();
  if (!lista.some((u) => u.email === email)) throw Object.assign(new Error('Pessoa não encontrada.'), { status: 404 });
  if (bancoLigado) await sb(`usuarios?email=eq.${encodeURIComponent(email)}`, { method: 'DELETE', prefer: 'return=minimal' });
  else gravarUsuariosArquivo(lista.filter((u) => u.email !== email));
  limparCache();
}

// ---------- Servidor ----------
function json(res, status, obj) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); }
function lerBody(req) {
  if (NA_VERCEL) {
    const b = req.body;
    if (b && typeof b === 'object' && !Buffer.isBuffer(b)) return Promise.resolve(b);
    try { return Promise.resolve(JSON.parse(String(b || '{}'))); } catch { return Promise.resolve({}); }
  }
  return new Promise((resolve) => {
    let d = ''; req.on('data', (c) => { d += c; if (d.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch { resolve({}); } });
  });
}
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.webp': 'image/webp' };

async function consultar(req, res, eu) {
  const body = await lerBody(req);
  const cnpj = limparCnpj(body.cnpj);
  if (!cnpjValido(cnpj)) return json(res, 400, { erro: 'CNPJ inválido. Confira os 14 dígitos.' });

  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache' });
  const enviar = (obj) => res.write(JSON.stringify(obj) + '\n');
  const etapas = [['cadastro', 'Cadastro na Receita Federal'], ...ATIVAS.map((k) => [k, PAGAS[k].nome]),
    ['inscricoes', 'Inscrições estaduais e Simples'], ...(TRANSPARENCIA_KEY ? [['sancoes', 'Sanções do governo (CGU)']] : []), ['localizacao', 'Localização']];
  enviar({ tipo: 'inicio', modo: modo(), etapas: etapas.map(([chave, nome]) => ({ chave, nome })) });

  const resultados = {};
  const etapa = (chave, r) => { resultados[chave] = r; enviar({ tipo: 'etapa', chave, ok: r.ok, erro: r.ok ? null : r.erro }); };

  // 1) Cadastro primeiro (grátis): se o CNPJ não existe, nada pago é consultado.
  const cad = await buscarCadastro(cnpj);
  etapa('cadastro', cad);
  if (cad.naoExiste) {
    enviar({ tipo: 'erro', erro: 'CNPJ não encontrado na Receita Federal. Nenhuma consulta paga foi feita.' });
    return res.end();
  }

  // 2) Sem saldo: não chama as pagas (a Dabra recusaria) e avisa; as gratuitas seguem.
  const pagar = modo() !== 'producao' || !(await resumoSaldo()).acabou;
  const SEM_SALDO = 'Os créditos acabaram. Fale com o administrador para recarregar.';
  if (!pagar) enviar({ tipo: 'aviso', erro: SEM_SALDO + ' Só os dados gratuitos foram consultados.' });

  // 3) Pagas + gratuitas em paralelo
  await Promise.all([
    ...(pagar ? [] : ATIVAS.map((k) => { resultados[k] = { ok: false, pulada: true, semSaldo: true, erro: SEM_SALDO }; })),
    ...Object.keys(PAGAS).filter((k) => !ATIVAS.includes(k)).map((k) => { resultados[k] = { ok: false, pulada: true, erro: 'Não consultado: desligado em CONSULTAS_PAGAS no .env' }; }),
    ...(pagar ? ATIVAS : []).map((k) => [k, PAGAS[k]]).map(async ([k, c]) => etapa(k, { nome: c.nome, ...(await chamarDabra(c.slug, cnpj, cad.data?.uf)) })),
    buscarInscricoes(cnpj).then((r) => etapa('inscricoes', r)),
    TRANSPARENCIA_KEY ? buscarSancoes(cnpj).then((r) => etapa('sancoes', r)) : (resultados.sancoes = { ok: false, semChave: true }),
    buscarLocalizacao(cad.data).then((r) => etapa('localizacao', r)),
  ]);

  const custo = Object.values(resultados).reduce((s, r) => s + (r.custo || 0), 0);
  if (modo() === 'producao') {
    await gastarSaldo(Math.round(custo * 100) / 100);
    const semCredito = ATIVAS.map((k) => resultados[k]).filter((r) => r && (r.status === 402 || r.codigo === 'insufficient_balance'));
    if (semCredito.length) {
      await zerarSaldo();
      for (const r of semCredito) { r.semSaldo = true; r.erro = SEM_SALDO; }
      enviar({ tipo: 'aviso', erro: SEM_SALDO });
    }
  }
  const item = {
    cnpj, nome: cad.data?.razao_social || null, data: new Date().toISOString(), nivel: nivelRisco(resultados),
    custo: Math.round(custo * 100) / 100, modo: modo(), usuario: eu?.email || null, resultados,
  };
  if (Object.values(resultados).some((r) => r.ok)) {
    try { await salvarHistorico(item); } catch (e) { console.error('Histórico não salvo:', e.message); }
  }
  enviar({ tipo: 'final', item, saldo: await resumoSaldo() });
  res.end();
}

async function rotas(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);

  // --- Diagnóstico (sem dados sensíveis): diz o que está configurado ---
  if (url.pathname === '/api/saude' && req.method === 'GET') {
    let banco = bancoLigado ? 'ok' : 'desligado';
    if (bancoLigado) {
      try { await sb('consultas?select=id&limit=1'); await sb('usuarios?select=email&limit=1'); }
      catch (e) { banco = /42P01|does not exist|relation/i.test(e.message) ? 'faltam as tabelas (rode supabase/schema.sql)' : 'erro: ' + e.message.slice(0, 120); }
    }
    return json(res, 200, {
      ok: loginLigado && (!NA_VERCEL || (!!SEGREDO_ENV && banco === 'ok')),
      ambiente: NA_VERCEL ? 'vercel' : 'servidor', modo: modo(), login: loginLigado, segredoSessao: !!SEGREDO_ENV,
      banco, historicoEmArquivo: ARQUIVO_LOCAL, consultasPagas: ATIVAS,
    });
  }

  // --- Login ---
  if (url.pathname === '/api/login' && req.method === 'POST') {
    if (NA_VERCEL && !SEGREDO_ENV) return json(res, 503, { erro: 'Servidor sem SESSAO_SEGREDO configurado.' });
    const ip = ipDe(req);
    if (bloqueado(ip)) return json(res, 429, { erro: 'Muitas tentativas. Aguarde 15 minutos.' });
    const { email, senha } = await lerBody(req);
    const u = await acharUsuario(email);
    if (!u || !senhaConfere(u.senha_hash, senha || '')) {
      errou(ip); await new Promise((r) => setTimeout(r, 600));
      return json(res, 401, { erro: 'E-mail ou senha incorretos.' });
    }
    tentativas.delete(ip);
    res.setHeader('Set-Cookie', cookie(req, criarSessao(u), SESSAO_DIAS * 86400));
    return json(res, 200, { ok: true, usuario: publico(u) });
  }
  if (url.pathname === '/api/logout' && req.method === 'POST') {
    res.setHeader('Set-Cookie', cookie(req, '', 0));
    return json(res, 200, { ok: true });
  }
  if (!url.pathname.startsWith('/api/')) return estatico(req, res, url);

  const eu = await lerSessao(req);
  if (!eu) return json(res, 401, { erro: 'Faça login para continuar.' });
  const falhou = (e) => json(res, e.status || 500, { erro: e.message });

  // --- Meu perfil ---
  if (url.pathname === '/api/me' && req.method === 'GET') return json(res, 200, eu);
  if (url.pathname === '/api/me' && req.method === 'PUT') {
    const { nome } = await lerBody(req);
    try { return json(res, 200, await atualizarUsuario(eu.email, { nome: String(nome || '').trim().slice(0, 80) || null })); } catch (e) { return falhou(e); }
  }
  if (url.pathname === '/api/me/senha' && req.method === 'PUT') {
    const { atual, nova } = await lerBody(req);
    const u = await acharUsuario(eu.email);
    if (!senhaConfere(u.senha_hash, atual || '')) return json(res, 400, { erro: 'A senha atual está errada.' });
    if (String(nova || '').length < 6) return json(res, 400, { erro: 'A nova senha precisa ter pelo menos 6 caracteres.' });
    try {
      await atualizarUsuario(eu.email, { senha_hash: hashSenha(nova) });
      // Continua logado neste aparelho; os outros aparelhos saem.
      res.setHeader('Set-Cookie', cookie(req, criarSessao(await acharUsuario(eu.email)), SESSAO_DIAS * 86400));
      return json(res, 200, { ok: true });
    } catch (e) { return falhou(e); }
  }

  // --- Equipe (só administrador) ---
  if (url.pathname === '/api/usuarios' || url.pathname.startsWith('/api/usuarios/')) {
    if (!eu.admin) return json(res, 403, { erro: 'Só administradores podem gerenciar a equipe.' });
    const partes = url.pathname.split('/').slice(3).map(decodeURIComponent); // [email, 'senha'?]
    try {
      if (!partes.length && req.method === 'GET') return json(res, 200, await listarUsuarios());
      if (!partes.length && req.method === 'POST') return json(res, 201, await criarUsuario(await lerBody(req)));
      if (partes.length === 2 && partes[1] === 'senha' && req.method === 'PUT') {
        const { senha } = await lerBody(req);
        if (String(senha || '').length < 6) return json(res, 400, { erro: 'A senha precisa ter pelo menos 6 caracteres.' });
        return json(res, 200, await atualizarUsuario(partes[0], { senha_hash: hashSenha(senha) }));
      }
      if (partes.length === 1 && req.method === 'PUT') {
        const { nome, admin } = await lerBody(req);
        const campos = {};
        if (nome !== undefined) campos.nome = String(nome || '').trim().slice(0, 80) || null;
        if (admin !== undefined) {
          if (normEmail(partes[0]) === LOGIN_EMAIL || normEmail(partes[0]) === eu.email) return json(res, 400, { erro: 'Não dá para tirar o seu próprio acesso de administrador.' });
          campos.admin = !!admin;
        }
        return json(res, 200, await atualizarUsuario(partes[0], campos));
      }
      if (partes.length === 1 && req.method === 'DELETE') { await removerUsuario(partes[0], eu); return json(res, 200, { ok: true }); }
    } catch (e) { return falhou(e); }
    return json(res, 404, { erro: 'Rota não encontrada' });
  }

  if (url.pathname === '/api/historico' && req.method === 'DELETE') {
    const cnpj = limparCnpj(url.searchParams.get('cnpj'));
    if (!/^\d{14}$/.test(cnpj)) return json(res, 400, { erro: 'CNPJ inválido' });
    return json(res, 200, { ok: true, removidas: await excluirHistorico(cnpj) });
  }
  if (url.pathname === '/api/status' && req.method === 'GET') {
    return json(res, 200, { modo: modo(), sancoes: !!TRANSPARENCIA_KEY, preco: ATIVAS.reduce((s, k) => s + PAGAS[k].preco, 0), pagas: ATIVAS });
  }
  if (url.pathname === '/api/historico' && req.method === 'GET') {
    return json(res, 200, await listarHistorico());
  }
  if (url.pathname.startsWith('/api/historico/') && req.method === 'GET') {
    const alvo = decodeURIComponent(url.pathname.split('/').pop());
    const item = await obterHistorico(alvo);
    return item ? json(res, 200, item) : json(res, 404, { erro: 'Não encontrado' });
  }
  if (url.pathname === '/api/saldo' && req.method === 'GET') return json(res, 200, await resumoSaldo());
  if (url.pathname === '/api/saldo' && req.method === 'PUT') {
    if (!eu.admin) return json(res, 403, { erro: 'Só administradores podem alterar o saldo.' });
    const v = Number(String((await lerBody(req)).valor ?? '').replace(/[^\d,.-]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
    if (!Number.isFinite(v) || v < 0 || v > 1e6) return json(res, 400, { erro: 'Valor inválido.' });
    try { await definirSaldo(v, eu.email); } catch (e) { return json(res, 500, { erro: e.message }); }
    return json(res, 200, await resumoSaldo());
  }
  if (url.pathname === '/api/consulta' && req.method === 'POST') return consultar(req, res, eu);

  json(res, 404, { erro: 'Rota não encontrada' });
}

function estatico(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { erro: 'Método não permitido' });
  const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return json(res, 403, { erro: 'Proibido' });
  fs.readFile(file, (err, buf) => {
    if (err) return json(res, 404, { erro: 'Não encontrado' });
    const headers = { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' };
    if (rel === 'sw.js') headers['Cache-Control'] = 'no-cache';
    res.writeHead(200, headers); res.end(buf);
  });
}

const server = http.createServer((req, res) => {
  rotas(req, res).catch((e) => {
    console.error('Erro:', e);
    if (!res.headersSent) json(res, 500, { erro: 'Erro interno: ' + e.message });
    else res.end();
  });
});

module.exports = { rotas };

if (require.main === module) server.listen(PORT, () => {
  const m = modo();
  console.log(`\n  LURE Consultas rodando em http://localhost:${PORT}`);
  if (m === 'demo') console.log('  ◆  MODO DEMONSTRAÇÃO: dados de crédito fictícios. Cadastro, inscrições e localização são reais.');
  else if (m === 'teste') console.log('  ℹ  Chave de TESTE Dabra: respostas de exemplo, sem custo');
  else console.log('  ✓  Chave de PRODUÇÃO Dabra: cada CNPJ consultado é cobrado');
  if (bancoLigado) sincronizar().then((n) => console.log(`  ✓  Banco Supabase ligado (${n} consulta(s) do arquivo conferidas)`)).catch((e) => console.log('  ⚠  Banco Supabase com erro:', e.message));
  else console.log('  ·  Banco Supabase desligado: histórico só no arquivo data/historico.json');
  if (!loginLigado) console.log('  ⚠  ADMINISTRADOR NÃO CONFIGURADO: defina LOGIN_EMAIL e LOGIN_SENHA_HASH no .env.');
  if (!TRANSPARENCIA_KEY) console.log('  ·  Sanções CGU desligadas (configure TRANSPARENCIA_API_KEY, é gratuita)');
  console.log('');
});
