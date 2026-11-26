import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { bancoNovo, criarEstabelecimento, criarFuncionario, baterPonto, verificarCadeia } from './banco.js';

const CPF_A = '11144477735';
const CPF_B = '52998224725';
const ZEROS = '0'.repeat(64);

let db, est;

beforeEach(async () => {
  db = await bancoNovo();
  est = await criarEstabelecimento(db);
  await criarFuncionario(db, est, CPF_A, 'Ana');
  await criarFuncionario(db, est, CPF_B, 'Bruno');
});

function hashEsperado(m) {
  const iso = new Date(m.dh_marcacao).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const texto = [m.nsr, m.cpf, iso, m.online ? '1' : '0', m.hash_anterior].join('|');
  return createHash('sha256').update(texto, 'utf8').digest('hex');
}

test('primeira marcação recebe NSR 1 e encadeia no hash zero', async () => {
  const m = await baterPonto(db, CPF_A);
  assert.equal(Number(m.nsr), 1);
  assert.equal(m.hash_anterior, ZEROS);
  assert.match(m.hash, /^[0-9a-f]{64}$/);
});

test('o hash calculado fora do banco bate com o do banco', async () => {
  const m1 = await baterPonto(db, CPF_A);
  const m2 = await baterPonto(db, CPF_B);
  assert.equal(m1.hash, hashEsperado(m1));
  assert.equal(m2.hash, hashEsperado(m2));
  assert.equal(m2.hash_anterior, m1.hash);
});

test('a hora vem do servidor, não do celular', async () => {
  const relogioErrado = new Date('2020-01-01T08:00:00Z');
  const antes = Date.now();
  const m = await baterPonto(db, CPF_A, { dhDispositivo: relogioErrado });
  const dh = new Date(m.dh_marcacao).getTime();
  assert.ok(Math.abs(dh - antes) < 5000);
  assert.equal(new Date(m.dh_dispositivo).getTime(), relogioErrado.getTime());
});

test('50 batidas seguidas geram NSR de 1 a 50 sem buracos', async () => {
  const cpfs = Array.from({ length: 50 }, (_, i) => (i % 2 ? CPF_A : CPF_B));
  await Promise.all(cpfs.map(c => baterPonto(db, c)));
  const r = await db.query('select nsr from marcacao order by nsr');
  assert.deepEqual(r.rows.map(x => Number(x.nsr)), Array.from({ length: 50 }, (_, i) => i + 1));
  assert.equal((await verificarCadeia(db, est)).ok, true);
});

test('reenviar a mesma batida (mesmo id) não duplica', async () => {
  const id = randomUUID();
  const m1 = await baterPonto(db, CPF_A, { id });
  const m2 = await baterPonto(db, CPF_A, { id });
  assert.equal(m1.nsr, m2.nsr);
  const r = await db.query('select count(*)::int as n from marcacao');
  assert.equal(r.rows[0].n, 1);
});

test('UPDATE em marcação é rejeitado', async () => {
  await baterPonto(db, CPF_A);
  await assert.rejects(
    db.query("update marcacao set dh_marcacao = dh_marcacao - interval '1 hour'"),
    /não podem ser alteradas/
  );
});

test('DELETE e TRUNCATE em marcação são rejeitados', async () => {
  await baterPonto(db, CPF_A);
  await assert.rejects(db.query('delete from marcacao'), /não podem ser alteradas/);
  await assert.rejects(db.query('truncate marcacao'), /não podem ser alteradas/);
  const r = await db.query('select count(*)::int as n from marcacao');
  assert.equal(r.rows[0].n, 1);
});

test('a cadeia de hash denuncia uma marcação adulterada por quem desliga o trigger', async () => {
  await baterPonto(db, CPF_A);
  await baterPonto(db, CPF_A);
  await baterPonto(db, CPF_A);
  await db.exec(`
    alter table marcacao disable trigger marcacao_sem_update;
    update marcacao set dh_marcacao = dh_marcacao - interval '2 hours' where nsr = 2;
  `);
  const v = await verificarCadeia(db, est);
  assert.equal(v.ok, false);
  assert.equal(Number(v.nsr_quebrado), 2);
});

test('a cadeia denuncia a última marcação apagada', async () => {
  await baterPonto(db, CPF_A);
  await baterPonto(db, CPF_A);
  await db.exec(`
    alter table marcacao disable trigger marcacao_sem_delete;
    delete from marcacao where nsr = 2;
  `);
  const v = await verificarCadeia(db, est);
  assert.equal(v.ok, false);
});

test('CPF desconhecido é recusado', async () => {
  await assert.rejects(baterPonto(db, '00000000191'), /Funcionário não encontrado/);
});

test('funcionário inativo não bate ponto', async () => {
  await db.query('update funcionario set ativo = false where cpf = $1', [CPF_B]);
  await assert.rejects(baterPonto(db, CPF_B), /Funcionário inativo/);
});

test('cada estabelecimento tem a própria sequência de NSR começando em 1', async () => {
  const filial = await criarEstabelecimento(db, 'Filial');
  const cpfFilial = '39053344705';
  await criarFuncionario(db, filial, cpfFilial, 'Carla');
  await baterPonto(db, CPF_A);
  await baterPonto(db, CPF_A);
  const m = await baterPonto(db, cpfFilial);
  assert.equal(Number(m.nsr), 1);
  assert.equal(m.hash_anterior, ZEROS);
});

test('batida offline fica marcada como offline e entra no hash', async () => {
  const m = await baterPonto(db, CPF_A, { online: false });
  assert.equal(m.online, false);
  assert.equal(m.hash, hashEsperado(m));
});
