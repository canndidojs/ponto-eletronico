import { test } from 'node:test';
import assert from 'node:assert/strict';
import { batidas, diasDoPeriodo } from '../app/js/espelho.js';

const m = (nsr, dh) => ({ estabelecimento_id: 1, nsr, dh_marcacao: dh });
const marcacoes = [m(1, '2026-12-01T10:00:00Z'), m(2, '2026-12-01T10:01:00Z'), m(3, '2026-12-02T10:00:00Z')];

test('desconsiderada continua na lista, mas não conta; inclusão conta', () => {
  const t = [
    { id: 1, tipo: 'desconsiderar', estabelecimento_id: 1, nsr_ref: 2 },
    { id: 2, tipo: 'inclusao', dh_incluida: '2026-12-01T20:00:00Z' },
  ];
  const [d2, d1] = diasDoPeriodo(batidas(marcacoes, t), '2026-12-01', '2026-12-25', '2026-12-02');
  assert.equal(d1.batidas.length, 3);
  assert.equal(d1.validas.length, 2);
  assert.equal(d1.minutos, 600);
  assert.equal(d1.situacao, 'incluida');
  assert.equal(d2.situacao, 'andamento');
});

test('anular desfaz o tratamento e dia passado ímpar vira falta', () => {
  const t = [
    { id: 2, tipo: 'inclusao', dh_incluida: '2026-12-02T20:00:00Z' },
    { id: 3, tipo: 'anular', tratamento_ref: 2 },
  ];
  const dias = diasDoPeriodo(batidas(marcacoes, t), '2026-12-01', '2026-12-25', '2026-12-04');
  assert.equal(dias.length, 4);
  assert.equal(dias.find(d => d.dia === '2026-12-02').situacao, 'falta');
});
