// 新版团员认证与多团队 RPC 安全守护
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (path) => readFileSync(resolve(process.cwd(), path), 'utf8');

const member = read('js/member.js');
const data = read('js/data.js');
const portal = read('js/member-auth-portal-v1.js');
const writes = read('js/member-auth-writes-v1.js');
const memberReadSql = read('supabase/migrations/20261209130437_multiteam_member_read_013.sql');
const memberWritesSql = read('supabase/migrations/20261209130354_multiteam_member_operations_012.sql');

describe('新版团员模块：兼容接口最小化', () => {
  it('只保留新版系统和发货页面需要的三个接口', () => {
    expect(member).toMatch(/Aoi\.member\.state\s*=/);
    expect(member).toMatch(/Aoi\.member\.ensure\s*=/);
    expect(member).toMatch(/Aoi\.member\.address\s*=/);
    expect(member).not.toMatch(/Aoi\.member\.enter\s*=/);
    expect(member).not.toMatch(/Aoi\.member\.persist\s*=/);
    expect(member).not.toMatch(/Aoi\.member\.saveAddress\s*=/);
    expect(member).not.toMatch(/Aoi\.member\.submitTransfer\s*=/);
    expect(member).not.toMatch(/Aoi\.member\.submitCnChange\s*=/);
  });

  it('新版团员入口仍调用必要的初始化接口', () => {
    expect(portal).toMatch(/Aoi\.member\.ensure\(\)/);
    expect(portal).toMatch(/Aoi\.member\.state\s*=/);
  });

  it('旧版密钥读写包装函数不再存在', () => {
    expect(data).not.toMatch(/getTeamDataByMemberKey/);
    expect(data).not.toMatch(/saveTeamDataByMemberKey/);
  });
});

describe('新版团员 RPC：前端入口与数据库迁移', () => {
  it('新版团员模块使用独立认证和提交 RPC', () => {
    expect(portal).toContain('member_get_my_data');
    expect(writes).toContain('member_submit_receipt');
    expect(writes).toContain('member_submit_address');
    expect(portal).toContain('member_submit_transfer_request');
    expect(writes).toContain('member_confirm_received');
  });

  it('多团队读取 RPC 仅授权 authenticated，且明确指定团队', () => {
    expect(memberReadSql).toMatch(/create or replace function public\.member_get_my_data\(p_team_id uuid\)/i);
    expect(memberReadSql).toMatch(/revoke all on function public\.member_get_my_data\(uuid\)\s+from public, anon, authenticated/i);
    expect(memberReadSql).toMatch(/grant execute on function public\.member_get_my_data\(uuid\)\s+to authenticated/i);
  });

  it('新版成员提交 RPC 仅授权 authenticated', () => {
    const names = [
      'member_submit_receipt',
      'member_submit_address',
      'member_submit_transfer_request',
      'member_confirm_received'
    ];

    for (const name of names) {
      expect(memberWritesSql).toContain(name);
      expect(memberWritesSql).toMatch(
        new RegExp('grant execute on function public\\.' + name + '\\([\\s\\S]*?\\)\\s+to authenticated', 'i')
      );
    }
  });
});
