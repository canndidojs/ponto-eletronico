-- Gestão pelo painel: cadastrar funcionário, liberar sem sinal, desligar, gerar código,
-- convidar e remover administradores. Tudo sem precisar abrir o banco.
--
-- O painel deixa de gravar direto na tabela funcionario: toda alteração passa por função admin_*,
-- que confere CPF, grava quem fez e quando em registro_admin. O registro não pode ser alterado
-- nem apagado.
--
-- Convidar administrador: o e-mail de convite sai pela Edge Function convidar-admin (ela tem a
-- chave secreta, o navegador nunca). Depois do convite, a própria função chama
-- admin_adicionar_administrador com o login de quem convidou, então o registro mostra o autor.

-- ---------------------------------------------------------------------------
-- Registro do que foi feito no painel
-- ---------------------------------------------------------------------------

create table registro_admin (
  id bigint generated always as identity primary key,
  dh timestamptz not null default clock_timestamp(),
  autor_id uuid not null,
  autor text not null,
  acao text not null,
  alvo text not null
);

create index registro_admin_dh on registro_admin (dh desc);

create function bloquear_registro_admin() returns trigger
language plpgsql as $$
begin
  raise exception 'O registro do painel não pode ser alterado nem apagado';
end
$$;

create trigger registro_admin_imutavel before update or delete on registro_admin
  for each row execute function bloquear_registro_admin();
create trigger registro_admin_sem_truncate before truncate on registro_admin
  for each statement execute function bloquear_registro_admin();

create function registrar_acao(a administrador, p_acao text, p_alvo text) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into registro_admin (autor_id, autor, acao, alvo) values (a.user_id, a.nome, p_acao, p_alvo)
$$;

-- ---------------------------------------------------------------------------
-- CPF e nome
-- ---------------------------------------------------------------------------

create function cpf_valido(p text) returns boolean
language plpgsql immutable as $$
declare
  d int[];
  s int;
  dv1 int;
  dv2 int;
begin
  if p is null or p !~ '^[0-9]{11}$' or p ~ '^(.)\1{10}$' then
    return false;
  end if;
  select array_agg(substr(p, i, 1)::int order by i) into d from generate_series(1, 11) i;
  s := 0;
  for i in 1..9 loop s := s + d[i] * (11 - i); end loop;
  dv1 := (s * 10) % 11 % 10;
  s := 0;
  for i in 1..10 loop s := s + d[i] * (12 - i); end loop;
  dv2 := (s * 10) % 11 % 10;
  return dv1 = d[10] and dv2 = d[11];
end
$$;

create function nome_limpo(p text) returns text
language plpgsql immutable as $$
declare
  n text := regexp_replace(btrim(coalesce(p, '')), '\s+', ' ', 'g');
begin
  if length(n) < 3 or length(n) > 120 then
    raise exception 'Nome deve ter de 3 a 120 letras' using errcode = '22023';
  end if;
  return n;
end
$$;

create function cpf_do_painel(p text) returns text
language plpgsql immutable as $$
declare
  c text := regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g');
begin
  if not cpf_valido(c) then
    raise exception 'CPF inválido' using errcode = '22023';
  end if;
  return c;
end
$$;

-- ---------------------------------------------------------------------------
-- Funcionários
-- ---------------------------------------------------------------------------

-- Lista para a tela Funcionários: cadastro, aparelho ativo, código pendente e última marcação.
create function admin_funcionarios()
returns table (
  id bigint, cpf text, nome text, ativo boolean, pode_marcar_sem_sinal boolean, criado_em timestamptz,
  aparelho_descricao text, aparelho_desde timestamptz, codigo_expira_em timestamptz, ultima_marcacao timestamptz
)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform admin_atual();
  return query
    select f.id, f.cpf::text, f.nome, f.ativo, f.pode_marcar_sem_sinal, f.criado_em,
      ap.descricao, ap.criado_em,
      (select max(c.expira_em) from codigo_ativacao c
        where c.funcionario_id = f.id and c.usado_em is null and c.expira_em > clock_timestamp()),
      (select max(m.dh_marcacao) from marcacao m where m.funcionario_id = f.id)
    from funcionario f
    left join lateral (
      select a.descricao, a.criado_em from aparelho a
      where a.funcionario_id = f.id and a.revogado_em is null
      order by a.criado_em desc limit 1
    ) ap on true
    order by f.nome;
end
$$;

create function admin_cadastrar_funcionario(p_cpf text, p_nome text, p_pode_marcar_sem_sinal boolean default false)
returns funcionario
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a administrador := admin_atual();
  v_cpf text := cpf_do_painel(p_cpf);
  v_nome text := nome_limpo(p_nome);
  v_est bigint;
  f funcionario;
begin
  -- Hoje há um estabelecimento só. Se um dia houver mais, esta função passa a receber qual.
  if (select count(*) from estabelecimento) <> 1 then
    raise exception 'Cadastre o estabelecimento antes (ou escolha qual, se houver mais de um)' using errcode = '22023';
  end if;
  select e.id into v_est from estabelecimento e;
  if exists (select 1 from funcionario x where x.cpf = v_cpf) then
    raise exception 'Já existe funcionário com este CPF' using errcode = '23505';
  end if;
  insert into funcionario (estabelecimento_id, cpf, nome, pode_marcar_sem_sinal)
  values (v_est, v_cpf, v_nome, coalesce(p_pode_marcar_sem_sinal, false))
  returning * into f;
  perform registrar_acao(a, 'cadastrou funcionário', f.nome);
  return f;
end
$$;

-- Muda nome, ativo (desligar/reativar) e liberação de marcar sem sinal. Nulo = não muda.
create function admin_alterar_funcionario(
  p_cpf text, p_nome text default null, p_ativo boolean default null, p_pode_marcar_sem_sinal boolean default null
) returns funcionario
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a administrador := admin_atual();
  f funcionario := funcionario_por_cpf(cpf_do_painel(p_cpf));
  v_nome text := case when p_nome is null then f.nome else nome_limpo(p_nome) end;
  novo funcionario;
begin
  update funcionario set
    nome = v_nome,
    ativo = coalesce(p_ativo, ativo),
    pode_marcar_sem_sinal = coalesce(p_pode_marcar_sem_sinal, pode_marcar_sem_sinal)
  where id = f.id
  returning * into novo;

  if novo.nome <> f.nome then
    perform registrar_acao(a, 'mudou o nome de funcionário', f.nome || ' → ' || novo.nome);
  end if;
  if novo.ativo <> f.ativo then
    perform registrar_acao(a, case when novo.ativo then 'reativou funcionário' else 'desligou funcionário' end, novo.nome);
  end if;
  if novo.pode_marcar_sem_sinal <> f.pode_marcar_sem_sinal then
    perform registrar_acao(a,
      case when novo.pode_marcar_sem_sinal then 'liberou marcar sem sinal' else 'tirou a liberação de marcar sem sinal' end,
      novo.nome);
  end if;
  return novo;
end
$$;

-- As duas de 0004, agora gravando no registro (o código em si nunca é gravado).
create or replace function admin_gerar_codigo(p_cpf text)
returns table (codigo text, expira_em timestamptz)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a administrador := admin_atual();
  f funcionario := funcionario_por_cpf(p_cpf);
  v_codigo text;
  v_expira timestamptz := clock_timestamp() + interval '24 hours';
begin
  if not f.ativo then
    raise exception 'Funcionário desligado. Reative antes de gerar o código.' using errcode = '22023';
  end if;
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
  perform registrar_acao(a, 'gerou código de ativação', f.nome);
  return query select v_codigo, v_expira;
end
$$;

create or replace function admin_revogar_aparelho(p_cpf text) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a administrador := admin_atual();
  f funcionario := funcionario_por_cpf(p_cpf);
  n integer;
begin
  update aparelho set revogado_em = clock_timestamp() where funcionario_id = f.id and revogado_em is null;
  get diagnostics n = row_count;
  if n > 0 then
    perform registrar_acao(a, 'revogou aparelho', f.nome);
  end if;
  return n;
end
$$;

-- ---------------------------------------------------------------------------
-- Administradores
-- ---------------------------------------------------------------------------

create function admin_administradores()
returns table (user_id uuid, nome text, email text, autenticador boolean, criado_em timestamptz, eu boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform admin_atual();
  return query
    select ad.user_id, ad.nome, u.email::text,
      exists (select 1 from auth.mfa_factors mf where mf.user_id = ad.user_id and mf.status::text = 'verified'),
      ad.criado_em, ad.user_id = auth.uid()
    from administrador ad
    left join auth.users u on u.id = ad.user_id
    order by ad.nome;
end
$$;

-- Dá acesso ao painel para um login que já existe no Supabase Auth (a Edge Function cria o login
-- mandando o convite e depois chama esta função com o JWT de quem convidou).
create function admin_adicionar_administrador(p_email text, p_nome text) returns administrador
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a administrador := admin_atual();
  v_nome text := nome_limpo(p_nome);
  v_id uuid;
  novo administrador;
begin
  select u.id into v_id from auth.users u where lower(u.email) = lower(btrim(p_email));
  if v_id is null then
    raise exception 'Login não encontrado. Mande o convite primeiro.' using errcode = 'P0002';
  end if;
  if exists (select 1 from administrador x where x.user_id = v_id) then
    raise exception 'Esta pessoa já é administradora' using errcode = '23505';
  end if;
  insert into administrador (user_id, nome) values (v_id, v_nome) returning * into novo;
  perform registrar_acao(a, 'deu acesso ao painel', v_nome);
  return novo;
end
$$;

-- Tira o acesso. Ninguém tira o próprio acesso (outro admin precisa fazer), então sempre sobra
-- pelo menos um. A trava evita que dois admins se removam ao mesmo tempo.
create function admin_remover_administrador(p_user_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a administrador := admin_atual();
  alvo administrador;
begin
  perform 1 from administrador for update;
  if p_user_id = a.user_id then
    raise exception 'Você não pode tirar o próprio acesso. Peça para outro administrador.' using errcode = '22023';
  end if;
  select * into alvo from administrador where user_id = p_user_id;
  if not found then
    raise exception 'Administrador não encontrado' using errcode = 'P0002';
  end if;
  if (select count(*) from administrador) <= 1 then
    raise exception 'Precisa sobrar pelo menos um administrador' using errcode = '22023';
  end if;
  delete from administrador where user_id = p_user_id;
  perform registrar_acao(a, 'tirou o acesso ao painel', alvo.nome);
end
$$;

-- ---------------------------------------------------------------------------
-- Privilégios
-- ---------------------------------------------------------------------------

-- 0004 já tira o EXECUTE padrão de funções novas; aqui reforça função por função.
revoke execute on function
  bloquear_registro_admin(), registrar_acao(administrador, text, text),
  cpf_valido(text), nome_limpo(text), cpf_do_painel(text),
  admin_funcionarios(), admin_cadastrar_funcionario(text, text, boolean),
  admin_alterar_funcionario(text, text, boolean, boolean),
  admin_administradores(), admin_adicionar_administrador(text, text), admin_remover_administrador(uuid)
from public, anon, authenticated;

grant execute on function admin_funcionarios() to authenticated;
grant execute on function admin_cadastrar_funcionario(text, text, boolean) to authenticated;
grant execute on function admin_alterar_funcionario(text, text, boolean, boolean) to authenticated;
grant execute on function admin_gerar_codigo(text) to authenticated;
grant execute on function admin_revogar_aparelho(text) to authenticated;
grant execute on function admin_administradores() to authenticated;
grant execute on function admin_adicionar_administrador(text, text) to authenticated;
grant execute on function admin_remover_administrador(uuid) to authenticated;

-- O painel não grava mais direto em funcionario: só pelas funções acima (que registram quem fez).
revoke insert, update on funcionario from authenticated;
drop policy admin_cadastra on funcionario;
drop policy admin_altera on funcionario;

alter table registro_admin enable row level security;
grant select on registro_admin to authenticated;
create policy admin_le on registro_admin for select to authenticated using (e_admin());
