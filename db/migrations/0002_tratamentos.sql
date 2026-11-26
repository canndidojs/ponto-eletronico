create table tratamento (
  id bigint generated always as identity primary key,
  funcionario_id bigint not null references funcionario (id),
  tipo text not null check (tipo in ('inclusao', 'desconsiderar', 'anular')),
  dh_incluida timestamptz,
  estabelecimento_id bigint,
  nsr_ref bigint,
  tratamento_ref bigint references tratamento (id),
  motivo text not null check (length(btrim(motivo)) >= 5),
  autor text not null check (length(btrim(autor)) > 0),
  criado_em timestamptz not null default clock_timestamp(),
  foreign key (estabelecimento_id, nsr_ref) references marcacao (estabelecimento_id, nsr),
  check (
    (tipo = 'inclusao' and dh_incluida is not null and nsr_ref is null and tratamento_ref is null) or
    (tipo = 'desconsiderar' and dh_incluida is null and nsr_ref is not null and estabelecimento_id is not null and tratamento_ref is null) or
    (tipo = 'anular' and dh_incluida is null and nsr_ref is null and tratamento_ref is not null)
  )
);

create index tratamento_funcionario on tratamento (funcionario_id);

create trigger tratamento_sem_update before update on tratamento
  for each row execute function bloquear_alteracao();
create trigger tratamento_sem_delete before delete on tratamento
  for each row execute function bloquear_alteracao();
create trigger tratamento_sem_truncate before truncate on tratamento
  for each statement execute function bloquear_alteracao();

create function tratamento_ativo(p_id bigint) returns boolean
language sql stable as $$
  select not exists (select 1 from tratamento a where a.tipo = 'anular' and a.tratamento_ref = p_id)
$$;

create function funcionario_por_cpf(p_cpf text) returns funcionario
language plpgsql stable as $$
declare
  v funcionario;
begin
  select * into v from funcionario where cpf = p_cpf;
  if not found then
    raise exception 'Funcionário não encontrado' using errcode = 'P0002';
  end if;
  return v;
end
$$;

create function incluir_marcacao(p_cpf text, p_dh timestamptz, p_motivo text, p_autor text)
returns tratamento
language plpgsql as $$
declare
  v_func funcionario := funcionario_por_cpf(p_cpf);
  v tratamento;
begin
  if p_dh > clock_timestamp() then
    raise exception 'Não é possível incluir marcação no futuro' using errcode = 'P0004';
  end if;
  insert into tratamento (funcionario_id, tipo, dh_incluida, motivo, autor)
  values (v_func.id, 'inclusao', date_trunc('minute', p_dh), p_motivo, p_autor)
  returning * into v;
  return v;
end
$$;

create function desconsiderar_marcacao(p_estabelecimento_id bigint, p_nsr bigint, p_motivo text, p_autor text)
returns tratamento
language plpgsql as $$
declare
  v_marc marcacao;
  v tratamento;
begin
  -- trava a marcação para que dois "desconsiderar" simultâneos da mesma batida se enfileirem
  select * into v_marc from marcacao where estabelecimento_id = p_estabelecimento_id and nsr = p_nsr for update;
  if not found then
    raise exception 'Marcação não encontrada' using errcode = 'P0005';
  end if;
  if exists (
    select 1 from tratamento t
    where t.tipo = 'desconsiderar' and t.estabelecimento_id = p_estabelecimento_id
      and t.nsr_ref = p_nsr and tratamento_ativo(t.id)
  ) then
    raise exception 'Esta marcação já está desconsiderada' using errcode = 'P0006';
  end if;
  insert into tratamento (funcionario_id, tipo, estabelecimento_id, nsr_ref, motivo, autor)
  values (v_marc.funcionario_id, 'desconsiderar', p_estabelecimento_id, p_nsr, p_motivo, p_autor)
  returning * into v;
  return v;
end
$$;

create function anular_tratamento(p_tratamento_id bigint, p_motivo text, p_autor text)
returns tratamento
language plpgsql as $$
declare
  v_ref tratamento;
  v tratamento;
begin
  select * into v_ref from tratamento where id = p_tratamento_id for update;
  if not found then
    raise exception 'Tratamento não encontrado' using errcode = 'P0007';
  end if;
  if v_ref.tipo = 'anular' then
    raise exception 'Uma anulação não pode ser anulada; registre um novo tratamento' using errcode = 'P0008';
  end if;
  if not tratamento_ativo(v_ref.id) then
    raise exception 'Este tratamento já foi anulado' using errcode = 'P0009';
  end if;
  insert into tratamento (funcionario_id, tipo, tratamento_ref, motivo, autor)
  values (v_ref.funcionario_id, 'anular', v_ref.id, p_motivo, p_autor)
  returning * into v;
  return v;
end
$$;

create function marcacoes_efetivas(p_funcionario_id bigint, p_de date, p_ate date)
returns table (dh timestamptz, origem text, nsr bigint, tratamento_id bigint)
language sql stable as $$
  with fuso as (
    select e.fuso from funcionario f join estabelecimento e on e.id = f.estabelecimento_id
    where f.id = p_funcionario_id
  )
  select m.dh_marcacao, 'original', m.nsr, null::bigint
  from marcacao m, fuso
  where m.funcionario_id = p_funcionario_id
    and (m.dh_marcacao at time zone fuso.fuso)::date between p_de and p_ate
    and not exists (
      select 1 from tratamento t
      where t.tipo = 'desconsiderar' and t.estabelecimento_id = m.estabelecimento_id
        and t.nsr_ref = m.nsr and tratamento_ativo(t.id)
    )
  union all
  select t.dh_incluida, 'inclusao', null::bigint, t.id
  from tratamento t, fuso
  where t.funcionario_id = p_funcionario_id and t.tipo = 'inclusao'
    and (t.dh_incluida at time zone fuso.fuso)::date between p_de and p_ate
    and tratamento_ativo(t.id)
  order by 1
$$;
