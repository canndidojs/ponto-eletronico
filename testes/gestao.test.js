// Gestão pelo painel (0005): funcionários e administradores sem abrir o banco, com registro de quem fez.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { bancoNovo, criarEstabelecimento, criarFuncionario, como } from './banco.js';

const CPF_A = '11144477735';
const ADMIN = '00000000-0000-4000-8000-000000000001';
const SEGUNDO = '00000000-0000-4000-8000-000000000002';
const SEM_ACESSO = '00000000-0000-4000-8000-000000000003';

let db, est;

beforeEach(async () => {
  db = await bancoNovo();
  est = await criarEstabelecimento(db);
  await criarFuncionario(db, est, CPF_A, 'Ana');
  await db.query(`insert into auth.users (id, email) values
    ($1, 'fabricio@exemplo.com'), ($2, 'chefe@exemplo.com'), ($3, 'outro@exemplo.com')`, [ADMIN, SEGUNDO, SEM_ACESSO]);
  await db.query("insert into auth.mfa_factors (id, user_id, status) values (gen_random_uuid(), $1, 'verified')", [ADMIN]);
  await db.query('insert into administrador (user_id, nome) values ($1, $2)', [ADMIN, 'Fabricio']);
});

const um = async (q, args = []) => (await db.query(q, args)).rows[0];
const admin = fn => como(db, 'authenticated', ADMIN, fn, 'aal2');
const segundo = fn => como(db, 'authenticated', SEGUNDO, fn, 'aal2');
const registro = async () => (await db.query('select autor, acao, alvo from registro_admin order by id')).rows;

// ---------- Funcionários ----------

test('cadastra com CPF formatado, guarda só os números e registra quem cadastrou', async () => {
  const f = await admin(() => um("select * from admin_cadastrar_funcionario('390.533.447-05', '  Carla   Souza ', true)"));
  assert.equal(f.cpf, '39053344705');
  assert.equal(f.nome, 'Carla Souza');
  assert.equal(f.pode_marcar_sem_sinal, true);
  assert.equal(f.estabelecimento_id, est);
  assert.deepEqual(await registro(), [{ autor: 'Fabricio', acao: 'cadastrou funcionário', alvo: 'Carla Souza' }]);
});

test('recusa CPF inválido, CPF repetido e nome curto', async () => {
  for (const cpf of ['123.456.789-00', '111.111.111-11', '1234', '']) {
    await assert.rejects(admin(() => db.query('select admin_cadastrar_funcionario($1, $2)', [cpf, 'Carla'])), /CPF inválido/, cpf);
  }
  await assert.rejects(admin(() => db.query('select admin_cadastrar_funcionario($1, $2)', [CPF_A, 'Ana de novo'])), /Já existe/);
  await assert.rejects(admin(() => db.query("select admin_cadastrar_funcionario('39053344705', 'Al')")), /Nome/);
  assert.deepEqual(await registro(), []);
});

test('lista com aparelho, código pendente e última marcação', async () => {
  await admin(() => db.query('select * from admin_gerar_codigo($1)', [CPF_A]));
  const [ana] = (await admin(() => db.query('select * from admin_funcionarios()'))).rows;
  assert.equal(ana.nome, 'Ana');
  assert.ok(ana.codigo_expira_em > new Date());
  assert.equal(ana.aparelho_desde, null);
  assert.equal(ana.ultima_marcacao, null);
});

test('desligar, reativar, liberar e renomear ficam no registro; sem mudança, nada é registrado', async () => {
  await admin(() => db.query('select admin_alterar_funcionario($1, p_ativo => false)', [CPF_A]));
  await admin(() => db.query('select admin_alterar_funcionario($1, p_ativo => true, p_pode_marcar_sem_sinal => true)', [CPF_A]));
  await admin(() => db.query("select admin_alterar_funcionario($1, p_nome => 'Ana Paula')", [CPF_A]));
  await admin(() => db.query('select admin_alterar_funcionario($1, p_ativo => true)', [CPF_A]));
  assert.deepEqual((await registro()).map(r => r.acao), [
    'desligou funcionário', 'reativou funcionário', 'liberou marcar sem sinal', 'mudou o nome de funcionário',
  ]);
});

test('não gera código para funcionário desligado', async () => {
  await admin(() => db.query('select admin_alterar_funcionario($1, p_ativo => false)', [CPF_A]));
  await assert.rejects(admin(() => db.query('select * from admin_gerar_codigo($1)', [CPF_A])), /desligado/);
});

test('o registro não guarda o código de ativação', async () => {
  const { codigo } = await admin(() => um('select * from admin_gerar_codigo($1)', [CPF_A]));
  const tudo = JSON.stringify(await registro());
  assert.ok(!tudo.includes(codigo));
  assert.ok(!tudo.includes(codigo.replace('-', '')));
});

test('o registro não pode ser alterado nem apagado, nem pelo dono do banco', async () => {
  await admin(() => db.query('select admin_alterar_funcionario($1, p_ativo => false)', [CPF_A]));
  await assert.rejects(db.query("update registro_admin set autor = 'outro'"), /não pode ser alterado/);
  await assert.rejects(db.query('delete from registro_admin'), /não pode ser alterado/);
  await assert.rejects(db.query('truncate registro_admin'), /não pode ser alterado/);
  await assert.rejects(admin(() => db.query('delete from registro_admin')), /permission denied/);
});

test('só admin com segundo fator lê o registro', async () => {
  await admin(() => db.query('select admin_alterar_funcionario($1, p_ativo => false)', [CPF_A]));
  assert.equal((await admin(() => db.query('select * from registro_admin'))).rows.length, 1);
  assert.equal((await como(db, 'authenticated', ADMIN, () => db.query('select * from registro_admin'), 'aal1')).rows.length, 0);
  assert.equal((await como(db, 'authenticated', SEM_ACESSO, () => db.query('select * from registro_admin'), 'aal2')).rows.length, 0);
});

// ---------- Administradores ----------

test('dá acesso a um login existente pelo e-mail e registra quem deu', async () => {
  const a = await admin(() => um("select * from admin_adicionar_administrador(' Chefe@Exemplo.com ', 'Maria')"));
  assert.equal(a.user_id, SEGUNDO);
  assert.equal((await segundo(() => um('select * from meu_acesso()'))).situacao, 'admin');
  assert.deepEqual(await registro(), [{ autor: 'Fabricio', acao: 'deu acesso ao painel', alvo: 'Maria' }]);
});

test('não dá acesso a e-mail sem login nem a quem já é admin', async () => {
  await assert.rejects(admin(() => db.query("select admin_adicionar_administrador('ninguem@exemplo.com', 'Fulano')")), /Mande o convite/);
  await assert.rejects(admin(() => db.query("select admin_adicionar_administrador('fabricio@exemplo.com', 'Fabricio')")), /já é administradora/);
});

test('quem não é admin não dá acesso a ninguém (nem a si mesmo)', async () => {
  await assert.rejects(
    como(db, 'authenticated', SEM_ACESSO, () => db.query("select admin_adicionar_administrador('outro@exemplo.com', 'Eu Mesmo')"), 'aal2'),
    /Só administrador/);
  await assert.rejects(
    como(db, 'authenticated', ADMIN, () => db.query("select admin_adicionar_administrador('chefe@exemplo.com', 'Maria')"), 'aal1'),
    /segundo fator/);
});

test('lista os administradores com e-mail e se já cadastraram o autenticador', async () => {
  await admin(() => db.query("select admin_adicionar_administrador('chefe@exemplo.com', 'Maria')"));
  const r = (await admin(() => db.query('select nome, email, autenticador, eu from admin_administradores()'))).rows;
  assert.deepEqual(r, [
    { nome: 'Fabricio', email: 'fabricio@exemplo.com', autenticador: true, eu: true },
    { nome: 'Maria', email: 'chefe@exemplo.com', autenticador: false, eu: false },
  ]);
});

test('remove outro admin; o removido perde o acesso na hora', async () => {
  await admin(() => db.query("select admin_adicionar_administrador('chefe@exemplo.com', 'Maria')"));
  await admin(() => db.query('select admin_remover_administrador($1)', [SEGUNDO]));
  assert.equal((await segundo(() => um('select * from meu_acesso()'))).situacao, 'sem_acesso');
  await assert.rejects(segundo(() => db.query('select * from admin_funcionarios()')), /Só administrador/);
  assert.equal((await registro()).at(-1).acao, 'tirou o acesso ao painel');
});

test('ninguém tira o próprio acesso, então nunca fica sem administrador', async () => {
  await assert.rejects(admin(() => db.query('select admin_remover_administrador($1)', [ADMIN])), /próprio acesso/);
  await admin(() => db.query("select admin_adicionar_administrador('chefe@exemplo.com', 'Maria')"));
  await segundo(() => db.query('select admin_remover_administrador($1)', [ADMIN]));
  await assert.rejects(segundo(() => db.query('select admin_remover_administrador($1)', [SEGUNDO])), /próprio acesso/);
  assert.equal((await um('select count(*)::int as n from administrador')).n, 1);
});

test('código de ativação vale no máximo 1 hora', async () => {
  const antes = Date.now();
  const { expira_em } = await admin(() => um('select * from admin_gerar_codigo($1)', [CPF_A]));
  const minutos = (new Date(expira_em) - antes) / 60000;
  assert.ok(minutos > 59 && minutos <= 60.1, `vale ${minutos} min`);
});
