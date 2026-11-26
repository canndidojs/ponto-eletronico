import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { bancoNovo, criarEstabelecimento, criarFuncionario, baterPonto, verificarCadeia, chamar } from './banco.js';

const CPF_A = '11144477735';
const CPF_B = '52998224725';
const AUTOR = 'admin';

let db, est;

beforeEach(async () => {
  db = await bancoNovo();
  est = await criarEstabelecimento(db);
  await criarFuncionario(db, est, CPF_A, 'Ana');
  await criarFuncionario(db, est, CPF_B, 'Bruno');
});

const hoje = () => new Date().toISOString().slice(0, 10);
const efetivas = async (cpf, de = '2000-01-01', ate = '2100-01-01') => {
  const f = await db.query('select id from funcionario where cpf = $1', [cpf]);
  return chamar(db, 'marcacoes_efetivas', f.rows[0].id, de, ate);
};

test('inclusão de marcação esquecida aparece nas efetivas sem mexer nas originais', async () => {
  await baterPonto(db, CPF_A);
  const [t] = await chamar(db, 'incluir_marcacao', CPF_A, '2026-11-20T08:00:00-03:00', 'Esqueceu de bater a entrada', AUTOR);
  assert.equal(t.tipo, 'inclusao');
  const ef = await efetivas(CPF_A);
  assert.equal(ef.length, 2);
  assert.equal(ef[0].origem, 'inclusao');
  assert.equal(new Date(ef[0].dh).toISOString(), '2026-11-20T11:00:00.000Z');
  assert.equal(ef[1].origem, 'original');
  const r = await db.query('select count(*)::int as n from marcacao');
  assert.equal(r.rows[0].n, 1);
});

test('inclusão no futuro é recusada', async () => {
  const amanha = new Date(Date.now() + 86400000).toISOString();
  await assert.rejects(chamar(db, 'incluir_marcacao', CPF_A, amanha, 'Tentativa no futuro', AUTOR), /futuro/);
});

test('motivo curto ou vazio é recusado', async () => {
  await assert.rejects(chamar(db, 'incluir_marcacao', CPF_A, '2026-11-20T08:00:00-03:00', '  ok ', AUTOR), /check/i);
});

test('desconsiderar tira a batida das efetivas, mas a original continua gravada e a cadeia íntegra', async () => {
  await baterPonto(db, CPF_A);
  const m2 = await baterPonto(db, CPF_A);
  await chamar(db, 'desconsiderar_marcacao', est, m2.nsr, 'Bateu duas vezes sem querer', AUTOR);
  const ef = await efetivas(CPF_A);
  assert.equal(ef.length, 1);
  assert.equal(Number(ef[0].nsr), 1);
  const r = await db.query('select count(*)::int as n from marcacao');
  assert.equal(r.rows[0].n, 2);
  assert.equal((await verificarCadeia(db, est)).ok, true);
});

test('não dá para desconsiderar duas vezes a mesma batida', async () => {
  const m = await baterPonto(db, CPF_A);
  await chamar(db, 'desconsiderar_marcacao', est, m.nsr, 'Batida duplicada', AUTOR);
  await assert.rejects(chamar(db, 'desconsiderar_marcacao', est, m.nsr, 'De novo a mesma', AUTOR), /já está desconsiderada/);
});

test('desconsiderar NSR inexistente é recusado', async () => {
  await assert.rejects(chamar(db, 'desconsiderar_marcacao', est, 99, 'Não existe essa', AUTOR), /não encontrada/);
});

test('anular um desconsiderar devolve a batida às efetivas e libera desconsiderar de novo', async () => {
  const m = await baterPonto(db, CPF_A);
  const [d] = await chamar(db, 'desconsiderar_marcacao', est, m.nsr, 'Achei que era duplicada', AUTOR);
  await chamar(db, 'anular_tratamento', d.id, 'Não era duplicada, foi engano', AUTOR);
  assert.equal((await efetivas(CPF_A)).length, 1);
  await chamar(db, 'desconsiderar_marcacao', est, m.nsr, 'Agora sim, duplicada', AUTOR);
  assert.equal((await efetivas(CPF_A)).length, 0);
});

test('anular uma inclusão tira ela das efetivas', async () => {
  const [i] = await chamar(db, 'incluir_marcacao', CPF_A, '2026-11-20T08:00:00-03:00', 'Esqueceu a entrada', AUTOR);
  await chamar(db, 'anular_tratamento', i.id, 'Lancei no funcionário errado', AUTOR);
  assert.equal((await efetivas(CPF_A)).length, 0);
});

test('não dá para anular duas vezes nem anular uma anulação', async () => {
  const [i] = await chamar(db, 'incluir_marcacao', CPF_A, '2026-11-20T08:00:00-03:00', 'Esqueceu a entrada', AUTOR);
  const [a] = await chamar(db, 'anular_tratamento', i.id, 'Lançamento errado', AUTOR);
  await assert.rejects(chamar(db, 'anular_tratamento', i.id, 'De novo a mesma', AUTOR), /já foi anulado/);
  await assert.rejects(chamar(db, 'anular_tratamento', a.id, 'Desfazer a anulação', AUTOR), /não pode ser anulada/);
});

test('tratamentos também não podem ser alterados nem apagados', async () => {
  await chamar(db, 'incluir_marcacao', CPF_A, '2026-11-20T08:00:00-03:00', 'Esqueceu a entrada', AUTOR);
  await assert.rejects(db.query("update tratamento set motivo = 'outro motivo'"), /não podem ser alteradas/);
  await assert.rejects(db.query('delete from tratamento'), /não podem ser alteradas/);
});

test('efetivas respeitam o período em horário de Brasília', async () => {
  await chamar(db, 'incluir_marcacao', CPF_A, '2026-11-20T23:30:00-03:00', 'Saída esquecida à noite', AUTOR);
  assert.equal((await efetivas(CPF_A, '2026-11-20', '2026-11-20')).length, 1);
  assert.equal((await efetivas(CPF_A, '2026-11-21', '2026-11-21')).length, 0);
});

test('efetivas de um funcionário não trazem batidas de outro', async () => {
  await baterPonto(db, CPF_A);
  await baterPonto(db, CPF_B);
  const ef = await efetivas(CPF_A, hoje(), hoje());
  assert.equal(ef.length, 1);
});
