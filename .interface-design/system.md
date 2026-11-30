# Sistema de interface — Ponto Eletrônico

Herda as cores, a profundidade e as regras do Gestão Artuga (`Controle de Cargas/.interface-design/system.md`). Quem usa o ERP e abre o painel do ponto deve sentir que é o mesmo programa. Aqui ficam só o que muda e o que é próprio do ponto. Wireframes de referência em `wireframes/` (27/11/2026).

## Para quem e como deve parecer

Duas superfícies, duas pessoas:

- **Funcionário (celular próprio):** motorista, operador, ajudante. Abre o site às 6h50 no pátio ou na cabine, com pressa, às vezes no sol, às vezes de luva. **Verbo:** marcar e ter certeza de que ficou registrado. Não lê nada além da hora e do botão.
- **Administrador (desktop, mesmo escritório do ERP):** o Fabricio confere quem marcou, corrige o que faltou (com motivo) e exporta para a folha. A chefe olha se o mês fechou. **Verbo:** fechar o ciclo 26→25 sem buraco.
- **Sensação:** relógio de ponto de parede. Uma coisa por vez, número grande, recibo na mão. No painel, a mesma prancheta de obra do ERP.

## Mundo do produto

- **Vocabulário:** marcação, NSR, comprovante, canhoto, jornada, ciclo 26→25, espelho, tratamento (inclusão, desconsiderar, anular), motivo, aparelho, código de ativação, PIN, papeleta.
- **Cores:** as do ERP. Verde Artuga para a ação e para "registrado"; asfalto no menu; concreto nos cinzas; papel no comprovante; âmbar só para "falta marcação" e vermelho só para erro de conexão.
- **Assinatura: o canhoto.** Todo registro de marcação aparece como um canhoto de papel: borda serrilhada em cima, NSR grande à esquerda, hora à direita, hash curto em fonte de código embaixo. Aparece em 5 lugares: comprovante após marcar, lista "Minhas marcações", linha expandida no espelho do admin, janela de tratamento (a marcação de referência) e rodapé da exportação (último NSR + hash).
- **Segunda regra visual: nada some.** Marcação desconsiderada fica na tela riscada, com o motivo ao lado. Inclusão aparece com selo "incluída". Anular também é um registro novo. Nunca há ícone de lixeira nem "editar" em marcação.
- **Padrões rejeitados:** marcação que falha por falta de sinal; botões "Entrada" e "Saída" lado a lado (o funcionário erra e o esquema não tem tipo); relógio analógico decorativo; fileira de cartões de indicador no painel.

## Tokens

Mesmos nomes e valores do ERP (`wireframes/tokens.css`, depois `app/`). Claro e escuro por `prefers-color-scheme` com `data-theme` manual, os dois blocos iguais.

| Papel | Claro | Escuro |
|---|---|---|
| Fundo `--bg` / cartão `--card` | #f0f3f0 / #fff | #111512 / #1a201c |
| Texto `--ink` / `--lapis` / `--muted` / `--apagado` | #1d2520 / #4b554e / #667069 / #97a19a | #e6ebe7 / #b6c0b8 / #96a199 / #6b766e |
| Borda `--line` / `--line2` | rgba(24,44,31,.13) / .07 | rgba(255,255,255,.09) / .05 |
| Campo `--campo` | #f8faf8 | #151a17 |
| Ação `--accent` / `--acc-soft` / `--anel` | #2e7d4f / #e1f0e7 / rgba(46,125,79,.22) | #58b37c / #1d3226 / rgba(88,179,124,.28) |
| Menu `--side` | #1a211d | #0c100d |
| Marca `--brand` | #6abf4b | #6abf4b |
| Perigo `--danger` | #c0392b | #ef6b5b |

**Próprios do ponto:**

| Token | Claro | Escuro | Uso |
|---|---|---|---|
| `--papel` | #fbfcf8 | #1f2621 | fundo do canhoto (um pouco mais quente que o cartão) |
| `--serrilha` | 7 px | 7 px | raio dos dentes da borda do canhoto |
| `--f-relogio` | Bahnschrift, system-ui | idem | relógio e NSR, sempre `tabular-nums` |
| `--f-cod` | Consolas, ui-monospace | idem | hash |

**Selos:** os 5 do ERP. No ponto: `paga` (verde) = registrada; `enviada` (âmbar) = falta marcação / dia ímpar; `fechada` (azul) = incluída por tratamento; `aberta` (cinza) = desconsiderada; `alerta` (vermelho) = aparelho novo ou diferença de hora > 2 min.

**Proibido (igual ao ERP):** hex solto em componente, fonte externa, CDN, biblioteca de ícones. Ícones SVG inline de traço.

## Celular (funcionário)

- Base 16 px (no ERP é 14). Largura útil 360–430 px, uma coluna, margem 20.
- **Relógio do servidor:** 56 px / 600 / `--f-relogio` / tracking −.02em, segundos em `--muted` a 32 px. É o ponto focal junto com o botão.
- **Botão de marcar:** largura total, 72 px de altura, raio 16, `--accent`, 20 px / 600. O rótulo é deduzido ("Marcar entrada" se o dia tem número par de marcações, "Marcar saída" se ímpar), mas o botão **nunca bloqueia** e não pergunta o tipo. Abaixo, uma linha `--muted` com a última marcação ("Entrada às 06:52 · NSR 1041").
- Controles 48 px mínimo; teclado do PIN com teclas 64 px.
- Navegação: barra inferior com 2 itens (Marcar, Minhas marcações). Nada de menu hambúrguer.
- **Entrada × saída:** é o mesmo botão, mas a cor muda: entrada em `--accent` (verde), saída em `--ink` com texto `--card` (escuro no claro, claro no escuro). Assim dá para reconhecer de relance, sem ler.
- **A marcação nunca falha (decidido em 27/11/2026, substitui "offline só na fase 2, só motoristas"):** sem sinal, o botão funciona igual. A marcação fica guardada no celular (IndexedDB) com a hora do aparelho e o `id_idempotencia`, e é enviada sozinha quando o sinal volta. No iPhone, o envio só acontece com o ponto aberto, e a tela avisa isso.
- Estados obrigatórios: enviando (botão com "Registrando…" e trava contra duplo toque; a idempotência garante o resto), registrado (canhoto), **sem sinal** (ponto âmbar "sem sinal · hora do celular" no relógio; o botão continua igual), **guardada** (canhoto sem serrilha, contorno tracejado âmbar, NSR "…" e selo "esperando sinal"), **enviada depois** (faixa `--acc-soft` "Entrada das 06:53 enviada · NSR 1046"), aparelho revogado (tela de ativação de novo).
- **GPS (decidido em 27/11/2026, substitui "localização: não usar no MVP"):** a tela de marcar mostra um mapa de 132 px entre o quadro Entrada/Saída e o botão, com o ponto `--accent`, o círculo de precisão `--anel` e uma legenda (nome do local · "precisão 12 m"). A posição é gravada só no instante da marcação, junto com ela (lat, lon, precisão), e aparece no comprovante. Sem sinal, o GPS continua funcionando: o mapa vira uma área listrada com as coordenadas, e elas vão junto quando a marcação for enviada. **Se a pessoa negar a permissão ou o GPS falhar, a marcação acontece do mesmo jeito**, sem localização (Portaria 671 art. 74: não pode restringir a marcação).
- **Hora da marcação:** com sinal, vale **sempre** a hora do servidor (o celular só pede, quem carimba é o banco). Sem sinal, o celular usa a própria hora **corrigida pela diferença servidor × celular medida na última conexão** (guardada no aparelho). O servidor grava as duas, mais a hora em que recebeu, e marca para conferência se a hora do celular foi mexida (diferença mudou mais de 2 min) ou se a marcação diz ser depois do recebimento.
- No painel, uma marcação que chegou atrasada mostra "sem sinal" e a hora em que foi enviada, para o escritório conferir.
- **Quem pode marcar sem sinal (decidido em 30/11/2026):** liberado por funcionário no cadastro (coluna "Sem sinal" em Funcionários; motorista e obra sim, pátio não). Não liberado marca igual, mas entra com alerta. Outro alerta: marcação sem sinal num lugar onde, nos últimos 30 dias, houve 5 ou mais marcações com sinal num raio de 150 m.
- **Local não cadastrado (decidido em 27/11/2026):** não existe "local aceito" que bloqueia a marcação. A cerca virtual serve só para **dar nome** à posição. Fora de qualquer local cadastrado, a marcação acontece igual. No celular, a legenda do mapa diz "Local não cadastrado" em `--muted`, sem âmbar e sem vermelho, porque o funcionário não fez nada de errado. No painel aparece a posição no mapa com o botão "Salvar como local" (nome + raio). Ao salvar, as marcações antigas daquela área passam a mostrar o nome novo. É só rótulo, então a marcação continua intacta e o hash não muda.

## Painel (administrador)

- **Casca do ERP:** menu lateral 248 px com o item ativo marcado por barrinha `--brand`, área com padding 20×28, título 23 px / 600.
- **Menu acompanha o tema (decidido em 30/11/2026):** no claro, fundo `--card` com borda `--line` à direita, item ativo `--acc-soft` com ícone `--accent`; no escuro, o asfalto `--side` do ERP. No topo, só o logo da Artuga (152 px; `logo.png` no claro, `logo-escuro.png` no escuro), sem texto embaixo. Abaixo de 860 px vira barra no topo: logo + botões (tema, sair) numa linha, seções na outra.
- **Logo:** `app/img/` (cópias de `Controle de Cargas/imagens`). Login: logo 184 px centralizado, "Painel do ponto" 15 px / 600 `--lapis`, faixa `--brand` de 3 px no topo do cartão.
- **Janelas:** `<dialog>` nativo (foco, Esc e fundo do navegador), 460 px, cabeçalho 17 px / 600, rodapé com o verbo exato à direita e a ação perigosa à esquerda.
- **Código de ativação:** cartão tracejado `--papel` acima da lista, código em `--f-cod` 26 px / 600 com tracking .14em, botão Copiar.
- **Registro do painel:** lista hora (128 px, `--muted`) + "**autor** ação · alvo". Nunca editável.
- Telas: **Hoje**, **Espelho**, **Funcionários**, **Exportar**.
- **Hoje:** número herói "9 de 11 marcaram entrada" (27 px / 600) num bloco só, depois a tabela do dia. Quem não marcou fica no topo, com selo âmbar.
- **Espelho:** um funcionário por vez, ciclo 26→25. Linhas = dias; colunas Entrada, Saída, Horas, Situação. Domingo em `--apagado`. Clicar numa marcação abre o canhoto dela com as ações "Desconsiderar" e o histórico de tratamentos. Pé do cartão: total de horas do ciclo (assinatura do ERP, 18 px / 600, à direita).
- **Tratamento:** janelinha (`--pop`) com a marcação de referência em canhoto, motivo obrigatório (mínimo 5 caracteres, contador visível) e o autor já preenchido como texto. Botão principal com o verbo exato ("Incluir marcação", "Desconsiderar", "Anular tratamento").
- **Exportar:** período (padrão: ciclo atual), formato (JSON para o ERP, AFD), e o canhoto do último NSR + hash que vai no arquivo.

## Movimento

Igual ao ERP. Única exceção: o canhoto entra deslizando 12 px de baixo + opacidade, 220 ms `cubic-bezier(.23,1,.32,1)`, porque é a confirmação da ação mais importante do produto. O relógio não anima, só troca o número.
