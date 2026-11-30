import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { bancoNovo, prepararSupabase, criarEstabelecimento, criarFuncionario, baterPonto, verificarCadeia, hashEsperado } from './banco.js';

const CPF = '11144477735';
const MIN = 60_000;

let db, est;

beforeEach(async () => {
  db = await bancoNovo();
  est = await criarEstabelecimento(db);
  await criarFuncionario(db, est, CPF, 'Ana');
  await db.query('update funcionario set pode_marcar_sem_sinal = true');
});

const ms = v => new Date(v).getTime();
const semMs = d => new Date(Math.floor(ms(d) / 1000) * 1000);

// ---------- Hora ----------

test('com sinal, a hora é do servidor mesmo que o celular mande hora e desvio', async () => {
  const antes = Date.now();
  const m = await baterPonto(db, CPF, { dhDispositivo: new Date('2020-01-01T08:00:00Z'), desvioMs: 3_600_000 });
  assert.ok(Math.abs(ms(m.dh_marcacao) - antes) < 5000);
  assert.deepEqual(m.alertas, []);
});

test('sem sinal, a hora é a do celular corrigida pelo desvio medido na última conexão', async () => {
  // Celular 3 min atrasado: marcou às "06:50" no relógio dele, mas eram 06:53 no servidor.
  const real = new Date(Date.now() - 80 * MIN);
  const doCelular = new Date(ms(real) - 3 * MIN);
  const m = await baterPonto(db, CPF, {
    online: false, dhDispositivo: doCelular, desvioMs: 3 * MIN, dhEnvio: new Date(Date.now() - 3 * MIN),
  });
  assert.equal(m.online, false);
  assert.equal(ms(m.dh_marcacao), ms(semMs(real)));
  assert.equal(ms(m.dh_dispositivo), ms(doCelular));
  assert.equal(Number(m.desvio_ms), 3 * MIN);
  assert.deepEqual(m.alertas, []);
  assert.ok(ms(m.dh_gravacao) > ms(m.dh_marcacao), 'gravada depois de marcada');
});

test('sem sinal e sem desvio guardado: usa a hora do celular e avisa', async () => {
  const doCelular = new Date(Date.now() - 30 * MIN);
  const m = await baterPonto(db, CPF, { online: false, dhDispositivo: doCelular });
  assert.equal(ms(m.dh_marcacao), ms(semMs(doCelular)));
  assert.deepEqual(m.alertas, ['sem desvio medido']);
});

test('sem sinal e sem hora do celular: grava a hora do servidor e avisa, mas não recusa', async () => {
  const antes = Date.now();
  const m = await baterPonto(db, CPF, { online: false });
  assert.ok(Math.abs(ms(m.dh_marcacao) - antes) < 5000);
  assert.deepEqual(m.alertas, ['sem hora do celular']);
});

test('hora no futuro vira a hora do servidor, com alerta', async () => {
  const antes = Date.now();
  const m = await baterPonto(db, CPF, { online: false, dhDispositivo: new Date(Date.now() + 2 * 3_600_000), desvioMs: 0 });
  assert.ok(Math.abs(ms(m.dh_marcacao) - antes) < 5000);
  assert.ok(m.alertas.includes('hora no futuro'));
});

test('alguns segundos no futuro (latência) é aceito sem alerta e vira a hora do servidor', async () => {
  const m = await baterPonto(db, CPF, { online: false, dhDispositivo: new Date(Date.now() + 20_000), desvioMs: 0 });
  assert.ok(ms(m.dh_marcacao) <= ms(m.dh_gravacao));
  assert.deepEqual(m.alertas, []);
});

test('relógio do celular mexido entre a marcação e o envio gera alerta', async () => {
  // Desvio guardado: 0. No envio, o celular está 1 h atrasado em relação ao servidor.
  const m = await baterPonto(db, CPF, {
    online: false, dhDispositivo: new Date(Date.now() - 2 * 3_600_000), desvioMs: 0,
    dhEnvio: new Date(Date.now() - 3_600_000),
  });
  assert.ok(m.alertas.includes('relógio do celular mudou'));
});

test('diferença pequena no desvio (menos de 2 min) não gera alerta', async () => {
  const m = await baterPonto(db, CPF, {
    online: false, dhDispositivo: new Date(Date.now() - 10 * MIN), desvioMs: 0,
    dhEnvio: new Date(Date.now() - 40_000),
  });
  assert.deepEqual(m.alertas, []);
});

test('marcação sem sinal anterior à última marcação gravada gera alerta, mas mantém a hora', async () => {
  await baterPonto(db, CPF);
  const antiga = new Date(Date.now() - 5 * 3_600_000);
  const m = await baterPonto(db, CPF, { online: false, dhDispositivo: antiga, desvioMs: 0 });
  assert.equal(ms(m.dh_marcacao), ms(semMs(antiga)));
  assert.ok(m.alertas.includes('antes da última marcação'));
});

test('marcação enviada mais de 7 dias depois gera alerta', async () => {
  const m = await baterPonto(db, CPF, { online: false, dhDispositivo: new Date(Date.now() - 8 * 86_400_000), desvioMs: 0 });
  assert.ok(m.alertas.includes('enviada mais de 7 dias depois'));
});

test('duas marcações sem sinal enviadas juntas ficam em ordem de NSR e de hora', async () => {
  const entrada = new Date(Date.now() - 9 * 3_600_000);
  const saida = new Date(Date.now() - 1 * 3_600_000);
  const m1 = await baterPonto(db, CPF, { online: false, dhDispositivo: entrada, desvioMs: 0 });
  const m2 = await baterPonto(db, CPF, { online: false, dhDispositivo: saida, desvioMs: 0 });
  assert.equal(Number(m2.nsr), Number(m1.nsr) + 1);
  assert.ok(ms(m2.dh_marcacao) > ms(m1.dh_marcacao));
  assert.deepEqual(m2.alertas, []);
  assert.equal((await verificarCadeia(db, est)).ok, true);
});

test('reenviar a mesma marcação sem sinal (mesmo id) devolve a primeira', async () => {
  const id = randomUUID();
  const dh = new Date(Date.now() - 20 * MIN);
  const m1 = await baterPonto(db, CPF, { id, online: false, dhDispositivo: dh, desvioMs: 0 });
  const m2 = await baterPonto(db, CPF, { id, online: false, dhDispositivo: new Date(), desvioMs: 0 });
  assert.equal(m1.nsr, m2.nsr);
  assert.equal(ms(m2.dh_marcacao), ms(m1.dh_marcacao));
});

// ---------- Localização ----------

test('grava latitude, longitude e precisão, e elas entram no hash', async () => {
  const m = await baterPonto(db, CPF, { latitude: -26.99431234, longitude: -48.63519876, precisao: 12.4 });
  assert.equal(m.latitude, '-26.994312');
  assert.equal(m.longitude, '-48.635199');
  assert.equal(m.precisao_m, 12);
  assert.equal(m.versao_hash, 2);
  assert.equal(m.hash, hashEsperado(m));
});

test('sem localização a marcação acontece normalmente', async () => {
  const m = await baterPonto(db, CPF);
  assert.equal(m.latitude, null);
  assert.equal(m.hash, hashEsperado(m));
  assert.deepEqual(m.alertas, []);
});

test('localização inválida ou incompleta não é gravada, gera alerta e não impede a marcação', async () => {
  const a = await baterPonto(db, CPF, { latitude: 123, longitude: -48.6, precisao: 10 });
  const b = await baterPonto(db, CPF, { latitude: -26.9 });
  const c = await baterPonto(db, CPF, { latitude: -26.9, longitude: -48.6, precisao: -1 });
  for (const m of [a, b, c]) {
    assert.equal(m.latitude, null);
    assert.equal(m.longitude, null);
    assert.ok(m.alertas.includes('localização inválida'));
  }
  assert.equal((await verificarCadeia(db, est)).ok, true);
});

test('mexer na localização gravada quebra a cadeia', async () => {
  await baterPonto(db, CPF, { latitude: -26.9943, longitude: -48.6352, precisao: 12 });
  await baterPonto(db, CPF, { latitude: -26.9943, longitude: -48.6352, precisao: 12 });
  await db.exec(`
    alter table marcacao disable trigger marcacao_sem_update;
    update marcacao set latitude = -27.1 where nsr = 1;
  `);
  const v = await verificarCadeia(db, est);
  assert.equal(v.ok, false);
  assert.equal(Number(v.nsr_quebrado), 1);
});

test('rebaixar a versão do hash para esconder a localização é detectado', async () => {
  await baterPonto(db, CPF, { latitude: -26.9943, longitude: -48.6352, precisao: 12 });
  await db.exec(`
    alter table marcacao disable trigger marcacao_sem_update;
    update marcacao set versao_hash = 1, latitude = null, longitude = null, precisao_m = null where nsr = 1;
  `);
  assert.equal((await verificarCadeia(db, est)).ok, false);
});

// ---------- Migração sobre um banco que já tem marcações ----------

test('a 0003 aplicada sobre marcações antigas mantém a cadeia válida (v1 e v2 juntas)', async () => {
  const pasta = join(import.meta.dirname, '..', 'db', 'migrations');
  const arquivos = readdirSync(pasta).filter(a => a.endsWith('.sql')).sort();
  const antes = arquivos.filter(a => a < '0003');
  const depois = arquivos.filter(a => a >= '0003');

  const velho = new PGlite();
  await prepararSupabase(velho);
  for (const a of antes) await velho.exec(readFileSync(join(pasta, a), 'utf8'));
  const e = await criarEstabelecimento(velho);
  await criarFuncionario(velho, e, CPF, 'Ana');
  for (let i = 0; i < 3; i++) {
    await velho.query('select * from registrar_marcacao($1, $2)', [CPF, randomUUID()]);
  }

  for (const a of depois) await velho.exec(readFileSync(join(pasta, a), 'utf8'));
  const r = await velho.query('select versao_hash, alertas from marcacao order by nsr');
  assert.deepEqual(r.rows.map(x => x.versao_hash), [1, 1, 1]);
  assert.deepEqual(r.rows.map(x => x.alertas), [[], [], []]);

  const nova = await baterPonto(velho, CPF, { latitude: -26.9943, longitude: -48.6352, precisao: 12 });
  assert.equal(Number(nova.nsr), 4);
  assert.equal(nova.versao_hash, 2);
  assert.equal((await verificarCadeia(velho, e)).ok, true);
});

// ---------- Relógio do celular adulterado ----------

test('modo avião + relógio atrasado + relógio restaurado antes de enviar: o tempo decorrido denuncia', async () => {
  // Chegou 08:30 com sinal (sincronizou), pôs em modo avião, voltou o relógio para 06:50, marcou,
  // restaurou o relógio e enviou. O desvio guardado e o do envio batem (0), mas o relógio
  // monotônico diz que se passaram só uns segundos desde a sincronização das 08:30.
  const agora = Date.now();
  const m = await baterPonto(db, CPF, {
    online: false,
    dhDispositivo: new Date(agora - 100 * MIN), // "06:50"
    desvioMs: 0,
    dhEnvio: new Date(agora),
    dhReferencia: new Date(agora - 10_000),      // sincronização + tempo decorrido
  });
  assert.ok(m.alertas.includes('hora não bate com o tempo decorrido'));
  assert.ok(!m.alertas.includes('relógio do celular mudou'));
});

test('sem referência de tempo (app reaberto sem sinal) vai para conferência', async () => {
  const m = await baterPonto(db, CPF, {
    online: false, dhDispositivo: new Date(Date.now() - 30 * MIN), desvioMs: 0, dhReferencia: null,
  });
  assert.deepEqual(m.alertas, ['sem referência de tempo']);
});

test('mexer nos alertas, na hora de gravação ou na hora do celular quebra a cadeia', async () => {
  for (const sql of [
    "update marcacao set alertas = '{}' where nsr = 1",
    "update marcacao set dh_gravacao = dh_gravacao - interval '1 hour' where nsr = 1",
    "update marcacao set dh_dispositivo = dh_dispositivo - interval '1 hour' where nsr = 1",
    "update marcacao set desvio_ms = 0 where nsr = 1",
  ]) {
    const d = await bancoNovo();
    const e = await criarEstabelecimento(d);
    await criarFuncionario(d, e, CPF, 'Ana');
    await d.query('update funcionario set pode_marcar_sem_sinal = true');
    await baterPonto(d, CPF, { online: false, dhDispositivo: new Date(Date.now() - 30 * MIN), desvioMs: 5000, dhReferencia: null });
    await d.exec(`alter table marcacao disable trigger marcacao_sem_update; ${sql};`);
    assert.equal((await verificarCadeia(d, e)).ok, false, sql);
  }
});

test('não dá para gravar marcação v1 com campos novos (fora do hash)', async () => {
  await baterPonto(db, CPF, { latitude: -26.9, longitude: -48.6, precisao: 10 });
  await db.exec('alter table marcacao disable trigger marcacao_sem_update');
  await assert.rejects(db.query('update marcacao set versao_hash = 1'), /marcacao_v1_sem_campos_novos/);
});

// ---------- Quem pode marcar sem sinal ----------

const LAT = -26.9943, LON = -48.6352;

test('funcionário não liberado marca sem sinal, mas entra com alerta', async () => {
  await db.query('update funcionario set pode_marcar_sem_sinal = false');
  const m = await baterPonto(db, CPF, { online: false, dhDispositivo: new Date(Date.now() - 10 * MIN), desvioMs: 0 });
  assert.equal(m.online, false);
  assert.ok(m.alertas.includes('sem sinal sem liberação'));
});

test('marcação com sinal nunca recebe o alerta de liberação', async () => {
  await db.query('update funcionario set pode_marcar_sem_sinal = false');
  const m = await baterPonto(db, CPF);
  assert.deepEqual(m.alertas, []);
});

async function cincoComSinalNoPatio(d = db, lat = LAT, lon = LON) {
  for (let i = 0; i < 5; i++) await baterPonto(d, CPF, { latitude: lat + i * 0.0001, longitude: lon, precisao: 10 });
}
const semSinalEm = (lat, lon, extra = {}) => baterPonto(db, CPF, {
  online: false, dhDispositivo: new Date(), desvioMs: 0, latitude: lat, longitude: lon, precisao: 15, ...extra,
});

test('sem sinal num lugar onde todo mundo marca com sinal gera alerta', async () => {
  await cincoComSinalNoPatio();
  const m = await semSinalEm(LAT + 0.0005, LON); // ~55 m
  assert.ok(m.alertas.includes('sem sinal num local com sinal'));
});

test('sem sinal longe dali (obra no mato) não gera esse alerta', async () => {
  await cincoComSinalNoPatio();
  const m = await semSinalEm(LAT + 0.05, LON); // ~5,5 km
  assert.deepEqual(m.alertas, []);
});

test('poucas marcações com sinal no lugar (menos de 5) não bastam para dizer que lá tem sinal', async () => {
  for (let i = 0; i < 4; i++) await baterPonto(db, CPF, { latitude: LAT, longitude: LON, precisao: 10 });
  const m = await semSinalEm(LAT, LON);
  assert.deepEqual(m.alertas, []);
});

test('GPS impreciso não serve para acusar', async () => {
  await cincoComSinalNoPatio();
  const m = await semSinalEm(LAT, LON, { precisao: 800 });
  assert.ok(!m.alertas.includes('sem sinal num local com sinal'));
});

test('marcações com sinal de mais de 30 dias não contam', async () => {
  await cincoComSinalNoPatio();
  await db.exec(`alter table marcacao disable trigger marcacao_sem_update;
    update marcacao set dh_gravacao = dh_gravacao - interval '31 days';
    alter table marcacao enable trigger marcacao_sem_update;`);
  const m = await semSinalEm(LAT, LON);
  assert.deepEqual(m.alertas, []);
});
