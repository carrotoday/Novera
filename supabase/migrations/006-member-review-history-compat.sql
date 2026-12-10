-- Aoi-system member accounts Phase 7: compatibility fix for history source constraint.
-- The baseline team_data_history.source CHECK permits only 'admin' and 'member'.
-- Phase 6 used custom source labels, which made approvals fail at snapshot insertion.
-- This replacement preserves the existing schema and records member-triggered
-- changes with the already-supported 'member' source value.

create or replace function public.admin_review_member_request(
  p_token text, p_request_id uuid, p_decision text, p_note text default null
)
returns json
language plpgsql
security definer
set search_path = public, extensions, auth
as $$
#variable_conflict use_variable
declare
  v_admin json;
  v_req public.member_requests%rowtype;
  v_team_id uuid;
  v_data jsonb;
  v_addresses jsonb;
  v_transfers jsonb;
  v_orders jsonb;
  v_count integer;
begin
  v_admin := public.admin_verify_session(p_token);
  if v_admin is null then raise exception '会话已过期，请重新登录'; end if;
  if v_admin->>'role' <> 'super' then raise exception '仅超级管理员可以处理团员申请'; end if;
  if p_decision not in ('approved', 'rejected') then raise exception '审核结果不合法'; end if;

  select * into v_req from public.member_requests where id = p_request_id for update;
  if not found then raise exception '申请不存在'; end if;
  if v_req.status <> 'pending' then raise exception '该申请已处理'; end if;

  select id into v_team_id from public.teams order by created_at limit 1;
  if v_team_id is null then raise exception '团队尚未初始化'; end if;

  if p_decision = 'approved' then
    select data into v_data from public.team_data where team_id = v_team_id for update;
    if v_data is null then raise exception '团队数据不存在'; end if;

    if v_req.request_type = 'address' then
      if exists (
        select 1 from public.member_cn_bindings b
        where b.cn = v_req.cn and b.user_id <> v_req.user_id
      ) then raise exception '该 CN 已绑定其他账号，不能将地址写入旧版 CN 地址簿'; end if;

      insert into public.team_data_history(team_id, data, source)
      values (v_team_id, v_data, 'member');
      v_addresses := case when jsonb_typeof(v_data->'addresses') = 'object'
        then v_data->'addresses' else '{}'::jsonb end;
      v_addresses := v_addresses || jsonb_build_object(v_req.cn, v_req.payload->>'address');
      v_data := jsonb_set(v_data, '{addresses}', v_addresses, true);

    elsif v_req.request_type = 'transfer' then
      if not exists (
        select 1 from jsonb_array_elements(coalesce(v_data->'warehouses', '[]'::jsonb)) w
        where w->>'id' = v_req.payload->>'warehouseId'
      ) then raise exception '原申请的目标囤货地已不存在，请驳回并让团员重新申请'; end if;

      select count(*) into v_count
      from jsonb_array_elements(coalesce(v_data->'orders', '[]'::jsonb)) o
      where o->>'buyer' = v_req.cn and o->>'activity' = v_req.scope_key
        and o->>'batchId' = v_req.batch_id;
      if v_count = 0 then raise exception '找不到对应订单，未执行换仓'; end if;

      if exists (
        select 1 from jsonb_array_elements(coalesce(v_data->'orders', '[]'::jsonb)) o
        where o->>'buyer' = v_req.cn and o->>'activity' = v_req.scope_key
          and o->>'batchId' = v_req.batch_id and coalesce(o->>'shipped', '未发') = '已发'
      ) then raise exception '该批次已有已发货订单，不能批准换仓'; end if;

      insert into public.team_data_history(team_id, data, source)
      values (v_team_id, v_data, 'member');

      select coalesce(jsonb_agg(
        case when o->>'buyer' = v_req.cn and o->>'activity' = v_req.scope_key
          and o->>'batchId' = v_req.batch_id
          then o || jsonb_build_object('warehouseId', v_req.payload->>'warehouseId')
          else o end
      ), '[]'::jsonb)
      into v_orders
      from jsonb_array_elements(coalesce(v_data->'orders', '[]'::jsonb)) o;
      v_data := jsonb_set(v_data, '{orders}', v_orders, true);

      v_transfers := case when jsonb_typeof(v_data->'transfers') = 'array'
        then v_data->'transfers' else '[]'::jsonb end;
      v_transfers := v_transfers || jsonb_build_array(jsonb_build_object(
        'id', v_req.id::text, 'buyer', v_req.cn, 'batchId', v_req.batch_id,
        'toWarehouseId', v_req.payload->>'warehouseId',
        'reason', coalesce(v_req.payload->>'reason', ''), 'status', '已同意',
        'date', to_char(now(), 'YYYY-MM-DD')
      ));
      v_data := jsonb_set(v_data, '{transfers}', v_transfers, true);
    else
      raise exception '未知的申请类型';
    end if;

    update public.team_data set data = v_data, updated_at = now()
    where team_id = v_team_id;
  end if;

  update public.member_requests
  set status = p_decision, reviewed_at = now(),
      reviewed_by = (v_admin->>'id')::uuid, review_note = left(coalesce(p_note, ''), 500)
  where id = p_request_id;

  perform public.admin_audit(v_admin, 'member_request_' || p_decision,
    jsonb_build_object('request_id', p_request_id, 'type', v_req.request_type,
      'cn', v_req.cn, 'scope_key', v_req.scope_key));
  return json_build_object('id', p_request_id, 'status', p_decision);
end;
$$;

revoke all on function public.admin_review_member_request(text, uuid, text, text) from public, anon;
grant execute on function public.admin_review_member_request(text, uuid, text, text) to authenticated;

-- Static schema compatibility probe: source values written by member flows must
-- remain within the baseline CHECK constraint ('admin', 'member').
