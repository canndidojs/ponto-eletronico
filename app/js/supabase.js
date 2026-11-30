// Cliente mínimo do Supabase (Auth + chamadas ao banco), sem biblioteca externa.
// Só o que o painel usa: login com senha, segundo fator (TOTP), renovação da sessão,
// funções do banco (rpc) e leitura de tabelas (com RLS).
//
// A sessão fica em sessionStorage: some ao fechar a aba e não é compartilhada entre abas.

const { supabaseUrl, supabaseAnonKey } = window.CONFIG;
const CHAVE = 'ponto-admin-sessao';
const MARGEM_RENOVACAO_S = 60;

export class ErroApi extends Error {
  constructor(status, codigo, mensagem) {
    super(mensagem);
    this.status = status;
    this.codigo = codigo;
  }
}

let sessao = lerSessao();
let renovando = null;

function lerSessao() {
  try {
    const s = JSON.parse(sessionStorage.getItem(CHAVE));
    return s && typeof s.access_token === 'string' && typeof s.refresh_token === 'string' ? s : null;
  } catch {
    return null;
  }
}

function guardarSessao(s) {
  if (!s) {
    sessao = null;
    sessionStorage.removeItem(CHAVE);
    return;
  }
  const expiraEm = s.expires_at ?? Math.floor(Date.now() / 1000) + (s.expires_in ?? 3600);
  sessao = { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: expiraEm };
  sessionStorage.setItem(CHAVE, JSON.stringify(sessao));
}

function lerJwt(token) {
  try {
    const parte = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(parte), c => c.charCodeAt(0))));
  } catch {
    return {};
  }
}

async function chamar(caminho, { metodo = 'GET', corpo, autenticado = true, cabecalhos = {} } = {}) {
  const h = { apikey: supabaseAnonKey, 'Content-Type': 'application/json', ...cabecalhos };
  if (autenticado) {
    await garantirSessaoValida();
    if (!sessao) throw new ErroApi(401, 'sem_sessao', 'Sessão encerrada');
    h.Authorization = `Bearer ${sessao.access_token}`;
  }
  let r;
  try {
    r = await fetch(supabaseUrl + caminho, {
      method: metodo,
      headers: h,
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    throw new ErroApi(0, 'sem_conexao', 'Sem conexão com o servidor');
  }
  const texto = await r.text();
  let dados = null;
  try { dados = texto ? JSON.parse(texto) : null; } catch { /* resposta sem JSON */ }
  if (!r.ok) {
    if (r.status === 401 && autenticado) guardarSessao(null);
    throw new ErroApi(
      r.status,
      dados?.error_code ?? dados?.code ?? dados?.error ?? 'erro',
      dados?.msg ?? dados?.message ?? dados?.error_description ?? `Erro ${r.status}`
    );
  }
  return dados;
}

async function garantirSessaoValida() {
  if (!sessao) return;
  if (sessao.expires_at - Date.now() / 1000 > MARGEM_RENOVACAO_S) return;
  renovando ??= chamar('/auth/v1/token?grant_type=refresh_token', {
    metodo: 'POST', corpo: { refresh_token: sessao.refresh_token }, autenticado: false,
  }).then(guardarSessao, () => guardarSessao(null)).finally(() => { renovando = null; });
  await renovando;
}

// ---------- Sessão ----------

export const temSessao = () => sessao !== null;

/** Nível da sessão: 'aal1' (só senha) ou 'aal2' (passou pelo autenticador). */
export const nivelDaSessao = () => (sessao ? lerJwt(sessao.access_token).aal ?? 'aal1' : null);

export async function entrar(email, senha) {
  const s = await chamar('/auth/v1/token?grant_type=password', {
    metodo: 'POST', corpo: { email, password: senha }, autenticado: false,
  });
  guardarSessao(s);
}

export async function sair() {
  try {
    if (sessao) await chamar('/auth/v1/logout?scope=local', { metodo: 'POST' });
  } catch { /* sai localmente mesmo se o servidor não responder */ }
  guardarSessao(null);
}

// ---------- Segundo fator (TOTP) ----------

export async function fatores() {
  const u = await chamar('/auth/v1/user');
  return (u?.factors ?? []).filter(f => f.factor_type === 'totp');
}

/** Começa o cadastro de um autenticador. Devolve { id, qrCode (data:image/svg+xml), segredo }. */
export async function cadastrarAutenticador() {
  // Um cadastro anterior que não foi confirmado atrapalha: remove.
  for (const f of await fatores()) {
    if (f.status !== 'verified') await chamar(`/auth/v1/factors/${encodeURIComponent(f.id)}`, { metodo: 'DELETE' });
  }
  const f = await chamar('/auth/v1/factors', {
    metodo: 'POST',
    corpo: { factor_type: 'totp', friendly_name: `Autenticador ${new Date().toISOString().slice(0, 16)}`, issuer: 'Ponto Artuga' },
  });
  return { id: f.id, qrCode: f.totp.qr_code, segredo: f.totp.secret };
}

/** Confere o código de 6 dígitos. Se der certo, a sessão passa a ser aal2. */
export async function confirmarCodigo(fatorId, codigo) {
  const id = encodeURIComponent(fatorId);
  const desafio = await chamar(`/auth/v1/factors/${id}/challenge`, { metodo: 'POST', corpo: {} });
  const s = await chamar(`/auth/v1/factors/${id}/verify`, {
    metodo: 'POST', corpo: { challenge_id: desafio.id, code: codigo },
  });
  guardarSessao(s);
}

// ---------- Banco ----------

export async function rpc(funcao, args = {}) {
  return chamar(`/rest/v1/rpc/${encodeURIComponent(funcao)}`, { metodo: 'POST', corpo: args });
}

/** Leitura de tabela pela API (sempre passa pelo RLS). consulta: 'select=id,nome&order=nome' */
export async function ler(tabela, consulta = 'select=*') {
  return chamar(`/rest/v1/${encodeURIComponent(tabela)}?${consulta}`);
}

// ---------- Link do e-mail (convite) ----------

/**
 * Quem clica no convite volta para o painel com a sessão no fragmento da URL
 * (#access_token=...&refresh_token=...&type=invite). Guarda a sessão e limpa o endereço,
 * para o token não ficar no histórico. Devolve 'invite' / 'recovery', { erro } ou null.
 */
export function sessaoDoLink() {
  const h = location.hash.startsWith('#') ? location.hash.slice(1) : '';
  if (!/(?:^|&)(?:access_token|error)=/.test(h)) return null;
  const p = new URLSearchParams(h);
  history.replaceState(null, '', location.pathname + location.search);
  if (p.get('error')) return { erro: p.get('error_code') ?? p.get('error') };
  const tipo = p.get('type');
  if (!['invite', 'recovery'].includes(tipo) || !p.get('access_token') || !p.get('refresh_token')) return null;
  guardarSessao({
    access_token: p.get('access_token'),
    refresh_token: p.get('refresh_token'),
    expires_in: Number(p.get('expires_in')) || 3600,
  });
  return tipo;
}

export async function definirSenha(senha) {
  await chamar('/auth/v1/user', { metodo: 'PUT', corpo: { password: senha } });
}

// ---------- Edge Functions ----------

export async function funcao(nome, corpo = {}) {
  return chamar(`/functions/v1/${encodeURIComponent(nome)}`, { metodo: 'POST', corpo });
}
