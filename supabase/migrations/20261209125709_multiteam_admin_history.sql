
-- Aoi-system multi-team migration 009
-- Super-admin team-scoped history and team rename RPCs.
-- Run only after 007 and 008.

begin;

-- ============================================================
-- 1. Disable old single-team RPC signatures.
-- ============================================================

revoke all on function public.admin_list_team_data_history(text, integer)
  from public, anon, authenticated;

revoke all on function public.admin_get_team_data_history(text, bigint)
  from public, anon, authenticated;

revoke all on function public.admin_rename_team(text, text)
  from public, anon, authenticated;


-- ============================================================
-- 2. List history snapshots for one selected team.
-- ============================================================

create or replace function public.admin_list_team_data_history(
  p_token text,
  p_team_id uuid,
  p_limit integer default 20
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

  if p_team_id is null then
    raise exception '必须指定团队';
  end if;

  select a.role
    into v_role
    from public.admins a
    where a.id = (v_admin->>'id')::uuid;

  if v_role is distinct from 'super' then
    raise exception '只有超级管理员可以查看团队历史记录';
  end if;

  if not exists (
    select 1 from public.teams where id = p_team_id
  ) then
    raise exception '指定团队不存在';
  end if;

  return coalesce(
    (
      select json_agg(row_to_json(x) order by x."savedAt" desc, x.id desc)
      from (
        select
          h.id,
          h.source,
          h.saved_at as "savedAt",
          case
            when jsonb_typeof(h.data -> 'orders') = 'array'
              then jsonb_array_length(h.data -> 'orders')
            else 0
          end as "ordersCount",
          octet_length(h.data::text) as "bytes"
        from public.team_data_history h
        where h.team_id = p_team_id
        order by h.saved_at desc, h.id desc
        limit greatest(coalesce(p_limit, 20), 1)
      ) x
    ),
    '[]'::json
  );
end;
$$;


-- ============================================================
-- 3. Read one snapshot, verifying both snapshot ID and team ID.
-- ============================================================

create or replace function public.admin_get_team_data_history(
  p_token text,
  p_team_id uuid,
  p_id bigint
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
  v_row public.team_data_history%rowtype;
begin
  v_admin := public.admin_verify_session(p_token);

  if v_admin is null then
    raise exception '会话已过期，请重新登录';
  end if;

  if p_team_id is null then
    raise exception '必须指定团队';
  end if;

  if p_id is null then
    raise exception '必须指定历史快照';
  end if;

  select a.role
    into v_role
    from public.admins a
    where a.id = (v_admin->>'id')::uuid;

  if v_role is distinct from 'super' then
    raise exception '只有超级管理员可以读取团队历史记录';
  end if;

  select *
    into v_row
    from public.team_data_history
    where id = p_id
      and team_id = p_team_id;

  if not found then
    raise exception '指定团队的历史快照不存在';
  end if;

  return json_build_object(
    'teamId', v_row.team_id,
    'data', v_row.data,
    'savedAt', v_row.saved_at,
    'source', v_row.source
  );
end;
$$;


-- ============================================================
-- 4. Rename one explicitly selected team.
-- ============================================================

create or replace function public.admin_rename_team(
  p_token text,
  p_team_id uuid,
  p_name text
)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
#variable_conflict use_variable
declare
  v_admin json;
  v_role text;
  v_name text;
begin
  v_admin := public.admin_verify_session(p_token);

  if v_admin is null then
    raise exception '会话已过期，请重新登录';
  end if;

  if p_team_id is null then
    raise exception '必须指定团队';
  end if;

  v_name := trim(p_name);

  if v_name is null or length(v_name) = 0 then
    raise exception '团名不能为空';
  end if;

  select a.role
    into v_role
    from public.admins a
    where a.id = (v_admin->>'id')::uuid;

  if v_role is distinct from 'super' then
    raise exception '只有超级管理员可以修改团队名称';
  end if;

  update public.teams
    set name = v_name
    where id = p_team_id;

  if not found then
    raise exception '指定团队不存在';
  end if;

  perform public.admin_audit(
    v_admin,
    'rename_team',
    jsonb_build_object(
      'team_id', p_team_id,
      'name', v_name
    )
  );

  return v_name;
end;
$$;


-- ============================================================
-- 5. Explicit function permissions.
-- ============================================================

revoke all on function public.admin_list_team_data_history(text, uuid, integer)
  from public, anon, authenticated;

revoke all on function public.admin_get_team_data_history(text, uuid, bigint)
  from public, anon, authenticated;

revoke all on function public.admin_rename_team(text, uuid, text)
  from public, anon, authenticated;

grant execute on function public.admin_list_team_data_history(text, uuid, integer)
  to anon, authenticated;

grant execute on function public.admin_get_team_data_history(text, uuid, bigint)
  to anon, authenticated;

grant execute on function public.admin_rename_team(text, uuid, text)
  to anon, authenticated;

commit;

