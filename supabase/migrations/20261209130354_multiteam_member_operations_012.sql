
-- ============================================================
-- 012: Multi-team member operations and request review
-- Requires 007-011. Do not apply before reviewing all migrations.
-- ============================================================

begin;

-- ------------------------------------------------------------
-- 1. Team-scoped member permission helper
-- ------------------------------------------------------------

revoke all on function public.member_assert_write_binding(text, text)
from public, anon, authenticated;

create or replace function public.member_assert_write_binding(
  p_team_id uuid,
  p_cn text,
  p_scope_key text
)
returns uuid
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_uid uuid := auth.uid();
  v_email_confirmed_at timestamptz;
begin
  if v_uid is null then
    raise exception '请先登录';
  end if;

  select u.email_confirmed_at
  into v_email_confirmed_at
  from auth.users u
  where u.id = v_uid;

  if v_email_confirmed_at is null then
    raise exception '请先完成邮箱验证';
  end if;

  if p_team_id is null then
    raise exception '缺少团队信息';
  end if;

  if p_cn is null or length(trim(p_cn)) = 0
     or p_scope_key is null or length(trim(p_scope_key)) = 0 then
    raise exception '缺少 CN 或团期信息';
  end if;

  if not exists (
    select 1
    from public.member_team_memberships m
    where m.user_id = v_uid
      and m.team_id = p_team_id
      and m.status = 'approved'
  ) then
    raise exception '当前账号尚未获得该团队的访问权限';
  end if;

  if not exists (
    select 1
    from public.member_cn_bindings b
    where b.user_id = v_uid
      and b.team_id = p_team_id
      and b.cn = trim(p_cn)
      and b.scope_key = trim(p_scope_key)
  ) then
    raise exception '当前账号没有此团队 CN / 团期的权限';
  end if;

  return p_team_id;
end;
$$;

revoke all on function public.member_assert_write_binding(uuid, text, text)
from public, anon, authenticated;


-- ------------------------------------------------------------
-- 2. Submit or replace a payment receipt
-- ------------------------------------------------------------

drop function if exists public.member_submit_receipt(text, text, text, text);

create or replace function public.member_submit_receipt(
  p_team_id uuid,
  p_cn text,
  p_scope_key text,
  p_batch_id text,
  p_receipt_url text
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
  v_team_id := public.member_assert_write_binding(
    p_team_id, p_cn, p_scope_key
  );

  if p_batch_id is null or length(trim(p_batch_id)) = 0 then
    raise exception '请选择到货批次';
  end if;

  if length(v_url) > 2048
     or v_url !~* '^https?://[^/[:space:]]+' then
    raise exception '凭证必须是有效的 http / https 链接';
  end if;

  select d.data
  into v_data
  from public.team_data d
  where d.team_id = v_team_id
  for update;

  if v_data is null then
    raise exception '团队数据不存在';
  end if;

  v_orders := case
    when jsonb_typeof(v_data->'orders') = 'array'
      then v_data->'orders'
    else '[]'::jsonb
  end;

  if not exists (
    select 1
    from jsonb_array_elements(v_orders) o
    where o->>'buyer' = trim(p_cn)
      and o->>'activity' = trim(p_scope_key)
      and o->>'batchId' = trim(p_batch_id)
  ) then
    raise exception '找不到此 CN / 团期 / 批次的订单';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(v_orders) o
    where o->>'buyer' = trim(p_cn)
      and o->>'batchId' = trim(p_batch_id)
      and coalesce(o->>'activity', '') <> trim(p_scope_key)
  ) then
    raise exception '该 CN 在同一批次涉及其他团期，付款记录无法安全区分，请联系团长';
  end if;

  insert into public.team_data_history(team_id, data, source)
  values (v_team_id, v_data, 'member');

  select
    coalesce(
      jsonb_agg(
        case
          when p->>'buyer' = trim(p_cn)
           and p->>'batchId' = trim(p_batch_id)
          then p || jsonb_build_object(
            'receipt', v_url,
            'receiptDate', now(),
            'status', '待审核'
          )
          else p
        end
      ),
      '[]'::jsonb
    ),
    coalesce(
      bool_or(
        p->>'buyer' = trim(p_cn)
        and p->>'batchId' = trim(p_batch_id)
      ),
      false
    )
  into v_payments, v_found
  from jsonb_array_elements(
    case
      when jsonb_typeof(v_data->'payments') = 'array'
        then v_data->'payments'
      else '[]'::jsonb
    end
  ) p;

  if not v_found then
    v_payments := v_payments || jsonb_build_array(
      jsonb_build_object(
        'id', gen_random_uuid()::text,
        'batchId', trim(p_batch_id),
        'buyer', trim(p_cn),
        'status', '待审核',
        'receipt', v_url,
        'receiptDate', now()
      )
    );
  end if;

  v_data := jsonb_set(v_data, '{payments}', v_payments, true);

  update public.team_data
  set data = v_data, updated_at = now()
  where team_id = v_team_id;

  return json_build_object(
    'ok', true,
    'teamId', v_team_id,
    'status', '待审核'
  );
end;
$$;


-- ------------------------------------------------------------
-- 3. Confirm receipt of an order
-- ------------------------------------------------------------

drop function if exists public.member_confirm_received(text, text, text);

create or replace function public.member_confirm_received(
  p_team_id uuid,
  p_order_id text,
  p_cn text,
  p_scope_key text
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
  v_team_id := public.member_assert_write_binding(
    p_team_id, p_cn, p_scope_key
  );

  if p_order_id is null or length(trim(p_order_id)) = 0 then
    raise exception '缺少订单编号';
  end if;

  select d.data
  into v_data
  from public.team_data d
  where d.team_id = v_team_id
  for update;

  if v_data is null then
    raise exception '团队数据不存在';
  end if;

  select
    coalesce(
      jsonb_agg(
        case
          when o->>'id' = trim(p_order_id)
           and o->>'buyer' = trim(p_cn)
           and o->>'activity' = trim(p_scope_key)
           and coalesce(o->>'shipped', '未发') = '已发'
          then o || jsonb_build_object(
            'received', true,
            'receivedAt', now()
          )
          else o
        end
      ),
      '[]'::jsonb
    ),
    coalesce(
      bool_or(
        o->>'id' = trim(p_order_id)
        and o->>'buyer' = trim(p_cn)
        and o->>'activity' = trim(p_scope_key)
        and coalesce(o->>'shipped', '未发') = '已发'
      ),
      false
    )
  into v_orders, v_found
  from jsonb_array_elements(
    case
      when jsonb_typeof(v_data->'orders') = 'array'
        then v_data->'orders'
      else '[]'::jsonb
    end
  ) o;

  if not v_found then
    raise exception '订单不存在、未发货或不属于当前账号';
  end if;

  insert into public.team_data_history(team_id, data, source)
  values (v_team_id, v_data, 'member');

  v_data := jsonb_set(v_data, '{orders}', v_orders, true);

  update public.team_data
  set data = v_data, updated_at = now()
  where team_id = v_team_id;

  return json_build_object(
    'ok', true,
    'teamId', v_team_id,
    'received', true,
    'orderId', p_order_id
  );
end;
$$;


-- ------------------------------------------------------------
-- 4. Submit an address request for admin approval
-- ------------------------------------------------------------

drop function if exists public.member_submit_address(text, text, text);

create or replace function public.member_submit_address(
  p_team_id uuid,
  p_cn text,
  p_scope_key text,
  p_address text
)
returns json
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_team_id uuid;
  v_uid uuid := auth.uid();
begin
  v_team_id := public.member_assert_write_binding(
    p_team_id, p_cn, p_scope_key
  );

  if p_address is null
     or length(trim(p_address)) < 5
     or length(trim(p_address)) > 1000 then
    raise exception '收件地址长度必须为 5–1000 个字符';
  end if;

  if exists (
    select 1
    from public.member_cn_bindings b
    where b.team_id = v_team_id
      and b.cn = trim(p_cn)
      and b.user_id <> v_uid
  ) then
    raise exception '该团队 CN 已绑定其他账号，为避免地址串用，请联系团长处理';
  end if;

  if exists (
    select 1
    from public.member_requests r
    where r.team_id = v_team_id
      and r.user_id = v_uid
      and r.request_type = 'address'
      and r.cn = trim(p_cn)
      and r.scope_key = trim(p_scope_key)
      and r.status = 'pending'
  ) then
    raise exception '该团期 / CN 已有待审核的地址申请，请等待团长处理';
  end if;

  insert into public.member_requests(
    team_id, user_id, request_type, cn, scope_key, payload
  )
  values (
    v_team_id, v_uid, 'address', trim(p_cn), trim(p_scope_key),
    jsonb_build_object('address', trim(p_address))
  );

  return json_build_object(
    'ok', true,
    'teamId', v_team_id,
    'status', 'pending',
    'message', '地址申请已提交，等待团长审核'
  );
end;
$$;


-- ------------------------------------------------------------
-- 5. Get transfer warehouse options for one team
-- ------------------------------------------------------------

drop function if exists public.member_get_transfer_options(text, text);

create or replace function public.member_get_transfer_options(
  p_team_id uuid,
  p_cn text,
  p_scope_key text
)
returns json
language plpgsql
security definer
stable
set search_path = public, auth
as $$
declare
  v_team_id uuid;
  v_data jsonb;
  v_result json;
begin
  v_team_id := public.member_assert_write_binding(
    p_team_id, p_cn, p_scope_key
  );

  select d.data
  into v_data
  from public.team_data d
  where d.team_id = v_team_id;

  if v_data is null then
    raise exception '团队数据不存在';
  end if;

  select coalesce(
    json_agg(
      json_build_object(
        'id', w->>'id',
        'name', w->>'name'
      )
      order by w->>'name'
    ),
    '[]'::json
  )
  into v_result
  from jsonb_array_elements(
    case
      when jsonb_typeof(v_data->'warehouses') = 'array'
        then v_data->'warehouses'
      else '[]'::jsonb
    end
  ) w
  where nullif(w->>'id', '') is not null
    and nullif(w->>'name', '') is not null;

  return v_result;
end;
$$;


-- ------------------------------------------------------------
-- 6. Submit a transfer request for one team
-- ------------------------------------------------------------

drop function if exists public.member_submit_transfer_request(
  text, text, text, text, text
);

create or replace function public.member_submit_transfer_request(
  p_team_id uuid,
  p_cn text,
  p_scope_key text,
  p_batch_id text,
  p_warehouse_id text,
  p_reason text default null
)
returns json
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_uid uuid := auth.uid();
  v_team_id uuid;
  v_data jsonb;
  v_orders jsonb;
  v_found boolean;
begin
  v_team_id := public.member_assert_write_binding(
    p_team_id, p_cn, p_scope_key
  );

  if nullif(trim(p_batch_id), '') is null
     or nullif(trim(p_warehouse_id), '') is null then
    raise exception '请选择批次和目标囤货地';
  end if;

  if length(coalesce(p_reason, '')) > 500 then
    raise exception '申请理由不能超过 500 个字符';
  end if;

  select d.data
  into v_data
  from public.team_data d
  where d.team_id = v_team_id
  for update;

  if v_data is null then
    raise exception '团队数据不存在';
  end if;

  if not exists (
    select 1
    from jsonb_array_elements(
      case
        when jsonb_typeof(v_data->'warehouses') = 'array'
          then v_data->'warehouses'
        else '[]'::jsonb
      end
    ) w
    where w->>'id' = trim(p_warehouse_id)
  ) then
    raise exception '目标囤货地不存在，请刷新后重试';
  end if;

  v_orders := case
    when jsonb_typeof(v_data->'orders') = 'array'
      then v_data->'orders'
    else '[]'::jsonb
  end;

  select exists (
    select 1
    from jsonb_array_elements(v_orders) o
    where o->>'buyer' = trim(p_cn)
      and o->>'activity' = trim(p_scope_key)
      and o->>'batchId' = trim(p_batch_id)
  )
  into v_found;

  if not v_found then
    raise exception '该团期 / CN / 批次没有可申请换仓的订单';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(v_orders) o
    where o->>'buyer' = trim(p_cn)
      and o->>'activity' = trim(p_scope_key)
      and o->>'batchId' = trim(p_batch_id)
      and coalesce(o->>'shipped', '未发') = '已发'
  ) then
    raise exception '该批次已有已发货订单，不能申请换仓';
  end if;

  if exists (
    select 1
    from public.member_requests r
    where r.team_id = v_team_id
      and r.user_id = v_uid
      and r.request_type = 'transfer'
      and r.cn = trim(p_cn)
      and r.scope_key = trim(p_scope_key)
      and r.batch_id = trim(p_batch_id)
      and r.status = 'pending'
  ) then
    raise exception '该批次已有待审核的换仓申请';
  end if;

  insert into public.member_requests(
    team_id, user_id, request_type, cn, scope_key, batch_id, payload
  )
  values (
    v_team_id, v_uid, 'transfer', trim(p_cn), trim(p_scope_key),
    trim(p_batch_id),
    jsonb_build_object(
      'warehouseId', trim(p_warehouse_id),
      'reason', left(coalesce(p_reason, ''), 500)
    )
  );

  return json_build_object(
    'ok', true,
    'teamId', v_team_id,
    'status', 'pending',
    'message', '换仓申请已提交，等待团长审核'
  );
end;
$$;


-- ------------------------------------------------------------
-- 7. Admin: list requests for one team only
-- ------------------------------------------------------------

drop function if exists public.admin_list_member_requests(text);

create or replace function public.admin_list_member_requests(
  p_token text,
  p_team_id uuid
)
returns json
language plpgsql
security definer
set search_path = public, extensions, auth
as $$
declare
  v_admin json;
  v_result json;
begin
  v_admin := public.admin_verify_session(p_token);

  if v_admin is null then
    raise exception '会话已过期，请重新登录';
  end if;

  if v_admin->>'role' <> 'super' then
    raise exception '仅超级管理员可以处理团员申请';
  end if;

  if p_team_id is null or not exists (
    select 1 from public.teams t where t.id = p_team_id
  ) then
    raise exception '团队不存在';
  end if;

  select coalesce(
    json_agg(x order by x->>'createdAt' desc),
    '[]'::json
  )
  into v_result
  from (
    select json_build_object(
      'id', r.id,
      'teamId', r.team_id,
      'type', r.request_type,
      'cn', r.cn,
      'scopeKey', r.scope_key,
      'batchId', r.batch_id,
      'payload', r.payload,
      'status', r.status,
      'createdAt', r.created_at,
      'email', u.email
    ) as x
    from public.member_requests r
    join auth.users u on u.id = r.user_id
    where r.team_id = p_team_id
      and r.status = 'pending'
  ) q;

  return v_result;
end;
$$;


-- ------------------------------------------------------------
-- 8. Admin: review a request within the specified team
-- ------------------------------------------------------------

drop function if exists public.admin_review_member_request(
  text, uuid, text, text
);

create or replace function public.admin_review_member_request(
  p_token text,
  p_team_id uuid,
  p_request_id uuid,
  p_decision text,
  p_note text default null
)
returns json
language plpgsql
security definer
set search_path = public, extensions, auth
as $$
declare
  v_admin json;
  v_req public.member_requests%rowtype;
  v_data jsonb;
  v_addresses jsonb;
  v_transfers jsonb;
  v_orders jsonb;
  v_count integer;
begin
  v_admin := public.admin_verify_session(p_token);

  if v_admin is null then
    raise exception '会话已过期，请重新登录';
  end if;

  if v_admin->>'role' <> 'super' then
    raise exception '仅超级管理员可以处理团员申请';
  end if;

  if p_team_id is null or not exists (
    select 1 from public.teams t where t.id = p_team_id
  ) then
    raise exception '团队不存在';
  end if;

  if p_decision not in ('approved', 'rejected') then
    raise exception '审核结果不合法';
  end if;

  select r.*
  into v_req
  from public.member_requests r
  where r.id = p_request_id
    and r.team_id = p_team_id
  for update;

  if not found then
    raise exception '该团队中不存在此申请';
  end if;

  if v_req.status <> 'pending' then
    raise exception '该申请已处理';
  end if;

  if p_decision = 'approved' then
    select d.data
    into v_data
    from public.team_data d
    where d.team_id = p_team_id
    for update;

    if v_data is null then
      raise exception '团队数据不存在';
    end if;

    if v_req.request_type = 'address' then

      if exists (
        select 1
        from public.member_cn_bindings b
        where b.team_id = p_team_id
          and b.cn = v_req.cn
          and b.user_id <> v_req.user_id
      ) then
        raise exception '该团队 CN 已绑定其他账号，不能将地址写入地址簿';
      end if;

      insert into public.team_data_history(team_id, data, source)
      values (p_team_id, v_data, 'member');

      v_addresses := case
        when jsonb_typeof(v_data->'addresses') = 'object'
          then v_data->'addresses'
        else '{}'::jsonb
      end;

      v_addresses := v_addresses || jsonb_build_object(
        v_req.cn,
        v_req.payload->>'address'
      );

      v_data := jsonb_set(
        v_data, '{addresses}', v_addresses, true
      );

    elsif v_req.request_type = 'transfer' then

      if not exists (
        select 1
        from jsonb_array_elements(
          case
            when jsonb_typeof(v_data->'warehouses') = 'array'
              then v_data->'warehouses'
            else '[]'::jsonb
          end
        ) w
        where w->>'id' = v_req.payload->>'warehouseId'
      ) then
        raise exception '原申请的目标囤货地已不存在，请驳回并让团员重新申请';
      end if;

      select count(*)
      into v_count
      from jsonb_array_elements(
        case
          when jsonb_typeof(v_data->'orders') = 'array'
            then v_data->'orders'
          else '[]'::jsonb
        end
      ) o
      where o->>'buyer' = v_req.cn
        and o->>'activity' = v_req.scope_key
        and o->>'batchId' = v_req.batch_id;

      if v_count = 0 then
        raise exception '找不到对应订单，未执行换仓';
      end if;

      if exists (
        select 1
        from jsonb_array_elements(
          case
            when jsonb_typeof(v_data->'orders') = 'array'
              then v_data->'orders'
            else '[]'::jsonb
          end
        ) o
        where o->>'buyer' = v_req.cn
          and o->>'activity' = v_req.scope_key
          and o->>'batchId' = v_req.batch_id
          and coalesce(o->>'shipped', '未发') = '已发'
      ) then
        raise exception '该批次已有已发货订单，不能批准换仓';
      end if;

      insert into public.team_data_history(team_id, data, source)
      values (p_team_id, v_data, 'member');

      select coalesce(
        jsonb_agg(
          case
            when o->>'buyer' = v_req.cn
             and o->>'activity' = v_req.scope_key
             and o->>'batchId' = v_req.batch_id
            then o || jsonb_build_object(
              'warehouseId', v_req.payload->>'warehouseId'
            )
            else o
          end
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
      ) o;

      v_data := jsonb_set(v_data, '{orders}', v_orders, true);

      v_transfers := case
        when jsonb_typeof(v_data->'transfers') = 'array'
          then v_data->'transfers'
        else '[]'::jsonb
      end;

      v_transfers := v_transfers || jsonb_build_array(
        jsonb_build_object(
          'id', v_req.id::text,
          'buyer', v_req.cn,
          'batchId', v_req.batch_id,
          'toWarehouseId', v_req.payload->>'warehouseId',
          'reason', coalesce(v_req.payload->>'reason', ''),
          'status', '已同意',
          'date', to_char(now(), 'YYYY-MM-DD')
        )
      );

      v_data := jsonb_set(
        v_data, '{transfers}', v_transfers, true
      );

    else
      raise exception '未知的申请类型';
    end if;

    update public.team_data
    set data = v_data, updated_at = now()
    where team_id = p_team_id;
  end if;

  update public.member_requests
  set status = p_decision,
      reviewed_at = now(),
      reviewed_by = (v_admin->>'id')::uuid,
      review_note = left(coalesce(p_note, ''), 500)
  where id = p_request_id
    and team_id = p_team_id;

  perform public.admin_audit(
    v_admin,
    'member_request_' || p_decision,
    jsonb_build_object(
      'request_id', p_request_id,
      'team_id', p_team_id,
      'type', v_req.request_type,
      'cn', v_req.cn,
      'scope_key', v_req.scope_key
    )
  );

  return json_build_object(
    'id', p_request_id,
    'teamId', p_team_id,
    'status', p_decision
  );
end;
$$;


-- ------------------------------------------------------------
-- 9. Explicit RPC permissions
-- ------------------------------------------------------------

revoke all on function public.member_submit_receipt(
  uuid, text, text, text, text
) from public, anon;

revoke all on function public.member_confirm_received(
  uuid, text, text, text
) from public, anon;

revoke all on function public.member_submit_address(
  uuid, text, text, text
) from public, anon;

revoke all on function public.member_get_transfer_options(
  uuid, text, text
) from public, anon;

revoke all on function public.member_submit_transfer_request(
  uuid, text, text, text, text, text
) from public, anon;

revoke all on function public.admin_list_member_requests(
  text, uuid
) from public, anon, authenticated;

revoke all on function public.admin_review_member_request(
  text, uuid, uuid, text, text
) from public, anon, authenticated;

grant execute on function public.member_submit_receipt(
  uuid, text, text, text, text
) to authenticated;

grant execute on function public.member_confirm_received(
  uuid, text, text, text
) to authenticated;

grant execute on function public.member_submit_address(
  uuid, text, text, text
) to authenticated;

grant execute on function public.member_get_transfer_options(
  uuid, text, text
) to authenticated;

grant execute on function public.member_submit_transfer_request(
  uuid, text, text, text, text, text
) to authenticated;

-- Admin uses its own verified token, not a Supabase Auth user session.
grant execute on function public.admin_list_member_requests(
  text, uuid
) to anon, authenticated;

grant execute on function public.admin_review_member_request(
  text, uuid, uuid, text, text
) to anon, authenticated;

comment on function public.member_submit_receipt(
  uuid, text, text, text, text
) is 'Submit receipt within the authenticated member team and binding.';

comment on function public.member_confirm_received(
  uuid, text, text, text
) is 'Confirm a shipped order within the authenticated member team and binding.';

comment on function public.member_submit_address(
  uuid, text, text, text
) is 'Submit a team-scoped address request for admin approval.';

comment on function public.member_get_transfer_options(
  uuid, text, text
) is 'Return warehouse options only for the authorized member team.';

comment on function public.member_submit_transfer_request(
  uuid, text, text, text, text, text
) is 'Submit a team-scoped warehouse transfer request.';

comment on function public.admin_list_member_requests(
  text, uuid
) is 'List pending member requests for one team only.';

comment on function public.admin_review_member_request(
  text, uuid, uuid, text, text
) is 'Review a member request only within its explicitly selected team.';

commit;
