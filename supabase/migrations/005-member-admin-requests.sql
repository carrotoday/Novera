-- Aoi-system member accounts Phase 6: member address/warehouse requests + admin review.
-- Apply AFTER the base schema and migrations 001-004 on a TEST Supabase project first.

create table if not exists public.member_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  request_type text not null check (request_type in ('address','transfer')),
  cn text not null,
  scope_key text not null,
  batch_id text,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.admins(id) on delete set null,
  review_note text
);
create index if not exists member_requests_status_created_idx on public.member_requests(status, created_at desc);
create index if not exists member_requests_user_idx on public.member_requests(user_id, created_at desc);
alter table public.member_requests enable row level security;
revoke all on public.member_requests from anon, authenticated, public;

-- Address submission now creates a pending request; the old address book changes only after admin approval.
create or replace function public.member_submit_address(p_cn text, p_scope_key text, p_address text)
returns json language plpgsql security definer set search_path = public, auth as $$
declare v_uid uuid := auth.uid(); v_team_id uuid;
begin
  v_team_id := public.member_assert_write_binding(p_cn, p_scope_key);
  if p_address is null or length(trim(p_address)) < 5 or length(trim(p_address)) > 1000 then
    raise exception '收件地址长度必须为 5–1000 个字符';
  end if;
  if exists (select 1 from public.member_cn_bindings b where b.cn=trim(p_cn) and b.user_id<>v_uid) then
    raise exception '该 CN 也绑定了其他账号，为避免地址串用，请联系团长处理';
  end if;
  if exists (select 1 from public.member_requests r where r.user_id=v_uid and r.request_type='address' and r.cn=trim(p_cn) and r.scope_key=trim(p_scope_key) and r.status='pending') then
    raise exception '该团期 / CN 已有待审核的地址申请，请等待团长处理';
  end if;
  insert into public.member_requests(user_id,request_type,cn,scope_key,payload)
  values(v_uid,'address',trim(p_cn),trim(p_scope_key),jsonb_build_object('address',trim(p_address)));
  return json_build_object('ok',true,'status','pending','message','地址申请已提交，等待团长审核');
end; $$;

-- Return only warehouse IDs and names needed to create a transfer request.
create or replace function public.member_get_transfer_options(p_cn text, p_scope_key text)
returns json language plpgsql security definer stable set search_path = public, auth as $$
declare v_team_id uuid; v_data jsonb; v_result json;
begin
  v_team_id := public.member_assert_write_binding(p_cn,p_scope_key);
  select data into v_data from public.team_data where team_id=v_team_id;
  select coalesce(json_agg(json_build_object('id',w->>'id','name',w->>'name') order by w->>'name'),'[]'::json)
    into v_result from jsonb_array_elements(coalesce(v_data->'warehouses','[]'::jsonb)) w
    where nullif(w->>'id','') is not null and nullif(w->>'name','') is not null;
  return v_result;
end; $$;

create or replace function public.member_submit_transfer_request(
  p_cn text,p_scope_key text,p_batch_id text,p_warehouse_id text,p_reason text default null
) returns json language plpgsql security definer set search_path = public, auth as $$
declare v_uid uuid:=auth.uid(); v_team_id uuid; v_data jsonb; v_orders jsonb; v_found boolean;
begin
  v_team_id:=public.member_assert_write_binding(p_cn,p_scope_key);
  if nullif(trim(p_batch_id),'') is null or nullif(trim(p_warehouse_id),'') is null then raise exception '请选择批次和目标囤货地'; end if;
  if length(coalesce(p_reason,''))>500 then raise exception '申请理由不能超过 500 个字符'; end if;
  select data into v_data from public.team_data where team_id=v_team_id;
  if not exists(select 1 from jsonb_array_elements(coalesce(v_data->'warehouses','[]'::jsonb)) w where w->>'id'=trim(p_warehouse_id)) then
    raise exception '目标囤货地不存在，请刷新后重试';
  end if;
  select exists(select 1 from jsonb_array_elements(coalesce(v_data->'orders','[]'::jsonb)) o
    where o->>'buyer'=trim(p_cn) and o->>'activity'=trim(p_scope_key) and o->>'batchId'=trim(p_batch_id)) into v_found;
  if not v_found then raise exception '该团期 / CN / 批次没有可申请换仓的订单'; end if;
  if exists(select 1 from jsonb_array_elements(coalesce(v_data->'orders','[]'::jsonb)) o
    where o->>'buyer'=trim(p_cn) and o->>'activity'=trim(p_scope_key) and o->>'batchId'=trim(p_batch_id) and coalesce(o->>'shipped','未发')='已发') then
    raise exception '该批次已有已发货订单，不能申请换仓';
  end if;
  if exists(select 1 from public.member_requests r where r.user_id=v_uid and r.request_type='transfer' and r.cn=trim(p_cn) and r.scope_key=trim(p_scope_key) and r.batch_id=trim(p_batch_id) and r.status='pending') then
    raise exception '该批次已有待审核的换仓申请';
  end if;
  insert into public.member_requests(user_id,request_type,cn,scope_key,batch_id,payload)
  values(v_uid,'transfer',trim(p_cn),trim(p_scope_key),trim(p_batch_id),jsonb_build_object('warehouseId',trim(p_warehouse_id),'reason',left(coalesce(p_reason,''),500)));
  return json_build_object('ok',true,'status','pending','message','换仓申请已提交，等待团长审核');
end; $$;

-- Super-admin only: list pending requests. Address text is disclosed only to the authenticated administrator RPC.
create or replace function public.admin_list_member_requests(p_token text)
returns json language plpgsql security definer set search_path = public, extensions, auth as $$
#variable_conflict use_variable
declare v_admin json; v_result json;
begin
  v_admin:=public.admin_verify_session(p_token);
  if v_admin is null then raise exception '会话已过期，请重新登录'; end if;
  if v_admin->>'role'<>'super' then raise exception '仅超级管理员可以处理团员申请'; end if;
  select coalesce(json_agg(x order by x->>'createdAt' desc),'[]'::json) into v_result from (
    select json_build_object('id',r.id,'type',r.request_type,'cn',r.cn,'scopeKey',r.scope_key,'batchId',r.batch_id,
      'payload',r.payload,'status',r.status,'createdAt',r.created_at,'email',u.email) x
    from public.member_requests r join auth.users u on u.id=r.user_id where r.status='pending'
  ) q;
  return v_result;
end; $$;

create or replace function public.admin_review_member_request(p_token text,p_request_id uuid,p_decision text,p_note text default null)
returns json language plpgsql security definer set search_path = public, extensions, auth as $$
#variable_conflict use_variable
declare v_admin json; v_req public.member_requests%rowtype; v_team_id uuid; v_data jsonb; v_addresses jsonb; v_transfers jsonb; v_orders jsonb; v_count integer;
begin
  v_admin:=public.admin_verify_session(p_token);
  if v_admin is null then raise exception '会话已过期，请重新登录'; end if;
  if v_admin->>'role'<>'super' then raise exception '仅超级管理员可以处理团员申请'; end if;
  if p_decision not in ('approved','rejected') then raise exception '审核结果不合法'; end if;
  select * into v_req from public.member_requests where id=p_request_id for update;
  if not found then raise exception '申请不存在'; end if;
  if v_req.status<>'pending' then raise exception '该申请已处理'; end if;
  select id into v_team_id from public.teams order by created_at limit 1;
  if v_team_id is null then raise exception '团队尚未初始化'; end if;
  if p_decision='approved' then
    select data into v_data from public.team_data where team_id=v_team_id for update;
    if v_req.request_type='address' then
      if exists(select 1 from public.member_cn_bindings b where b.cn=v_req.cn and b.user_id<>v_req.user_id) then
        raise exception '该 CN 已绑定其他账号，不能将地址写入旧版 CN 地址簿';
      end if;
      insert into public.team_data_history(team_id,data,source) values(v_team_id,v_data,'member');
      v_addresses:=case when jsonb_typeof(v_data->'addresses')='object' then v_data->'addresses' else '{}'::jsonb end;
      v_addresses:=v_addresses||jsonb_build_object(v_req.cn,v_req.payload->>'address');
      v_data:=jsonb_set(v_data,'{addresses}',v_addresses,true);
    elsif v_req.request_type='transfer' then
      if not exists(select 1 from jsonb_array_elements(coalesce(v_data->'warehouses','[]'::jsonb)) w where w->>'id'=v_req.payload->>'warehouseId') then
        raise exception '原申请的目标囤货地已不存在，请驳回并让团员重新申请';
      end if;
      select count(*) into v_count from jsonb_array_elements(coalesce(v_data->'orders','[]'::jsonb)) o
        where o->>'buyer'=v_req.cn and o->>'activity'=v_req.scope_key and o->>'batchId'=v_req.batch_id;
      if v_count=0 then raise exception '找不到对应订单，未执行换仓'; end if;
      if exists(select 1 from jsonb_array_elements(coalesce(v_data->'orders','[]'::jsonb)) o
        where o->>'buyer'=v_req.cn and o->>'activity'=v_req.scope_key and o->>'batchId'=v_req.batch_id and coalesce(o->>'shipped','未发')='已发') then
        raise exception '该批次已有已发货订单，不能批准换仓';
      end if;
      insert into public.team_data_history(team_id,data,source) values(v_team_id,v_data,'member');
      select coalesce(jsonb_agg(case when o->>'buyer'=v_req.cn and o->>'activity'=v_req.scope_key and o->>'batchId'=v_req.batch_id
        then o||jsonb_build_object('warehouseId',v_req.payload->>'warehouseId') else o end),'[]'::jsonb)
        into v_orders from jsonb_array_elements(coalesce(v_data->'orders','[]'::jsonb)) o;
      v_data:=jsonb_set(v_data,'{orders}',v_orders,true);
      -- Append a legacy-compatible transfer history row.
      v_transfers:=case when jsonb_typeof(v_data->'transfers')='array' then v_data->'transfers' else '[]'::jsonb end;
      v_transfers:=v_transfers||jsonb_build_array(jsonb_build_object('id',v_req.id::text,'buyer',v_req.cn,'batchId',v_req.batch_id,
        'toWarehouseId',v_req.payload->>'warehouseId','reason',coalesce(v_req.payload->>'reason',''),'status','已同意','date',to_char(now(),'YYYY-MM-DD')));
      v_data:=jsonb_set(v_data,'{transfers}',v_transfers,true);
    end if;
    update public.team_data set data=v_data,updated_at=now() where team_id=v_team_id;
  end if;
  update public.member_requests set status=p_decision,reviewed_at=now(),reviewed_by=(v_admin->>'id')::uuid,review_note=left(coalesce(p_note,''),500) where id=p_request_id;
  perform public.admin_audit(v_admin,'member_request_'||p_decision,jsonb_build_object('request_id',p_request_id,'type',v_req.request_type,'cn',v_req.cn,'scope_key',v_req.scope_key));
  return json_build_object('id',p_request_id,'status',p_decision);
end; $$;

revoke all on function public.member_submit_address(text,text,text) from public,anon;
grant execute on function public.member_submit_address(text,text,text) to authenticated;
revoke all on function public.member_get_transfer_options(text,text) from public,anon;
revoke all on function public.member_submit_transfer_request(text,text,text,text,text) from public,anon;
revoke all on function public.admin_list_member_requests(text) from public,anon,authenticated;
revoke all on function public.admin_review_member_request(text,uuid,text,text) from public,anon,authenticated;
grant execute on function public.member_get_transfer_options(text,text) to authenticated;
grant execute on function public.member_submit_transfer_request(text,text,text,text,text) to authenticated;
grant execute on function public.admin_list_member_requests(text) to authenticated;
grant execute on function public.admin_review_member_request(text,uuid,text,text) to authenticated;

comment on table public.member_requests is 'Private member address and warehouse transfer requests; accessible only through permission-checked RPCs.';
