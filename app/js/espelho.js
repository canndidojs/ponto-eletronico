// Monta o espelho (dia a dia) a partir das marcações e tratamentos. Sem DOM nem rede.
import { diaDe, minutosDoDia } from './regras.js';

/** Junta marcações e inclusões, marcando o que está desconsiderado. Nada some. */
export function batidas(marcacoes, tratamentos) {
  const anulados = new Set(tratamentos.filter(t => t.tipo === 'anular').map(t => t.tratamento_ref));
  const ativos = tratamentos.filter(t => !anulados.has(t.id));
  const desconsiderada = m => ativos.find(t => t.tipo === 'desconsiderar'
    && t.estabelecimento_id === m.estabelecimento_id && t.nsr_ref === m.nsr) ?? null;
  return [
    ...marcacoes.map(m => ({ dh: m.dh_marcacao, marcacao: m, inclusao: null, desconsideracao: desconsiderada(m) })),
    ...ativos.filter(t => t.tipo === 'inclusao').map(t => ({ dh: t.dh_incluida, marcacao: null, inclusao: t, desconsideracao: null })),
  ].sort((a, b) => Date.parse(a.dh) - Date.parse(b.dh));
}

/** Resumo de um dia: batidas válidas, minutos trabalhados e situação. */
export function resumoDoDia(doDia, dia, hoje) {
  const validas = doDia.filter(b => !b.desconsideracao);
  const impar = validas.length % 2 === 1;
  let situacao = null;
  if (impar) situacao = dia === hoje ? 'andamento' : 'falta';
  else if (validas.some(b => b.inclusao)) situacao = 'incluida';
  else if (validas.length < doDia.length) situacao = 'desconsiderada';
  else if (validas.length) situacao = 'ok';
  return { validas, minutos: minutosDoDia(validas.map(b => b.dh)), situacao };
}

/** Dias do período, do mais recente para o mais antigo, sem passar de hoje. */
export function diasDoPeriodo(todas, de, ate, hoje) {
  const dias = [];
  const fim = ate < hoje ? ate : hoje;
  for (let t = Date.parse(`${fim}T12:00:00Z`); t >= Date.parse(`${de}T12:00:00Z`); t -= 86400000) {
    const dia = new Date(t).toISOString().slice(0, 10);
    const doDia = todas.filter(b => diaDe(b.dh) === dia);
    dias.push({ dia, batidas: doDia, ...resumoDoDia(doDia, dia, hoje) });
  }
  return dias;
}
