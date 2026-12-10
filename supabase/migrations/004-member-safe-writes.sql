-- Aoi-system member portal Phase 5: safe, authenticated member writes.
-- Run AFTER migrations 001, 002 and 003 on a TEST Supabase project first.
-- Writes are narrow RPC operations; the browser never submits a replacement team_data blob.

create or replace function public.member_assert_write_binding(p_cn text, p_scope_key text)
returns uuid
language plpgsql
security definer
stable
set search_path = public, auth
as $$
declare
  v_uid uuid;
  v_status text;
  v_email_confirmed_at timestamptz;
  v_team_id uuid;
begin
  v_uid := auth.uid();
  if v_uid is null then raise exception '请先登录团员账号'; end if;

  select a.status into v_status
  from public.member_accounts a where a.user_id = v_uid;
  if v_status is distinct from 'approved' then
    raise exception '团员账号尚未通过审核或已被停用';
  end if;

  select u.email_confirmed_at into v_email_confirmed_at
  from auth.users u where u.id = v_uid;
  if v_email_confirmed_at is null then raise exception '请先完成邮箱验证'; end if;

  if p_cn is null or length(trim(p_cn)) = 0 or p_scope_key is null or length(trim(p_scope_key)) = 0 then
    raise exception '缺少 CN 或团期信息';
  end if;
  if not exists (
    select 1 from public.member_cn_bindings b
    where b.user_id = v_uid and b.cn = trim(p_cn) and b.scope_key = trim(p_scope_key)
  ) then raise exception '当前账号没有此 CN / 团期的权限'; end if;

  select t.id into v_team_id from public.teams t order by t.created_at limit 1;
  if v_team_id is null then raise exception '团长尚未初始化团队数据'; end if;
  return v_team_id;
end;
$$;

revoke all on function public.member_assert_write_binding(text, text) from public, anon, authenticated;

-- Submit / replace a payment receipt for exactly one CN + activity + batch.
create or replace function public.member_submit_receipt(
  p_cn text, p_scope_key text, p_batch_id text, p_receipt_url text
)
returns json
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_team_id uuid;
  v_data jsonb;
  v_orders jsonb;
  v_payments jsonb;
  v_found boolean := false;
  v_url text := trim(coalesce(p_receipt_url, ''));
begin
  v_team_id := public.member_assert_write_binding(p_cn, p_scope_key);
  if p_batch_id is null or length(trim(p_batch_id)) = 0 then raise exception '请选择到货批次'; end if;
  if length(v_url) > 2048 or v_url !~* '^https?://[^/[:space:]]+' then raise exception '凭证必须是有效的 http / https 链接'; end if;

  select d.data into v_data from public.team_data d where d.team_id = v_team_id for update;
  if v_data is null then raise exception '团队数据不存在'; end if;
  insert into public.team_data_history(team_id, data, source) values (v_team_id, v_data, 'member');
  v_orders := case when jsonb_typeof(v_data->'orders') = 'array' then v_data->'orders' else '[]'::jsonb end;
  if not exists (
    select 1 from jsonb_array_elements(v_orders) o
    where o->>'buyer' = trim(p_cn) and o->>'activity' = trim(p_scope_key) and o->>'batchId' = trim(p_batch_id)
  ) then raise exception '找不到此 CN / 团期 / 批次的订单'; end if;
  if exists (
    select 1 from jsonb_array_elements(v_orders) o
    where o->>'buyer' = trim(p_cn) and o->>'batchId' = trim(p_batch_id)
      and coalesce(o->>'activity', '') <> trim(p_scope_key)
  ) then raise exception '该 CN 在同一批次涉及其他团期，付款记录无法安全区分，请联系团长'; end if;

  select coalesce(jsonb_agg(
    case when p->>'buyer' = trim(p_cn) and p->>'batchId' = trim(p_batch_id) then
      p || jsonb_build_object('receipt', v_url, 'receiptDate', now(), 'status', '待审核')
    else p end
  ), '[]'::jsonb), bool_or(p->>'buyer' = trim(p_cn) and p->>'batchId' = trim(p_batch_id))
  into v_payments, v_found
  from jsonb_array_elements(case when jsonb_typeof(v_data->'payments') = 'array' then v_data->'payments' else '[]'::jsonb end) p;
  if not coalesce(v_found, false) then
    v_payments := v_payments || jsonb_build_array(jsonb_build_object(
      'id', gen_random_uuid()::text, 'batchId', trim(p_batch_id), 'buyer', trim(p_cn),
      'status', '待审核', 'receipt', v_url, 'receiptDate', now()
    ));
  end if;

  v_data := jsonb_set(v_data, '{payments}', v_payments, true);
  update public.team_data set data = v_data, updated_at = now() where team_id = v_team_id;
  return json_build_object('ok', true, 'status', '待审核');
end;
$$;

-- Confirm receipt only for an order ID belonging to the authenticated member's exact binding.
create or replace function public.member_confirm_received(
  p_order_id text, p_cn text, p_scope_key text
)
returns json
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_team_id uuid;
  v_data jsonb;
  v_orders jsonb;
  v_found boolean := false;
begin
  v_team_id := public.member_assert_write_binding(p_cn, p_scope_key);
  if p_order_id is null or length(trim(p_order_id)) = 0 then raise exception '缺少订单编号'; end if;
  select d.data into v_data from public.team_data d where d.team_id = v_team_id for update;
  if v_data is null then raise exception '团队数据不存在'; end if;
  insert into public.team_data_history(team_id, data, source) values (v_team_id, v_data, 'member');

  select coalesce(jsonb_agg(
    case when o->>'id' = trim(p_order_id)
      and o->>'buyer' = trim(p_cn) and o->>'activity' = trim(p_scope_key)
    then o || jsonb_build_object('received', true, 'receivedAt', now()) else o end
  ), '[]'::jsonb), bool_or(
    o->>'id' = trim(p_order_id) and o->>'buyer' = trim(p_cn)
      and o->>'activity' = trim(p_scope_key) and coalesce(o->>'shipped', '未发') = '已发'
  )
  into v_orders, v_found
  from jsonb_array_elements(case when jsonb_typeof(v_data->'orders') = 'array' then v_data->'orders' else '[]'::jsonb end) o;
  if not coalesce(v_found, false) then raise exception '订单不存在、未发货或不属于当前账号'; end if;

  v_data := jsonb_set(v_data, '{orders}', v_orders, true);
  update public.team_data set data = v_data, updated_at = now() where team_id = v_team_id;
  return json_build_object('ok', true, 'received', true, 'orderId', p_order_id);
end;
$$;

-- Save an address only if this CN is not bound to another account, because legacy addresses are keyed by CN only.
create or replace function public.member_submit_address(p_cn text, p_scope_key text, p_address text)
returns json
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_team_id uuid;
  v_uid uuid := auth.uid();
  v_data jsonb;
  v_addresses jsonb;
  v_notifications jsonb;
  v_date text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD');
begin
  v_team_id := public.member_assert_write_binding(p_cn, p_scope_key);
  if p_address is null or length(trim(p_address)) < 5 or length(trim(p_address)) > 1000 then
    raise exception '收件地址长度必须为 5–1000 个字符';
  end if;
  if exists (
    select 1 from public.member_cn_bindings b
    where b.cn = trim(p_cn) and b.user_id <> v_uid
  ) then raise exception '该 CN 也绑定了其他账号，为避免地址串用，请联系团长处理'; end if;

  select d.data into v_data from public.team_data d where d.team_id = v_team_id for update;
  if v_data is null then raise exception '团队数据不存在'; end if;
  insert into public.team_data_history(team_id, data, source) values (v_team_id, v_data, 'member');
  v_addresses := (case when jsonb_typeof(v_data->'addresses') = 'object' then v_data->'addresses' else '{}'::jsonb end) || jsonb_build_object(trim(p_cn), trim(p_address));
  v_notifications := (case when jsonb_typeof(v_data->'notifications') = 'array' then v_data->'notifications' else '[]'::jsonb end) || jsonb_build_array(jsonb_build_object(
    'id', gen_random_uuid()::text, 'type', 'address', 'buyer', trim(p_cn), 'batchId', null,
    'title', '收件地址已更新', 'body', trim(p_cn) || ' 更新了收件地址（内容不在通知中展示）',
    'date', v_date, 'sent', false
  ));
  v_data := jsonb_set(jsonb_set(v_data, '{addresses}', v_addresses, true), '{notifications}', v_notifications, true);
  update public.team_data set data = v_data, updated_at = now() where team_id = v_team_id;
  return json_build_object('ok', true, 'message', '地址已保存');
end;
$$;

revoke all on function public.member_submit_receipt(text, text, text, text) from public, anon;
revoke all on function public.member_confirm_received(text, text, text) from public, anon;
revoke all on function public.member_submit_address(text, text, text) from public, anon;
grant execute on function public.member_submit_receipt(text, text, text, text) to authenticated;
grant execute on function public.member_confirm_received(text, text, text) to authenticated;
grant execute on function public.member_submit_address(text, text, text) to authenticated;

comment on function public.member_submit_receipt(text, text, text, text) is 'Authenticated member submits receipt for own exact CN/activity/batch only.';
comment on function public.member_confirm_received(text, text, text) is 'Authenticated member confirms receipt of own shipped order only.';
comment on function public.member_submit_address(text, text, text) is 'Authenticated member updates address for a CN not shared with another account.';
