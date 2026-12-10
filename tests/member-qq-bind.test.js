// 新版团员账号采用邀请注册与管理员审核，不再使用旧密钥 + QQ 绑定流程。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (path) => readFileSync(resolve(process.cwd(), path), 'utf8');
const member = read('js/member.js');
const data = read('js/data.js');
const portal = read('js/member-auth-portal-v1.js');
const writes = read('js/member-auth-writes-v1.js');

describe('旧版 QQ 绑定入口已退役', () => {
  it('不再定义旧版 QQ 绑定、解绑和指令方法', () => {
    [
      'renderBind', 'bindCommand', 'copyBindCommand', 'bindQq', 'unbindQq'
    ].forEach((name) => {
      expect(member).not.toMatch(new RegExp('Aoi\\.member\\.' + name + '\\s*='));
    });
  });

  it('旧版团员模块不再通过 member key 整体保存', () => {
    expect(member).not.toContain('Aoi.member.persist');
    expect(data).not.toContain('saveTeamDataByMemberKey');
    expect(data).not.toContain('getTeamDataByMemberKey');
  });

  it('新版团员入口保留个人数据读取与独立写入', () => {
    expect(portal).toContain('member_get_my_data');
    expect(portal).toContain('member_submit_transfer_request');
    expect(writes).toContain('member_submit_receipt');
    expect(writes).toContain('member_submit_address');
    expect(writes).toContain('member_confirm_received');
  });

  it('前端不再保留 debug 团 localStorage 绕过', () => {
    expect(data).not.toContain('aoi_debug_team');
    expect(data).not.toContain('aoi_debug_data');
    expect(member).not.toContain('aoi_debug_team');
  });
});
