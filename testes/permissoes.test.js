import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { bancoNovo, criarEstabelecimento, criarFuncionario, baterPonto, como } from './banco.js';

const CPF_A = '11144477735';
const CPF_B = '52998224725';
const ADMIN = '00000000-0000-4000-8000-000000000001';
const OUTRO = '00000000-0000-4000-8000-000000000002';

let db, est, idA;

beforeEach(async () => {
  db = await bancoNovo();
  est = await criarEstabelecimento(db);
  idA = await criarFuncionario(db, est, CPF_A, 'Ana');
  await criarFuncionario(db, est, CPF_B, 'Bruno');
  await db.query('insert into administrador (user_id, nome) values ($1, $2)', [ADMIN, 'Fabricio']);
  await db.query('update funcionario set pode_marcar_sem_sinal = true');
});

const um = async (q, args = []) => (await db.query(q, args)).rows[0];
const anon = fn => como(db, 'anon', null, fn);
const admin = fn => como(db, 'authenticated', ADMIN, fn, 'aal2');
const adminSemSegundoFator = fn => como(db, 'authenticated', ADMIN, fn, 'aal1');
const logadoSemSerAdmin = fn => como(db, 'authenticated', OUTRO, fn, 'aal2');

async function gerarCodigo(cpf) {
  return admin(() => um('select * from admin_gerar_codigo($1)', [cpf]));
}
async function ativar(codigo, cpf) {
  return (await anon(() => um('select ativar_aparelho($1, $2, $3) as t', [codigo, cpf, 'teste']))).t;
}
async function marcar(token, extra = {}) {
  return anon(() => um(
    'select * from marcar(p_token => $1, p_id_idempotencia => $2, p_latitude => $3, p_longitude => $4, p_precisao_m => $5)',
    [token, extra.id ?? randomUUID(), extra.lat ?? null, extra.lon ?? null, extra.precisao ?? null]
  ));
}
async function aparelhoDaAna() {
  const { codigo } = await gerarCodigo(CPF_A);
  return ativar(codigo, CPF_A);
}

// ---------- O celular (anon) não toca em nada direto ----------

test('anon não lê nenhuma tabela', async () => {
  for (const t of ['marcacao', 'funcionario', 'estabelecimento', 'tratamento', 'aparelho', 'codigo_ativacao', 'administrador']) {
    await assert.rejects(anon(() => db.query(`select * from ${t}`)), /permission denied/, t);
  }
});

test('anon não insere marcação direto nem chama registrar_marcacao com CPF', async () => {
  await assert.rejects(anon(() => db.query(
    `insert into marcacao (estabelecimento_id, nsr, funcionario_id, cpf, dh_marcacao, dh_gravacao, id_idempotencia, hash_anterior, hash)
     values (1, 1, 1, '${CPF_A}', now(), now(), gen_random_uuid(), 'x', 'x')`)), /permission denied/);
  await assert.rejects(anon(() => db.query('select registrar_marcacao($1, $2)', [CPF_A, randomUUID()])), /permission denied/);
});

test('anon não chama funções internas nem as do admin', async () => {
  for (const q of [
    "select incluir_marcacao('11144477735', now(), 'motivo qualquer', 'eu')",
    "select verificar_cadeia(1)",
    "select admin_gerar_codigo('11144477735')",
    "select funcionario_do_token('x')",
  ]) {
    await assert.rejects(anon(() => db.query(q)), /permission denied/, q);
  }
});

test('anon pode ver a hora do servidor', async () => {
  const r = await anon(() => um('select hora_servidor() as h'));
  assert.ok(Math.abs(new Date(r.h).getTime() - Date.now()) < 5000);
});

// ---------- Ativação ----------

test('código + CPF certos ativam o aparelho e o token marca o ponto do dono', async () => {
  const { codigo, expira_em } = await gerarCodigo(CPF_A);
  assert.match(codigo, /^[2-9A-HJKMNP-Z]{3}-[2-9A-HJKMNP-Z]{3}$/);
  assert.ok(new Date(expira_em) > new Date());
  const token = await ativar(codigo.toLowerCase().replace('-', ' '), '111.444.777-35');
  assert.match(token, /^[0-9a-f]{64}$/);

  const m = await marcar(token, { lat: -26.9943, lon: -48.6352, precisao: 12 });
  const gravada = await um('select cpf, funcionario_id from marcacao where nsr = $1', [m.nsr]);
  assert.equal(gravada.cpf, CPF_A);
  assert.equal(Number(gravada.funcionario_id), Number(idA));
  // O celular recebe só o que vai no comprovante: nada de CPF, alertas ou desvio.
  assert.deepEqual(Object.keys(m).sort(), ['dh_marcacao', 'hash', 'latitude', 'longitude', 'nsr', 'online', 'precisao_m']);
  assert.equal(m.latitude, '-26.994300');
});

test('o token não fica gravado em lugar nenhum, só o hash', async () => {
  const token = await aparelhoDaAna();
  const r = await db.query('select token_hash from aparelho');
  assert.notEqual(r.rows[0].token_hash, token);
  assert.equal((await db.query("select count(*)::int n from aparelho where token_hash = $1", [token])).rows[0].n, 0);
});

test('CPF errado não ativa, e 5 erros invalidam o código', async () => {
  const { codigo } = await gerarCodigo(CPF_A);
  for (let i = 0; i < 5; i++) assert.equal(await ativar(codigo, CPF_B), null);
  assert.equal(await ativar(codigo, CPF_A), null);
});

test('código vale uma vez só', async () => {
  const { codigo } = await gerarCodigo(CPF_A);
  assert.ok(await ativar(codigo, CPF_A));
  assert.equal(await ativar(codigo, CPF_A), null);
});

test('código vencido não ativa', async () => {
  const { codigo } = await gerarCodigo(CPF_A);
  await db.query("update codigo_ativacao set expira_em = now() - interval '1 minute'");
  assert.equal(await ativar(codigo, CPF_A), null);
});

test('gerar código novo invalida o anterior', async () => {
  const { codigo: velho } = await gerarCodigo(CPF_A);
  const { codigo: novo } = await gerarCodigo(CPF_A);
  assert.equal(await ativar(velho, CPF_A), null);
  assert.ok(await ativar(novo, CPF_A));
});

test('ativar outro celular desliga o anterior', async () => {
  const antigo = await aparelhoDaAna();
  const novo = await aparelhoDaAna();
  await assert.rejects(marcar(antigo), /Aparelho não autorizado/);
  const m = await marcar(novo);
  assert.equal((await um('select cpf from marcacao where nsr = $1', [m.nsr])).cpf, CPF_A);
});

test('funcionário inativo não ativa aparelho', async () => {
  const { codigo } = await gerarCodigo(CPF_A);
  await db.query('update funcionario set ativo = false where cpf = $1', [CPF_A]);
  assert.equal(await ativar(codigo, CPF_A), null);
});

// ---------- Marcar com token ----------

test('token inválido ou revogado não marca', async () => {
  await assert.rejects(marcar('0'.repeat(64)), /Aparelho não autorizado/);
  await assert.rejects(marcar(null), /Aparelho não autorizado/);
  const token = await aparelhoDaAna();
  await admin(() => db.query('select admin_revogar_aparelho($1)', [CPF_A]));
  await assert.rejects(marcar(token), /Aparelho não autorizado/);
});

test('o id de idempotência de outra pessoa não devolve a marcação dela', async () => {
  const id = randomUUID();
  await baterPonto(db, CPF_B, { id });
  const token = await aparelhoDaAna();
  await assert.rejects(marcar(token, { id }), /já usado/);
});

test('o celular vê só as próprias marcações e o próprio cadastro', async () => {
  const token = await aparelhoDaAna();
  await marcar(token);
  await baterPonto(db, CPF_B);
  const ano = new Date().getFullYear();
  const lista = await anon(() => db.query('select * from minhas_marcacoes($1, $2, $3)', [token, `${ano}-01-01`, `${ano}-12-31`]));
  assert.equal(lista.rows.length, 1);
  await assert.rejects(anon(() => db.query('select * from minhas_marcacoes($1, $2, $3)', [token, '2000-01-01', '2100-01-01'])), /Período inválido/);
  const cad = await anon(() => um('select * from meu_cadastro($1)', [token]));
  assert.deepEqual({ ...cad }, { nome: 'Ana', estabelecimento: 'Matriz' });
});

// ---------- Painel ----------

test('admin lê as tabelas pelo painel', async () => {
  await baterPonto(db, CPF_A);
  const r = await admin(() => db.query('select nsr, cpf from marcacao'));
  assert.equal(r.rows.length, 1);
  const f = await admin(() => db.query('select nome from funcionario order by nome'));
  assert.deepEqual(f.rows.map(x => x.nome), ['Ana', 'Bruno']);
});

test('admin não vê o hash do token nem os códigos', async () => {
  await aparelhoDaAna();
  await assert.rejects(admin(() => db.query('select token_hash from aparelho')), /permission denied/);
  const ok = await admin(() => db.query('select id, descricao from aparelho'));
  assert.equal(ok.rows.length, 1);
  await assert.rejects(admin(() => db.query('select * from codigo_ativacao')), /permission denied/);
});

test('logado que não é admin não vê nada e não usa as funções do admin', async () => {
  await baterPonto(db, CPF_A);
  const r = await logadoSemSerAdmin(() => db.query('select * from marcacao'));
  assert.equal(r.rows.length, 0);
  await assert.rejects(logadoSemSerAdmin(() => db.query("select admin_gerar_codigo($1)", [CPF_A])), /Só administrador/);
  await assert.rejects(logadoSemSerAdmin(() => db.query("select admin_incluir_marcacao($1, now() - interval '1 hour', 'esqueceu de marcar')", [CPF_A])), /Só administrador/);
  await assert.rejects(logadoSemSerAdmin(() => db.query("insert into funcionario (estabelecimento_id, cpf, nome) values ($1, '39053344705', 'X')", [est])), /permission denied/);
  await assert.rejects(logadoSemSerAdmin(() => db.query("select admin_cadastrar_funcionario('39053344705', 'Xavier')")), /Só administrador/);
});

test('admin cadastra funcionário, mas não altera marcação', async () => {
  await admin(() => db.query("select admin_cadastrar_funcionario('390.533.447-05', 'Carla')"));
  await baterPonto(db, '39053344705');
  await assert.rejects(admin(() => db.query("update marcacao set dh_marcacao = now()")), /permission denied/);
  await assert.rejects(admin(() => db.query("delete from marcacao")), /permission denied/);
});

test('tratamento pelo painel grava o nome do admin como autor', async () => {
  const t = await admin(() => um("select * from admin_incluir_marcacao($1, now() - interval '1 hour', 'Celular sem bateria')", [CPF_A]));
  assert.equal(t.autor, 'Fabricio');
  const m = await baterPonto(db, CPF_A);
  const d = await admin(() => um('select * from admin_desconsiderar_marcacao($1, $2, $3)', [est, m.nsr, 'Marcou duas vezes']));
  assert.equal(d.autor, 'Fabricio');
  const a = await admin(() => um('select * from admin_anular_tratamento($1, $2)', [d.id, 'Desconsiderei errado']));
  assert.equal(a.autor, 'Fabricio');
  const v = await admin(() => um('select * from admin_verificar_cadeia($1)', [est]));
  assert.equal(v.ok, true);
});

// ---------- Dois fatores ----------

test('admin sem o segundo fator (só senha) não vê nada e não usa nada', async () => {
  await baterPonto(db, CPF_A);
  const r = await adminSemSegundoFator(() => db.query('select * from marcacao'));
  assert.equal(r.rows.length, 0);
  const f = await adminSemSegundoFator(() => db.query('select * from funcionario'));
  assert.equal(f.rows.length, 0);
  await assert.rejects(adminSemSegundoFator(() => db.query('select admin_gerar_codigo($1)', [CPF_A])), /segundo fator/);
  await assert.rejects(adminSemSegundoFator(() => db.query("select admin_incluir_marcacao($1, now() - interval '1 hour', 'esqueceu de marcar')", [CPF_A])), /segundo fator/);
  await assert.rejects(adminSemSegundoFator(() => db.query("insert into funcionario (estabelecimento_id, cpf, nome) values ($1, '39053344705', 'X')", [est])), /permission denied/);
  await assert.rejects(adminSemSegundoFator(() => db.query("select admin_cadastrar_funcionario('39053344705', 'Xavier')")), /segundo fator/);
});

test('o painel pode perguntar se falta o segundo fator', async () => {
  assert.equal((await adminSemSegundoFator(() => um('select * from meu_acesso()'))).situacao, 'falta_segundo_fator');
  assert.equal((await admin(() => um('select * from meu_acesso()'))).situacao, 'admin');
  assert.equal((await logadoSemSerAdmin(() => um('select * from meu_acesso()'))).situacao, 'sem_acesso');
});

// ---------- Superfície exposta na API ----------

test('a API expõe exatamente estas funções e nada mais', async () => {
  const lista = async papel => (await db.query(`
    select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as f
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and has_function_privilege($1, p.oid, 'EXECUTE')
    order by 1`, [papel])).rows.map(r => r.f.replace(/\b(p_\w+) /g, ''));
  assert.deepEqual(await lista('anon'), [
    'ativar_aparelho(text, text, text)',
    'hora_servidor()',
    'marcar(text, uuid, boolean, timestamp with time zone, numeric, numeric, numeric, bigint, timestamp with time zone, bigint, bigint)',
    'meu_cadastro(text)',
    'minhas_marcacoes(text, date, date)',
    'sincronizar(text)',
  ]);
  assert.deepEqual(await lista('authenticated'), [
    'admin_adicionar_administrador(text, text)',
    'admin_administradores()',
    'admin_alterar_funcionario(text, text, boolean, boolean)',
    'admin_anular_tratamento(bigint, text)',
    'admin_cadastrar_funcionario(text, text, boolean)',
    'admin_desconsiderar_marcacao(bigint, bigint, text)',
    'admin_funcionarios()',
    'admin_gerar_codigo(text)',
    'admin_incluir_marcacao(text, timestamp with time zone, text)',
    'admin_marcacoes_efetivas(bigint, date, date)',
    'admin_remover_administrador(uuid)',
    'admin_revogar_aparelho(text)',
    'admin_verificar_cadeia(bigint)',
    'e_admin()',
    'hora_servidor()',
    'meu_acesso()',
  ]);
});

test('a API não dá acesso direto a tabela nenhuma para anon, e só leitura (com RLS) para logados', async () => {
  const privs = async papel => (await db.query(`
    select c.relname || ':' || string_agg(distinct pr.p, ',' order by pr.p) as t
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) pr(p)
    where n.nspname = 'public' and c.relkind in ('r', 'v', 'm', 'p', 'f')
      and (has_table_privilege($1, c.oid, pr.p) or (pr.p in ('SELECT', 'INSERT', 'UPDATE') and has_any_column_privilege($1, c.oid, pr.p)))
    group by c.relname order by 1`, [papel])).rows.map(r => r.t);
  assert.deepEqual(await privs('anon'), []);
  assert.deepEqual(await privs('authenticated'), [
    'administrador:SELECT',
    'aparelho:SELECT',
    'estabelecimento:SELECT',
    'funcionario:SELECT',
    'marcacao:SELECT',
    'registro_admin:SELECT',
    'tratamento:SELECT',
  ]);
});

test('toda tabela do schema public tem RLS ligado', async () => {
  const r = await db.query(`
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`);
  assert.deepEqual(r.rows, []);
});

test('toda função SECURITY DEFINER fixa o search_path', async () => {
  const r = await db.query(`
    select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')`);
  assert.deepEqual(r.rows, []);
});

// ---------- Defesas do celular ----------

async function sincronizar(token) {
  return anon(() => um('select * from sincronizar($1)', [token]));
}
async function marcarSemSinal(token, campos) {
  return anon(() => um(
    `select * from marcar(p_token => $1, p_id_idempotencia => $2, p_online => false, p_dh_dispositivo => $3,
       p_desvio_ms => $4, p_sinc_id => $5, p_ms_desde_sinc => $6)`,
    [token, randomUUID(), campos.dh, campos.desvio ?? 0, campos.sinc ?? null, campos.ms ?? null]));
}
const alertasDo = async nsr => (await um('select alertas from marcacao where nsr = $1', [nsr])).alertas;

test('sem sinal, a referência vem da sincronização gravada no servidor + tempo decorrido', async () => {
  const token = await aparelhoDaAna();
  const s = await sincronizar(token);
  const dh = new Date(new Date(s.dh).getTime() + 1000);
  const m = await marcarSemSinal(token, { dh, sinc: s.sinc_id, ms: 1000 });
  assert.deepEqual(await alertasDo(m.nsr), []);
});

test('relógio do celular adiantado/atrasado durante o modo avião é denunciado pela sincronização', async () => {
  const token = await aparelhoDaAna();
  const s = await sincronizar(token);
  // Diz que marcou 2 h antes da sincronização, mas o relógio monotônico diz 5 s depois dela.
  const m = await marcarSemSinal(token, { dh: new Date(new Date(s.dh).getTime() - 2 * 3_600_000), sinc: s.sinc_id, ms: 5000 });
  assert.ok((await alertasDo(m.nsr)).includes('hora não bate com o tempo decorrido'));
});

test('sincronização de outro aparelho não serve de referência', async () => {
  const tokenA = await aparelhoDaAna();
  const { codigo } = await gerarCodigo(CPF_B);
  const tokenB = await ativar(codigo, CPF_B);
  const sB = await sincronizar(tokenB);
  const m = await marcarSemSinal(tokenA, { dh: new Date(), sinc: sB.sinc_id, ms: 0 });
  assert.ok((await alertasDo(m.nsr)).includes('referência de tempo inválida'));
});

test('marcação "sem sinal" de um horário em que o aparelho conversou com o servidor gera alerta', async () => {
  const token = await aparelhoDaAna();
  const s = await sincronizar(token);
  await db.query("update sincronizacao set dh = now() - interval '1 hour' where id = $1", [s.sinc_id]);
  const m = await marcarSemSinal(token, { dh: new Date(Date.now() - 2 * 3_600_000) });
  assert.ok((await alertasDo(m.nsr)).includes('tinha sinal e não enviou'));
});

test('mais de 60 marcações na mesma hora são recusadas (abuso), mas reenviar uma já gravada não', async () => {
  const token = await aparelhoDaAna();
  const id = randomUUID();
  await anon(() => db.query('select * from marcar($1, $2)', [token, id]));
  for (let i = 0; i < 59; i++) await marcar(token);
  await assert.rejects(marcar(token), /Muitas marcações/);
  const de_novo = await anon(() => um('select * from marcar($1, $2)', [token, id]));
  assert.equal(Number(de_novo.nsr), 1);
});

test('muitas tentativas erradas de ativação travam a ativação por um tempo', async () => {
  const { codigo } = await gerarCodigo(CPF_A);
  for (let i = 0; i < 30; i++) assert.equal(await ativar('ZZZ-ZZZ', CPF_A), null);
  assert.equal(await ativar(codigo, CPF_A), null, 'travado, mesmo com o código certo');
  await db.query("update falha_ativacao set dh = now() - interval '20 minutes'");
  assert.ok(await ativar(codigo, CPF_A), 'destrava depois de 15 min');
});

test('desligar o funcionário desliga o aparelho e os códigos pendentes na hora', async () => {
  const token = await aparelhoDaAna();
  const { codigo } = await gerarCodigo(CPF_A);
  await admin(() => db.query('select admin_alterar_funcionario($1, p_ativo => false)', [CPF_A]));
  await db.query('update funcionario set ativo = true where cpf = $1', [CPF_A]);
  await assert.rejects(marcar(token), /Aparelho não autorizado/);
  assert.equal(await ativar(codigo, CPF_A), null);
});

test('admin libera e tira a liberação de marcar sem sinal', async () => {
  await admin(() => db.query('select admin_alterar_funcionario($1, p_pode_marcar_sem_sinal => false)', [CPF_A]));
  assert.equal((await um('select pode_marcar_sem_sinal from funcionario where cpf = $1', [CPF_A])).pode_marcar_sem_sinal, false);
  await assert.rejects(logadoSemSerAdmin(() => db.query('select admin_alterar_funcionario($1, p_pode_marcar_sem_sinal => true)', [CPF_A])), /Só administrador/);
  await assert.rejects(admin(() => db.query('update funcionario set pode_marcar_sem_sinal = true')), /permission denied/);
});
