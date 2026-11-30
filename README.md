# Ponto Eletrônico

Registro de jornada pelo celular para pequenas empresas.

O funcionário abre um site no próprio celular e toca em **Entrada** ou **Saída**. A hora vem sempre do servidor, cada marcação recebe um número sequencial (NSR) e um hash encadeado ao da anterior, e nada pode ser editado ou apagado. Correções ficam registradas à parte, com motivo.

## Objetivos
- Substituir o controle de ponto informal (mensagens em grupo) por um registro confiável.
- Exportar as marcações para a folha de pagamento.
- Ser desenhado desde o início para, se um dia for preciso, cumprir a Portaria MTP 671/2021 (REP-P).

## Stack
- **App:** PWA em HTML e JavaScript puro, sem framework.
- **Banco e API:** Postgres no Supabase, com Row Level Security, triggers e funções SQL.
- **Hospedagem:** Cloudflare Pages.

## Estrutura
- `app/` — site do funcionário e do administrador.
- `db/migrations/` — esquema do banco, em ordem.
- `testes/` — testes do banco e do app.
- `docs/` — documentação técnica.
- `scripts/` — geração de config e aplicação de migrations.

## Ambientes
O código é um só. O que muda entre os ambientes é o banco e a configuração.

| | Homologação | Produção |
|---|---|---|
| Branch | `dev` | `main` |
| Supabase | projeto de homologação | projeto de produção |
| Cloudflare Pages | deploy de preview | deploy de produção |

Fluxo: desenvolver na `dev`, aplicar migrations e validar em homologação, fazer merge na `main` e só então aplicar as migrations em produção.

### Configuração local
Copie `.env.example` para `.env.homolog` e `.env.prod` e preencha cada um com os dados do projeto Supabase correspondente. Esses arquivos não são versionados.

```sh
npm test                                  # testes locais com PGlite, sem rede
npm run config:homolog                    # gera app/config.js apontando para homologação
npm run migrar:homolog                    # aplica migrations pendentes em homologação
npm run migrar:prod -- --confirmar        # idem em produção (exige a flag)
```

O script de migrations guarda cada arquivo aplicado na tabela `_migracoes`, junto com o checksum. Ele recusa a execução se uma migration já aplicada tiver sido alterada: para corrigir, crie uma nova.

### Cloudflare Pages
- Build command: `npm run build`
- Build output directory: `app`
- Production branch: `main`
- Variáveis de ambiente: `AMBIENTE`, `SUPABASE_URL` e `SUPABASE_ANON_KEY`, com valores de `producao` em Production e de `homologacao` em Preview.
- Nunca cadastre `DATABASE_URL` nem a service_role key no Cloudflare.

## Segurança

### O que o banco garante (testado em `testes/permissoes.test.js`)
- Nenhuma tabela é acessível pela API para quem não está logado. O celular só chama 6 funções: `hora_servidor`, `ativar_aparelho`, `sincronizar`, `marcar`, `meu_cadastro`, `minhas_marcacoes`. Um teste falha se qualquer função ou tabela nova ficar exposta sem querer.
- O celular nunca diz de quem é a marcação: o funcionário sai do token do aparelho, que é gravado só como hash. Ativar um celular novo desliga o anterior. Desligar o funcionário desliga o aparelho na hora.
- Código de ativação: vale 1 hora e uma vez só. Cinco CPFs errados invalidam o código, e 30 falhas em 15 minutos travam todas as ativações.
- O painel só funciona para quem está na tabela `administrador` **e** entrou com o autenticador (2 fatores, `aal2`). Só com a senha, o login não vê nada.
- Marcação e tratamento não podem ser alterados nem apagados por ninguém da API, nem pelo admin. O hash cobre todos os campos.
- O painel não grava direto em tabela nenhuma: cadastrar, desligar, liberar sem sinal, gerar código, revogar aparelho, dar e tirar acesso passam por funções `admin_*`, que conferem o CPF (dígitos verificadores) e gravam quem fez em `registro_admin`. Esse registro não pode ser alterado nem apagado (testado em `testes/gestao.test.js`).
- Ninguém tira o próprio acesso, então sempre sobra pelo menos um administrador.
- Marcar sem sinal é liberado por funcionário. Quem não está liberado marca do mesmo jeito, mas com alerta. Marcação sem sinal num lugar onde outros marcam com sinal (5 ou mais em 150 m, nos últimos 30 dias) também gera alerta.
- Sem sinal: a hora do celular é conferida com a sincronização gravada no servidor e com o relógio monotônico do aparelho. O que não bate vira alerta para o escritório, e o celular não fica sabendo qual alerta foi.
- `npm run build` recusa a chave secreta e gera `app/_headers` com CSP estrita: só roda script do próprio site, sem inline. Também bloqueia iframe e envia HSTS.

### Configurar no painel do Supabase (em cada projeto)
1. **Authentication › Sign In / Providers:** desligar *Allow new users to sign up*. Administradores entram por convite.
2. **Authentication › Multi-Factor:** ligar *TOTP (App Authenticator)*.
3. **Authentication › Passwords:** mínimo de 12 caracteres, com letras, números e símbolos, e ligar *Leaked password protection*.
4. **Authentication › Sessions:** tempo de inatividade de 8 h, se o plano permitir.
5. **Database › Network restrictions:** permitir conexão direta ao banco só do IP do escritório (é o que `npm run migrar` usa). Manter *Enforce SSL* ligado.
6. **Data API:** expor só o schema `public`. Desligar o GraphQL se não for usado.
7. **Advisors › Security Advisor:** rodar depois de cada migration e zerar os avisos.
8. **Primeiro administrador:** convidar o e-mail em *Authentication › Users* e cadastrar no SQL Editor com `insert into administrador (user_id, nome) values ('<uuid>', 'Nome');`. No primeiro acesso, o painel pede para cadastrar o autenticador. Os próximos são convidados pelo próprio painel (Administradores).
9. **Estabelecimento:** `insert into estabelecimento (nome) values ('Artuga Terraplenagem');` uma vez, antes de cadastrar funcionários.
10. **Convite de administrador pelo painel** (Edge Function `supabase/functions/convidar-admin`, que guarda a chave secreta no Supabase, nunca no navegador):
    - *Authentication › URL Configuration:* Site URL e Redirect URLs com o endereço do painel (`https://<site>/admin/`; em homologação também `http://localhost:5174/admin/`).
    - *Edge Functions › Secrets:* `PAINEL_URL` (endereço do painel) e `ORIGENS` (origens que podem chamar, separadas por vírgula, ex.: `https://<site>,http://localhost:5174`).
    - Publicar: `npx supabase functions deploy convidar-admin --project-ref <ref>` (pede `npx supabase login` antes).
    - *Authentication › SMTP:* o e-mail padrão do Supabase só entrega para membros do projeto e tem limite baixo por hora. Para convidar outras pessoas, configurar um SMTP próprio.

### Regras para o código do app
- Nunca usar `innerHTML`, `outerHTML`, `insertAdjacentHTML` ou `eval` com dado vindo do banco ou do usuário. Usar `textContent`. A CSP é a segunda barreira, não a primeira.
- Nada de CDN nem script de terceiro.
- O token do aparelho fica cifrado no celular com uma chave derivada do PIN (WebCrypto, PBKDF2). Celular roubado sem o PIN não marca ponto.
- A `service_role`/`sb_secret_` e a `DATABASE_URL` nunca vão para o Cloudflare nem para o repositório.

## Fases
0. Fundação: esquema, função de marcação, imutabilidade, testes de concorrência.
1. MVP: app online, ativação com código e PIN, comprovante na tela.
2. Piloto: uso em paralelo ao controle atual, espelho de ponto mensal.
3. Uso interno: exportação para a folha.
4. REP-P (opcional): registro no INPI, certificado ICP-Brasil, arquivos AFD/AEJ assinados.

## Aviso
Até cumprir todos os requisitos da Portaria 671/2021, serve apenas como controle interno de jornada.
