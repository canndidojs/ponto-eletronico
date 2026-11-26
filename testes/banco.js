import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const pastaMigracoes = join(import.meta.dirname, '..', 'db', 'migrations');

export async function bancoNovo() {
  const db = new PGlite();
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

export async function baterPonto(db, cpf, { id = randomUUID(), dhDispositivo = null, online = true } = {}) {
  const r = await db.query('select * from registrar_marcacao($1, $2, $3, $4)', [cpf, id, dhDispositivo, online]);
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
