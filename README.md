# Ponto Eletrônico

Registro de jornada pelo celular para pequenas empresas, feito como projeto de estudo de desenvolvimento e de RH/DP.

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
- `docs/` — anotações de estudo.

## Fases
0. Fundação: esquema, função de marcação, imutabilidade, testes de concorrência.
1. MVP: app online, ativação com código e PIN, comprovante na tela.
2. Piloto: uso em paralelo ao controle atual, espelho de ponto mensal.
3. Uso interno: exportação para a folha.
4. REP-P (opcional): registro no INPI, certificado ICP-Brasil, arquivos AFD/AEJ assinados.

## Aviso
Projeto de estudo. Até cumprir todos os requisitos da Portaria 671/2021, serve apenas como controle interno de jornada.
