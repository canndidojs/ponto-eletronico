// Painel do administrador: entrada com senha + autenticador (TOTP), funcionários e administradores.
// Regra: nunca innerHTML com dado de fora; só textContent. Quem decide o acesso é o banco
// (meu_acesso / admin_* exigem aal2); a tela só segue o que o banco responde.
import { nomeDoAparelho } from '../js/regras.js';
import {
  ErroApi, temSessao, entrar, sair, fatores, cadastrarAutenticador, confirmarCodigo, rpc, ler,
  sessaoDoLink, definirSenha, funcao,
} from '/js/supabase.js';

const INATIVIDADE_MS = 30 * 60 * 1000;
const FUSO = 'America/Sao_Paulo';
const telas = ['carregando', 'v-login', 'v-senha', 'v-codigo', 'v-cadastro', 'v-painel'];
const vistas = ['hoje', 'funcionarios', 'administradores'];
const $ = id => document.getElementById(id);

function mostrar(tela) {
  for (const t of telas) $(t).hidden = t !== tela;
  const foco = { 'v-login': 'email', 'v-senha': 'senha-nova', 'v-codigo': 'codigo', 'v-cadastro': 'codigo-novo' }[tela];
  if (foco) $(foco).focus();
}

function erro(id, texto) {
  $(id).textContent = texto ?? '';
  $(id).hidden = !texto;
}

async function ocupado(botao, fn) {
  botao.disabled = true;
  botao.setAttribute('aria-busy', 'true');
  try { return await fn(); } finally {
    botao.disabled = false;
    botao.removeAttribute('aria-busy');
  }
}

// Mensagens que o próprio banco escreve para o usuário (raise exception das funções admin_*).
const CODIGOS_DO_BANCO = new Set(['22023', '23505', 'P0002']);

function mensagemDeErro(e, padrao) {
  if (!(e instanceof ErroApi)) return padrao;
  if (e.codigo === 'sem_conexao') return 'Sem conexão com o servidor. Confira a internet e tente de novo.';
  if (e.status === 429 || e.codigo === 'over_request_rate_limit') return 'Muitas tentativas. Espere alguns minutos e tente de novo.';
  if (e.codigo === 'sem_sessao' || e.status === 401) return 'Sua sessão terminou. Entre de novo.';
  if (CODIGOS_DO_BANCO.has(e.codigo) && e.message) return e.message;
  return padrao;
}

let toastTimer;
function avisar(texto) {
  const t = $('toast');
  t.textContent = texto;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

// ---------- Formatação ----------

const fmtData = new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', year: 'numeric' });
const fmtDiaHora = new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const fmtHora = new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, hour: '2-digit', minute: '2-digit' });
const diaLocal = d => new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(d);

function quando(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const hoje = new Date();
  if (diaLocal(d) === diaLocal(hoje)) return `hoje ${fmtHora.format(d)}`;
  const ontem = new Date(hoje.getTime() - 86400000);
  if (diaLocal(d) === diaLocal(ontem)) return `ontem ${fmtHora.format(d)}`;
  return fmtDiaHora.format(d).replace(',', '');
}

const soNumeros = s => (s ?? '').replace(/\D/g, '');
function formatarCpf(s) {
  const d = soNumeros(s).slice(0, 11);
  return d.replace(/^(\d{3})(\d)/, '$1.$2').replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d{1,2})$/, '.$1-$2');
}
function cpfValido(s) {
  const d = soNumeros(s);
  if (!/^\d{11}$/.test(d) || /^(\d)\1{10}$/.test(d)) return false;
  const dv = n => {
    let soma = 0;
    for (let i = 0; i < n; i++) soma += Number(d[i]) * (n + 1 - i);
    return (soma * 10) % 11 % 10;
  };
  return dv(9) === Number(d[9]) && dv(10) === Number(d[10]);
}

function el(tag, props = {}, ...filhos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'texto') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const f of filhos) if (f != null) e.append(f);
  return e;
}
const selo = (tipo, texto) => el('span', { class: `selo ${tipo}`, texto });

// ---------- Para onde ir depois de cada passo ----------

let fatorAtual = null;
let adminNome = '';

async function seguir() {
  if (!temSessao()) return mostrar('v-login');
  let acesso;
  try {
    [acesso] = await rpc('meu_acesso');
  } catch (e) {
    await sair();
    erro('e-login', mensagemDeErro(e, 'Não foi possível abrir o painel. Entre de novo.'));
    return mostrar('v-login');
  }

  if (acesso?.situacao === 'admin') return abrirPainel(acesso.nome);

  if (acesso?.situacao === 'falta_segundo_fator') {
    const confirmado = (await fatores()).find(f => f.status === 'verified');
    if (confirmado) {
      fatorAtual = confirmado.id;
      erro('e-codigo');
      $('codigo').value = '';
      return mostrar('v-codigo');
    }
    return iniciarCadastro();
  }

  await sair();
  erro('e-login', 'Este usuário não tem acesso ao painel.');
  mostrar('v-login');
}

// O QR do autenticador. A API do Supabase devolve o SVG puro ("<?xml ...?><!-- ... --><svg ...>");
// a biblioteca oficial deles é que acrescenta "data:image/svg+xml;utf-8," na frente. Aceita os dois
// jeitos e devolve um data: codificado (o "#" das cores, sem codificar, corta o endereço).
// Dentro de <img>, SVG não executa script; qualquer coisa que não seja SVG é recusada.
function qrComoImagem(qr) {
  if (typeof qr !== 'string') return null;
  if (/^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/.test(qr)) return qr;
  let svg = qr;
  const m = /^data:im(?:age|g)\/svg\+xml;(?:charset=)?utf-?8,([\s\S]*)$/i.exec(qr);
  if (m) svg = m[1];
  if (/^%3C/i.test(svg)) {
    try { svg = decodeURIComponent(svg); } catch { return null; }
  }
  if (!/^\s*(?:<\?xml[^>]*\?>\s*|<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s>]/i.test(svg)) {
    console.warn('QR em formato inesperado:', qr.slice(0, 80));
    return null;
  }
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

async function iniciarCadastro() {
  erro('e-cadastro');
  $('codigo-novo').value = '';
  $('qr').removeAttribute('src');
  $('segredo').textContent = '';
  mostrar('v-cadastro');
  try {
    const novo = await cadastrarAutenticador();
    fatorAtual = novo.id;
    const qr = qrComoImagem(novo.qrCode);
    if (qr) $('qr').src = qr;
    $('segredo').textContent = (novo.segredo ?? '').replace(/(.{4})/g, '$1 ').trim();
  } catch (e) {
    erro('e-cadastro', mensagemDeErro(e, 'Não foi possível começar o cadastro do autenticador. Saia e entre de novo.'));
  }
}

// ---------- Painel ----------

function abrirPainel(nome) {
  adminNome = nome ?? '';
  $('nome-admin').textContent = adminNome;
  mostrar('v-painel');
  irPara(location.hash.slice(1));
}

function irPara(v) {
  if (!vistas.includes(v)) v = 'hoje';
  for (const x of vistas) $(`v-${x}`).hidden = x !== v;
  for (const a of document.querySelectorAll('.side a[data-v]')) {
    const on = a.dataset.v === v;
    a.classList.toggle('on', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  if (v === 'hoje') carregarHoje();
  if (v === 'funcionarios') carregarFuncionarios();
  if (v === 'administradores') carregarAdministradores();
}

addEventListener('hashchange', () => {
  if (!$('v-painel').hidden) irPara(location.hash.slice(1));
});

// ---------- Hoje ----------

async function carregarHoje() {
  $('hoje-data').textContent = new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date());
  try {
    const lista = (await rpc('admin_funcionarios')).filter(f => f.ativo);
    const hoje = diaLocal(new Date());
    const marcaram = lista.filter(f => f.ultima_marcacao && diaLocal(new Date(f.ultima_marcacao)) === hoje).length;
    $('hoje-marcaram').textContent = String(marcaram);
    $('hoje-de').textContent = `de ${lista.length} marcaram hoje`;
    $('hoje-barra').style.width = lista.length ? `${Math.round((marcaram / lista.length) * 100)}%` : '0';
    const semAparelho = lista.filter(f => !f.aparelho_desde).length;
    $('hoje-apoio').textContent = semAparelho ? `${semAparelho} sem celular ativado` : 'Todos com celular ativado';
  } catch (e) {
    $('hoje-marcaram').textContent = '—';
    $('hoje-de').textContent = '';
    $('hoje-apoio').textContent = mensagemDeErro(e, 'Não foi possível carregar.');
  }
}

// ---------- Funcionários ----------

let funcionarios = [];
let filtro = 'ativos';

async function carregarFuncionarios() {
  erro('e-func');
  try {
    funcionarios = await rpc('admin_funcionarios');
  } catch (e) {
    erro('e-func', mensagemDeErro(e, 'Não foi possível carregar os funcionários.'));
    funcionarios = [];
  }
  desenharFuncionarios();
}

function descricaoAparelho(f) {
  if (!f.ativo) return el('span', { class: 'vazio', texto: '—' });
  if (f.aparelho_desde) {
    return el('span', { class: 'mut', texto: `${nomeDoAparelho(f.aparelho_descricao)}, desde ${fmtData.format(new Date(f.aparelho_desde)).slice(0, 5)}` });
  }
  if (f.codigo_expira_em) return selo('enviada', `código até ${quando(f.codigo_expira_em)}`);
  return selo('aberta', 'sem aparelho');
}

function desenharFuncionarios() {
  const ativos = funcionarios.filter(f => f.ativo);
  $('n-ativos').textContent = ativos.length;
  $('n-sem-aparelho').textContent = ativos.filter(f => !f.aparelho_desde).length;
  $('n-desligados').textContent = funcionarios.length - ativos.length;
  for (const b of document.querySelectorAll('[data-filtro]')) b.setAttribute('aria-selected', String(b.dataset.filtro === filtro));

  const termo = $('busca').value.trim().toLowerCase();
  const digitos = soNumeros(termo);
  const visiveis = funcionarios.filter(f => {
    if (filtro === 'ativos' && !f.ativo) return false;
    if (filtro === 'sem-aparelho' && (!f.ativo || f.aparelho_desde)) return false;
    if (filtro === 'desligados' && f.ativo) return false;
    if (!termo) return true;
    return f.nome.toLowerCase().includes(termo) || (digitos.length >= 3 && f.cpf.includes(digitos));
  });

  const corpo = $('lista-func');
  corpo.replaceChildren(...visiveis.map(linhaFuncionario));
  const vazio = $('func-vazio');
  vazio.hidden = visiveis.length > 0;
  vazio.textContent = termo ? 'Ninguém encontrado com essa busca.'
    : filtro === 'desligados' ? 'Nenhum funcionário desligado.'
      : filtro === 'sem-aparelho' ? 'Todos os funcionários ativos já ativaram o celular.'
        : 'Nenhum funcionário ainda. Cadastre o primeiro em “Novo funcionário”.';
}

function linhaFuncionario(f) {
  const semSinal = el('input', { type: 'checkbox', 'aria-label': `${f.nome} pode marcar sem sinal`, disabled: !f.ativo });
  semSinal.checked = f.pode_marcar_sem_sinal;
  const rotulo = el('span', { texto: f.pode_marcar_sem_sinal ? 'liberado' : 'não' });
  semSinal.addEventListener('change', async () => {
    semSinal.disabled = true;
    try {
      await rpc('admin_alterar_funcionario', { p_cpf: f.cpf, p_pode_marcar_sem_sinal: semSinal.checked });
      f.pode_marcar_sem_sinal = semSinal.checked;
      rotulo.textContent = semSinal.checked ? 'liberado' : 'não';
      avisar(semSinal.checked ? `${f.nome} liberado para marcar sem sinal` : `${f.nome} sem liberação para marcar sem sinal`);
    } catch (e) {
      semSinal.checked = !semSinal.checked;
      erro('e-func', mensagemDeErro(e, 'Não foi possível salvar.'));
    } finally {
      semSinal.disabled = false;
    }
  });

  let acao;
  if (!f.ativo) {
    acao = el('button', { class: 'btn mini', type: 'button', texto: 'Reativar', onclick: ev => reativar(f, ev.currentTarget) });
  } else if (!f.aparelho_desde) {
    acao = el('button', { class: 'btn mini', type: 'button', texto: f.codigo_expira_em ? 'Gerar novo código' : 'Gerar código', onclick: ev => gerarCodigo(f, ev.currentTarget) });
  }

  return el('tr', { class: f.ativo ? '' : 'desligado' },
    el('td', {}, el('button', { class: 'nome-func', type: 'button', texto: f.nome, onclick: () => abrirFicha(f) })),
    el('td', { class: 'cod mut', texto: formatarCpf(f.cpf) }),
    el('td', {}, el('label', { class: 'chave' }, semSinal, rotulo)),
    el('td', {}, descricaoAparelho(f)),
    el('td', { class: f.ultima_marcacao ? 'h' : 'vazio', texto: f.ultima_marcacao ? quando(f.ultima_marcacao) : '—' }),
    el('td', { class: 'r' }, el('div', { class: 'acoes' }, acao)),
  );
}

for (const b of document.querySelectorAll('[data-filtro]')) {
  b.addEventListener('click', () => { filtro = b.dataset.filtro; desenharFuncionarios(); });
}
$('busca').addEventListener('input', desenharFuncionarios);

// Código de ativação
function mostrarCodigo(f, r) {
  $('codigo-para').textContent = `Código de ativação de ${f.nome}`;
  $('codigo-validade').textContent = `Vale até ${quando(r.expira_em)}, uma vez só. Passe para ele digitar no celular junto com o CPF.`;
  $('codigo-valor').textContent = r.codigo;
  $('codigo-card').hidden = false;
  $('codigo-card').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

async function gerarCodigo(f, botao) {
  erro('e-func');
  await ocupado(botao, async () => {
    try {
      const [r] = await rpc('admin_gerar_codigo', { p_cpf: f.cpf });
      mostrarCodigo(f, r);
      await carregarFuncionarios();
    } catch (e) {
      erro('e-func', mensagemDeErro(e, 'Não foi possível gerar o código.'));
    }
  });
}

$('b-copiar').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('codigo-valor').textContent);
    avisar('Código copiado');
  } catch {
    avisar('Não deu para copiar. Selecione o código e copie.');
  }
});
$('b-fechar-codigo').addEventListener('click', () => {
  $('codigo-card').hidden = true;
  $('codigo-valor').textContent = '';
});

// Confirmação (janela nativa)
function confirmar(titulo, texto, verbo) {
  const d = $('d-confirma');
  $('d-confirma-t').textContent = titulo;
  $('d-confirma-p').textContent = texto;
  $('d-confirma-sim').textContent = verbo;
  d.returnValue = '';
  d.showModal();
  return new Promise(ok => d.addEventListener('close', () => ok(d.returnValue === 'sim'), { once: true }));
}

async function reativar(f, botao) {
  await ocupado(botao, async () => {
    try {
      await rpc('admin_alterar_funcionario', { p_cpf: f.cpf, p_ativo: true });
      avisar(`${f.nome} reativado. Gere um código para ativar o celular.`);
      await carregarFuncionarios();
    } catch (e) {
      erro('e-func', mensagemDeErro(e, 'Não foi possível reativar.'));
    }
  });
}

// Novo funcionário
for (const d of document.querySelectorAll('dialog.jan')) {
  for (const b of d.querySelectorAll('[data-fechar]')) b.addEventListener('click', () => d.close());
}

// CPF que já está cadastrado: em vez de só dar erro, mostra de quem é e o caminho.
// Funcionário nunca é apagado (as marcações dele ficam guardadas); desligado volta com "Reativar".
let existenteNovo = null;

function esconderExistente() {
  existenteNovo = null;
  $('novo-existe').hidden = true;
}

function mostrarExistente(f) {
  existenteNovo = f;
  erro('e-novo');
  $('novo-existe-txt').textContent = f.ativo
    ? `Este CPF já é de ${f.nome}, que está ativo.`
    : `Este CPF é de ${f.nome}, que foi desligado. Reativar com o nome e as opções acima?`;
  $('b-novo-reativar').textContent = f.ativo ? 'Abrir ficha' : 'Reativar';
  $('novo-existe').hidden = false;
}

async function terminarCadastro(f) {
  $('d-novo').close();
  filtro = 'ativos';
  $('busca').value = '';
  if ($('novo-codigo').checked) {
    const [r] = await rpc('admin_gerar_codigo', { p_cpf: f.cpf });
    mostrarCodigo(f, r);
  }
  await carregarFuncionarios();
}

$('b-novo-func').addEventListener('click', () => {
  $('f-novo').reset();
  erro('e-novo');
  esconderExistente();
  $('d-novo').showModal();
  $('novo-nome').focus();
});
$('novo-cpf').addEventListener('input', ev => {
  ev.target.value = formatarCpf(ev.target.value);
  esconderExistente();
});

$('f-novo').addEventListener('submit', async ev => {
  ev.preventDefault();
  const nome = $('novo-nome').value.trim().replace(/\s+/g, ' ');
  const cpf = soNumeros($('novo-cpf').value);
  if (nome.length < 3) { erro('e-novo', 'Digite o nome completo.'); return $('novo-nome').focus(); }
  if (!cpfValido(cpf)) { erro('e-novo', 'CPF inválido. Confira os números.'); return $('novo-cpf').focus(); }
  erro('e-novo');
  const conhecido = funcionarios.find(f => f.cpf === cpf);
  if (conhecido) return mostrarExistente(conhecido);
  await ocupado(ev.submitter ?? $('f-novo').querySelector('[type=submit]'), async () => {
    try {
      const f = await rpc('admin_cadastrar_funcionario', {
        p_cpf: cpf, p_nome: nome, p_pode_marcar_sem_sinal: $('novo-sem-sinal').checked,
      });
      await terminarCadastro(f);
      if (!$('novo-codigo').checked) avisar(`${f.nome} cadastrado`);
    } catch (e) {
      if (e instanceof ErroApi && e.codigo === '23505') {
        // A lista estava desatualizada (outro admin cadastrou): recarrega e mostra quem é.
        await carregarFuncionarios();
        const outro = funcionarios.find(f => f.cpf === cpf);
        if (outro) return mostrarExistente(outro);
      }
      erro('e-novo', mensagemDeErro(e, 'Não foi possível cadastrar.'));
    }
  });
});

$('b-novo-reativar').addEventListener('click', async ev => {
  const f = existenteNovo;
  if (!f) return;
  if (f.ativo) {
    $('d-novo').close();
    return abrirFicha(f);
  }
  const nome = $('novo-nome').value.trim().replace(/\s+/g, ' ');
  if (nome.length < 3) { erro('e-novo', 'Digite o nome completo.'); return $('novo-nome').focus(); }
  await ocupado(ev.currentTarget, async () => {
    try {
      const novo = await rpc('admin_alterar_funcionario', {
        p_cpf: f.cpf, p_ativo: true, p_nome: nome, p_pode_marcar_sem_sinal: $('novo-sem-sinal').checked,
      });
      await terminarCadastro(novo);
      if (!$('novo-codigo').checked) avisar(`${novo.nome} reativado`);
    } catch (e) {
      erro('e-novo', mensagemDeErro(e, 'Não foi possível reativar.'));
    }
  });
});

// Ficha do funcionário
let fichaAtual = null;

function abrirFicha(f) {
  fichaAtual = f;
  erro('e-ficha');
  $('d-ficha-t').textContent = f.nome;
  $('ficha-cpf').textContent = `CPF ${formatarCpf(f.cpf)}${f.ativo ? '' : ' · desligado'}`;
  $('ficha-nome').value = f.nome;
  $('ficha-sem-sinal').checked = f.pode_marcar_sem_sinal;
  $('ficha-sem-sinal').disabled = !f.ativo;
  $('ficha-nome').disabled = !f.ativo;
  const ap = descricaoAparelho(f);
  $('ficha-aparelho').replaceChildren(ap);
  $('b-ficha-codigo').hidden = !f.ativo;
  $('b-ficha-codigo').textContent = f.aparelho_desde ? 'Trocar de celular' : f.codigo_expira_em ? 'Gerar novo código' : 'Gerar código';
  $('b-ficha-revogar').hidden = !f.aparelho_desde;
  $('b-ficha-desligar').textContent = f.ativo ? 'Desligar funcionário' : 'Reativar';
  $('b-ficha-desligar').classList.toggle('perigo', f.ativo);
  $('f-ficha').querySelector('[type=submit]').hidden = !f.ativo;
  $('d-ficha').showModal();
}

$('f-ficha').addEventListener('submit', async ev => {
  ev.preventDefault();
  const f = fichaAtual;
  const nome = $('ficha-nome').value.trim().replace(/\s+/g, ' ');
  if (nome.length < 3) return erro('e-ficha', 'Digite o nome completo.');
  const args = { p_cpf: f.cpf };
  if (nome !== f.nome) args.p_nome = nome;
  if ($('ficha-sem-sinal').checked !== f.pode_marcar_sem_sinal) args.p_pode_marcar_sem_sinal = $('ficha-sem-sinal').checked;
  if (Object.keys(args).length === 1) return $('d-ficha').close();
  await ocupado(ev.submitter ?? $('f-ficha').querySelector('[type=submit]'), async () => {
    try {
      await rpc('admin_alterar_funcionario', args);
      $('d-ficha').close();
      avisar('Alterações salvas');
      await carregarFuncionarios();
    } catch (e) {
      erro('e-ficha', mensagemDeErro(e, 'Não foi possível salvar.'));
    }
  });
});

$('b-ficha-codigo').addEventListener('click', async ev => {
  const f = fichaAtual;
  if (f.aparelho_desde && !await confirmar('Trocar de celular?', `Quando ${f.nome} ativar o celular novo com este código, o atual para de marcar.`, 'Gerar código')) return;
  $('d-ficha').close();
  await gerarCodigo(f, ev.currentTarget);
});

$('b-ficha-revogar').addEventListener('click', async () => {
  const f = fichaAtual;
  if (!await confirmar('Revogar o aparelho?', `O celular de ${f.nome} para de marcar agora. As marcações já feitas continuam guardadas. Para voltar a marcar, gere um código novo.`, 'Revogar aparelho')) return;
  try {
    await rpc('admin_revogar_aparelho', { p_cpf: f.cpf });
    $('d-ficha').close();
    avisar('Aparelho revogado');
    await carregarFuncionarios();
  } catch (e) {
    erro('e-ficha', mensagemDeErro(e, 'Não foi possível revogar.'));
  }
});

$('b-ficha-desligar').addEventListener('click', async ev => {
  const f = fichaAtual;
  if (!f.ativo) {
    $('d-ficha').close();
    return reativar(f, ev.currentTarget);
  }
  if (!await confirmar('Desligar funcionário?', `${f.nome} para de marcar na hora e o celular dele é desativado. As marcações continuam guardadas e aparecem no espelho. Dá para reativar depois.`, 'Desligar')) return;
  try {
    await rpc('admin_alterar_funcionario', { p_cpf: f.cpf, p_ativo: false });
    $('d-ficha').close();
    avisar(`${f.nome} desligado`);
    await carregarFuncionarios();
  } catch (e) {
    erro('e-ficha', mensagemDeErro(e, 'Não foi possível desligar.'));
  }
});

// ---------- Administradores ----------

async function carregarAdministradores() {
  erro('e-adm');
  try {
    const [lista, registro] = await Promise.all([
      rpc('admin_administradores'),
      ler('registro_admin', 'select=dh,autor,acao,alvo&order=dh.desc&limit=100'),
    ]);
    $('lista-adm').replaceChildren(...lista.map(linhaAdmin));
    $('registro').replaceChildren(...registro.map(r => el('li', {},
      el('time', { datetime: r.dh, texto: quando(r.dh) }),
      el('span', {}, el('b', { texto: r.autor }), ` ${r.acao} · `, el('span', { class: 'alvo', texto: r.alvo })),
    )));
    $('registro-vazio').hidden = registro.length > 0;
  } catch (e) {
    erro('e-adm', mensagemDeErro(e, 'Não foi possível carregar os administradores.'));
  }
}

function linhaAdmin(a) {
  const remover = a.eu ? null : el('button', {
    class: 'btn mini perigo', type: 'button', texto: 'Tirar acesso',
    onclick: ev => removerAdmin(a, ev.currentTarget),
  });
  return el('tr', {},
    el('td', {}, el('b', { texto: a.nome }), a.eu ? el('span', { class: 'mut', texto: ' (você)' }) : null),
    el('td', { class: 'mut', texto: a.email ?? '—' }),
    el('td', {}, a.autenticador ? selo('paga', 'cadastrado') : selo('enviada', 'falta cadastrar')),
    el('td', { class: 'mut', texto: fmtData.format(new Date(a.criado_em)) }),
    el('td', { class: 'r' }, el('div', { class: 'acoes' }, remover)),
  );
}

async function removerAdmin(a, botao) {
  if (!await confirmar('Tirar o acesso ao painel?', `${a.nome} não entra mais no painel. O que ${a.nome} fez continua no registro.`, 'Tirar acesso')) return;
  await ocupado(botao, async () => {
    try {
      await rpc('admin_remover_administrador', { p_user_id: a.user_id });
      avisar(`${a.nome} não tem mais acesso`);
      await carregarAdministradores();
    } catch (e) {
      erro('e-adm', mensagemDeErro(e, 'Não foi possível tirar o acesso.'));
    }
  });
}

$('b-convidar').addEventListener('click', () => {
  $('f-convite').reset();
  erro('e-convite');
  $('d-convite').showModal();
  $('conv-nome').focus();
});

$('f-convite').addEventListener('submit', async ev => {
  ev.preventDefault();
  const nome = $('conv-nome').value.trim().replace(/\s+/g, ' ');
  const email = $('conv-email').value.trim().toLowerCase();
  if (nome.length < 3) { erro('e-convite', 'Digite o nome.'); return $('conv-nome').focus(); }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { erro('e-convite', 'E-mail inválido.'); return $('conv-email').focus(); }
  erro('e-convite');
  await ocupado(ev.submitter ?? $('f-convite').querySelector('[type=submit]'), async () => {
    try {
      const r = await funcao('convidar-admin', { email, nome });
      $('d-convite').close();
      avisar(r?.ja_existia ? `${nome} já tinha login e agora tem acesso ao painel` : `Convite enviado para ${email}`);
      await carregarAdministradores();
    } catch (e) {
      let msg = mensagemDeErro(e, 'Não foi possível mandar o convite.');
      if (e instanceof ErroApi && e.status === 404) msg = 'O convite ainda não está disponível: falta publicar a função convidar-admin no Supabase.';
      else if (e instanceof ErroApi && [400, 409].includes(e.status) && e.message) msg = e.message;
      erro('e-convite', msg);
    }
  });
});

// ---------- Formulários de entrada ----------

$('f-login').addEventListener('submit', async ev => {
  ev.preventDefault();
  const email = $('email').value.trim();
  const senha = $('senha').value;
  if (!email || !senha) return erro('e-login', 'Preencha e-mail e senha.');
  erro('e-login');
  await ocupado(ev.submitter ?? $('f-login').querySelector('button'), async () => {
    try {
      await entrar(email, senha);
      $('senha').value = '';
      await seguir();
    } catch (e) {
      $('senha').value = '';
      // Mensagem única: não diz se o e-mail existe.
      erro('e-login', mensagemDeErro(e, 'E-mail ou senha incorretos.'));
      $('senha').focus();
    }
  });
});

$('f-senha').addEventListener('submit', async ev => {
  ev.preventDefault();
  const s1 = $('senha-nova').value;
  const s2 = $('senha-repete').value;
  if (s1.length < 12) return erro('e-senha', 'Use pelo menos 12 caracteres.');
  if (s1 !== s2) return erro('e-senha', 'As duas senhas não são iguais.');
  erro('e-senha');
  await ocupado(ev.submitter ?? $('f-senha').querySelector('button'), async () => {
    try {
      await definirSenha(s1);
      $('senha-nova').value = '';
      $('senha-repete').value = '';
      await seguir();
    } catch (e) {
      const fraca = e instanceof ErroApi && (e.codigo === 'weak_password' || e.status === 422);
      erro('e-senha', fraca
        ? 'Senha fraca. Use maiúscula, minúscula, número e símbolo, e evite senhas comuns.'
        : mensagemDeErro(e, 'Não foi possível salvar a senha.'));
    }
  });
});

function ligarCodigo(form, campo, idErro) {
  $(campo).addEventListener('input', () => {
    $(campo).value = $(campo).value.replace(/\D/g, '').slice(0, 6);
  });
  $(form).addEventListener('submit', async ev => {
    ev.preventDefault();
    const codigo = $(campo).value;
    if (!/^\d{6}$/.test(codigo)) return erro(idErro, 'Digite os 6 números do autenticador.');
    erro(idErro);
    await ocupado(ev.submitter ?? $(form).querySelector('button[type=submit]'), async () => {
      try {
        await confirmarCodigo(fatorAtual, codigo);
        await seguir();
      } catch (e) {
        $(campo).value = '';
        $(campo).focus();
        erro(idErro, mensagemDeErro(e, 'Código errado. Digite o código que está aparecendo agora no aplicativo (ele muda a cada 30 segundos).'));
      }
    });
  });
}
ligarCodigo('f-codigo', 'codigo', 'e-codigo');
ligarCodigo('f-cadastro', 'codigo-novo', 'e-cadastro');

for (const b of document.querySelectorAll('[data-sair]')) {
  b.addEventListener('click', async () => {
    await sair();
    for (const d of document.querySelectorAll('dialog[open]')) d.close();
    $('codigo-card').hidden = true;
    $('codigo-valor').textContent = '';
    erro('e-login');
    mostrar('v-login');
  });
}

// ---------- Sai sozinho depois de 30 min parado ----------

let relogioInatividade;
function reiniciarInatividade() {
  clearTimeout(relogioInatividade);
  relogioInatividade = setTimeout(async () => {
    if (!temSessao()) return;
    await sair();
    for (const d of document.querySelectorAll('dialog[open]')) d.close();
    $('codigo-card').hidden = true;
    erro('e-login', 'Você saiu por inatividade. Entre de novo.');
    mostrar('v-login');
  }, INATIVIDADE_MS);
}
for (const ev of ['pointerdown', 'keydown', 'scroll']) addEventListener(ev, reiniciarInatividade, { passive: true });
reiniciarInatividade();

// ---------- Início ----------

const link = sessaoDoLink();
if (link && typeof link === 'object') {
  erro('e-login', link.erro === 'otp_expired'
    ? 'O link do e-mail venceu ou já foi usado. Peça um convite novo.'
    : 'Não foi possível usar o link do e-mail. Peça um convite novo.');
  mostrar('v-login');
} else if (link === 'invite' || link === 'recovery') {
  erro('e-senha');
  mostrar('v-senha');
} else {
  seguir();
}
