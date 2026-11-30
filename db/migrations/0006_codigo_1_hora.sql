-- Código de ativação passa a valer 1 hora (antes: 24 horas). Quanto menos tempo o código fica
-- valendo, menos chance de alguém usar um código vazado (print de WhatsApp, papel esquecido).
-- Se o funcionário não ativar a tempo, o admin gera outro.

-- Códigos já gerados e ainda não usados também passam a vencer 1 hora depois de criados.
update codigo_ativacao set expira_em = least(expira_em, criado_em + interval '1 hour') where usado_em is null;

create or replace function admin_gerar_codigo(p_cpf text)
returns table (codigo text, expira_em timestamptz)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a administrador := admin_atual();
  f funcionario := funcionario_por_cpf(p_cpf);
  v_codigo text;
  v_expira timestamptz := clock_timestamp() + interval '1 hour';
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
