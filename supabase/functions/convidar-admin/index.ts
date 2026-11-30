// Edge Function: convida um administrador por e-mail.
//
// Por que existe: mandar convite exige a chave secreta (service_role), e ela nunca pode ir para o
// navegador. Ela fica só aqui, nas variáveis que o próprio Supabase injeta na função.
//
// Passos:
//   1. confere, com o login de quem chamou, que é administrador com segundo fator (meu_acesso);
//   2. manda o convite (cria o login e envia o e-mail com o link para criar a senha);
//   3. chama admin_adicionar_administrador com o login de quem chamou, então o registro do painel
//      mostra quem convidou. Se o e-mail já tinha login, pula o convite e só dá o acesso.
//
// Variáveis (Supabase → Edge Functions → Secrets):
//   PAINEL_URL  endereço do painel, ex.: https://ponto.exemplo.com.br/admin/
//               (o link do e-mail volta para cá; também precisa estar em Auth → URL Configuration)
//   ORIGENS     origens que podem chamar, separadas por vírgula, ex.: https://ponto.exemplo.com.br
// SUPABASE_URL, SUPABASE_ANON_KEY e SUPABASE_SERVICE_ROLE_KEY o Supabase já fornece.

const URL_SB = Deno.env.get('SUPABASE_URL')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const SECRETA = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const PAINEL_URL = Deno.env.get('PAINEL_URL') ?? '';
const ORIGENS = (Deno.env.get('ORIGENS') ?? '').split(',').map(s => s.trim()).filter(Boolean);

function cors(origem: string | null): Record<string, string> {
  if (!origem || !ORIGENS.includes(origem)) return {};
  return {
    'Access-Control-Allow-Origin': origem,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

function resposta(status: number, corpo: unknown, origem: string | null) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors(origem) },
  });
}

async function rpc(jwt: string, nome: string, args: unknown) {
  const r = await fetch(`${URL_SB}/rest/v1/rpc/${nome}`, {
    method: 'POST',
    headers: { apikey: ANON, Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const dados = await r.json().catch(() => null);
  return { ok: r.ok, status: r.status, dados };
}

Deno.serve(async req => {
  const origem = req.headers.get('Origin');
  if (origem && !ORIGENS.includes(origem)) return resposta(403, { message: 'Origem não permitida' }, null);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origem) });
  if (req.method !== 'POST') return resposta(405, { message: 'Use POST' }, origem);
  if (!PAINEL_URL || !ORIGENS.length) return resposta(500, { message: 'Função sem PAINEL_URL/ORIGENS configurados' }, origem);

  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!jwt) return resposta(401, { message: 'Entre no painel' }, origem);

  let corpo: { email?: unknown; nome?: unknown };
  try { corpo = await req.json(); } catch { return resposta(400, { message: 'Corpo inválido' }, origem); }
  const email = typeof corpo.email === 'string' ? corpo.email.trim().toLowerCase() : '';
  const nome = typeof corpo.nome === 'string' ? corpo.nome.trim().replace(/\s+/g, ' ') : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return resposta(400, { message: 'E-mail inválido' }, origem);
  if (nome.length < 3 || nome.length > 120) return resposta(400, { message: 'Nome deve ter de 3 a 120 letras' }, origem);

  // 1. Quem chamou é administrador com segundo fator?
  const acesso = await rpc(jwt, 'meu_acesso', {});
  if (!acesso.ok || acesso.dados?.[0]?.situacao !== 'admin') return resposta(403, { message: 'Só administrador' }, origem);

  // 2. Convite (cria o login e manda o e-mail).
  const convite = await fetch(`${URL_SB}/auth/v1/invite?redirect_to=${encodeURIComponent(PAINEL_URL)}`, {
    method: 'POST',
    headers: { apikey: SECRETA, Authorization: `Bearer ${SECRETA}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, data: { nome } }),
  });
  let jaExistia = false;
  if (!convite.ok) {
    const e = await convite.json().catch(() => ({}));
    if (e?.error_code === 'email_exists' || convite.status === 422) {
      jaExistia = true;
    } else if (convite.status === 429) {
      return resposta(429, { message: 'Limite de e-mails do Supabase atingido. Tente mais tarde.' }, origem);
    } else {
      console.error('convite falhou', convite.status, e?.error_code);
      return resposta(502, { message: 'Não foi possível mandar o convite' }, origem);
    }
  }

  // 3. Dá o acesso, registrando quem convidou.
  const add = await rpc(jwt, 'admin_adicionar_administrador', { p_email: email, p_nome: nome });
  if (!add.ok) return resposta(add.status === 409 ? 409 : 400, { message: add.dados?.message ?? 'Não foi possível dar o acesso' }, origem);

  return resposta(200, { ok: true, ja_existia: jaExistia }, origem);
});
