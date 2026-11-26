create table estabelecimento (
  id bigint generated always as identity primary key,
  nome text not null,
  fuso text not null default 'America/Sao_Paulo',
  ultimo_nsr bigint not null default 0,
  ultimo_hash text not null default repeat('0', 64),
  criado_em timestamptz not null default now()
);

create table funcionario (
  id bigint generated always as identity primary key,
  estabelecimento_id bigint not null references estabelecimento (id),
  cpf char(11) not null unique check (cpf ~ '^[0-9]{11}$'),
  nome text not null,
  ativo boolean not null default true,
  criado_em timestamptz not null default now()
);

create table marcacao (
  estabelecimento_id bigint not null references estabelecimento (id),
  nsr bigint not null check (nsr > 0),
  funcionario_id bigint not null references funcionario (id),
  cpf char(11) not null,
  dh_marcacao timestamptz not null,
  dh_gravacao timestamptz not null,
  dh_dispositivo timestamptz,
  online boolean not null default true,
  id_idempotencia uuid not null unique,
  hash_anterior text not null,
  hash text not null,
  primary key (estabelecimento_id, nsr)
);

create index marcacao_funcionario_dh on marcacao (funcionario_id, dh_marcacao);

create function utc_iso(t timestamptz) returns text
language sql immutable as $$
  select to_char(t at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
$$;

create function hash_marcacao(
  p_nsr bigint, p_cpf text, p_dh timestamptz, p_online boolean, p_hash_anterior text
) returns text
language sql immutable as $$
  select encode(
    sha256(convert_to(concat_ws('|', p_nsr, p_cpf, utc_iso(p_dh), case when p_online then '1' else '0' end, p_hash_anterior), 'UTF8')),
    'hex'
  )
$$;

create function bloquear_alteracao() returns trigger
language plpgsql as $$
begin
  raise exception 'Marcações não podem ser alteradas nem apagadas (tabela %). Use um tratamento.', tg_table_name
    using errcode = 'P0001';
end
$$;

create trigger marcacao_sem_update before update on marcacao
  for each row execute function bloquear_alteracao();
create trigger marcacao_sem_delete before delete on marcacao
  for each row execute function bloquear_alteracao();
create trigger marcacao_sem_truncate before truncate on marcacao
  for each statement execute function bloquear_alteracao();

create function registrar_marcacao(
  p_cpf text,
  p_id_idempotencia uuid,
  p_dh_dispositivo timestamptz default null,
  p_online boolean default true
) returns marcacao
language plpgsql as $$
declare
  v_func funcionario;
  v_est estabelecimento;
  v_existente marcacao;
  v_nova marcacao;
  v_agora timestamptz;
begin
  select * into v_existente from marcacao where id_idempotencia = p_id_idempotencia;
  if found then
    return v_existente;
  end if;

  select * into v_func from funcionario where cpf = p_cpf;
  if not found then
    raise exception 'Funcionário não encontrado' using errcode = 'P0002';
  end if;
  if not v_func.ativo then
    raise exception 'Funcionário inativo' using errcode = 'P0003';
  end if;

  select * into v_est from estabelecimento where id = v_func.estabelecimento_id for update;

  v_agora := date_trunc('second', clock_timestamp());

  v_nova.estabelecimento_id := v_est.id;
  v_nova.nsr := v_est.ultimo_nsr + 1;
  v_nova.funcionario_id := v_func.id;
  v_nova.cpf := v_func.cpf;
  v_nova.dh_marcacao := v_agora;
  v_nova.dh_gravacao := clock_timestamp();
  v_nova.dh_dispositivo := p_dh_dispositivo;
  v_nova.online := p_online;
  v_nova.id_idempotencia := p_id_idempotencia;
  v_nova.hash_anterior := v_est.ultimo_hash;
  v_nova.hash := hash_marcacao(v_nova.nsr, v_nova.cpf, v_nova.dh_marcacao, v_nova.online, v_nova.hash_anterior);

  insert into marcacao values (v_nova.*);
  update estabelecimento set ultimo_nsr = v_nova.nsr, ultimo_hash = v_nova.hash where id = v_est.id;

  return v_nova;
end
$$;

create function verificar_cadeia(p_estabelecimento_id bigint)
returns table (ok boolean, nsr_quebrado bigint, motivo text)
language plpgsql stable as $$
declare
  m marcacao;
  v_esperado_nsr bigint := 1;
  v_hash_anterior text := repeat('0', 64);
begin
  for m in select * from marcacao where estabelecimento_id = p_estabelecimento_id order by nsr loop
    if m.nsr <> v_esperado_nsr then
      return query select false, v_esperado_nsr, 'NSR faltando ou fora de ordem';
      return;
    end if;
    if m.hash_anterior <> v_hash_anterior then
      return query select false, m.nsr, 'hash_anterior não confere com a marcação anterior';
      return;
    end if;
    if m.hash <> hash_marcacao(m.nsr, m.cpf, m.dh_marcacao, m.online, m.hash_anterior) then
      return query select false, m.nsr, 'hash não confere com os dados da marcação';
      return;
    end if;
    v_hash_anterior := m.hash;
    v_esperado_nsr := v_esperado_nsr + 1;
  end loop;
  if exists (
    select 1 from estabelecimento e
    where e.id = p_estabelecimento_id
      and (e.ultimo_nsr <> v_esperado_nsr - 1 or e.ultimo_hash <> v_hash_anterior)
  ) then
    return query select false, v_esperado_nsr, 'últimas marcações sumiram ou o estabelecimento foi alterado';
    return;
  end if;
  return query select true, null::bigint, null::text;
end
$$;
