const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const sql = fs.readFileSync(path.join(root, 'supabase/migrations/005-member-admin-requests.sql'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const portal = fs.readFileSync(path.join(root, 'js/member-auth-portal-v1.js'), 'utf8');
const admin = fs.readFileSync(path.join(root, 'js/member-auth-requests-admin.js'), 'utf8');
const checks = [
  ['private request table has RLS', /alter table public\.member_requests enable row level security/i.test(sql)],
  ['browser roles have no direct table access', /revoke all on public\.member_requests from anon, authenticated, public/i.test(sql)],
  ['address submission queues instead of writing address book', /insert into public\.member_requests\(user_id,request_type,cn,scope_key,payload\)[\s\S]*?'address'/i.test(sql)],
  ['member transfer options use binding assertion', /member_get_transfer_options[\s\S]*?member_assert_write_binding/i.test(sql)],
  ['transfer request validates exact CN/scope/batch', /o->>'buyer'=trim\(p_cn\) and o->>'activity'=trim\(p_scope_key\) and o->>'batchId'=trim\(p_batch_id\)/i.test(sql)],
  ['transfer rejects shipped orders', /已有已发货订单，不能申请换仓/i.test(sql)],
  ['admin request listing checks super role', /admin_list_member_requests[\s\S]*?role'<>'super'/i.test(sql)],
  ['admin review applies only approved requests', /if p_decision='approved' then/i.test(sql)],
  ['transfer approval updates orders by exact tuple', /o->>'buyer'=v_req\.cn and o->>'activity'=v_req\.scope_key and o->>'batchId'=v_req\.batch_id/i.test(sql)],
  ['portal submits transfer requests through RPC', /member_submit_transfer_request/.test(portal)],
  ['portal address UI reports pending review', /地址申请已提交，团长审核通过后才会更新地址簿/.test(portal)],
  ['admin review UI is included', /memberRequestAdmin\.render/.test(admin)],
  ['admin review UI is loaded', /js\/member-auth-requests-admin\.js/.test(html)],
  ['member transfer controls exist', /id="memberTransferWarehouse"/.test(html) && /id="memberTransferRequestBtn"/.test(html) && /id="memberAuthTransferReason"/.test(html)]
];
let failed = false;
for (const [label, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`);
  if (!ok) failed = true;
}
if (failed) process.exit(1);
console.log(`\n${checks.length}/${checks.length} phase-6 static checks passed.`);
