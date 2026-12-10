-- ============================================================
-- 007-multiteam-schema.sql
-- 多团队基础结构迁移
-- 本阶段只增加团队归属和团队成员资格，不替换 RPC。
-- ============================================================

begin;

-- 当前旧系统的数据没有 team_id。
-- 迁移时必须恰好只有一个旧团队，否则拒绝猜测归属。
do $$
declare
  v_team_id uuid;
  v_count integer;
begin
  select count(*) into v_count from public.teams;

  if v_count <> 1 then
    raise exception
      '多团队迁移中止：预期恰好有一个旧团队，实际为 % 个。请先检查团队数据。',
      v_count;
  end if;

  select id into v_team_id from public.teams;

  -- 新增团队成员资格表：一个账号可以加入多个团队，
  -- 每个团队拥有独立的审核状态。
  create table if not exists public.member_team_memberships (
    user_id uuid not null references auth.users(id) on delete cascade,
    team_id uuid not null references public.teams(id) on delete cascade,
    status text not null default 'pending'
      check (status in ('pending', 'approved', 'rejected', 'disabled')),
    created_at timestamptz not null default now(),
    reviewed_at timestamptz,
    reviewed_by uuid references public.admins(id) on delete set null,
    review_note text,
    primary key (user_id, team_id)
  );

  alter table public.member_team_memberships enable row level security;
  revoke all on public.member_team_memberships from public, anon, authenticated;

  -- 为邀请、绑定、申请增加团队归属。
  alter table public.member_invites
    add column if not exists team_id uuid;

  alter table public.member_cn_bindings
    add column if not exists team_id uuid;

  alter table public.member_requests
    add column if not exists team_id uuid;

  -- 旧记录全部归入当前唯一旧团队。
  update public.member_invites
    set team_id = v_team_id
    where team_id is null;

  update public.member_cn_bindings
    set team_id = v_team_id
    where team_id is null;

  update public.member_requests
    set team_id = v_team_id
    where team_id is null;

  -- 把旧账号的审核状态迁移为该团队的成员资格状态。
  insert into public.member_team_memberships
    (user_id, team_id, status, created_at, reviewed_at, reviewed_by, review_note)
  select
    a.user_id,
    v_team_id,
    a.status,
    a.created_at,
    a.reviewed_at,
    a.reviewed_by,
    a.review_note
  from public.member_accounts a
  on conflict (user_id, team_id) do nothing;

  -- 兼容可能存在绑定记录但缺少账号记录的情况。
  insert into public.member_team_memberships
    (user_id, team_id, status)
  select distinct
    b.user_id,
    v_team_id,
    'pending'
  from public.member_cn_bindings b
  on conflict (user_id, team_id) do nothing;

  -- 团队归属必须存在，不能留下无归属的旧记录。
  alter table public.member_invites
    alter column team_id set not null;

  alter table public.member_cn_bindings
    alter column team_id set not null;

  alter table public.member_requests
    alter column team_id set not null;

  -- 添加团队外键。
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.member_invites'::regclass
      and conname = 'member_invites_team_id_fkey'
  ) then
    alter table public.member_invites
      add constraint member_invites_team_id_fkey
      foreign key (team_id) references public.teams(id) on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.member_cn_bindings'::regclass
      and conname = 'member_cn_bindings_team_id_fkey'
  ) then
    alter table public.member_cn_bindings
      add constraint member_cn_bindings_team_id_fkey
      foreign key (team_id) references public.teams(id) on delete cascade;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.member_requests'::regclass
      and conname = 'member_requests_team_id_fkey'
  ) then
    alter table public.member_requests
      add constraint member_requests_team_id_fkey
      foreign key (team_id) references public.teams(id) on delete cascade;
  end if;

    
  create index if not exists member_memberships_team_status_idx
    on public.member_team_memberships(team_id, status);

  create index if not exists member_bindings_team_user_idx
    on public.member_cn_bindings(team_id, user_id);

  create index if not exists member_requests_team_status_created_idx
    on public.member_requests(team_id, status, created_at desc);

  create index if not exists member_invites_team_expiry_idx
    on public.member_invites(team_id, expires_at);

end;
$$;
-- 移除所有仅由 user_id、cn、scope_key 组成的旧唯一约束。
-- 保留已经包含 team_id 的唯一约束。
-- 移除旧唯一约束，并建立团队内唯一约束。
do $binding_constraints$
declare
  v_constraint record;
begin
  -- 删除不包含 team_id 的旧唯一约束。
  for v_constraint in
    select c.conname
    from pg_constraint c
    where c.conrelid = 'public.member_cn_bindings'::regclass
      and c.contype = 'u'
      and (
        select array_agg(a.attname order by a.attname)
        from unnest(c.conkey) as k(attnum)
        join pg_attribute a
          on a.attrelid = c.conrelid
         and a.attnum = k.attnum
      ) = array['cn', 'scope_key', 'user_id']::name[]
  loop
    execute format(
      'alter table public.member_cn_bindings drop constraint %I',
      v_constraint.conname
    );
  end loop;

  -- 建立团队内唯一约束。
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.member_cn_bindings'::regclass
      and conname = 'member_cn_bindings_team_user_cn_scope_key'
  ) then
    alter table public.member_cn_bindings
      add constraint member_cn_bindings_team_user_cn_scope_key
      unique (team_id, user_id, cn, scope_key);
  end if;
end;
$binding_constraints$;
-- ============================================================
-- 补齐旧邀请领取者和申请提交者的团队成员资格
-- 仅补充尚不存在的 membership，不覆盖已有审核状态。
-- 对没有旧账号状态可供迁移的用户，默认 pending，避免自动授予权限。
-- ============================================================

-- 已领取邀请，但尚未产生 CN 绑定记录的用户
insert into public.member_team_memberships (
  user_id,
  team_id,
  status
)
select distinct
  i.claimed_by,
  i.team_id,
  'pending'
from public.member_invites i
where i.claimed_by is not null
  and i.team_id is not null
on conflict (user_id, team_id) do nothing;

-- 有历史申请，但没有账号或绑定记录的用户
insert into public.member_team_memberships (
  user_id,
  team_id,
  status
)
select distinct
  r.user_id,
  r.team_id,
  'pending'
from public.member_requests r
where r.user_id is not null
  and r.team_id is not null
on conflict (user_id, team_id) do nothing;

commit;

-- 迁移后核对：
-- select id, name from public.teams;
-- select team_id, status, count(*) from public.member_team_memberships group by team_id, status;
-- select team_id, count(*) from public.member_cn_bindings group by team_id;
-- select team_id, count(*) from public.member_invites group by team_id;
-- select team_id, count(*) from public.member_requests group by team_id;
