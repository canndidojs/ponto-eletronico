// Gera app/config.js e app/_headers a partir das variáveis de ambiente.
// No Cloudflare Pages roda como build command; localmente, via npm run config:<ambiente>.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const AMBIENTES = ['homologacao', 'producao'];

const { AMBIENTE, SUPABASE_URL, SUPABASE_ANON_KEY } = process.env;

function falhar(msg) {
  console.error(msg);
  process.exit(1);
}

const faltando = ['AMBIENTE', 'SUPABASE_URL', 'SUPABASE_ANON_KEY'].filter(v => !process.env[v]);
if (faltando.length) falhar(`Variáveis ausentes: ${faltando.join(', ')}`);
if (!AMBIENTES.includes(AMBIENTE)) falhar(`AMBIENTE inválido: "${AMBIENTE}". Use ${AMBIENTES.join(' ou ')}.`);

let origemSupabase;
try {
  const u = new URL(SUPABASE_URL);
  if (u.protocol !== 'https:' || !u.hostname.endsWith('.supabase.co') || u.pathname !== '/' || u.search || u.hash) throw 0;
  origemSupabase = u.origin;
} catch {
  falhar(`SUPABASE_URL inválida: use https://<projeto>.supabase.co`);
}

// A chave pública (anon / publishable) pode ir para o navegador: a proteção vem das permissões
// do banco. A secreta (service_role / sb_secret_) passa por cima de tudo e NUNCA pode ir.
function papelDaChave(chave) {
  if (chave.startsWith('sb_secret_')) return 'secreta';
  if (chave.startsWith('sb_publishable_')) return 'publica';
  try {
    const payload = JSON.parse(Buffer.from(chave.split('.')[1], 'base64url').toString('utf8'));
    return payload.role === 'anon' ? 'publica' : 'secreta';
  } catch {
    return 'desconhecida';
  }
}
const papel = papelDaChave(SUPABASE_ANON_KEY);
if (papel === 'secreta') falhar('SUPABASE_ANON_KEY é a chave SECRETA (service_role). Use a chave pública (anon / publishable).');
if (papel === 'desconhecida') falhar('SUPABASE_ANON_KEY não parece uma chave do Supabase.');

const app = join(import.meta.dirname, '..', 'app');
const config = { ambiente: AMBIENTE, supabaseUrl: origemSupabase, supabaseAnonKey: SUPABASE_ANON_KEY };

writeFileSync(
  join(app, 'config.js'),
  `// Gerado por scripts/gerar-config.js — não editar nem versionar.\n` +
  `window.CONFIG = Object.freeze(${JSON.stringify(config, null, 2)});\n`
);

// Cabeçalhos do Cloudflare Pages. A CSP só deixa rodar script que vem do próprio site (nada
// inline, nada de outro domínio), então texto injetado num campo não vira script. O app só
// conversa com o próprio Supabase e só carrega imagem do próprio site e dos mapas do OSM.
const csp = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: https://tile.openstreetmap.org",
  "font-src 'self'",
  `connect-src 'self' ${origemSupabase}`,
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  'upgrade-insecure-requests',
].join('; ');

const headers = `# Gerado por scripts/gerar-config.js — não editar nem versionar.
/*
  Content-Security-Policy: ${csp}
  Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Permissions-Policy: geolocation=(self), camera=(), microphone=(), payment=(), usb=(), interest-cohort=()
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Resource-Policy: same-origin

/config.js
  Cache-Control: no-store
`;
writeFileSync(join(app, '_headers'), headers);

console.log(`app/config.js e app/_headers gerados para ${AMBIENTE}.`);
