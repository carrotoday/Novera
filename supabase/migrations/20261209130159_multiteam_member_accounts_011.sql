
-- Aoi-system multi-team migration 011
-- Team-scoped member accounts, invitations, CN bindings and review.
-- Run only after 007, 008, 009 and 010.

begin;

-- ============================================================
-- 1. Disable old global/single-team RPC signatures.
-- ============================================================

revoke all on function public.admin_create_member_invite(text, text, text, integer)
  from public, anon, authenticated;

revoke all on function public.admin_list_member_accounts(text)
  from public, anon, authenticated;

revoke all on function public.admin_review_member_account(text, uuid, text, text)
  from public, anon, authenticated;

revoke all on function public.admin_add_member_binding(text, uuid, text, text)
  from public, anon, authenticated;

revoke all on function public.admin_revoke_member_invite(text, uuid)
  from public, anon, authenticated;


-- ============================================================
-- 2. Create an invitation scoped to one team.
-- ============================================================

create or replace function public.admin_create_member_invite(
  p_token text,
  p_team_id uuid,
  p_cn text,
  p_scope_key text,
  p_hours_valid integer default 72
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
  v_code text;
  v_id uuid;
  v_expires_at timestamptz;
begin
  v_admin := public.admin_verify_session(p_token);

  if v_admin is null then
    raise exception '会话已过期，请重新登录';
  end if;

  select a.role into v_role
  from public.admins a
  where a.id = (v_admin->>'id')::uuid;

  if v_role is distinct from 'super' then
    raise exception '仅超级管理员可以生成团员邀请';
  end if;

  if p_team_id is null or not exists (
    select 1 from public.teams where id = p_team_id
  ) then
    raise exception '指定团队不存在';
  end if;

  if p_cn is null or length(trim(p_cn)) not between 1 and 64 then
    raise exception 'CN 长度必须为 1–64 个字符';
  end if;

  if p_scope_key is null or length(trim(p_scope_key)) not between 1 and 120 then
    raise exception '团期名称不能为空，且不能超过 120 个字符';
  end if;

  if coalesce(p_hours_valid, 72) not between 1 and 720 then
    raise exception '邀请有效期必须为 1–720 小时';
  end if;

  v_code := encode(extensions.gen_random_bytes(24), 'hex');
  v_expires_at := now() + make_interval(hours => coalesce(p_hours_valid, 72));

  insert into public.member_invites(
    team_id, token_hash, cn, scope_key, expires_at, created_by
  )
  values (
    p_team_id,
    encode(extensions.digest(v_code, 'sha256'), 'hex'),
    trim(p_cn),
    trim(p_scope_key),
    v_expires_at,
    (v_admin->>'id')::uuid
  )
  returning id into v_id;

  perform public.admin_audit(
    v_admin,
    'member_invite_create',
    jsonb_build_object(
      'team_id', p_team_id,
      'invite_id', v_id,
      'cn', trim(p_cn),
      'scope_key', trim(p_scope_key)
    )
  );

  return json_build_object(
    'id', v_id,
    'teamId', p_team_id,
    'inviteCode', v_code,
    'cn', trim(p_cn),
    'scopeKey', trim(p_scope_key),
    'expiresAt', v_expires_at
  );
end;
$$;


-- ============================================================
-- 3. Claim an invitation.
--    Membership approval is independent for every team.
-- ============================================================

create or replace function public.member_claim_invite(p_invite_code text)
returns json
language plpgsql
security definer
set search_path = public, extensions, auth
as $$
declare
  v_uid uuid;
  v_invite public.member_invites%rowtype;
  v_email text;
  v_membership_status text;
  v_team_name text;
begin
  v_uid := auth.uid();

  if v_uid is null then
    raise exception '请先注册或登录团员账号';
  end if;

  if p_invite_code is null or length(trim(p_invite_code)) <> 48 then
    raise exception '邀请链接无效';
  end if;

  select email into v_email
  from auth.users
  where id = v_uid;

  if v_email is null then
    raise exception '账号邮箱不存在';
  end if;

  select *
    into v_invite
    from public.member_invites
    where token_hash = encode(
      extensions.digest(trim(p_invite_code), 'sha256'),
      'hex'
    )
    for update;

  if not found
     or v_invite.claimed_at is not null
     or v_invite.revoked_at is not null
     or v_invite.expires_at <= now() then
    raise exception '邀请链接已失效、已使用或已撤销';
  end if;

  -- Serialize claims for the same CN and activity within this team.
  perform pg_advisory_xact_lock(
    hashtextextended(
      v_invite.team_id::text || ':' ||
      trim(v_invite.cn) || ':' ||
      trim(v_invite.scope_key),
      0
    )
  );

  -- A CN/activity pair cannot belong to two different accounts
  -- inside the same team.
  if exists (
    select 1
    from public.member_cn_bindings b
    where b.team_id = v_invite.team_id
      and b.cn = trim(v_invite.cn)
      and b.scope_key = trim(v_invite.scope_key)
      and b.user_id <> v_uid
  ) then
    raise exception '该团队的 CN 和团期已绑定其他账号，请联系团长';
  end if;

  -- This table now records account existence only.
  -- Its legacy global status does not grant team access.
  insert into public.member_accounts(user_id, status)
  values (v_uid, 'pending')
  on conflict (user_id) do nothing;

  -- Create an independent membership for this team.
  insert into public.member_team_memberships(user_id, team_id, status)
  values (v_uid, v_invite.team_id, 'pending')
  on conflict (user_id, team_id) do nothing;

  select m.status
    into v_membership_status
    from public.member_team_memberships m
    where m.user_id = v_uid
      and m.team_id = v_invite.team_id;

  if v_membership_status in ('rejected', 'disabled') then
    raise exception '你在该团队的申请当前不可用，请联系团长';
  end if;

  insert into public.member_cn_bindings(
    team_id, user_id, cn, scope_key
  )
  values (
    v_invite.team_id,
    v_uid,
    trim(v_invite.cn),
    trim(v_invite.scope_key)
  )
  on conflict (team_id, user_id, cn, scope_key) do nothing;

  update public.member_invites
    set claimed_at = now(),
        claimed_by = v_uid
    where id = v_invite.id;

  select name into v_team_name
  from public.teams
  where id = v_invite.team_id;

  return json_build_object(
    'status', v_membership_status,
    'teamId', v_invite.team_id,
    'teamName', v_team_name,
    'message', '申请已提交，等待该团队审核',
    'cn', v_invite.cn,
    'scopeKey', v_invite.scope_key
  );
end;
$$;


-- ============================================================
-- 4. Member reads their own memberships and bindings.
-- ============================================================

create or replace function public.member_get_my_status()
returns json
language plpgsql
security definer
stable
set search_path = public, auth
as $$
declare
  v_uid uuid;
  v_account public.member_accounts%rowtype;
  v_memberships json;
begin
  v_uid := auth.uid();

  if v_uid is null then
    raise exception '请先登录团员账号';
  end if;

  select *
    into v_account
    from public.member_accounts
    where user_id = v_uid;

  if not found then
    return json_build_object(
      'status', 'unregistered',
      'memberships', '[]'::json
    );
  end if;

  select coalesce(
    json_agg(
      json_build_object(
        'teamId', m.team_id,
        'teamName', t.name,
        'status', m.status,
        'createdAt', m.created_at,
        'reviewedAt', m.reviewed_at,
        'reviewNote', m.review_note,
        'bindings', coalesce((
          select json_agg(
            json_build_object(
              'id', b.id,
              'cn', b.cn,
              'scopeKey', b.scope_key
            )
            order by b.scope_key, b.cn
          )
          from public.member_cn_bindings b
          where b.user_id = v_uid
            and b.team_id = m.team_id
        ), '[]'::json)
      )
      order by t.created_at, t.id
    ),
    '[]'::json
  )
  into v_memberships
  from public.member_team_memberships m
  join public.teams t on t.id = m.team_id
  where m.user_id = v_uid;

  return json_build_object(
    'status', 'registered',
    'createdAt', v_account.created_at,
    'memberships', v_memberships
  );
end;
$$;


-- ============================================================
-- 5. Admin lists members of one selected team.
-- ============================================================

create or replace function public.admin_list_member_accounts(
  p_token text,
  p_team_id uuid
)
returns json
language plpgsql
security definer
set search_path = public, extensions, auth
as $$
#variable_conflict use_variable
declare
  v_admin json;
  v_role text;
  v_result json;
begin
  v_admin := public.admin_verify_session(p_token);

  if v_admin is null then
    raise exception '会话已过期，请重新登录';
  end if;

  select a.role into v_role
  from public.admins a
  where a.id = (v_admin->>'id')::uuid;

  if v_role is distinct from 'super' then
    raise exception '仅超级管理员可以管理团员账号';
  end if;

  if p_team_id is null or not exists (
    select 1 from public.teams where id = p_team_id
  ) then
    raise exception '指定团队不存在';
  end if;

  select coalesce(json_agg(q.x order by q.created_at desc), '[]'::json)
    into v_result
    from (
      select
        a.created_at,
        json_build_object(
          'userId', m.user_id,
          'teamId', m.team_id,
          'email', u.email,
          'status', m.status,
          'createdAt', m.created_at,
          'reviewedAt', m.reviewed_at,
          'reviewNote', m.review_note,
          'bindings', coalesce((
            select json_agg(
              json_build_object(
                'id', b.id,
                'cn', b.cn,
                'scopeKey', b.scope_key
              )
              order by b.scope_key, b.cn
            )
            from public.member_cn_bindings b
            where b.user_id = m.user_id
              and b.team_id = m.team_id
          ), '[]'::json)
        ) as x
      from public.member_team_memberships m
      join public.member_accounts a on a.user_id = m.user_id
      join auth.users u on u.id = m.user_id
      where m.team_id = p_team_id
    ) q;

  return v_result;
end;
$$;


-- ============================================================
-- 6. Review membership in one team only.
-- ============================================================

create or replace function public.admin_review_member_account(
  p_token text,
  p_team_id uuid,
  p_user_id uuid,
  p_status text,
  p_note text default null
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

  select a.role into v_role
  from public.admins a
  where a.id = (v_admin->>'id')::uuid;

  if v_role is distinct from 'super' then
    raise exception '仅超级管理员可以审核团员账号';
  end if;

  if p_team_id is null then
    raise exception '必须指定团队';
  end if;

  if p_status not in ('approved', 'rejected', 'disabled', 'pending') then
    raise exception '审核状态不合法';
  end if;

  update public.member_team_memberships
    set status = p_status,
        reviewed_at = now(),
        reviewed_by = (v_admin->>'id')::uuid,
        review_note = left(coalesce(p_note, ''), 500)
    where user_id = p_user_id
      and team_id = p_team_id;

  if not found then
    raise exception '该账号尚未申请加入指定团队';
  end if;

  perform public.admin_audit(
    v_admin,
    'member_account_review',
    jsonb_build_object(
      'team_id', p_team_id,
      'user_id', p_user_id,
      'status', p_status
    )
  );

  return json_build_object(
    'teamId', p_team_id,
    'userId', p_user_id,
    'status', p_status
  );
end;
$$;


-- ============================================================
-- 7. Add a CN/activity binding inside one team.
-- ============================================================

create or replace function public.admin_add_member_binding(
  p_token text,
  p_team_id uuid,
  p_user_id uuid,
  p_cn text,
  p_scope_key text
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
  v_id uuid;
  v_status text;
begin
  v_admin := public.admin_verify_session(p_token);

  if v_admin is null then
    raise exception '会话已过期，请重新登录';
  end if;

  select a.role into v_role
  from public.admins a
  where a.id = (v_admin->>'id')::uuid;

  if v_role is distinct from 'super' then
    raise exception '仅超级管理员可以修改 CN 绑定';
  end if;

  if p_team_id is null then
    raise exception '必须指定团队';
  end if;

  if not exists (
    select 1 from public.member_accounts where user_id = p_user_id
  ) then
    raise exception '找不到该团员账号';
  end if;

  select status into v_status
  from public.member_team_memberships
  where user_id = p_user_id
    and team_id = p_team_id;

  if v_status is null or v_status in ('rejected', 'disabled') then
    raise exception '该账号尚未加入此团队或当前不可用';
  end if;

  if p_cn is null or length(trim(p_cn)) not between 1 and 64 then
    raise exception 'CN 长度必须为 1–64 个字符';
  end if;

  if p_scope_key is null or length(trim(p_scope_key)) not between 1 and 120 then
    raise exception '团期名称不能为空，且不能超过 120 个字符';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(
      p_team_id::text || ':' ||
      trim(p_cn) || ':' ||
      trim(p_scope_key),
      0
    )
  );

  if exists (
    select 1
    from public.member_cn_bindings b
    where b.team_id = p_team_id
      and b.cn = trim(p_cn)
      and b.scope_key = trim(p_scope_key)
      and b.user_id <> p_user_id
  ) then
    raise exception '该团队的 CN 和团期已绑定其他账号';
  end if;

  insert into public.member_cn_bindings(
    team_id, user_id, cn, scope_key, created_by
  )
  values (
    p_team_id,
    p_user_id,
    trim(p_cn),
    trim(p_scope_key),
    (v_admin->>'id')::uuid
  )
  on conflict (team_id, user_id, cn, scope_key) do nothing
  returning id into v_id;

  if v_id is null then
    select id into v_id
    from public.member_cn_bindings
    where team_id = p_team_id
      and user_id = p_user_id
      and cn = trim(p_cn)
      and scope_key = trim(p_scope_key);
  end if;

  perform public.admin_audit(
    v_admin,
    'member_binding_add',
    jsonb_build_object(
      'team_id', p_team_id,
      'user_id', p_user_id,
      'cn', trim(p_cn),
      'scope_key', trim(p_scope_key)
    )
  );

  return json_build_object(
    'id', v_id,
    'teamId', p_team_id,
    'userId', p_user_id,
    'cn', trim(p_cn),
    'scopeKey', trim(p_scope_key)
  );
end;
$$;


-- ============================================================
-- 8. Revoke an unused invitation within the selected team.
-- ============================================================

create or replace function public.admin_revoke_member_invite(
  p_token text,
  p_team_id uuid,
  p_invite_id uuid
)
returns boolean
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

  select a.role into v_role
  from public.admins a
  where a.id = (v_admin->>'id')::uuid;

  if v_role is distinct from 'super' then
    raise exception '仅超级管理员可以撤销邀请';
  end if;

  if p_team_id is null then
    raise exception '必须指定团队';
  end if;

  update public.member_invites
    set revoked_at = now()
    where id = p_invite_id
      and team_id = p_team_id
      and claimed_at is null
      and revoked_at is null;

  return found;
end;
$$;


-- ============================================================
-- 9. Function permissions.
-- Admin RPCs use custom admin tokens, so anon and authenticated
-- may invoke them; each function verifies the super-admin token.
-- Member RPCs require a real Supabase authenticated user.
-- ============================================================

revoke all on function public.admin_create_member_invite(text, uuid, text, text, integer)
  from public, anon, authenticated;

revoke all on function public.member_claim_invite(text)
  from public, anon, authenticated;

revoke all on function public.member_get_my_status()
  from public, anon, authenticated;

revoke all on function public.admin_list_member_accounts(text, uuid)
  from public, anon, authenticated;

revoke all on function public.admin_review_member_account(text, uuid, uuid, text, text)
  from public, anon, authenticated;

revoke all on function public.admin_add_member_binding(text, uuid, uuid, text, text)
  from public, anon, authenticated;

revoke all on function public.admin_revoke_member_invite(text, uuid, uuid)
  from public, anon, authenticated;

grant execute on function public.admin_create_member_invite(text, uuid, text, text, integer)
  to anon, authenticated;

grant execute on function public.member_claim_invite(text)
  to authenticated;

grant execute on function public.member_get_my_status()
  to authenticated;

grant execute on function public.admin_list_member_accounts(text, uuid)
  to anon, authenticated;

grant execute on function public.admin_review_member_account(text, uuid, uuid, text, text)
  to anon, authenticated;

grant execute on function public.admin_add_member_binding(text, uuid, uuid, text, text)
  to anon, authenticated;

grant execute on function public.admin_revoke_member_invite(text, uuid, uuid)
  to anon, authenticated;

commit;
