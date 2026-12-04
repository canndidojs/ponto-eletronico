// Telas Hoje e Espelho, e a janela de correção. Nada de innerHTML: só textContent.
import { rpc, ler } from '/js/supabase.js';
import { diaDe, ciclo, duracao, FUSO } from '../js/regras.js';
import { batidas, resumoDoDia, diasDoPeriodo } from '../js/espelho.js';

const $ = id => document.getElementById(id);
const formatar = (d, o) => new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, ...o }).format(new Date(d));
const hora = d => formatar(d, { hour: '2-digit', minute: '2-digit' });
const curto = dia => `${dia.slice(8)}/${dia.slice(5, 7)}`;

const SITUACOES = {
  ok: ['paga', 'ok'], falta: ['enviada', 'falta marcação'], andamento: ['aberta', 'em andamento'],
  incluida: ['fechada', 'incluída'], desconsiderada: ['aberta', 'desconsiderada'],
};

const COLUNAS_MARCACAO = 'estabelecimento_id,nsr,funcionario_id,dh_marcacao,dh_gravacao,online,alertas,latitude,longitude,precisao_m,hash';

let ajuda;                 // { el, selo, avisar, mensagemDeErro, ocupado } do admin.js
let funcionarios = [];
let atual = null;          // funcionário aberto no espelho
let pedido = 0;

function elemento(tag, props, ...filhos) { return ajuda.el(tag, props, ...filhos); }
const celula = (conteudo, classe) => elemento('td', { class: classe }, conteudo);

/** Marcações (com um dia de folga nas pontas; quem separa por dia é o diaDe) e todos os tratamentos. */
async function buscar(de, ate, funcionarioId) {
  const quem = funcionarioId ? `&funcionario_id=eq.${funcionarioId}` : '';
  const fim = new Date(Date.parse(`${ate}T00:00:00Z`) + 2 * 86400000).toISOString().slice(0, 10);
  return Promise.all([
    ler('marcacao', `select=${COLUNAS_MARCACAO}${quem}&dh_marcacao=gte.${de}T00:00:00Z&dh_marcacao=lt.${fim}T00:00:00Z&order=dh_marcacao`),
    ler('tratamento', `select=*${quem}&order=id`),
  ]);
}

function botaoBatida(f, b) {
  const classe = `marc${b.desconsideracao ? ' riscada' : ''}${b.inclusao ? ' inc' : ''}`;
  return elemento('button', { class: classe, type: 'button', onclick: () => abrirBatida(f, b) },
    hora(b.dh), elemento('sup', { texto: b.inclusao ? 'incl.' : String(b.marcacao.nsr) }));
}

/** Colunas Entrada e Saída: as válidas se alternam; as desconsideradas ficam riscadas onde caíram. */
function colunas(f, doDia) {
  const lados = [[], []];
  let n = 0;
  for (const b of doDia) {
    lados[n % 2].push(botaoBatida(f, b));
    if (!b.desconsideracao) n++;
  }
  return lados.map(l => elemento('td', { class: l.length ? 'marcas' : 'vazio' }, ...(l.length ? l : ['—'])));
}

const alertasDe = doDia => [...new Set(doDia.flatMap(b => b.marcacao?.alertas ?? []))];

function situacaoDe(r, doDia) {
  const alertas = alertasDe(doDia);
  const td = elemento('td', {});
  if (r.situacao) td.append(ajuda.selo(...SITUACOES[r.situacao]));
  if (alertas.length) td.append(' ', ajuda.selo('alerta', alertas.join(', ')));
  return td;
}

// ---------- Hoje ----------

export async function carregarHoje() {
  const agora = new Date();
  const hoje = diaDe(agora);
  $('hoje-data').textContent = formatar(agora, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  $('e-hoje').hidden = true;
  try {
    const [lista, [marcacoes, tratamentos]] = await Promise.all([rpc('admin_funcionarios'), buscar(hoje, hoje)]);
    funcionarios = lista;
    const ativos = lista.filter(f => f.ativo).map(f => {
      const meus = batidas(marcacoes.filter(m => m.funcionario_id === f.id), tratamentos.filter(t => t.funcionario_id === f.id))
        .filter(b => diaDe(b.dh) === hoje);
      return { f, meus, r: resumoDoDia(meus, hoje, hoje) };
    });
    // Quem não marcou fica no topo.
    ativos.sort((a, b) => (a.r.validas.length > 0) - (b.r.validas.length > 0));

    const marcaram = ativos.filter(a => a.r.validas.length).length;
    $('hoje-marcaram').textContent = String(marcaram);
    $('hoje-de').textContent = `de ${ativos.length} marcaram hoje`;
    $('hoje-barra').style.width = ativos.length ? `${Math.round(marcaram / ativos.length * 100)}%` : '0';
    const semAparelho = ativos.filter(a => !a.f.aparelho_desde).length;
    $('hoje-apoio').textContent = semAparelho ? `${semAparelho} sem celular ativado` : 'Todos com celular ativado';

    $('lista-hoje').replaceChildren(...ativos.map(({ f, meus, r }) => {
      const [entrada, saida] = colunas(f, meus);
      const situacao = r.validas.length || meus.length ? situacaoDe(r, meus) : celula(ajuda.selo('enviada', 'sem marcação'));
      return elemento('tr', {},
        celula(elemento('a', { class: 'nome-func', href: '#espelho', texto: f.nome, onclick: () => { atual = f; } })),
        entrada, saida, situacao,
        elemento('td', { class: 'r' }, elemento('button', { class: 'btn mini', type: 'button', texto: 'Incluir marcação', onclick: () => abrirInclusao(f, hoje) })));
    }));
    $('hoje-vazio').hidden = ativos.length > 0;
  } catch (e) {
    $('e-hoje').textContent = ajuda.mensagemDeErro(e, 'Não foi possível carregar o dia.');
    $('e-hoje').hidden = false;
  }
}

// ---------- Espelho ----------

export async function carregarEspelho() {
  const meu = ++pedido;
  $('e-espelho').hidden = true;
  try {
    const lista = await rpc('admin_funcionarios');
    if (meu !== pedido) return;
    funcionarios = lista;
    atual = lista.find(f => f.id === atual?.id) ?? lista.find(f => f.ativo) ?? lista[0] ?? null;
    $('esp-func').replaceChildren(...lista.map(f => elemento('option', { value: f.id, texto: f.ativo ? f.nome : `${f.nome} (desligado)` })));
    $('esp-incluir').disabled = !atual;
    if (!atual) return $('lista-espelho').replaceChildren();
    $('esp-func').value = atual.id;

    const hoje = diaDe(new Date());
    const { de, ate } = ciclo(hoje, Number($('esp-ciclo').value));
    const [marcacoes, tratamentos] = await buscar(de, ate, atual.id);
    if (meu !== pedido) return;
    const dias = diasDoPeriodo(batidas(marcacoes, tratamentos), de, ate, hoje);

    $('lista-espelho').replaceChildren(...dias.map(d => {
      const domingo = new Date(`${d.dia}T12:00:00Z`).getUTCDay() === 0;
      const semana = formatar(`${d.dia}T12:00:00Z`, { weekday: 'short' }).replace('.', '');
      return elemento('tr', { class: domingo ? 'domingo' : '' },
        celula(`${semana} ${curto(d.dia)}`),
        ...colunas(atual, d.batidas),
        celula(d.minutos ? duracao(d.minutos) : '—', d.minutos ? 'r h' : 'r vazio'),
        situacaoDe(d, d.batidas),
        elemento('td', { class: 'r' }, elemento('button', { class: 'btn mini', type: 'button', texto: 'Incluir', 'aria-label': `Incluir marcação em ${curto(d.dia)}`, onclick: () => abrirInclusao(atual, d.dia) })));
    }));
    const pendencias = dias.filter(d => d.situacao === 'falta').length;
    $('esp-resumo').textContent = `${dias.filter(d => d.validas.length).length} dias com marcação, ${pendencias} com pendência`;
    $('esp-total').textContent = duracao(dias.reduce((s, d) => s + d.minutos, 0));
  } catch (e) {
    $('e-espelho').textContent = ajuda.mensagemDeErro(e, 'Não foi possível carregar o espelho.');
    $('e-espelho').hidden = false;
  }
}

// ---------- Correções ----------

let acao = null;           // função que grava, definida por quem abre a janela

function abrirJanela({ titulo, apoio, verbo, linhas = [], quando = null, hash = '', gravar }) {
  $('d-trat-t').textContent = titulo;
  $('d-trat-p').textContent = apoio;
  $('trat-dados').replaceChildren(...linhas.flatMap(([k, v]) => [elemento('dt', { texto: k }), elemento('dd', { texto: v })]));
  $('trat-canhoto').hidden = !linhas.length;
  $('trat-hash').textContent = hash;
  $('trat-quando').hidden = !quando;
  $('trat-dia').value = quando ?? '';
  $('trat-hora').value = '';
  $('trat-motivo').value = '';
  $('trat-sim').textContent = verbo;
  $('e-trat').hidden = true;
  acao = gravar;
  $('d-trat').showModal();
}

function abrirInclusao(f, dia) {
  abrirJanela({
    titulo: 'Incluir marcação',
    apoio: `${f.nome}. A inclusão fica registrada com o seu nome e o motivo.`,
    verbo: 'Incluir marcação',
    quando: dia,
    gravar: motivo => {
      if (!$('trat-dia').value || !$('trat-hora').value) throw new Error('Preencha o dia e a hora.');
      // Brasília não tem horário de verão desde 2019.
      return rpc('admin_incluir_marcacao', { p_cpf: f.cpf, p_dh: `${$('trat-dia').value}T${$('trat-hora').value}:00-03:00`, p_motivo: motivo });
    },
  });
}

function abrirBatida(f, b) {
  const m = b.marcacao;
  const t = b.inclusao ?? b.desconsideracao;
  const linhas = [['Funcionário', f.nome], ['Hora', formatar(b.dh, { dateStyle: 'short', timeStyle: 'medium' })]];
  if (m) {
    linhas.push(['NSR', String(m.nsr)], ['Sinal', m.online ? 'com sinal' : `sem sinal, enviada ${formatar(m.dh_gravacao, { dateStyle: 'short', timeStyle: 'short' })}`]);
    if (m.latitude != null) linhas.push(['Posição', `${m.latitude}, ${m.longitude} (${m.precisao_m} m)`]);
    if (m.alertas.length) linhas.push(['Alertas', m.alertas.join(', ')]);
  }
  if (t) linhas.push([b.inclusao ? 'Incluída por' : 'Desconsiderada por', t.autor], ['Motivo', t.motivo]);

  abrirJanela({
    titulo: b.inclusao ? 'Marcação incluída' : b.desconsideracao ? 'Marcação desconsiderada' : 'Marcação',
    apoio: 'A marcação original nunca é alterada nem apagada.',
    verbo: t ? 'Anular tratamento' : 'Desconsiderar',
    linhas,
    hash: m ? `SHA-256 ${m.hash}` : '',
    gravar: motivo => t
      ? rpc('admin_anular_tratamento', { p_tratamento_id: t.id, p_motivo: motivo })
      : rpc('admin_desconsiderar_marcacao', { p_estabelecimento_id: m.estabelecimento_id, p_nsr: m.nsr, p_motivo: motivo }),
  });
}

export function ligarPonto(funcoes) {
  ajuda = funcoes;
  for (const [valor, i] of [0, -1, -2, -3, -4, -5].map(i => [i, i])) {
    const { de, ate } = ciclo(diaDe(new Date()), i);
    $('esp-ciclo').append(elemento('option', { value: valor, texto: `Ciclo ${curto(de)} a ${curto(ate)}/${ate.slice(0, 4)}` }));
  }
  $('esp-func').addEventListener('change', () => {
    atual = funcionarios.find(f => String(f.id) === $('esp-func').value);
    carregarEspelho();
  });
  $('esp-ciclo').addEventListener('change', carregarEspelho);
  $('esp-incluir').addEventListener('click', () => abrirInclusao(atual, diaDe(new Date())));

  $('f-trat').addEventListener('submit', async ev => {
    ev.preventDefault();
    const falhar = texto => { $('e-trat').textContent = texto; $('e-trat').hidden = false; };
    const motivo = $('trat-motivo').value.trim();
    if (motivo.length < 5) return falhar('Escreva o motivo (pelo menos 5 letras).');
    $('e-trat').hidden = true;
    await ajuda.ocupado($('trat-sim'), async () => {
      try {
        await acao(motivo);
        $('d-trat').close();
        ajuda.avisar('Registrado');
        await (location.hash === '#espelho' ? carregarEspelho() : carregarHoje());
      } catch (e) {
        falhar(e.name === 'Error' && !e.codigo ? e.message : ajuda.mensagemDeErro(e, 'Não foi possível registrar.'));
      }
    });
  });
}
