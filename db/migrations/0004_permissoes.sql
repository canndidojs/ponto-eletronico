-- Permissões para o Supabase (Data API).
--
-- Regra geral: ninguém de fora acessa tabela nenhuma diretamente. Tudo passa por funções
-- SECURITY DEFINER que conferem quem está chamando.
--
--   anon (o celular do funcionário): só ativar o aparelho, ver a hora do servidor e, com o
--     token do aparelho, marcar e ver as próprias marcações. O CPF vem do token, nunca do celular.
--   authenticated (login do Supabase Auth): só enxerga alguma coisa se estiver na tabela
--     administrador E tiver entrado com o segundo fator (autenticador TOTP: aal2 no JWT).
--     Só com a senha (aal1) não vê nada. Admin lê as tabelas (RLS), cadastra funcionário e faz
--     tratamentos pelas funções admin_*, que gravam o nome dele como autor.
--
-- O primeiro administrador é cadastrado à mão, no SQL Editor:
--   insert into administrador (user_id, nome) values ('<uuid do usuário em Authentication>', 'Fabricio');

-- ---------------------------------------------------------------------------
-- Aparelhos e códigos de ativação
-- ---------------------------------------------------------------------------

create table administrador (
  user_id uuid primary key,
  nome text not null check (length(btrim(nome)) > 0),
  criado_em timestamptz not null default now()
);

create table aparelho (
  id bigint generated always as identity primary key,
  funcionario_id bigint not null references funcionario (id),
  token_hash text not null unique,
  descricao text,
  criado_em timestamptz not null default clock_timestamp(),
  revogado_em timestamptz
);

create index aparelho_funcionario on aparelho (funcionario_id) where revogado_em is null;

create table codigo_ativacao (
  id bigint generated always as identity primary key,
  funcionario_id bigint not null references funcionario (id),
  codigo_hash text not null unique,
  expira_em timestamptz not null,
  usado_em timestamptz,
  tentativas integer not null default 0,
  criado_por text not null,
  criado_em timestamptz not null default clock_timestamp()
);

-- Cada vez que o app conversa com o servidor, registra a hora do servidor. O celular guarda o id
-- e conta o tempo a partir dali no relógio monotônico (performance.now), que não muda quando
-- alguém mexe na hora do aparelho.
create table sincronizacao (
  id bigint generated always as identity primary key,
  aparelho_id bigint not null references aparelho (id),
  dh timestamptz not null default clock_timestamp()
);

create index sincronizacao_aparelho_dh on sincronizacao (aparelho_id, dh);

-- Tentativas de ativação que falharam (código inexistente, vencido ou CPF errado), para frear
-- quem tenta adivinhar códigos.
create table falha_ativacao (
  id bigint generated always as identity primary key,
  dh timestamptz not null default clock_timestamp()
);

create index falha_ativacao_dh on falha_ativacao (dh);

create function sha256_hex(p text) returns text
language sql immutable as $$
  select encode(sha256(convert_to(p, 'UTF8')), 'hex')
$$;

-- Código curto para digitar no celular: 6 caracteres sem 0/O, 1/I/L. Ex.: K7Q-4M2.
create function novo_codigo_ativacao() returns text
language plpgsql volatile as $$
declare
  alfabeto constant text := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  b bytea := uuid_send(gen_random_uuid());
  r text := '';
begin
  for i in 0..5 loop
    r := r || substr(alfabeto, get_byte(b, i) % length(alfabeto) + 1, 1);
  end loop;
  return substr(r, 1, 3) || '-' || substr(r, 4, 3);
end
$$;

create function normalizar_codigo(p text) returns text
language sql immutable as $$
  select upper(regexp_replace(coalesce(p, ''), '[^0-9A-Za-z]', '', 'g'))
$$;

create function aparelho_do_token(p_token text) returns aparelho
language plpgsql stable as $$
declare
  v aparelho;
begin
  select * into v from aparelho
  where token_hash = sha256_hex(coalesce(p_token, '')) and revogado_em is null;
  if not found then
    raise exception 'Aparelho não autorizado' using errcode = 'P0011';
  end if;
  return v;
end
$$;

create function funcionario_do_token(p_token text) returns funcionario
language plpgsql stable as $$
declare
  v funcionario;
begin
  select f.* into v
  from aparelho a join funcionario f on f.id = a.funcionario_id
  where a.token_hash = sha256_hex(coalesce(p_token, '')) and a.revogado_em is null;
  if not found then
    raise exception 'Aparelho não autorizado' using errcode = 'P0011';
  end if;
  return v;
end
$$;

-- ---------------------------------------------------------------------------
-- Funções do celular (anon)
-- ---------------------------------------------------------------------------

create function hora_servidor() returns timestamptz
language sql volatile as $$
  select clock_timestamp()
$$;

-- Devolve o token do aparelho, ou null se código/CPF não conferem (sem dizer qual dos dois).
-- Cinco CPFs errados para o mesmo código invalidam o código.
create function ativar_aparelho(p_codigo text, p_cpf text, p_descricao text default null)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c_max_falhas constant integer := 30;                  -- por 15 min, somando todo mundo
  c codigo_ativacao;
  f funcionario;
  v_token text;
begin
  -- Freio contra quem tenta adivinhar códigos: muitas falhas recentes travam a ativação por
  -- alguns minutos para todos. O escritório gera outro código se precisar.
  delete from falha_ativacao where dh < clock_timestamp() - interval '1 day';
  if (select count(*) from falha_ativacao where dh > clock_timestamp() - interval '15 minutes') >= c_max_falhas then
    return null;
  end if;

  select * into c from codigo_ativacao
  where codigo_hash = sha256_hex(normalizar_codigo(p_codigo)) for update;
  if not found or c.usado_em is not null or c.expira_em < clock_timestamp() or c.tentativas >= 5 then
    insert into falha_ativacao default values;
    return null;
  end if;

  select * into f from funcionario where id = c.funcionario_id;
  if f.cpf <> regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g') or not f.ativo then
    update codigo_ativacao set tentativas = tentativas + 1 where id = c.id;
    insert into falha_ativacao default values;
    return null;
  end if;

  update codigo_ativacao set usado_em = clock_timestamp() where id = c.id;
  -- Um aparelho por funcionário: ativar um novo desliga o anterior.
  update aparelho set revogado_em = clock_timestamp() where funcionario_id = f.id and revogado_em is null;

  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into aparelho (funcionario_id, token_hash, descricao)
  values (f.id, sha256_hex(v_token), left(p_descricao, 200));
  return v_token;
end
$$;

create function sincronizar(p_token text)
returns table (sinc_id bigint, dh timestamptz)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a aparelho := aparelho_do_token(p_token);
begin
  delete from sincronizacao x where x.aparelho_id = a.id and x.dh < clock_timestamp() - interval '30 days';
  return query insert into sincronizacao (aparelho_id) values (a.id) returning sincronizacao.id, sincronizacao.dh;
end
$$;

-- O que o celular recebe de volta: só o que vai no comprovante. Os alertas ficam para o
-- escritório (quem tenta fraudar não fica sabendo o que foi detectado).
create function marcar(
  p_token text,
  p_id_idempotencia uuid,
  p_online boolean default true,
  p_dh_dispositivo timestamptz default null,
  p_latitude numeric default null,
  p_longitude numeric default null,
  p_precisao_m numeric default null,
  p_desvio_ms bigint default null,
  p_dh_envio_dispositivo timestamptz default null,
  p_sinc_id bigint default null,
  p_ms_desde_sinc bigint default null
) returns table (
  nsr bigint, dh_marcacao timestamptz, online boolean, hash text,
  latitude numeric, longitude numeric, precisao_m integer
)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c_max_por_hora constant integer := 60;  -- uma semana sem sinal dá ~30; acima disso é abuso
  a aparelho := aparelho_do_token(p_token);
  f funcionario;
  s sincronizacao;
  m marcacao;
  v_ref timestamptz;
  v_estimada timestamptz;
  v_extra text[] := '{}';
begin
  select * into f from funcionario x where x.id = a.funcionario_id;

  if (select count(*) from marcacao x where x.funcionario_id = f.id
      and x.dh_gravacao > clock_timestamp() - interval '1 hour') >= c_max_por_hora
     and not exists (select 1 from marcacao x where x.id_idempotencia = p_id_idempotencia) then
    raise exception 'Muitas marcações em pouco tempo' using errcode = 'P0013';
  end if;

  if not p_online then
    if p_sinc_id is not null then
      select * into s from sincronizacao x where x.id = p_sinc_id and x.aparelho_id = a.id;
      if found and p_ms_desde_sinc >= 0 then
        v_ref := s.dh + make_interval(secs => p_ms_desde_sinc / 1000.0);
      else
        v_extra := array_append(v_extra, 'referência de tempo inválida');
      end if;
    end if;

    -- Se o aparelho conversou com o servidor depois da hora que diz ter marcado (e não foi agora,
    -- no envio), ele tinha sinal e não mandou: suspeito.
    v_estimada := coalesce(v_ref, p_dh_dispositivo + make_interval(secs => coalesce(p_desvio_ms, 0) / 1000.0));
    if v_estimada is not null and exists (
      select 1 from sincronizacao x
      where x.aparelho_id = a.id
        and x.dh > v_estimada + interval '2 minutes'
        and x.dh < clock_timestamp() - interval '5 minutes'
    ) then
      v_extra := array_append(v_extra, 'tinha sinal e não enviou');
    end if;
  end if;

  m := registrar_marcacao(
    p_cpf => f.cpf, p_id_idempotencia => p_id_idempotencia, p_dh_dispositivo => p_dh_dispositivo,
    p_online => p_online, p_latitude => p_latitude, p_longitude => p_longitude, p_precisao_m => p_precisao_m,
    p_desvio_ms => p_desvio_ms, p_dh_envio_dispositivo => p_dh_envio_dispositivo,
    p_dh_referencia => v_ref, p_alertas_extra => v_extra);
  -- O id de idempotência de outra pessoa não pode devolver a marcação dela.
  if m.funcionario_id <> f.id then
    raise exception 'Identificador de marcação já usado' using errcode = 'P0012';
  end if;
  return query select m.nsr, m.dh_marcacao, m.online, m.hash, m.latitude, m.longitude, m.precisao_m;
end
$$;

create function meu_cadastro(p_token text)
returns table (nome text, estabelecimento text)
language sql stable security definer set search_path = public, pg_temp as $$
  select f.nome, e.nome
  from funcionario f join estabelecimento e on e.id = f.estabelecimento_id
  where f.id = (funcionario_do_token(p_token)).id
$$;

create function minhas_marcacoes(p_token text, p_de date, p_ate date)
returns table (dh timestamptz, origem text, nsr bigint, tratamento_id bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  f funcionario := funcionario_do_token(p_token);
begin
  if p_de is null or p_ate is null or p_ate < p_de or p_ate - p_de > 400 then
    raise exception 'Período inválido (máximo 400 dias)' using errcode = 'P0014';
  end if;
  return query select * from marcacoes_efetivas(f.id, p_de, p_ate);
end
$$;

-- Desligar o funcionário desliga o aparelho e invalida códigos pendentes, na mesma hora.
create function desligar_acessos() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.ativo and not new.ativo then
    update aparelho set revogado_em = clock_timestamp() where funcionario_id = new.id and revogado_em is null;
    delete from codigo_ativacao where funcionario_id = new.id and usado_em is null;
  end if;
  return new;
end
$$;

create trigger funcionario_desligado after update of ativo on funcionario
  for each row execute function desligar_acessos();

-- ---------------------------------------------------------------------------
-- Funções do administrador (authenticated + tabela administrador)
-- ---------------------------------------------------------------------------

-- aal2 = a sessão passou pelo segundo fator (Supabase Auth MFA).
create function sessao_com_segundo_fator() returns boolean
language sql stable as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
$$;

create function e_admin() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select sessao_com_segundo_fator() and exists (select 1 from administrador where user_id = auth.uid())
$$;

-- Para o painel saber o que mostrar depois da senha: pedir o código do autenticador ou negar.
create function meu_acesso() returns table (situacao text, nome text)
language sql stable security definer set search_path = public, pg_temp as $$
  select
    case
      when a.user_id is null then 'sem_acesso'
      when not sessao_com_segundo_fator() then 'falta_segundo_fator'
      else 'admin'
    end,
    case when sessao_com_segundo_fator() then a.nome end
  from (select 1) x left join administrador a on a.user_id = auth.uid()
$$;

create function admin_atual() returns administrador
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  a administrador;
begin
  select * into a from administrador where user_id = auth.uid();
  if not found then
    raise exception 'Só administrador' using errcode = '42501';
  end if;
  if not sessao_com_segundo_fator() then
    raise exception 'Entre com o segundo fator (autenticador)' using errcode = '42501';
  end if;
  return a;
end
$$;

create function admin_gerar_codigo(p_cpf text)
returns table (codigo text, expira_em timestamptz)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a administrador := admin_atual();
  f funcionario := funcionario_por_cpf(p_cpf);
  v_codigo text;
  v_expira timestamptz := clock_timestamp() + interval '24 hours';
begin
  -- Só vale o código mais novo.
  delete from codigo_ativacao where funcionario_id = f.id and usado_em is null;
  loop
    v_codigo := novo_codigo_ativacao();
    begin
      insert into codigo_ativacao (funcionario_id, codigo_hash, expira_em, criado_por)
      values (f.id, sha256_hex(normalizar_codigo(v_codigo)), v_expira, a.nome);
      exit;
    exception when unique_violation then
      -- colisão rara: sorteia outro
    end;
  end loop;
  return query select v_codigo, v_expira;
end
$$;

create function admin_revogar_aparelho(p_cpf text) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a administrador := admin_atual();
  f funcionario := funcionario_por_cpf(p_cpf);
  n integer;
begin
  update aparelho set revogado_em = clock_timestamp() where funcionario_id = f.id and revogado_em is null;
  get diagnostics n = row_count;
  return n;
end
$$;

create function admin_incluir_marcacao(p_cpf text, p_dh timestamptz, p_motivo text) returns tratamento
language sql security definer set search_path = public, pg_temp as $$
  select * from incluir_marcacao(p_cpf, p_dh, p_motivo, (admin_atual()).nome)
$$;

create function admin_desconsiderar_marcacao(p_estabelecimento_id bigint, p_nsr bigint, p_motivo text) returns tratamento
language sql security definer set search_path = public, pg_temp as $$
  select * from desconsiderar_marcacao(p_estabelecimento_id, p_nsr, p_motivo, (admin_atual()).nome)
$$;

create function admin_anular_tratamento(p_tratamento_id bigint, p_motivo text) returns tratamento
language sql security definer set search_path = public, pg_temp as $$
  select * from anular_tratamento(p_tratamento_id, p_motivo, (admin_atual()).nome)
$$;

create function admin_marcacoes_efetivas(p_funcionario_id bigint, p_de date, p_ate date)
returns table (dh timestamptz, origem text, nsr bigint, tratamento_id bigint)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform admin_atual();
  return query select * from marcacoes_efetivas(p_funcionario_id, p_de, p_ate);
end
$$;

create function admin_verificar_cadeia(p_estabelecimento_id bigint)
returns table (ok boolean, nsr_quebrado bigint, motivo text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform admin_atual();
  return query select * from verificar_cadeia(p_estabelecimento_id);
end
$$;

-- ---------------------------------------------------------------------------
-- Privilégios
-- ---------------------------------------------------------------------------

-- Postgres dá EXECUTE a PUBLIC em toda função nova; aqui nada é público por padrão.
revoke execute on all functions in schema public from public, anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
revoke all on all tables in schema public from public, anon, authenticated;
revoke all on all sequences in schema public from public, anon, authenticated;
alter default privileges in schema public revoke all on tables from public, anon, authenticated;
alter default privileges in schema public revoke all on sequences from public, anon, authenticated;

grant execute on function hora_servidor() to anon, authenticated;
grant execute on function ativar_aparelho(text, text, text) to anon;
grant execute on function sincronizar(text) to anon;
grant execute on function marcar(text, uuid, boolean, timestamptz, numeric, numeric, numeric, bigint, timestamptz, bigint, bigint) to anon;
grant execute on function meu_cadastro(text) to anon;
grant execute on function minhas_marcacoes(text, date, date) to anon;

grant execute on function e_admin() to authenticated;
grant execute on function meu_acesso() to authenticated;
grant execute on function admin_gerar_codigo(text) to authenticated;
grant execute on function admin_revogar_aparelho(text) to authenticated;
grant execute on function admin_incluir_marcacao(text, timestamptz, text) to authenticated;
grant execute on function admin_desconsiderar_marcacao(bigint, bigint, text) to authenticated;
grant execute on function admin_anular_tratamento(bigint, text) to authenticated;
grant execute on function admin_marcacoes_efetivas(bigint, date, date) to authenticated;
grant execute on function admin_verificar_cadeia(bigint) to authenticated;

-- Leitura do painel: só admin, via RLS.
grant select on estabelecimento, funcionario, marcacao, tratamento, administrador to authenticated;
grant select (id, funcionario_id, descricao, criado_em, revogado_em) on aparelho to authenticated;
-- Cadastro de funcionário pelo painel.
grant insert (estabelecimento_id, cpf, nome, pode_marcar_sem_sinal) on funcionario to authenticated;
grant update (nome, ativo, pode_marcar_sem_sinal) on funcionario to authenticated;

-- ---------------------------------------------------------------------------
-- Row Level Security em todas as tabelas
-- ---------------------------------------------------------------------------

alter table estabelecimento enable row level security;
alter table funcionario enable row level security;
alter table marcacao enable row level security;
alter table tratamento enable row level security;
alter table administrador enable row level security;
alter table aparelho enable row level security;
alter table codigo_ativacao enable row level security;
alter table sincronizacao enable row level security;
alter table falha_ativacao enable row level security;

do $$
begin
  if to_regclass('public._migracoes') is not null then
    execute 'alter table _migracoes enable row level security';
  end if;
end
$$;

create policy admin_le on estabelecimento for select to authenticated using (e_admin());
create policy admin_le on funcionario for select to authenticated using (e_admin());
create policy admin_cadastra on funcionario for insert to authenticated with check (e_admin());
create policy admin_altera on funcionario for update to authenticated using (e_admin()) with check (e_admin());
create policy admin_le on marcacao for select to authenticated using (e_admin());
create policy admin_le on tratamento for select to authenticated using (e_admin());
create policy admin_le on aparelho for select to authenticated using (e_admin());
create policy proprio on administrador for select to authenticated using (user_id = auth.uid() and e_admin());
-- codigo_ativacao: sem policy, ninguém de fora lê (nem o hash).
