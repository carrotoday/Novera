import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const sql = readFileSync('supabase/migrations/20261209130437_multiteam_member_read_013.sql', 'utf8');

describe('013 多团队团员数据读取安全', () => {
  it('必须验证登录身份和指定团队', () => {
    expect(sql).toMatch(/v_uid\s*:=\s*auth\.uid\(\)/i);
    expect(sql).toMatch(/if\s+p_team_id\s+is\s+null/i);
    expect(sql).toMatch(/m\.team_id\s*=\s*t\.id/i);
    expect(sql).toMatch(/m\.user_id\s*=\s*v_uid/i);
    expect(sql).toMatch(/m\.status\s*=\s*'approved'/i);
  });

  it('必须要求邮箱验证完成', () => {
    expect(sql).toMatch(/auth\.users/i);
    expect(sql).toMatch(/email_confirmed_at/i);
    expect(sql).toMatch(/if\s+v_email_confirmed_at\s+is\s+null/i);
  });

  it('CN 和团期绑定必须同时限制团队及用户', () => {
    expect(sql).toMatch(/b\.user_id\s*=\s*v_uid\s+and\s+b\.team_id\s*=\s*p_team_id/i);
    expect(sql).toMatch(/b\.cn\s*=\s*o->>'buyer'/i);
    expect(sql).toMatch(/b\.scope_key\s*=\s*o->>'activity'/i);
  });

  it('批次只能从已过滤订单中取得', () => {
    expect(sql).toMatch(/from\s+jsonb_array_elements\(v_orders\)\s+x/i);
    expect(sql).toMatch(/b->>'id'\s*=\s*any\(v_batch_ids\)/i);
  });

  it('付款必须限制 CN、批次，并排除混合团期批次', () => {
    expect(sql).toMatch(/p->>'buyer'\s*=\s*any\(v_cns\)/i);
    expect(sql).toMatch(/p->>'batchId'\s*=\s*any\(v_batch_ids\)/i);
    expect(sql).toMatch(/hidden_o->>'buyer'/i);
    expect(sql).toMatch(/hidden_o->>'batchId'/i);
    expect(sql).toMatch(/allowed_binding\.team_id\s*=\s*p_team_id/i);
    expect(sql).toMatch(/allowed_binding\.scope_key\s*=\s*hidden_o->>'activity'/i);
  });

  it('不得向团员返回内部敏感数据', () => {
    for (const field of ['addresses', 'memberMeta', 'warehouses', 'products', 'notifications', 'transfers']) {
      expect(sql).toMatch(new RegExp("'" + field + "'\\s*,\\s*'(?:\\{\\}|\\[\\])'::jsonb"));
    }
  });

  it('旧无参数入口必须删除，新入口只允许登录用户执行', () => {
    expect(sql).toMatch(/drop\s+function\s+if\s+exists\s+public\.member_get_my_data\(\)/i);
    expect(sql).toMatch(/revoke\s+all\s+on\s+function\s+public\.member_get_my_data\(uuid\)[\s\S]*?from\s+public,\s*anon,\s*authenticated/i);
    expect(sql).toMatch(/grant\s+execute\s+on\s+function\s+public\.member_get_my_data\(uuid\)\s+to\s+authenticated/i);
  });
});

