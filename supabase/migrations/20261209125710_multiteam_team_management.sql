
-- Aoi-system multi-team migration 010
-- Super-admin team listing and creation.
-- Run only after 007, 008 and 009.

begin;

-- ============================================================
-- 1. List all teams for the super administrator.
-- ============================================================

create or replace function public.admin_list_teams(
  p_token text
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
    raise exception '只有超级管理员可以查看团队列表';
  end if;

  return coalesce(
    (
      select json_agg(
        json_build_object(
          'id', t.id,
          'name', t.name,
          'createdAt', t.created_at
        )
        order by t.created_at, t.id
      )
      from public.teams t
    ),
    '[]'::json
  );
end;
$$;


-- ============================================================
-- 2. Create one team.
--    The legacy member_key column is populated only for schema
--    compatibility. It is never returned or used for login.
-- ============================================================

create or replace function public.admin_create_team(
  p_token text,
  p_name text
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
  v_name text;
  v_team_id uuid;
  v_created_at timestamptz;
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
    raise exception '只有超级管理员可以创建团队';
  end if;

  v_name := trim(p_name);

  if v_name is null or length(v_name) = 0 then
    raise exception '团名不能为空';
  end if;

  if length(v_name) > 80 then
    raise exception '团名不能超过 80 个字符';
  end if;

  -- Generate a unique internal compatibility key.
  -- This key is not exposed to clients and cannot authenticate.
  insert into public.teams (name, member_key)
  values (
    v_name,
    encode(extensions.gen_random_bytes(16), 'hex')
  )
  returning id, created_at
    into v_team_id, v_created_at;

  -- Initialize an independent data row for the new team.
  insert into public.team_data (team_id, data, updated_at)
  values (v_team_id, '{}'::jsonb, now());

  perform public.admin_audit(
    v_admin,
    'create_team',
    jsonb_build_object(
      'team_id', v_team_id,
      'name', v_name
    )
  );

  return json_build_object(
    'teamId', v_team_id,
    'name', v_name,
    'createdAt', v_created_at
  );
end;
$$;


-- ============================================================
-- 3. Explicit function permissions.
-- ============================================================

revoke all on function public.admin_list_teams(text)
  from public, anon, authenticated;

revoke all on function public.admin_create_team(text, text)
  from public, anon, authenticated;

grant execute on function public.admin_list_teams(text)
  to anon, authenticated;

grant execute on function public.admin_create_team(text, text)
  to anon, authenticated;

commit;

