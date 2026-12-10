-- Aoi-system — Phase 4 hardening: exact CN + activity pair filtering and minimal response.
-- Run AFTER 001 and 002. Replaces member_get_my_data() from Phase 3.
-- This RPC is read-only. The member portal is not allowed to write legacy team_data.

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
  v_orders jsonb := '[]'::jsonb;
  v_batch_ids text[] := array[]::text[];
  v_batches jsonb := '[]'::jsonb;
  v_payments jsonb := '[]'::jsonb;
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

  -- Exact tuple matching is mandatory. Independent CN/activity arrays would
  -- create a cross-product and leak a CN in an activity not assigned to it.
  -- Return only fields required by the member read-only dashboard.
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', o->'id', 'date', o->'date', 'activity', o->'activity',
      'type', o->'type', 'model', o->'model', 'price', o->'price',
      'priceOrig', o->'priceOrig', 'currency', o->'currency',
      'count', o->'count', 'buyer', o->'buyer', 'status', o->'status',
      'batchId', o->'batchId', 'shipped', o->'shipped',
      'received', o->'received', 'tracking', o->'tracking'
    ) order by o->>'date', o->>'id'), '[]'::jsonb)
    into v_orders
  from jsonb_array_elements(coalesce(v_team.data->'orders', '[]'::jsonb)) o
  where exists (
    select 1 from public.member_cn_bindings b
    where b.user_id = v_uid
      and b.cn = o->>'buyer'
      and b.scope_key = o->>'activity'
  );

  select coalesce(array_agg(distinct x->>'batchId'), array[]::text[])
    into v_batch_ids
  from jsonb_array_elements(v_orders) x
  where nullif(x->>'batchId', '') is not null;

  -- Batch records contain team-wide weights and fee settings. Expose only
  -- the batch date/ID; never send the whole batch configuration to a member.
  select coalesce(jsonb_agg(jsonb_build_object('id', b->>'id', 'date', b->>'date') order by b->>'date', b->>'id'), '[]'::jsonb)
    into v_batches
  from jsonb_array_elements(coalesce(v_team.data->'batches', '[]'::jsonb)) b
  where b->>'id' = any(v_batch_ids);

  -- Payments are buyer/batch scoped in the legacy data model. If that same
  -- buyer/batch includes any order from an unbound activity, suppress its
  -- payment row to avoid exposing a mixed-scope batch record.
  select coalesce(jsonb_agg(jsonb_build_object(
      'batchId', p->'batchId', 'buyer', p->'buyer', 'status', p->'status',
      'receipt', p->'receipt', 'receiptDate', p->'receiptDate', 'intlFee', p->'intlFee'
    )), '[]'::jsonb)
    into v_payments
  from jsonb_array_elements(coalesce(v_team.data->'payments', '[]'::jsonb)) p
  where p->>'buyer' = any(v_cns)
    and p->>'batchId' = any(v_batch_ids)
    and not exists (
      select 1
      from jsonb_array_elements(coalesce(v_team.data->'orders', '[]'::jsonb)) hidden_o
      where hidden_o->>'buyer' = p->>'buyer'
        and hidden_o->>'batchId' = p->>'batchId'
        and not exists (
          select 1 from public.member_cn_bindings allowed_binding
          where allowed_binding.user_id = v_uid
            and allowed_binding.cn = hidden_o->>'buyer'
            and allowed_binding.scope_key = hidden_o->>'activity'
        )
    );

  -- Announcements are intentionally global in the existing Aoi product.
  -- No address book, QQ/member metadata, warehouse configuration, activity
  -- settings, team-wide products, transfers, or internal notifications returned.
  v_data := jsonb_build_object(
    'orders', v_orders,
    'activities', to_jsonb(v_scopes),
    'batches', v_batches,
    'payments', v_payments,
    'transfers', '[]'::jsonb,
    'notifications', '[]'::jsonb,
    'announcements', coalesce(v_team.data->'announcements', '[]'::jsonb),
    'cnChanges', '[]'::jsonb,
    'addresses', '{}'::jsonb,
    'memberMeta', '{}'::jsonb,
    'activityMeta', '{}'::jsonb,
    'warehouses', '[]'::jsonb,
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


-- Phase 4 diagnostics: exact tuple matching must be present in the function body.
-- Re-run two-account cross tests after applying this migration.
