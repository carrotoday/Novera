-- Aoi-system member accounts — Phase 1: invitations, signup claims, admin review.
-- Additive migration. Does not alter the existing team_data blob or legacy member-key RPCs.
-- Run only AFTER the repository's supabase-schema.sql has been applied.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.member_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'disabled')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.admins(id) on delete set null,
  review_note text
);

create table if not exists public.member_invites (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  cn text not null check (length(trim(cn)) between 1 and 64),
  scope_key text not null check (length(trim(scope_key)) between 1 and 120),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  created_by uuid references public.admins(id) on delete set null,
  claimed_at timestamptz,
  claimed_by uuid references auth.users(id) on delete set null,
  revoked_at timestamptz
);

create table if not exists public.member_cn_bindings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  cn text not null check (length(trim(cn)) between 1 and 64),
  -- scope_key is the exact activity/团期 name used by orders.activity.
  scope_key text not null check (length(trim(scope_key)) between 1 and 120),
  created_at timestamptz not null default now(),
  created_by uuid references public.admins(id) on delete set null,
  unique (user_id, cn, scope_key)
);

create index if not exists member_accounts_status_idx on public.member_accounts(status, created_at desc);
create index if not exists member_invites_expiry_idx on public.member_invites(expires_at) where claimed_at is null and revoked_at is null;
create index if not exists member_cn_bindings_user_idx on public.member_cn_bindings(user_id, scope_key);

alter table public.member_accounts enable row level security;
alter table public.member_invites enable row level security;
alter table public.member_cn_bindings enable row level security;

-- No direct table access from browser roles. All operations below go through checked RPCs.
revoke all on public.member_accounts from anon, authenticated;
revoke all on public.member_invites from anon, authenticated;
revoke all on public.member_cn_bindings from anon, authenticated;

-- Admin creates a one-use invite for one CN in one activity/团期.
-- The raw token is returned once; only its SHA-256 hash is stored.
create or replace function public.admin_create_member_invite(
  p_token text,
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
  v_code text;
  v_id uuid;
begin
  v_admin := public.admin_verify_session(p_token);
  if v_admin is null then raise exception '会话已过期，请重新登录'; end if;
  if v_admin->>'role' <> 'super' then raise exception '仅超级管理员可以生成团员邀请'; end if;
  if p_cn is null or length(trim(p_cn)) not between 1 and 64 then raise exception 'CN 长度必须为 1–64 个字符'; end if;
  if p_scope_key is null or length(trim(p_scope_key)) not between 1 and 120 then raise exception '团期名称不能为空，且不能超过 120 个字符'; end if;
  if coalesce(p_hours_valid, 72) < 1 or coalesce(p_hours_valid, 72) > 720 then raise exception '邀请有效期必须为 1–720 小时'; end if;

  v_code := encode(extensions.gen_random_bytes(24), 'hex');
  insert into public.member_invites(token_hash, cn, scope_key, expires_at, created_by)
  values (
    encode(extensions.digest(v_code, 'sha256'), 'hex'),
    trim(p_cn), trim(p_scope_key), now() + make_interval(hours => coalesce(p_hours_valid, 72)),
    (v_admin->>'id')::uuid
  ) returning id into v_id;

  perform public.admin_audit(v_admin, 'member_invite_create', jsonb_build_object('invite_id', v_id, 'cn', trim(p_cn), 'scope_key', trim(p_scope_key)));
  return json_build_object('id', v_id, 'inviteCode', v_code, 'cn', trim(p_cn), 'scopeKey', trim(p_scope_key), 'expiresAt', now() + make_interval(hours => coalesce(p_hours_valid, 72)));
end;
$$;

-- A newly authenticated Supabase user claims the invitation.
-- Claiming never grants access: the account remains pending until an admin approves it.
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
  v_status text;
begin
  v_uid := auth.uid();
  if v_uid is null then raise exception '请先注册或登录团员账号'; end if;
  if p_invite_code is null or length(trim(p_invite_code)) <> 48 then raise exception '邀请链接无效'; end if;

  select email into v_email from auth.users where id = v_uid;
  if v_email is null then raise exception '账号邮箱不存在'; end if;

  select * into v_invite
  from public.member_invites
  where token_hash = encode(extensions.digest(trim(p_invite_code), 'sha256'), 'hex')
  for update;

  if not found or v_invite.claimed_at is not null or v_invite.revoked_at is not null or v_invite.expires_at <= now() then
    raise exception '邀请链接已失效、已使用或已撤销';
  end if;

  insert into public.member_accounts(user_id, status)
  values (v_uid, 'pending')
  on conflict (user_id) do nothing;

  select status into v_status from public.member_accounts where user_id = v_uid;
  if v_status in ('rejected', 'disabled') then raise exception '此账号当前不可申请加入，请联系团长'; end if;

  insert into public.member_cn_bindings(user_id, cn, scope_key)
  values (v_uid, v_invite.cn, v_invite.scope_key)
  on conflict (user_id, cn, scope_key) do nothing;

  update public.member_invites set claimed_at = now(), claimed_by = v_uid where id = v_invite.id;
  return json_build_object('status', v_status, 'message', '申请已提交，等待团长审核', 'cn', v_invite.cn, 'scopeKey', v_invite.scope_key);
end;
$$;

-- A member can inspect only their own account state and bindings.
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
  v_bindings json;
begin
  v_uid := auth.uid();
  if v_uid is null then raise exception '请先登录团员账号'; end if;

  select * into v_account from public.member_accounts where user_id = v_uid;
  if not found then return json_build_object('status', 'unregistered', 'bindings', '[]'::json); end if;

  select coalesce(json_agg(json_build_object('id', b.id, 'cn', b.cn, 'scopeKey', b.scope_key) order by b.scope_key, b.cn), '[]'::json)
    into v_bindings
  from public.member_cn_bindings b where b.user_id = v_uid;

  return json_build_object('status', v_account.status, 'createdAt', v_account.created_at, 'reviewNote', v_account.review_note, 'bindings', v_bindings);
end;
$$;

-- Admin sees pending/approved accounts and their CN/activity bindings.
create or replace function public.admin_list_member_accounts(p_token text)
returns json
language plpgsql
security definer
set search_path = public, extensions, auth
as $$
#variable_conflict use_variable
declare
  v_admin json;
  v_result json;
begin
  v_admin := public.admin_verify_session(p_token);
  if v_admin is null then raise exception '会话已过期，请重新登录'; end if;
  if v_admin->>'role' <> 'super' then raise exception '仅超级管理员可以管理团员账号'; end if;

  select coalesce(json_agg(x order by x->>'createdAt' desc), '[]'::json) into v_result
  from (
    select json_build_object(
      'userId', a.user_id,
      'email', u.email,
      'status', a.status,
      'createdAt', a.created_at,
      'reviewedAt', a.reviewed_at,
      'reviewNote', a.review_note,
      'bindings', coalesce((
        select json_agg(json_build_object('id', b.id, 'cn', b.cn, 'scopeKey', b.scope_key) order by b.scope_key, b.cn)
        from public.member_cn_bindings b where b.user_id = a.user_id
      ), '[]'::json)
    ) as x
    from public.member_accounts a
    join auth.users u on u.id = a.user_id
  ) q;
  return v_result;
end;
$$;

-- Admin approval/rejection/disable. Only super-admin can change account state.
create or replace function public.admin_review_member_account(
  p_token text,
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
begin
  v_admin := public.admin_verify_session(p_token);
  if v_admin is null then raise exception '会话已过期，请重新登录'; end if;
  if v_admin->>'role' <> 'super' then raise exception '仅超级管理员可以审核团员账号'; end if;
  if p_status not in ('approved', 'rejected', 'disabled', 'pending') then raise exception '审核状态不合法'; end if;

  update public.member_accounts
  set status = p_status,
      reviewed_at = now(),
      reviewed_by = (v_admin->>'id')::uuid,
      review_note = left(coalesce(p_note, ''), 500)
  where user_id = p_user_id;
  if not found then raise exception '找不到该团员账号'; end if;

  perform public.admin_audit(v_admin, 'member_account_review', jsonb_build_object('user_id', p_user_id, 'status', p_status));
  return json_build_object('userId', p_user_id, 'status', p_status);
end;
$$;

-- Add another CN/activity binding to an existing account. This supports changing CN between group periods.
create or replace function public.admin_add_member_binding(
  p_token text,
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
  v_id uuid;
begin
  v_admin := public.admin_verify_session(p_token);
  if v_admin is null then raise exception '会话已过期，请重新登录'; end if;
  if v_admin->>'role' <> 'super' then raise exception '仅超级管理员可以修改 CN 绑定'; end if;
  if not exists (select 1 from public.member_accounts where user_id = p_user_id) then raise exception '找不到该团员账号'; end if;
  if p_cn is null or length(trim(p_cn)) not between 1 and 64 then raise exception 'CN 长度必须为 1–64 个字符'; end if;
  if p_scope_key is null or length(trim(p_scope_key)) not between 1 and 120 then raise exception '团期名称不能为空，且不能超过 120 个字符'; end if;

  insert into public.member_cn_bindings(user_id, cn, scope_key, created_by)
  values (p_user_id, trim(p_cn), trim(p_scope_key), (v_admin->>'id')::uuid)
  on conflict (user_id, cn, scope_key) do update set cn = excluded.cn
  returning id into v_id;
  perform public.admin_audit(v_admin, 'member_binding_add', jsonb_build_object('user_id', p_user_id, 'cn', trim(p_cn), 'scope_key', trim(p_scope_key)));
  return json_build_object('id', v_id, 'userId', p_user_id, 'cn', trim(p_cn), 'scopeKey', trim(p_scope_key));
end;
$$;

-- Revoke an unused invitation. Claimed invitations cannot be reused regardless.
create or replace function public.admin_revoke_member_invite(p_token text, p_invite_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
#variable_conflict use_variable
declare
  v_admin json;
begin
  v_admin := public.admin_verify_session(p_token);
  if v_admin is null then raise exception '会话已过期，请重新登录'; end if;
  if v_admin->>'role' <> 'super' then raise exception '仅超级管理员可以撤销邀请'; end if;
  update public.member_invites set revoked_at = now()
  where id = p_invite_id and claimed_at is null and revoked_at is null;
  return found;
end;
$$;

-- Explicit function grants. Admin RPCs use the existing admin-token verifier; member claim requires auth.uid().
revoke all on function public.admin_create_member_invite(text, text, text, integer) from public;
revoke all on function public.member_get_my_status() from public;
revoke all on function public.member_claim_invite(text) from public;
revoke all on function public.admin_list_member_accounts(text) from public;
revoke all on function public.admin_review_member_account(text, uuid, text, text) from public;
revoke all on function public.admin_add_member_binding(text, uuid, text, text) from public;
revoke all on function public.admin_revoke_member_invite(text, uuid) from public;

grant execute on function public.admin_create_member_invite(text, text, text, integer) to anon, authenticated;
grant execute on function public.member_get_my_status() to authenticated;
grant execute on function public.member_claim_invite(text) to authenticated;
grant execute on function public.admin_list_member_accounts(text) to anon, authenticated;
grant execute on function public.admin_review_member_account(text, uuid, text, text) to anon, authenticated;
grant execute on function public.admin_add_member_binding(text, uuid, text, text) to anon, authenticated;
grant execute on function public.admin_revoke_member_invite(text, uuid) to anon, authenticated;

-- Diagnostic checks (run manually after migration):
-- select to_regclass('public.member_accounts'), to_regclass('public.member_invites'), to_regclass('public.member_cn_bindings');
-- select has_function_privilege('authenticated', 'public.member_claim_invite(text)', 'EXECUTE');
-- select has_table_privilege('authenticated', 'public.member_accounts', 'SELECT'); -- must be false
