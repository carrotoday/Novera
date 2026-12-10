-- 016: Keep automatic activity binding aligned with account and team approval.
begin;
CREATE OR REPLACE FUNCTION public.admin_save_team_data(p_token text, p_team_id uuid, p_data jsonb, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
#variable_conflict use_variable
declare
  v_admin json;
  v_role text;
  v_locked_team_id uuid;
  v_current_updated_at timestamptz;
  v_old_data jsonb;
  v_change record;
  v_order record;
  v_users uuid[];
  v_user_id uuid;
  new_updated_at timestamptz;
begin
  v_admin := public.admin_verify_session(p_token);
  if v_admin is null then raise exception '会话已过期，请重新登录'; end if;

  select a.role into v_role from public.admins a where a.id = (v_admin->>'id')::uuid;
  if v_role is distinct from 'super' then raise exception '只有超级管理员可以管理团队'; end if;
  if p_team_id is null then raise exception '必须指定团队'; end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' then raise exception '团队数据格式不正确'; end if;

  select t.id into v_locked_team_id from public.teams t where t.id = p_team_id for update;
  if not found then raise exception '指定团队不存在'; end if;

  select d.updated_at, d.data into v_current_updated_at, v_old_data
  from public.team_data d where d.team_id = p_team_id for update;
  v_old_data := coalesce(v_old_data, '{}'::jsonb);

  if p_expected_updated_at is not null
     and v_current_updated_at is distinct from p_expected_updated_at then
    raise exception '数据已被他人修改，请刷新后重试';
  end if;

  -- CN 改名只有在本次保存把申请从非「已同意」变为「已同意」时才迁移绑定。
  for v_change in
    select new_changes.item
    from jsonb_array_elements(
      case when jsonb_typeof(p_data->'cnChanges') = 'array'
        then p_data->'cnChanges' else '[]'::jsonb end
    ) as new_changes(item)
    where new_changes.item->>'status' = '已同意'
      and nullif(trim(new_changes.item->>'oldCn'), '') is not null
      and nullif(trim(new_changes.item->>'newCn'), '') is not null
      and new_changes.item->>'oldCn' <> new_changes.item->>'newCn'
      and not exists (
        select 1
        from jsonb_array_elements(
          case when jsonb_typeof(v_old_data->'cnChanges') = 'array'
            then v_old_data->'cnChanges' else '[]'::jsonb end
        ) as old_changes(old_item)
        where old_changes.old_item->>'id' = new_changes.item->>'id'
          and old_changes.old_item->>'status' = '已同意'
      )
  loop
    if (
      select count(distinct b.user_id)
      from public.member_cn_bindings b
      where b.team_id = p_team_id and b.cn = trim(v_change.item->>'oldCn')
    ) > 1 then
      raise exception '原 CN 已绑定多个团员账号，无法自动改名，请团长先处理绑定冲突';
    end if;

    if exists (
      select 1
      from public.member_cn_bindings new_b
      where new_b.team_id = p_team_id
        and new_b.cn = trim(v_change.item->>'newCn')
        and not exists (
          select 1 from public.member_cn_bindings old_b
          where old_b.team_id = p_team_id
            and old_b.cn = trim(v_change.item->>'oldCn')
            and old_b.user_id = new_b.user_id
        )
    ) then
      raise exception '新 CN 已绑定其他团员账号，改名已取消，请团长先处理绑定冲突';
    end if;

    delete from public.member_cn_bindings old_b
    where old_b.team_id = p_team_id
      and old_b.cn = trim(v_change.item->>'oldCn')
      and exists (
        select 1 from public.member_cn_bindings new_b
        where new_b.team_id = old_b.team_id
          and new_b.user_id = old_b.user_id
          and new_b.cn = trim(v_change.item->>'newCn')
          and new_b.scope_key = old_b.scope_key
      );

    update public.member_cn_bindings
    set cn = trim(v_change.item->>'newCn')
    where team_id = p_team_id
      and cn = trim(v_change.item->>'oldCn');
  end loop;

  -- 已确认的 CN 参加本团队新团期时自动追加绑定；不创建账号、不更改审核状态。
  for v_order in
    select distinct trim(o->>'buyer') as cn, trim(o->>'activity') as scope_key
    from jsonb_array_elements(
      case when jsonb_typeof(p_data->'orders') = 'array'
        then p_data->'orders' else '[]'::jsonb end
    ) o
    where nullif(trim(o->>'buyer'), '') is not null
      and nullif(trim(o->>'activity'), '') is not null
  loop
    select coalesce(array_agg(distinct b.user_id), array[]::uuid[])
      into v_users
    from public.member_cn_bindings b
    where b.team_id = p_team_id and b.cn = v_order.cn;

    if cardinality(v_users) > 1 then
      raise exception 'CN「%」已绑定多个账号，无法自动追加团期，请团长先处理', v_order.cn;
    elsif cardinality(v_users) = 1 then
      v_user_id := v_users[1];
      -- 只为全局账号和团队成员资格均已通过审核的账号自动追加团期。
      -- pending / rejected / disabled 均不新增可访问范围。
      if exists (
        select 1
        from public.member_accounts a
        join public.member_team_memberships m
          on m.user_id = a.user_id and m.team_id = p_team_id
        where a.user_id = v_user_id
          and a.status = 'approved'
          and m.status = 'approved'
      ) then
        insert into public.member_cn_bindings(team_id, user_id, cn, scope_key)
        values (p_team_id, v_user_id, v_order.cn, v_order.scope_key)
        on conflict (team_id, user_id, cn, scope_key) do nothing;
      end if;
    end if;
  end loop;

  -- 删除团期时，清理已不在活动列表、且不再有订单的旧团期绑定。
  if jsonb_typeof(p_data->'activities') = 'array' then
    delete from public.member_cn_bindings b
    where b.team_id = p_team_id
      and not exists (
        select 1 from jsonb_array_elements_text(p_data->'activities') as active_scopes(scope_key)
        where active_scopes.scope_key = b.scope_key
      )
      and not exists (
        select 1
        from jsonb_array_elements(
          case when jsonb_typeof(p_data->'orders') = 'array'
            then p_data->'orders' else '[]'::jsonb end
        ) o
        where o->>'activity' = b.scope_key
      );
  end if;

  insert into public.team_data_history(team_id, data, source)
  select team_id, data, 'admin' from public.team_data where team_id = p_team_id;
  perform public.team_data_history_prune(p_team_id);

  insert into public.team_data(team_id, data, updated_at)
  values (p_team_id, p_data, now())
  on conflict(team_id) do update
    set data = excluded.data, updated_at = excluded.updated_at
  returning updated_at into new_updated_at;

  perform public.admin_audit(
    v_admin::jsonb, 'save_team_data',
    jsonb_build_object(
      'team_id', p_team_id,
      'orders', case when jsonb_typeof(p_data->'orders') = 'array'
        then jsonb_array_length(p_data->'orders') else 0 end,
      'bytes', octet_length(p_data::text),
      'member_scope_sync', true
    )
  );
  return new_updated_at;
end;
$function$;

CREATE OR REPLACE FUNCTION public.member_get_my_data(p_team_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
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
  join public.member_accounts account
    on account.user_id = v_uid
   and account.status = 'approved'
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

  -- 付款记录必须匹配 CN + 批次 + 团期。
  -- 新记录直接使用 scopeKey；旧记录只有在该 CN / 批次仅属于一个团期时才兼容读取。
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'batchId', p->'batchId',
        'buyer', p->'buyer',
        'scopeKey', coalesce(
          nullif(p->>'scopeKey', ''),
          (
            select min(all_o->>'activity')
            from jsonb_array_elements(
              case when jsonb_typeof(v_data->'orders') = 'array'
                then v_data->'orders' else '[]'::jsonb end
            ) all_o
            where all_o->>'buyer' = p->>'buyer'
              and all_o->>'batchId' = p->>'batchId'
          )
        ),
        'status', p->'status',
        'receipt', p->'receipt',
        'receiptDate', p->'receiptDate',
        'intlFee', p->'intlFee',
        'domesticFee', p->'domesticFee'
      )
    ),
    '[]'::jsonb
  )
  into v_payments
  from jsonb_array_elements(
    case when jsonb_typeof(v_data->'payments') = 'array'
      then v_data->'payments' else '[]'::jsonb end
  ) p
  where p->>'buyer' = any(v_cns)
    and p->>'batchId' = any(v_batch_ids)
    and exists (
      select 1
      from jsonb_array_elements(v_orders) allowed_o
      where allowed_o->>'buyer' = p->>'buyer'
        and allowed_o->>'batchId' = p->>'batchId'
        and (
          p->>'scopeKey' = allowed_o->>'activity'
          or (
            nullif(p->>'scopeKey', '') is null
            and (
              select count(distinct all_o->>'activity')
              from jsonb_array_elements(
                case when jsonb_typeof(v_data->'orders') = 'array'
                  then v_data->'orders' else '[]'::jsonb end
              ) all_o
              where all_o->>'buyer' = p->>'buyer'
                and all_o->>'batchId' = p->>'batchId'
            ) = 1
            and (
              select min(all_o->>'activity')
              from jsonb_array_elements(
                case when jsonb_typeof(v_data->'orders') = 'array'
                  then v_data->'orders' else '[]'::jsonb end
              ) all_o
              where all_o->>'buyer' = p->>'buyer'
                and all_o->>'batchId' = p->>'batchId'
            ) = allowed_o->>'activity'
          )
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
$function$;

CREATE OR REPLACE FUNCTION public.member_assert_write_binding(p_team_id uuid, p_cn text, p_scope_key text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
declare v_uid uuid:=auth.uid(); v_email_confirmed_at timestamptz;
begin
 if v_uid is null then raise exception '请先登录'; end if;
 select u.email_confirmed_at into v_email_confirmed_at from auth.users u where u.id=v_uid;
 if v_email_confirmed_at is null then raise exception '请先完成邮箱验证'; end if;
 if p_team_id is null then raise exception '缺少团队信息'; end if;
 if p_cn is null or length(trim(p_cn))=0 or p_scope_key is null or length(trim(p_scope_key))=0 then raise exception '缺少 CN 或团期信息'; end if;
 if not exists(select 1 from public.member_accounts a where a.user_id=v_uid and a.status='approved') then raise exception '团员账号尚未通过审核或已被停用'; end if;
 if not exists(select 1 from public.member_team_memberships m where m.user_id=v_uid and m.team_id=p_team_id and m.status='approved') then raise exception '当前账号尚未获得该团队的访问权限'; end if;
 if not exists(select 1 from public.member_cn_bindings b where b.user_id=v_uid and b.team_id=p_team_id and b.cn=trim(p_cn) and b.scope_key=trim(p_scope_key)) then raise exception '当前账号没有此团队 CN / 团期的权限'; end if;
 return p_team_id;
end; $function$;
commit;
