
-- Aoi-system multi-team migration 008
-- Super-admin team-scoped read/write RPCs.
-- Run only after 007-multiteam-schema.sql.

begin;

-- ============================================================
-- 1. Disable old single-team RPC entry points.
-- ============================================================

revoke all on function public.admin_get_team_data(text)
  from public, anon, authenticated;

revoke all on function public.admin_save_team_data(text, jsonb, timestamptz)
  from public, anon, authenticated;


-- ============================================================
-- 2. Read one explicitly selected team.
-- ============================================================

create or replace function public.admin_get_team_data(
  p_token text,
  p_team_id uuid
)
returns json
language plpgsql
security definer
set search_path = public, extensions
as $$
#variable_conflict use_variable
declare
  v_admin json;
  v_role text;
  v_row record;
begin
  v_admin := public.admin_verify_session(p_token);

  if v_admin is null then
    raise exception '会话已过期，请重新登录';
  end if;

  if p_team_id is null then
    raise exception '必须指定团队';
  end if;

  select a.role
    into v_role
    from public.admins a
    where a.id = (v_admin->>'id')::uuid;

  if v_role is distinct from 'super' then
    raise exception '只有超级管理员可以管理团队';
  end if;

  select
    t.id,
    t.name,
    d.data,
    d.updated_at
  into v_row
  from public.teams t
  left join public.team_data d on d.team_id = t.id
  where t.id = p_team_id;

  if not found then
    raise exception '指定团队不存在';
  end if;

  return json_build_object(
    'teamId', v_row.id,
    'name', v_row.name,
    'data', coalesce(v_row.data, '{}'::jsonb),
    'updatedAt', v_row.updated_at
  );
end;
$$;


-- ============================================================
-- 3. Save one explicitly selected team.
--    Preserve optimistic locking, snapshots and audit.
-- ============================================================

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
as $$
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

  select a.role
    into v_role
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

  -- Lock the team row first.
  -- This also serializes first-time saves when team_data has no row yet.
  select t.id
    into v_locked_team_id
    from public.teams t
    where t.id = p_team_id
    for update;

  if not found then
    raise exception '指定团队不存在';
  end if;

  -- Read the current version after obtaining the team lock.
  select d.updated_at
    into v_current_updated_at
    from public.team_data d
    where d.team_id = p_team_id;

  if p_expected_updated_at is not null
     and v_current_updated_at is distinct from p_expected_updated_at then
    raise exception '数据已被他人修改，请刷新后重试';
  end if;

  -- Archive the previous version, if one exists.
  insert into public.team_data_history (team_id, data, source)
  select team_id, data, 'admin'
    from public.team_data
    where team_id = p_team_id;

  perform public.team_data_history_prune(p_team_id);

  insert into public.team_data (team_id, data, updated_at)
  values (p_team_id, p_data, now())
  on conflict (team_id) do update
    set data = excluded.data,
        updated_at = excluded.updated_at
  returning updated_at into new_updated_at;

  perform public.admin_audit(
    v_admin,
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
$$;


-- ============================================================
-- 4. Explicit function permissions.
-- ============================================================

revoke all on function public.admin_get_team_data(text, uuid)
  from public, anon, authenticated;

revoke all on function public.admin_save_team_data(text, uuid, jsonb, timestamptz)
  from public, anon, authenticated;

grant execute on function public.admin_get_team_data(text, uuid)
  to anon, authenticated;

grant execute on function public.admin_save_team_data(text, uuid, jsonb, timestamptz)
  to anon, authenticated;


commit;

