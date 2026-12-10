import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const migration = readFileSync(resolve(__dirname, '../supabase/migrations/002-member-private-data-read.sql'), 'utf8');
const api = readFileSync(resolve(__dirname, '../js/member-auth-data-v1.js'), 'utf8');
const index = readFileSync(resolve(__dirname, '../index.html'), 'utf8');

describe('member_get_my_data：第三阶段个人数据读取安全边界', () => {
  it('仅认证用户可执行，并要求审核通过和邮箱验证', () => {
    expect(migration).toMatch(/v_uid := auth\.uid\(\)/);
    expect(migration).toMatch(/v_status is distinct from 'approved'/);
    expect(migration).toMatch(/v_email_confirmed_at is null/);
    expect(migration).toMatch(/revoke all on function public\.member_get_my_data\(\) from public, anon/);
    expect(migration).toMatch(/grant execute on function public\.member_get_my_data\(\) to authenticated/);
  });

  it('不接受浏览器传入 CN，订单按账号绑定的 buyer + activity 过滤', () => {
    expect(migration).toMatch(/from public\.member_cn_bindings b\s+where b\.user_id = v_uid/);
    expect(migration).toMatch(/o->>'buyer' = any\(v_cns\)/);
    expect(migration).toMatch(/o->>'activity' = any\(v_scopes\)/);
    expect(migration).not.toMatch(/member_get_my_data\([^)]*p_cn/i);
  });

  it('旧 JSON 按 CN 存储的隐私字段遇到 CN 重复绑定时不返回', () => {
    expect(migration).toMatch(/other_binding\.cn = mine\.cn and other_binding\.user_id <> v_uid/);
    expect(migration).toMatch(/where k = any\(v_private_cns\)/);
    expect(migration).toMatch(/v_cn_changes := '\[\]'::jsonb/);
  });

  it('团员数据接口是只读 RPC 包装，未将旧密钥写接口作为回退', () => {
    expect(api).toMatch(/rpc\(\s*['"]member_get_my_data['"]\s*,\s*\{\s*p_team_id\s*:\s*teamId\s*\}\s*\)/);
    expect(api).not.toMatch(/get_team_by_member_key|update_team_data_by_member_key/);
    expect(index).toMatch(/js\/member-auth-data-v1\.js/);
  });
});
