
begin;

-- ============================================================
-- 013: 多团队团员数据读取
-- 每次读取必须明确指定 team_id。
-- 团队审核、CN 绑定、订单和付款数据均限制在指定团队内。
-- ============================================================

-- 删除旧的无参数读取函数，避免旧入口继续被调用。
revoke all on function public.member_get_my_data()
  from public, anon, authenticated;

drop function if exists public.member_get_my_data();

create or replace function public.member_get_my_data(p_team_id uuid)
returns json
language plpgsql
security definer
stable
set search_path = public, auth
as $$
declare
  v_uid uuid;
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

begin
  v_uid := auth.uid();

  if v_uid is null then
    raise exception '请先登录团员账号';
  end if;

  if p_team_id is null then
    raise exception '请选择要进入的团队';
  end if;

  -- 必须通过指定团队的审核。
  select
    t.id,
    t.name,
    coalesce(d.data, '{}'::jsonb) as data,
    d.updated_at
  into v_team
  from public.teams t
  join public.member_team_memberships m
    on m.team_id = t.id
   and m.user_id = v_uid
   and m.status = 'approved'
  left join public.team_data d
    on d.team_id = t.id
  where t.id = p_team_id;

  if v_team.id is null then
    raise exception '当前账号尚未通过该团队审核，或团队不存在';
  end if;

  -- 邮箱必须完成验证。
  select u.email_confirmed_at
    into v_email_confirmed_at
  from auth.users u
  where u.id = v_uid;

  if v_email_confirmed_at is null then
    raise exception '请先完成邮箱验证';
  end if;

  v_data := v_team.data;

  -- 只读取当前账号在指定团队的 CN / 团期绑定。
  select
    coalesce(array_agg(distinct b.scope_key), array[]::text[]),
    coalesce(array_agg(distinct b.cn), array[]::text[])
  into v_scopes, v_cns
  from public.member_cn_bindings b
  where b.user_id = v_uid
    and b.team_id = p_team_id;

  -- 地址和 memberMeta 仅按 CN 保存。
  -- 同一团队内如果该 CN 还绑定给其他账号，就不向当前账号暴露。
  select coalesce(array_agg(distinct mine.cn), array[]::text[])
    into v_private_cns
  from public.member_cn_bindings mine
  where mine.user_id = v_uid
    and mine.team_id = p_team_id
    and not exists (
      select 1
      from public.member_cn_bindings other_binding
      where other_binding.team_id = p_team_id
        and other_binding.cn = mine.cn
        and other_binding.user_id <> v_uid
    );

  -- 订单必须同时匹配 CN 和团期，不能用两个独立数组交叉匹配。
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', o->'id',
        'date', o->'date',
        'activity', o->'activity',
        'type', o->'type',
        'model', o->'model',
        'price', o->'price',
        'priceOrig', o->'priceOrig',
        'currency', o->'currency',
        'count', o->'count',
        'buyer', o->'buyer',
        'status', o->'status',
        'batchId', o->'batchId',
        'shipped', o->'shipped',
        'received', o->'received',
        'tracking', o->'tracking'
      )
      order by o->>'date', o->>'id'
    ),
    '[]'::jsonb
  )
  into v_orders
  from jsonb_array_elements(
    case
      when jsonb_typeof(v_data->'orders') = 'array'
        then v_data->'orders'
      else '[]'::jsonb
    end
  ) o
  where exists (
    select 1
    from public.member_cn_bindings b
    where b.user_id = v_uid
      and b.team_id = p_team_id
      and b.cn = o->>'buyer'
      and b.scope_key = o->>'activity'
  );

  -- 只返回这些订单涉及的批次 ID。
  select coalesce(
    array_agg(distinct x->>'batchId'),
    array[]::text[]
  )
  into v_batch_ids
  from jsonb_array_elements(v_orders) x
  where nullif(x->>'batchId', '') is not null;

  -- 批次仅暴露 ID 和日期，不暴露团队重量、费用等配置。
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', b->>'id',
        'date', b->>'date'
      )
      order by b->>'date', b->>'id'
    ),
    '[]'::jsonb
  )
  into v_batches
  from jsonb_array_elements(
    case
      when jsonb_typeof(v_data->'batches') = 'array'
        then v_data->'batches'
      else '[]'::jsonb
    end
  ) b
  where b->>'id' = any(v_batch_ids);

  -- 付款记录按 CN + 批次筛选。
  -- 如果同一 CN / 批次包含当前账号未绑定团期的订单，
  -- 则不返回该付款记录，避免泄露混合批次信息。
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'batchId', p->'batchId',
        'buyer', p->'buyer',
        'status', p->'status',
        'receipt', p->'receipt',
        'receiptDate', p->'receiptDate',
        'intlFee', p->'intlFee'
      )
    ),
    '[]'::jsonb
  )
  into v_payments
  from jsonb_array_elements(
    case
      when jsonb_typeof(v_data->'payments') = 'array'
        then v_data->'payments'
      else '[]'::jsonb
    end
  ) p
  where p->>'buyer' = any(v_cns)
    and p->>'batchId' = any(v_batch_ids)
    and not exists (
      select 1
      from jsonb_array_elements(
        case
          when jsonb_typeof(v_data->'orders') = 'array'
            then v_data->'orders'
          else '[]'::jsonb
        end
      ) hidden_o
      where hidden_o->>'buyer' = p->>'buyer'
        and hidden_o->>'batchId' = p->>'batchId'
        and not exists (
          select 1
          from public.member_cn_bindings allowed_binding
          where allowed_binding.user_id = v_uid
            and allowed_binding.team_id = p_team_id
            and allowed_binding.cn = hidden_o->>'buyer'
            and allowed_binding.scope_key = hidden_o->>'activity'
        )
    );

  -- 团员端只返回必要的数据。
  -- 不返回团队地址簿、仓库配置、商品、内部通知等敏感信息。
  return json_build_object(
    'teamId', v_team.id,
    'name', v_team.name,
    'data', jsonb_build_object(
      'orders', v_orders,
      'activities', to_jsonb(v_scopes),
      'batches', v_batches,
      'payments', v_payments,
      'transfers', '[]'::jsonb,
      'notifications', '[]'::jsonb,
      'announcements',
        coalesce(v_data->'announcements', '[]'::jsonb),
      'cnChanges', '[]'::jsonb,
      'addresses', '{}'::jsonb,
      'memberMeta', '{}'::jsonb,
      'activityMeta', '{}'::jsonb,
      'warehouses', '[]'::jsonb,
      'products', '[]'::jsonb,
      'ips', '[]'::jsonb,
      'typeMeta', '{}'::jsonb,
      'ipTypes', '{}'::jsonb
    ),
    'updatedAt', v_team.updated_at,
    'bindings', (
      select coalesce(
        json_agg(
          json_build_object(
            'cn', b.cn,
            'scopeKey', b.scope_key
          )
          order by b.scope_key, b.cn
        ),
        '[]'::json
      )
      from public.member_cn_bindings b
      where b.user_id = v_uid
        and b.team_id = p_team_id
    )
  );
end;
$$;

revoke all on function public.member_get_my_data(uuid)
  from public, anon, authenticated;

grant execute on function public.member_get_my_data(uuid)
  to authenticated;

commit;
