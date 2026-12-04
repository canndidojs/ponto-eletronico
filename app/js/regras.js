// Regras puras do app do funcionário (sem DOM nem rede), testadas em testes/regras.test.js.

export const FUSO = 'America/Sao_Paulo';

/** 'AAAA-MM-DD' do instante, no fuso do estabelecimento. */
export const diaDe = data => new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date(data));

/** Ciclo da folha: do dia 26 ao dia 25. deslocamento -1 = ciclo anterior. */
export function ciclo(hoje, deslocamento = 0) {
  const [a, m, d] = hoje.split('-').map(Number);
  const mesFim = m - 1 + (d >= 26 ? 1 : 0) + deslocamento;
  const iso = (mes, dia) => new Date(Date.UTC(a, mes, dia)).toISOString().slice(0, 10);
  return { de: iso(mesFim - 1, 26), ate: iso(mesFim, 25) };
}

/** Soma os pares entrada/saída de um dia. Batida sem par não conta. */
export function minutosDoDia(horarios) {
  const t = horarios.map(h => Math.floor(Date.parse(h) / 60000)).sort((x, y) => x - y);
  let total = 0;
  for (let i = 0; i + 1 < t.length; i += 2) total += t[i + 1] - t[i];
  return total;
}

export const duracao = min => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;

/** Argumentos da função marcar. Na primeira tentativa vai como online; reenvio vai como guardada. */
export function argumentosDeMarcar(item, token, online, agora = Date.now()) {
  const g = item.gps;
  return {
    p_token: token,
    p_id_idempotencia: item.id,
    p_online: online,
    p_dh_dispositivo: new Date(item.dh).toISOString(),
    p_latitude: g?.latitude ?? null,
    p_longitude: g?.longitude ?? null,
    p_precisao_m: g ? Math.round(g.precisao) : null,
    p_desvio_ms: item.desvio,
    p_dh_envio_dispositivo: new Date(agora).toISOString(),
    p_sinc_id: item.sincId,
    p_ms_desde_sinc: item.msDesdeSinc,
  };
}

/** Nome curto do aparelho a partir do user agent gravado na ativação. */
export function nomeDoAparelho(ua) {
  const nomes = [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Computador Windows'], [/Macintosh/, 'Mac']];
  return nomes.find(([r]) => r.test(ua ?? ''))?.[1] ?? 'Celular';
}
