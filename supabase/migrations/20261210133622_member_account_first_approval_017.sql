-- 017: First approved team membership activates a pending member account.
begin;
CREATE OR REPLACE FUNCTION public.admin_review_member_account(p_token text, p_team_id uuid, p_user_id uuid, p_status text, p_note text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
#variable_conflict use_variable
declare v_admin json; v_role text;
begin
 v_admin:=public.admin_verify_session(p_token);
 if v_admin is null then raise exception '会话已过期，请重新登录'; end if;
 select a.role into v_role from public.admins a where a.id=(v_admin->>'id')::uuid;
 if v_role is distinct from 'super' then raise exception '仅超级管理员可以审核团员账号'; end if;
 if p_team_id is null then raise exception '必须指定团队'; end if;
 if p_status not in ('approved','rejected','disabled','pending') then raise exception '审核状态不合法'; end if;
 update public.member_team_memberships set status=p_status,reviewed_at=now(),reviewed_by=(v_admin->>'id')::uuid,review_note=left(coalesce(p_note,''),500) where user_id=p_user_id and team_id=p_team_id;
 if not found then raise exception '该账号尚未申请加入指定团队'; end if;
 -- 全局账号代表身份账号是否可用；首次通过任一团队审核时由 pending 转为 approved。
 -- 其他团队仍由各自 membership.status 独立控制。
 if p_status = 'approved' then
   update public.member_accounts
   set status = 'approved',
       reviewed_at = now(),
       reviewed_by = (v_admin->>'id')::uuid,
       review_note = left(coalesce(p_note,''),500)
   where user_id = p_user_id and status = 'pending';
 end if;
 perform public.admin_audit(v_admin::jsonb,'member_account_review',jsonb_build_object('team_id',p_team_id,'user_id',p_user_id,'status',p_status));
 return json_build_object('teamId',p_team_id,'userId',p_user_id,'status',p_status);
end; $function$;
commit;
