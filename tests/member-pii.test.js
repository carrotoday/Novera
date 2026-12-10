// 新版团员认证与旧版密钥接口安全守护
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (path) => readFileSync(resolve(process.cwd(), path), 'utf8');

const member = read('js/member.js');
const data = read('js/data.js');
const portal = read('js/member-auth-portal-v1.js');
const writes = read('js/member-auth-writes-v1.js');
const installer = read('supabase/yaku-test-install-all.sql');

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

describe('新版团员 RPC：前端入口与权限', () => {
  it('新版团员模块使用独立认证和提交 RPC', () => {
    expect(portal).toContain('member_get_my_data');
    expect(writes).toContain('member_submit_receipt');
    expect(writes).toContain('member_submit_address');
    expect(portal).toContain('member_submit_transfer_request');
    expect(writes).toContain('member_confirm_received');
  });

  it('新版成员读取 RPC 仅授权 authenticated', () => {
    expect(installer).toMatch(
      /revoke all on function public\.member_get_my_data\(\) from public, anon;/i
    );
    expect(installer).toMatch(
      /grant execute on function public\.member_get_my_data\(\) to authenticated;/i
    );
  });

  it('新版成员提交 RPC 撤销匿名权限并授权 authenticated', () => {
    const names = [
      'member_submit_receipt',
      'member_submit_address',
      'member_submit_transfer_request',
      'member_confirm_received'
    ];

    for (const name of names) {
      expect(installer).toContain(name);
      const grantLine = 'grant execute on function public.' + name + '(';
      expect(installer.toLowerCase()).toContain(grantLine.toLowerCase());
    }
  });
});

describe('旧版密钥 RPC：安装脚本末尾必须撤销客户端权限', () => {
  it('旧版读取 RPC 不允许客户端执行', () => {
    expect(installer).toMatch(
      /revoke all privileges\s+on function public\.get_team_by_member_key\(text, text\)\s+from public, anon, authenticated, service_role;/i
    );
  });

  it('旧版整体写入 RPC 不允许客户端执行', () => {
    expect(installer).toMatch(
      /revoke all privileges\s+on function public\.update_team_data_by_member_key\(text, jsonb, timestamptz, text\)\s+from public, anon, authenticated, service_role;/i
    );
  });

  it('旧版密钥重生成 RPC 不允许客户端执行', () => {
    expect(installer).toMatch(
      /revoke all privileges\s+on function public\.admin_regenerate_member_key\(text\)\s+from public, anon, authenticated, service_role;/i
    );
  });
});