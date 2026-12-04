import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diaDe, ciclo, minutosDoDia, duracao, argumentosDeMarcar, nomeDoAparelho } from '../app/js/regras.js';

test('o dia segue o horário de Brasília', () => {
  assert.equal(diaDe('2026-12-05T02:00:00Z'), '2026-12-04');
});

test('ciclo vai do dia 26 ao 25, inclusive na virada do ano', () => {
  assert.deepEqual(ciclo('2026-12-25'), { de: '2026-11-26', ate: '2026-12-25' });
  assert.deepEqual(ciclo('2026-12-26'), { de: '2026-12-26', ate: '2027-01-25' });
  assert.deepEqual(ciclo('2027-01-10', -1), { de: '2026-11-26', ate: '2026-12-25' });
});

test('soma só os pares de batidas', () => {
  const dia = ['2026-12-04T10:00:00Z', '2026-12-04T19:30:00Z', '2026-12-04T20:00:00Z'];
  assert.equal(minutosDoDia(dia), 570);
  assert.equal(duracao(570), '9:30');
});

test('argumentos de marcar levam a hora do toque e a posição', () => {
  const item = { id: 'x', dh: 0, desvio: 5, sincId: 1, msDesdeSinc: 10, gps: { latitude: -27, longitude: -48, precisao: 12.4 } };
  const a = argumentosDeMarcar(item, 't', false, 1000);
  assert.equal(a.p_online, false);
  assert.equal(a.p_dh_dispositivo, '1970-01-01T00:00:00.000Z');
  assert.equal(a.p_dh_envio_dispositivo, '1970-01-01T00:00:01.000Z');
  assert.equal(a.p_precisao_m, 12);
  assert.equal(argumentosDeMarcar({ ...item, gps: null }, 't', true).p_latitude, null);
});

test('o painel mostra um nome curto para o aparelho', () => {
  assert.equal(nomeDoAparelho('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)'), 'iPhone');
  assert.equal(nomeDoAparelho('Mozilla/5.0 (Linux; Android 10; K)'), 'Android');
  assert.equal(nomeDoAparelho(null), 'Celular');
});
