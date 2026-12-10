begin;

create or replace function public.admin_save_team_data(
  p_token text,
  p_team_id uuid,
  p_data jsonb,
  p_expected_updated_at timestamptz default null
)
returns timestamptz
language plpgsql
security definer
set search_path = public, extensions
as $function$
#variable_conflict use_variable
declare
  v_admin json;
  v_role text;
  v_locked_team_id uuid;
  v_current_updated_at timestamptz;
  new_updated_at timestamptz;
begin
  v_admin := public.admin_verify_session(p_token);
  if v_admin is null then
    raise exception '会话已过期，请重新登录';
  end if;

  select a.role into v_role
  from public.admins a
  where a.id = (v_admin->>'id')::uuid;

  if v_role is distinct from 'super' then
    raise exception '只有超级管理员可以管理团队';
  end if;

  if p_team_id is null then
    raise exception '必须指定团队';
  end if;

  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception '团队数据格式不正确';
  end if;

  select t.id into v_locked_team_id
  from public.teams t
  where t.id = p_team_id
  for update;

  if not found then
    raise exception '指定团队不存在';
  end if;

  -- 与团员写入使用同一条 team_data 行锁，避免并发覆盖。
  select d.updated_at into v_current_updated_at
  from public.team_data d
  where d.team_id = p_team_id
  for update;


  if p_expected_updated_at is not null
     and v_current_updated_at is distinct from p_expected_updated_at then
    raise exception '数据已被他人修改，请刷新后重试';
  end if;

  insert into public.team_data_history(team_id, data, source)
  select team_id, data, 'admin'
  from public.team_data
  where team_id = p_team_id;

  perform public.team_data_history_prune(p_team_id);

  insert into public.team_data(team_id, data, updated_at)
  values(p_team_id, p_data, now())
  on conflict(team_id) do update
    set data = excluded.data,
        updated_at = excluded.updated_at
  returning updated_at into new_updated_at;

  perform public.admin_audit(
    v_admin::jsonb,
    'save_team_data',
    jsonb_build_object(
      'team_id', p_team_id,
      'orders',
        case
          when jsonb_typeof(p_data->'orders') = 'array'
            then jsonb_array_length(p_data->'orders')
          else 0
        end,
      'bytes', octet_length(p_data::text)
    )
  );

  return new_updated_at;
end;
$function$;

commit;


