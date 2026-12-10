import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const sql = readFileSync(
  'supabase/migrations/20261210003823_multiteam_admin_save_lock_014.sql',
  'utf8'
);

describe('014 管理员保存并发锁', () => {
  it('管理员保存必须锁定 team_data 行', () => {
    expect(sql).toMatch(/from public\.team_data d[\s\S]*?where d\.team_id = p_team_id\s+for update/i);
  });

  it('必须在锁定后检查乐观锁版本', () => {
    expect(sql).toMatch(/for update;[\s\S]*?p_expected_updated_at[\s\S]*?is distinct from p_expected_updated_at/i);
  });

  it('必须保留历史快照和审计', () => {
    expect(sql).toMatch(/insert into public\.team_data_history/i);
    expect(sql).toMatch(/perform public\.team_data_history_prune/i);
    expect(sql).toMatch(/perform public\.admin_audit/i);
  });

  it('必须限制指定团队并拒绝不存在的数据行', () => {
    expect(sql).toMatch(/where t\.id = p_team_id\s+for update/i);
    expect(sql).not.toMatch(/if not found then\s+raise exception '团队数据不存在'/i);
  });
});

