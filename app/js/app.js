// App do funcionário: ativar, PIN, marcar (com ou sem sinal), comprovante e minhas marcações.
// Nada de innerHTML: todo dado entra por textContent.
import { temCofre, guardarCofre, abrirCofre, apagarCofre, enfileirar, retirar, pendentes } from './aparelho.js';
import { FUSO, diaDe, ciclo, minutosDoDia, duracao, argumentosDeMarcar } from './regras.js';

const { supabaseUrl, supabaseAnonKey } = window.CONFIG;
const $ = id => document.getElementById(id);

let eu = null;          // { token, cpf, nome, estabelecimento }, só na memória
let sinc = null;        // { id, servidor, mono }: última conversa com o servidor nesta abertura
let comSinal = false;
let gps = null;
let doDia = [];         // marcações efetivas de hoje, em ISO
let deslocamento = 0;
let enviando = null;

// ---------- Servidor ----------

async function rpc(funcao, args = {}) {
  let r;
  try {
    r = await fetch(`${supabaseUrl}/rest/v1/rpc/${funcao}`, {
      method: 'POST',
      headers: { apikey: supabaseAnonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
      credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw Object.assign(new Error('Sem conexão'), { semSinal: true });
  }
  const dados = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error(dados?.message ?? `Erro ${r.status}`), { codigo: dados?.code });
  return dados;
}

// ---------- Hora ----------

const desvioSalvo = () => {
  const v = localStorage.getItem('ponto-desvio');
  return v === null ? null : Number(v);
};

/** Hora do servidor estimada (relógio monotônico) ou, sem sincronização, a do celular corrigida. */
const agora = () => sinc ? sinc.servidor + (performance.now() - sinc.mono) : Date.now() + (desvioSalvo() ?? 0);

async function sincronizar() {
  try {
    const antes = performance.now();
    const [s] = await rpc('sincronizar', { p_token: eu.token });
    const meio = (performance.now() - antes) / 2;
    sinc = { id: s.sinc_id, servidor: Date.parse(s.dh) + meio, mono: performance.now() };
    localStorage.setItem('ponto-desvio', String(Math.round(sinc.servidor - Date.now())));
    comSinal = true;
  } catch (e) {
    comSinal = false;
    if (e.codigo === 'P0011') revogado();
  }
}

const formatar = (data, opcoes) => new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, ...opcoes }).format(new Date(data));
const hora = data => formatar(data, { hour: '2-digit', minute: '2-digit' });

function tique() {
  const t = formatar(agora(), { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  $('hm').textContent = t.slice(0, 5);
  $('ss').textContent = t.slice(6);
  $('data').textContent = formatar(agora(), { weekday: 'long', day: 'numeric', month: 'long' });
  $('fonte').textContent = comSinal ? 'hora do servidor' : 'sem sinal · hora do celular';
  $('fonte').classList.toggle('sem', !comSinal);
}

// ---------- Telas ----------

function mostrar(tela) {
  for (const m of document.querySelectorAll('main')) m.hidden = m.id !== `v-${tela}`;
  $('nav').hidden = !['marcar', 'lista'].includes(tela);
  for (const b of $('nav').children) b.toggleAttribute('aria-current', b.dataset.aba === tela);
}

function erro(id, texto) {
  $(id).textContent = texto ?? '';
  $(id).hidden = !texto;
}

function aviso(texto) {
  $('aviso').textContent = texto ?? '';
  $('aviso').hidden = !texto;
}

function elemento(tag, texto, classe) {
  const e = document.createElement(tag);
  if (texto !== undefined) e.textContent = texto;
  if (classe) e.className = classe;
  return e;
}

// ---------- Ativação ----------

$('f-ativar').addEventListener('submit', async ev => {
  ev.preventDefault();
  const botao = ev.submitter;
  const cpf = $('cpf').value.replace(/\D/g, '');
  if (!$('cod').value.trim() || cpf.length !== 11) return erro('e-ativar', 'Preencha o código e os 11 números do CPF.');
  erro('e-ativar');
  botao.disabled = true;
  try {
    const token = await rpc('ativar_aparelho', { p_codigo: $('cod').value, p_cpf: cpf, p_descricao: navigator.userAgent });
    if (!token) return erro('e-ativar', 'Código ou CPF não conferem. Confira ou peça outro código ao escritório.');
    const [c] = await rpc('meu_cadastro', { p_token: token });
    $('f-ativar').reset();
    criarPin({ token, cpf, nome: c.nome, estabelecimento: c.estabelecimento });
  } catch (e) {
    erro('e-ativar', e.semSinal ? 'Sem sinal. A ativação precisa de internet.' : 'Não deu certo. Tente de novo.');
  } finally {
    botao.disabled = false;
  }
});

function revogado() {
  apagarCofre();
  eu = null;
  mostrar('ativar');
  erro('e-ativar', 'Este celular foi desativado. Peça um código novo ao escritório.');
}

// ---------- PIN ----------

let pin = '';
let aoCompletar = null;
let ocupado = false;

function pedirPin(titulo, apoio, funcao) {
  pin = '';
  aoCompletar = funcao;
  $('pin-titulo').textContent = titulo;
  $('pin-apoio').textContent = apoio;
  desenharPin();
  mostrar('pin');
}

const desenharPin = () => [...$('pontos').children].forEach((p, i) => p.classList.toggle('on', i < pin.length));

for (const t of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫']) {
  const b = elemento('button', t);
  b.type = 'button';
  if (!t) b.disabled = true;
  if (t === '⌫') b.setAttribute('aria-label', 'Apagar');
  b.addEventListener('click', async () => {
    if (ocupado) return;
    erro('e-pin');
    pin = t === '⌫' ? pin.slice(0, -1) : (pin + t).slice(0, 6);
    desenharPin();
    if (pin.length < 6) return;
    ocupado = true;
    try { await aoCompletar(pin); } finally { ocupado = false; }
  });
  $('teclado').append(b);
}

function criarPin(dados) {
  $('reativar').hidden = true;
  pedirPin('Crie um PIN de 6 números', 'Você vai digitar ele para abrir o ponto. Não use a data de nascimento.', primeiro =>
    pedirPin('Repita o PIN', 'Só para conferir.', async segundo => {
      if (segundo !== primeiro) {
        criarPin(dados);
        return erro('e-pin', 'Os dois não são iguais. Comece de novo.');
      }
      await guardarCofre(segundo, dados);
      await entrar(dados);
    }));
}

function abrirComPin() {
  $('reativar').hidden = false;
  pedirPin('Digite seu PIN', '', async digitado => {
    const dados = await abrirCofre(digitado);
    if (dados) return entrar(dados);
    pin = '';
    desenharPin();
    erro('e-pin', 'PIN errado.');
  });
}

$('reativar').addEventListener('click', () => {
  if (!confirm('Para criar outro PIN é preciso um código novo do escritório. Continuar?')) return;
  apagarCofre();
  mostrar('ativar');
});

// ---------- Hoje ----------

async function entrar(dados) {
  eu = dados;
  $('nome').textContent = eu.nome;
  $('estab').textContent = eu.estabelecimento;
  navigator.storage?.persist?.();
  aviso();
  mostrar('marcar');
  vigiarGps();
  await atualizar();
}

async function atualizar() {
  if (!eu) return;
  await sincronizar();
  await enviarPendentes();
  await carregarHoje();
}

async function carregarHoje() {
  if (!eu) return;
  const dia = diaDe(agora());
  const chave = `ponto-dia-${eu.cpf}`;
  try {
    const linhas = await rpc('minhas_marcacoes', { p_token: eu.token, p_de: dia, p_ate: dia });
    doDia = linhas.map(l => l.dh);
    localStorage.setItem(chave, JSON.stringify({ dia, doDia }));
  } catch {
    const salvo = JSON.parse(localStorage.getItem(chave) ?? 'null');
    doDia = salvo?.dia === dia ? salvo.doDia : [];
  }
  await desenharHoje();
}

async function desenharHoje() {
  const dia = diaDe(agora());
  const guardadas = (await pendentes(eu.cpf)).filter(i => diaDe(i.dh + (i.desvio ?? 0)) === dia);
  const todas = [
    ...doDia.map(dh => ({ ms: Date.parse(dh), guardada: false })),
    ...guardadas.map(i => ({ ms: i.dh + (i.desvio ?? 0), guardada: true })),
  ].sort((a, b) => a.ms - b.ms);

  const linhas = [];
  for (let i = 0; i < Math.max(2, todas.length); i++) {
    const m = todas[i];
    const l = elemento('div');
    l.append(elemento('span', i % 2 ? 'Saída' : 'Entrada'),
      elemento('b', m ? hora(m.ms) + (m.guardada ? ' · esperando sinal' : '') : '—'));
    linhas.push(l);
  }
  $('hoje').replaceChildren(...linhas);

  const saida = todas.length % 2 === 1;
  $('marcar').textContent = saida ? 'Marcar saída' : 'Marcar entrada';
  $('marcar').classList.toggle('saida', saida);
  const u = todas.at(-1);
  $('ultima').textContent = u ? `Última: hoje, ${saida ? 'entrada' : 'saída'} ${hora(u.ms)}` : 'Nenhuma marcação hoje';
}

// ---------- GPS (nunca impede a marcação) ----------

let vigia = null;

function vigiarGps() {
  if (vigia !== null || !navigator.geolocation) {
    if (!navigator.geolocation) $('local').textContent = 'Sem localização neste aparelho';
    return;
  }
  $('local').textContent = 'Procurando localização…';
  vigia = navigator.geolocation.watchPosition(p => {
    gps = { latitude: p.coords.latitude, longitude: p.coords.longitude, precisao: p.coords.accuracy, em: performance.now() };
    $('local').textContent = `${gps.latitude.toFixed(4)} · ${gps.longitude.toFixed(4)} (precisão ${Math.round(gps.precisao)} m)`;
    desenharMapa();
  }, () => {
    $('local').textContent = 'Sem localização. Você pode marcar do mesmo jeito.';
  }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 });
}

let mapaEm = '';

// Um bloco 3×3 de imagens do OpenStreetMap com a posição no centro, sem biblioteca de mapa.
function desenharMapa() {
  const z = 16, n = 2 ** z;
  const x = (gps.longitude + 180) / 360 * n;
  const rad = gps.latitude * Math.PI / 180;
  const y = (1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2 * n;
  const chave = `${Math.round(x * 256 / 8)},${Math.round(y * 256 / 8)}`;
  if (chave === mapaEm || !navigator.onLine) return;
  mapaEm = chave;

  const pecas = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const tx = Math.floor(x) + dx, ty = Math.floor(y) + dy;
      const img = new Image();
      img.alt = '';
      img.referrerPolicy = 'origin'; // o OSM exige saber de que site vem o pedido
      img.src = `https://tile.openstreetmap.org/${z}/${tx}/${ty}.png`;
      img.style.left = `calc(50% + ${Math.round((tx - x) * 256)}px)`;
      img.style.top = `calc(50% + ${Math.round((ty - y) * 256)}px)`;
      pecas.push(img);
    }
  }
  $('mapa').replaceChildren(...pecas, elemento('i', undefined, 'alvo'), elemento('span', '© OpenStreetMap', 'credito'));
}

// ---------- Marcar ----------

$('marcar').addEventListener('click', async () => {
  const botao = $('marcar');
  botao.disabled = true;
  botao.textContent = 'Registrando…';
  const item = {
    id: crypto.randomUUID(),
    cpf: eu.cpf,
    dh: Date.now(),
    desvio: desvioSalvo(),
    sincId: sinc?.id ?? null,
    msDesdeSinc: sinc ? Math.round(performance.now() - sinc.mono) : null,
    gps: gps && performance.now() - gps.em < 120000
      ? { latitude: gps.latitude, longitude: gps.longitude, precisao: gps.precisao } : null,
  };
  try {
    // Se não der para guardar no celular, ainda tenta mandar direto.
    const guardou = await enfileirar(item).then(() => true, () => false);
    try {
      const [m] = await rpc('marcar', argumentosDeMarcar(item, eu.token, true));
      comSinal = true;
      if (guardou) await retirar(item.id);
      comprovante(item, m);
    } catch (e) {
      if (e.semSinal) comSinal = false;
      if (!guardou) return aviso('Não foi possível registrar. Tente de novo e avise o escritório.');
      comprovante(item, null);
      if (e.codigo === 'P0011') revogado();
    }
    await carregarHoje();
  } finally {
    botao.disabled = false;
    if (eu) await desenharHoje();
  }
});

function comprovante(item, m) {
  const quando = m ? m.dh_marcacao : item.dh + (item.desvio ?? 0);
  $('comp-titulo').textContent = m ? 'Marcação registrada' : 'Marcação guardada';
  $('comp-apoio').textContent = m
    ? 'Ficou gravada no servidor.'
    : 'Envia quando voltar o sinal. Não precisa marcar de novo. Abra o ponto quando tiver internet.';
  $('comp-nsr').textContent = m ? m.nsr : '…';
  $('comp-hora').textContent = formatar(quando, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  $('comp-data').textContent = formatar(quando, { day: '2-digit', month: '2-digit', year: 'numeric' }) + (m ? '' : ', hora do celular');
  const dados = [
    ['Funcionário', eu.nome],
    ['CPF', eu.cpf.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4')],
    ['Empregador', eu.estabelecimento],
    ['Localização', item.gps ? `${item.gps.latitude.toFixed(4)} · ${item.gps.longitude.toFixed(4)} (${Math.round(item.gps.precisao)} m)` : 'sem localização'],
  ];
  $('comp-dados').replaceChildren(...dados.flatMap(([k, v]) => [elemento('dt', k), elemento('dd', v)]));
  $('comp-hash').textContent = m ? `SHA-256 ${m.hash}` : 'O NSR e o código de conferência saem quando chegar ao servidor.';
  $('canhoto').className = m ? 'canhoto entra' : 'canhoto entra pendente';
  mostrar('comp');
}

$('pronto').addEventListener('click', () => mostrar('marcar'));

// ---------- Fila ----------

function enviarPendentes() {
  enviando ??= (async () => {
    const enviadas = [];
    for (const item of await pendentes(eu.cpf)) {
      try {
        const [m] = await rpc('marcar', argumentosDeMarcar(item, eu.token, false));
        await retirar(item.id);
        enviadas.push(`${hora(m.dh_marcacao)} (NSR ${m.nsr})`);
      } catch (e) {
        // Fica na fila: nada é descartado.
        if (e.codigo === 'P0011') revogado();
        else if (!e.semSinal) aviso('Há marcação que o servidor não aceitou. Avise o escritório.');
        break;
      }
    }
    if (enviadas.length) aviso(`Enviado: ${enviadas.join(', ')}`);
  })().finally(() => { enviando = null; });
  return enviando;
}

// ---------- Minhas marcações ----------

async function carregarLista() {
  const { de, ate } = ciclo(diaDe(agora()), deslocamento);
  const curto = d => `${d.slice(8)}/${d.slice(5, 7)}`;
  const titulo = formatar(`${ate}T12:00:00Z`, { month: 'long', year: 'numeric' });
  $('ciclo').replaceChildren(titulo[0].toUpperCase() + titulo.slice(1), elemento('small', `${curto(de)} a ${curto(ate)}`));
  $('prox').disabled = deslocamento >= 0;
  $('lista').replaceChildren(elemento('p', 'Carregando…', 'apoio'));
  $('total').textContent = '—';
  const pedido = deslocamento;
  let linhas;
  try {
    linhas = await rpc('minhas_marcacoes', { p_token: eu.token, p_de: de, p_ate: ate });
  } catch (e) {
    if (e.codigo === 'P0011') return revogado();
    return $('lista').replaceChildren(elemento('p', 'Sem sinal para buscar as marcações.', 'apoio'));
  }
  if (pedido !== deslocamento) return;

  const dias = new Map();
  for (const l of linhas) dias.set(diaDe(l.dh), [...(dias.get(diaDe(l.dh)) ?? []), l]);
  let total = 0;
  const cartoes = [...dias].sort(([a], [b]) => b.localeCompare(a)).map(([dia, ms]) => {
    total += minutosDoDia(ms.map(m => m.dh));
    const d = elemento('div', undefined, 'd');
    d.append(dia.slice(8), elemento('small', formatar(`${dia}T12:00:00Z`, { weekday: 'short' }).replace('.', '')));
    const falta = ms.length % 2 === 1;
    const incluida = ms.some(m => m.origem === 'inclusao');
    const cartao = elemento('div', undefined, 'dia');
    cartao.append(d,
      elemento('div', ms.map(m => hora(m.dh)).join('  '), 'hs'),
      elemento('span', falta ? 'falta' : incluida ? 'incluída' : 'ok', `selo ${falta ? 'enviada' : incluida ? 'fechada' : 'paga'}`),
      elemento('div', ms.map(m => m.nsr ? `NSR ${m.nsr}` : 'incluída pelo escritório').join(' · '), 'nsrs'));
    return cartao;
  });
  $('lista').replaceChildren(...cartoes.length ? cartoes : [elemento('p', 'Nenhuma marcação neste ciclo.', 'apoio')]);
  $('total').textContent = duracao(total);
}

$('ant').addEventListener('click', () => { deslocamento--; carregarLista(); });
$('prox').addEventListener('click', () => { deslocamento++; carregarLista(); });
for (const b of $('nav').children) {
  b.addEventListener('click', () => {
    mostrar(b.dataset.aba);
    if (b.dataset.aba === 'lista') { deslocamento = 0; carregarLista(); }
  });
}

// ---------- Início ----------

addEventListener('online', atualizar);
addEventListener('offline', () => { comSinal = false; });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') atualizar(); });
setInterval(() => { if (eu) tique(); }, 250);
setInterval(() => { if (eu && document.visibilityState === 'visible') atualizar(); }, 60000);

navigator.serviceWorker?.register('/sw.js');
if (temCofre()) abrirComPin(); else mostrar('ativar');
