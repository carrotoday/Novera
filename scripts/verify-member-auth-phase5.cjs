const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const migration = read('supabase/migrations/004-member-safe-writes.sql');
const api = read('js/member-auth-writes-v1.js');
const portal = read('js/member-auth-portal-v1.js');
const html = read('index.html');

for (const file of ['js/member-auth-writes-v1.js', 'js/member-auth-portal-v1.js']) {
  execFileSync(process.execPath, ['--check', path.join(root, file)]);
}
for (const fn of ['member_submit_receipt', 'member_confirm_received', 'member_submit_address']) {
  if (!migration.includes(`function public.${fn}(`)) throw new Error(`Missing SQL RPC: ${fn}`);
  if (!api.includes(`'${fn}'`)) throw new Error(`Missing frontend RPC call: ${fn}`);
  if (!migration.includes(`grant execute on function public.${fn}`)) throw new Error(`Missing authenticated grant: ${fn}`);
}
for (const required of [
  "v_status is distinct from 'approved'",
  'u.email_confirmed_at',
  'b.user_id = v_uid and b.cn = trim(p_cn) and b.scope_key = trim(p_scope_key)',
  "coalesce(o->>'shipped', '未发') = '已发'",
  'b.user_id <> v_uid'
]) {
  if (!migration.includes(required)) throw new Error(`Missing server-side guard: ${required}`);
}
for (const id of ['memberWriteBinding', 'memberWriteBatch', 'memberWriteReceipt', 'memberWriteAddress']) {
  if (!html.includes(`id="${id}"`)) throw new Error(`Missing portal control: ${id}`);
}
if (!html.includes('js/member-auth-writes-v1.js')) throw new Error('Write API script is not loaded');
if (/Aoi\.member\.persist\s*\(/.test(api)) throw new Error('Unsafe full-blob write detected in member write API');
if (!portal.includes('memberAuthWrites.confirmReceived')) throw new Error('Receive confirmation is not wired');
console.log('Phase 5 static verification: PASS');
console.log('Checked: JS syntax, SQL RPC presence/grants, auth+binding guards, portal controls, no full-blob member writes.');
