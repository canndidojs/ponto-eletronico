import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

const pastaMigracoes = join(import.meta.dirname, '..', 'db', 'migrations');

// O que o Supabase já tem pronto e as migrations usam: os papéis da Data API e auth.uid().
// Aqui auth.uid() lê o "sub" de request.jwt.claim.sub, como no Supabase.
export async function prepararSupabase(db) {
  await db.exec(`
    do $$
    begin
      if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
      if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
      if not exists (select from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
    end
    $$;
    create schema if not exists auth;
    grant usage on schema auth to anon, authenticated;
    -- Como no Supabase: as claims do JWT ficam em request.jwt.claims.
    create or replace function auth.jwt() returns jsonb language sql stable as
      $f$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $f$;
    create or replace function auth.uid() returns uuid language sql stable as
      $f$ select nullif(auth.jwt() ->> 'sub', '')::uuid $f$;
    -- O mínimo das tabelas do Supabase Auth que o painel consulta.
    create table if not exists auth.users (id uuid primary key, email text);
    create table if not exists auth.mfa_factors (id uuid primary key, user_id uuid not null, status text not null);
    grant execute on function auth.jwt() to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
  `);
}

// Roda fn como o celular (anon) ou como um usuário logado (authenticated, com o uid dado).
// aal: 'aal1' = entrou só com senha; 'aal2' = passou pelo segundo fator (autenticador).
export async function como(db, papel, uid, fn, aal = 'aal1') {
  const claims = papel === 'anon' ? { role: 'anon' } : { role: 'authenticated', sub: uid, aal };
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(claims)]);
  await db.exec(`set role ${papel === 'anon' ? 'anon' : 'authenticated'}`);
  try {
    return await fn();
  } finally {
    await db.exec("reset role; select set_config('request.jwt.claims', '', false)");
  }
}

export async function bancoNovo() {
  const db = new PGlite();
  await prepararSupabase(db);
  for (const arq of readdirSync(pastaMigracoes).filter(a => a.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(join(pastaMigracoes, arq), 'utf8'));
  }
  return db;
}

export async function criarEstabelecimento(db, nome = 'Matriz') {
  const r = await db.query('insert into estabelecimento (nome) values ($1) returning id', [nome]);
  return r.rows[0].id;
}

export async function criarFuncionario(db, estabelecimentoId, cpf, nome = 'Fulano de Tal') {
  const r = await db.query(
    'insert into funcionario (estabelecimento_id, cpf, nome) values ($1, $2, $3) returning id',
    [estabelecimentoId, cpf, nome]
  );
  return r.rows[0].id;
}

export async function baterPonto(db, cpf, {
  id = randomUUID(), dhDispositivo = null, online = true,
  latitude = null, longitude = null, precisao = null, desvioMs = null, dhEnvio = null,
  dhReferencia = 'auto',
} = {}) {
  // Por padrão, a referência de tempo concorda com a hora do celular (fluxo normal, sem alerta).
  if (dhReferencia === 'auto') {
    dhReferencia = !online && dhDispositivo ? new Date(new Date(dhDispositivo).getTime() + (desvioMs ?? 0)) : null;
  }
  const r = await db.query(
    `select * from registrar_marcacao(
       p_cpf => $1, p_id_idempotencia => $2, p_dh_dispositivo => $3, p_online => $4,
       p_latitude => $5, p_longitude => $6, p_precisao_m => $7, p_desvio_ms => $8, p_dh_envio_dispositivo => $9,
       p_dh_referencia => $10)`,
    [cpf, id, dhDispositivo, online, latitude, longitude, precisao, desvioMs, dhEnvio, dhReferencia]
  );
  return r.rows[0];
}

export async function chamar(db, funcao, ...args) {
  const ph = args.map((_, i) => `$${i + 1}`).join(', ');
  const r = await db.query(`select * from ${funcao}(${ph})`, args);
  return r.rows;
}

export async function verificarCadeia(db, estabelecimentoId) {
  const r = await db.query('select * from verificar_cadeia($1)', [estabelecimentoId]);
  return r.rows[0];
}

// Fórmula da versão 2 do hash (0003): cobre todos os campos gravados.
const isoSeg = v => (v == null ? '' : new Date(v).toISOString().replace(/\.\d{3}Z$/, 'Z'));
export function hashEsperado(m) {
  const num = v => (v == null ? '' : Number(v).toFixed(6));
  const texto = [
    'v2', m.nsr, m.cpf, isoSeg(m.dh_marcacao), m.online ? '1' : '0',
    num(m.latitude), num(m.longitude), m.precisao_m == null ? '' : String(m.precisao_m),
    isoSeg(m.dh_gravacao), isoSeg(m.dh_dispositivo),
    m.desvio_ms == null ? '' : String(m.desvio_ms), isoSeg(m.dh_envio_dispositivo),
    (m.alertas ?? []).join(','),
    m.hash_anterior,
  ].join('|');
  return createHash('sha256').update(texto, 'utf8').digest('hex');
}
