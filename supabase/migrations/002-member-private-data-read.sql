-- Aoi-system — Phase 3: authenticated, server-filtered member data read.
-- Run AFTER 001-member-accounts-invitations.sql.
-- This RPC is read-only. It does not replace the legacy member-key write RPCs yet.
-- IMPORTANT: do not expose team_data directly to authenticated/anon clients.

create or replace function public.member_get_my_data()
returns json
language plpgsql
security definer
stable
set search_path = public, auth
as $$
declare
  v_uid uuid;
  v_status text;
  v_email_confirmed_at timestamptz;
  v_team record;
  v_data jsonb;
  v_scopes text[] := array[]::text[];
  v_cns text[] := array[]::text[];
  v_private_cns text[] := array[]::text[];
  v_orders jsonb := '[]'::jsonb;
  v_batch_ids text[] := array[]::text[];
  v_batches jsonb := '[]'::jsonb;
  v_payments jsonb := '[]'::jsonb;
  v_transfers jsonb := '[]'::jsonb;
  v_notifications jsonb := '[]'::jsonb;
  v_cn_changes jsonb := '[]'::jsonb;
  v_addresses jsonb := '{}'::jsonb;
  v_member_meta jsonb := '{}'::jsonb;
  v_activity_meta jsonb := '{}'::jsonb;
  v_warehouses jsonb := '[]'::jsonb;
begin
  v_uid := auth.uid();
  if v_uid is null then raise exception '请先登录团员账号'; end if;

  select a.status into v_status
  from public.member_accounts a
  where a.user_id = v_uid;
  if v_status is distinct from 'approved' then
    raise exception '团员账号尚未通过审核或已被停用';
  end if;

  select u.email_confirmed_at into v_email_confirmed_at
  from auth.users u where u.id = v_uid;
  if v_email_confirmed_at is null then
    raise exception '请先完成邮箱验证';
  end if;

  select t.id, t.name, coalesce(d.data, '{}'::jsonb) as data, d.updated_at
    into v_team
  from public.teams t
  left join public.team_data d on d.team_id = t.id
  order by t.created_at
  limit 1;
  if v_team.id is null then raise exception '团长尚未初始化团队数据'; end if;

  select coalesce(array_agg(distinct b.scope_key), array[]::text[]),
         coalesce(array_agg(distinct b.cn), array[]::text[])
    into v_scopes, v_cns
  from public.member_cn_bindings b
  where b.user_id = v_uid;

  -- addresses/memberMeta/cnChanges are keyed only by CN in the legacy blob,
  -- not by activity. Treat a CN as private only when no other account binds it.
  select coalesce(array_agg(distinct mine.cn), array[]::text[])
    into v_private_cns
  from public.member_cn_bindings mine
  where mine.user_id = v_uid
    and not exists (
      select 1 from public.member_cn_bindings other_binding
      where other_binding.cn = mine.cn and other_binding.user_id <> v_uid
    );

  -- Only orders whose buyer AND activity exactly match an approved binding.
  select coalesce(jsonb_agg(o order by o->>'date', o->>'id'), '[]'::jsonb)
    into v_orders
  from jsonb_array_elements(coalesce(v_team.data->'orders', '[]'::jsonb)) o
  where o->>'buyer' = any(v_cns)
    and o->>'activity' = any(v_scopes);

  select coalesce(array_agg(distinct x->>'batchId'), array[]::text[])
    into v_batch_ids
  from jsonb_array_elements(v_orders) x
  where nullif(x->>'batchId', '') is not null;

  select coalesce(jsonb_agg(b order by b->>'date', b->>'id'), '[]'::jsonb)
    into v_batches
  from jsonb_array_elements(coalesce(v_team.data->'batches', '[]'::jsonb)) b
  where b->>'id' = any(v_batch_ids);

  -- A payment/transfer batch may contain several activities. If the same CN has
  -- hidden orders in that batch, suppress the batch-level record rather than
  -- accidentally disclose data belonging to an unbound activity.
  select coalesce(jsonb_agg(p), '[]'::jsonb)
    into v_payments
  from jsonb_array_elements(coalesce(v_team.data->'payments', '[]'::jsonb)) p
  where p->>'buyer' = any(v_cns)
    and p->>'batchId' = any(v_batch_ids)
    and not exists (
      select 1
      from jsonb_array_elements(coalesce(v_team.data->'orders', '[]'::jsonb)) hidden_o
      where hidden_o->>'buyer' = p->>'buyer'
        and hidden_o->>'batchId' = p->>'batchId'
        and not (hidden_o->>'activity' = any(v_scopes))
    );

  select coalesce(jsonb_agg(t), '[]'::jsonb)
    into v_transfers
  from jsonb_array_elements(coalesce(v_team.data->'transfers', '[]'::jsonb)) t
  where t->>'buyer' = any(v_cns)
    and t->>'batchId' = any(v_batch_ids)
    and not exists (
      select 1
      from jsonb_array_elements(coalesce(v_team.data->'orders', '[]'::jsonb)) hidden_o
      where hidden_o->>'buyer' = t->>'buyer'
        and hidden_o->>'batchId' = t->>'batchId'
        and not (hidden_o->>'activity' = any(v_scopes))
    );

  select coalesce(jsonb_agg(n), '[]'::jsonb)
    into v_notifications
  from jsonb_array_elements(coalesce(v_team.data->'notifications', '[]'::jsonb)) n
  where n->>'buyer' = any(v_cns)
    and nullif(n->>'batchId', '') is not null
    and n->>'batchId' = any(v_batch_ids)
    and not exists (
      select 1
      from jsonb_array_elements(coalesce(v_team.data->'orders', '[]'::jsonb)) hidden_o
      where hidden_o->>'buyer' = n->>'buyer'
        and hidden_o->>'batchId' = n->>'batchId'
        and not (hidden_o->>'activity' = any(v_scopes))
    );

  -- Legacy CN-change records have no activity key, so they cannot be safely
  -- attributed when a CN is reused across accounts. A later migration can add scope.
  v_cn_changes := '[]'::jsonb;

  select coalesce(jsonb_object_agg(k, val), '{}'::jsonb)
    into v_addresses
  from jsonb_each(coalesce(v_team.data->'addresses', '{}'::jsonb)) as e(k, val)
  where k = any(v_private_cns);

  select coalesce(jsonb_object_agg(k, val), '{}'::jsonb)
    into v_member_meta
  from jsonb_each(coalesce(v_team.data->'memberMeta', '{}'::jsonb)) as e(k, val)
  where k = any(v_private_cns);

  select coalesce(jsonb_object_agg(k, val), '{}'::jsonb)
    into v_activity_meta
  from jsonb_each(coalesce(v_team.data->'activityMeta', '{}'::jsonb)) as e(k, val)
  where k = any(v_scopes);

  -- Expose only warehouse identifiers and display names, never QR/payment details.
  select coalesce(jsonb_agg(jsonb_build_object('id', w->>'id', 'name', w->>'name')), '[]'::jsonb)
    into v_warehouses
  from jsonb_array_elements(coalesce(v_team.data->'warehouses', '[]'::jsonb)) w;

  v_data := jsonb_build_object(
    'orders', v_orders,
    'activities', to_jsonb(v_scopes),
    'batches', v_batches,
    'payments', v_payments,
    'transfers', v_transfers,
    'notifications', v_notifications,
    'announcements', coalesce(v_team.data->'announcements', '[]'::jsonb),
    'cnChanges', v_cn_changes,
    'addresses', v_addresses,
    'memberMeta', v_member_meta,
    'activityMeta', v_activity_meta,
    'warehouses', v_warehouses,
    'products', '[]'::jsonb,
    'ips', '[]'::jsonb,
    'typeMeta', '{}'::jsonb,
    'ipTypes', '{}'::jsonb
  );

  return json_build_object(
    'name', v_team.name,
    'data', v_data,
    'updatedAt', v_team.updated_at,
    'bindings', (select coalesce(json_agg(json_build_object('cn', b.cn, 'scopeKey', b.scope_key) order by b.scope_key, b.cn), '[]'::json)
                 from public.member_cn_bindings b where b.user_id = v_uid)
  );
end;
$$;

revoke all on function public.member_get_my_data() from public, anon;
grant execute on function public.member_get_my_data() to authenticated;

-- Diagnostic checks after applying this migration:
-- select has_function_privilege('anon', 'public.member_get_my_data()', 'EXECUTE'); -- false
-- select has_function_privilege('authenticated', 'public.member_get_my_data()', 'EXECUTE'); -- true
-- Call as two different approved test users and verify each receives only its own buyer/activity orders.
