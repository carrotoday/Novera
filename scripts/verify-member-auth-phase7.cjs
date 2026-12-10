const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const baseline = fs.readFileSync(path.join(root, 'supabase-schema.sql'), 'utf8');
const phase5 = fs.readFileSync(path.join(root, 'supabase/migrations/004-member-safe-writes.sql'), 'utf8');
const phase6 = fs.readFileSync(path.join(root, 'supabase/migrations/005-member-admin-requests.sql'), 'utf8');
const phase7 = fs.readFileSync(path.join(root, 'supabase/migrations/006-member-review-history-compat.sql'), 'utf8');
const checks = [
  ['baseline history source constraint permits only admin/member', /source\s+text\s+not null\s+default\s+'admin'\s+check\s*\(source\s+in\s*\('admin',\s*'member'\)\)/i.test(baseline)],
  ['phase 5 writes use allowed member source', /team_data_history\s*\(team_id,\s*data,\s*source\)\s*values\s*\(\s*v_team_id,\s*v_data,\s*'member'\s*\)/i.test(phase5)],
  ['phase 6 address snapshot now uses allowed member source', /values\s*\(v_team_id,\s*v_data,\s*'member'\)/i.test(phase6) && !/member_request_address|member_request_transfer/.test(phase6)],
  ['phase 7 replaces admin review RPC', /create or replace function public\.admin_review_member_request/i.test(phase7)],
  ['phase 7 address and transfer snapshots use allowed source', (phase7.match(/values\s*\(v_team_id,\s*v_data,\s*'member'\s*\)/gi) || []).length === 2],
  ['phase 7 retains super-admin authorization', /v_admin->>'role'\s*<>\s*'super'/i.test(phase7)],
  ['phase 7 retains exact CN/scope/batch transfer matching', /o->>'buyer'\s*=\s*v_req\.cn[\s\S]*?o->>'activity'\s*=\s*v_req\.scope_key[\s\S]*?o->>'batchId'\s*=\s*v_req\.batch_id/i.test(phase7)],
  ['phase 7 retains shipped-order protection', /已有已发货订单，不能批准换仓/.test(phase7)],
  ['phase 7 retains execute grants for authenticated role', /grant execute on function public\.admin_review_member_request\(text, uuid, text, text\) to authenticated/i.test(phase7)]
];
let failed = false;
for (const [label, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`);
  if (!ok) failed = true;
}
if (failed) process.exit(1);
console.log(`\n${checks.length}/${checks.length} phase-7 static checks passed.`);
