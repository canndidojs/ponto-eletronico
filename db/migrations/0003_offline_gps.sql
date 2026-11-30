-- Marcação sem sinal e localização (GPS).
--
-- Com sinal, a hora continua sendo SEMPRE a do servidor. Sem sinal (p_online = false), o celular
-- guarda a própria hora e o desvio servidor × celular medido na última conexão; o servidor usa
-- dh_dispositivo + desvio, com conferências. A marcação nunca é recusada por causa disso:
-- o que estiver estranho vira um alerta para o escritório conferir.
--
-- O hash passa à versão 2, que cobre todos os campos gravados (localização, horas do celular,
-- desvio, alertas e hora de gravação): mexer em qualquer um quebra a cadeia. As marcações já
-- gravadas continuam na versão 1 e são conferidas com a fórmula antiga.

-- Quem trabalha longe de sinal (motorista, obra no mato) é liberado para marcar sem sinal.
-- Os outros também conseguem (a marcação nunca é recusada), mas entra com alerta.
alter table funcionario add column pode_marcar_sem_sinal boolean not null default false;

alter table marcacao
  add column latitude numeric(9, 6),
  add column longitude numeric(9, 6),
  add column precisao_m integer,
  add column desvio_ms bigint,
  add column dh_envio_dispositivo timestamptz,
  add column alertas text[] not null default '{}',
  add column versao_hash smallint not null default 1,
  add constraint marcacao_local_completo check (
    (latitude is null and longitude is null and precisao_m is null) or
    (latitude between -90 and 90 and longitude between -180 and 180 and precisao_m >= 0)
  ),
  add constraint marcacao_versao_hash check (versao_hash in (1, 2)),
  -- Uma marcação v1 não pode carregar campos novos (eles ficariam fora do hash).
  add constraint marcacao_v1_sem_campos_novos check (
    versao_hash = 2 or (latitude is null and desvio_ms is null and dh_envio_dispositivo is null and alertas = '{}')
  );

alter table marcacao alter column versao_hash set default 2;

-- Para a busca de "lugar com sinal".
create index marcacao_online_lat on marcacao (estabelecimento_id, latitude) where online and latitude is not null;

create function utc_iso_ou_vazio(t timestamptz) returns text
language sql immutable as $$
  select coalesce(utc_iso(t), '')
$$;

create function hash_marcacao_v2(m marcacao) returns text
language sql immutable as $$
  select encode(
    sha256(convert_to(concat_ws('|',
      'v2', m.nsr, m.cpf, utc_iso(m.dh_marcacao), case when m.online then '1' else '0' end,
      coalesce(to_char(m.latitude, 'FM990.000000'), ''),
      coalesce(to_char(m.longitude, 'FM9990.000000'), ''),
      coalesce(m.precisao_m::text, ''),
      utc_iso(m.dh_gravacao),
      utc_iso_ou_vazio(m.dh_dispositivo),
      coalesce(m.desvio_ms::text, ''),
      utc_iso_ou_vazio(m.dh_envio_dispositivo),
      array_to_string(m.alertas, ','),
      m.hash_anterior), 'UTF8')),
    'hex'
  )
$$;

create function hash_da_marcacao(m marcacao) returns text
language sql immutable as $$
  select case m.versao_hash
    when 1 then hash_marcacao(m.nsr, m.cpf, m.dh_marcacao, m.online, m.hash_anterior)
    else hash_marcacao_v2(m)
  end
$$;

drop function registrar_marcacao(text, uuid, timestamptz, boolean);

create function registrar_marcacao(
  p_cpf text,
  p_id_idempotencia uuid,
  p_dh_dispositivo timestamptz default null,
  p_online boolean default true,
  p_latitude numeric default null,
  p_longitude numeric default null,
  p_precisao_m numeric default null,
  p_desvio_ms bigint default null,
  p_dh_envio_dispositivo timestamptz default null,
  -- Hora estimada pelo servidor: última sincronização do aparelho + tempo decorrido no relógio
  -- monotônico do celular (que não muda quando alguém mexe na hora do aparelho).
  p_dh_referencia timestamptz default null,
  p_alertas_extra text[] default '{}'
) returns marcacao
language plpgsql as $$
declare
  -- Tolerâncias das conferências.
  c_futuro constant interval := interval '1 minute';     -- além disso, a hora do celular está no futuro
  c_relogio constant bigint := 120000;                   -- 2 min: o relógio do celular foi mexido
  c_atraso constant interval := interval '7 days';       -- chegou muito depois de marcada
  -- "Lugar com sinal": pelo menos c_com_sinal_n marcações COM sinal, de qualquer pessoa, num raio
  -- de c_com_sinal_m metros, nos últimos 30 dias. Só conta posição com boa precisão.
  c_com_sinal_n constant integer := 5;
  c_com_sinal_m constant numeric := 150;
  c_precisao_boa constant integer := 100;

  v_func funcionario;
  v_est estabelecimento;
  v_existente marcacao;
  v_nova marcacao;
  v_gravacao timestamptz;
  v_dh timestamptz;
  v_ultima timestamptz;
  v_alertas text[] := coalesce(p_alertas_extra, '{}');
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

  v_gravacao := clock_timestamp();

  if p_online then
    -- Com sinal: hora do servidor, sempre. O que o celular mandar fica só registrado.
    v_dh := date_trunc('second', v_gravacao);
  elsif p_dh_dispositivo is null then
    v_dh := date_trunc('second', v_gravacao);
    v_alertas := array_append(v_alertas, 'sem hora do celular');
  else
    if p_desvio_ms is null then
      v_alertas := array_append(v_alertas, 'sem desvio medido');
    end if;
    v_dh := date_trunc('second', p_dh_dispositivo + make_interval(secs => coalesce(p_desvio_ms, 0) / 1000.0));

    if v_dh > v_gravacao + c_futuro then
      v_alertas := array_append(v_alertas, 'hora no futuro');
      v_dh := date_trunc('second', v_gravacao);
    elsif v_dh > v_gravacao then
      v_dh := date_trunc('second', v_gravacao);
    end if;

    -- Desvio de agora (hora do servidor − hora do celular no envio) comparado com o guardado.
    if p_dh_envio_dispositivo is not null and p_desvio_ms is not null
       and abs((extract(epoch from (v_gravacao - p_dh_envio_dispositivo)) * 1000)::bigint - p_desvio_ms) > c_relogio then
      v_alertas := array_append(v_alertas, 'relógio do celular mudou');
    end if;

    if p_dh_referencia is null then
      v_alertas := array_append(v_alertas, 'sem referência de tempo');
    elsif abs(extract(epoch from (v_dh - p_dh_referencia))) * 1000 > c_relogio then
      v_alertas := array_append(v_alertas, 'hora não bate com o tempo decorrido');
    end if;

    if v_gravacao - v_dh > c_atraso then
      v_alertas := array_append(v_alertas, 'enviada mais de 7 dias depois');
    end if;

    select max(dh_marcacao) into v_ultima from marcacao where funcionario_id = v_func.id;
    if v_ultima is not null and v_dh < v_ultima then
      v_alertas := array_append(v_alertas, 'antes da última marcação');
    end if;
  end if;

  -- Localização: só grava se vier completa e válida. Nunca impede a marcação.
  if p_latitude is not null or p_longitude is not null or p_precisao_m is not null then
    if p_latitude between -90 and 90 and p_longitude between -180 and 180 and p_precisao_m >= 0 then
      v_nova.latitude := round(p_latitude, 6);
      v_nova.longitude := round(p_longitude, 6);
      v_nova.precisao_m := least(round(p_precisao_m), 2147483647)::integer;
    else
      v_alertas := array_append(v_alertas, 'localização inválida');
    end if;
  end if;

  if not p_online then
    if not v_func.pode_marcar_sem_sinal then
      v_alertas := array_append(v_alertas, 'sem sinal sem liberação');
    end if;

    if v_nova.latitude is not null and v_nova.precisao_m <= c_precisao_boa and (
      select count(*) from marcacao x
      where x.online and x.latitude is not null and x.precisao_m <= c_precisao_boa
        and x.estabelecimento_id = v_est.id
        and x.dh_gravacao > v_gravacao - interval '30 days'
        and x.latitude between v_nova.latitude - 0.01 and v_nova.latitude + 0.01
        and power((x.latitude - v_nova.latitude) * 111320, 2)
          + power((x.longitude - v_nova.longitude) * 111320 * cos(radians(v_nova.latitude)), 2)
          <= power(c_com_sinal_m, 2)
    ) >= c_com_sinal_n then
      v_alertas := array_append(v_alertas, 'sem sinal num local com sinal');
    end if;
  end if;

  v_nova.estabelecimento_id := v_est.id;
  v_nova.nsr := v_est.ultimo_nsr + 1;
  v_nova.funcionario_id := v_func.id;
  v_nova.cpf := v_func.cpf;
  v_nova.dh_marcacao := v_dh;
  v_nova.dh_gravacao := v_gravacao;
  v_nova.dh_dispositivo := p_dh_dispositivo;
  v_nova.online := p_online;
  v_nova.id_idempotencia := p_id_idempotencia;
  v_nova.hash_anterior := v_est.ultimo_hash;
  v_nova.desvio_ms := p_desvio_ms;
  v_nova.dh_envio_dispositivo := p_dh_envio_dispositivo;
  v_nova.alertas := v_alertas;
  v_nova.versao_hash := 2;
  v_nova.hash := hash_da_marcacao(v_nova);

  insert into marcacao values (v_nova.*);
  update estabelecimento set ultimo_nsr = v_nova.nsr, ultimo_hash = v_nova.hash where id = v_est.id;

  return v_nova;
end
$$;

create or replace function verificar_cadeia(p_estabelecimento_id bigint)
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
    if m.hash <> hash_da_marcacao(m) then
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
