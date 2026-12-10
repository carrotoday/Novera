import { describe, it, expect, beforeEach, vi } from 'vitest';
import { aoi, win } from './helpers/aoi.js';

describe('Aoi.explainRpcError 错误分类（团员端排障关键）', () => {
  it('RPC 不存在 → 提示重跑 supabase-schema.sql', () => {
    const msg = aoi.explainRpcError('Could not find the function get_team_by_member_key in the schema cache', '团员端读取');
    expect(msg).toContain('RPC 不存在');
    expect(msg).toContain('多团队迁移已正确部署');
  });

  it('乐观锁冲突 → 提示刷新', () => {
    expect(aoi.explainRpcError('数据已被他人修改，请刷新后重试', '团员端写入')).toContain('已被他人修改');
  });

  it('密钥无效 → 提示向团长确认', () => {
    expect(aoi.explainRpcError('密钥无效', '团员端读取')).toContain('向团长确认');
  });

  it('网络错误 → 提示检查网络', () => {
    expect(aoi.explainRpcError('Failed to fetch', '团员端读取')).toContain('网络');
  });

  it('未知错误 → 返回 null（由调用方拼接原始信息）', () => {
    expect(aoi.explainRpcError('some other error', '团员端读取')).toBeNull();
  });
});

describe('Aoi.saveTeamData：管理员 token + 乐观锁写入', () => {
  beforeEach(() => {
    win.localStorage.clear();
    aoi.adminUpdatedAt = '2026-09-06T00:00:00Z';
    aoi.state.team = { id: 't1', name: '测试团' };
    aoi.adminLoadSession = () => ({ token: 'admin-token' });
    aoi.bumpDataVersion = vi.fn();
  });

  it('没有管理员会话时拒绝写入', async () => {
    aoi.adminLoadSession = () => null;
    const rpc = vi.fn();
    aoi.db = { rpc };
    await expect(aoi.saveTeamData({ orders: [] })).rejects.toThrow(/登录会话已失效/);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('携带管理员 token 和当前版本调用 admin_save_team_data', async () => {
    const data = { orders: [{ id: 'o1' }] };
    const rpc = vi.fn().mockResolvedValue({ data: '2026-09-06T01:00:00Z', error: null });
    aoi.db = { rpc };
    const result = await aoi.saveTeamData(data);
    expect(rpc).toHaveBeenCalledWith('admin_save_team_data', {
      p_token: 'admin-token', p_team_id: 't1', p_data: data, p_expected_updated_at: '2026-09-06T00:00:00Z'
    });
    expect(result).toBe('2026-09-06T01:00:00Z');
    expect(aoi.adminUpdatedAt).toBe(result);
    expect(aoi.bumpDataVersion).toHaveBeenCalledTimes(1);
  });

  it('乐观锁冲突时清空本地版本并抛出刷新提示', async () => {
    aoi.db = { rpc: vi.fn().mockResolvedValue({ data: null, error: { message: '数据已被他人修改，请刷新后重试' } }) };
    await expect(aoi.saveTeamData({ orders: [] })).rejects.toThrow(/已被他人修改/);
    expect(aoi.adminUpdatedAt).toBeNull();
  });

  it('旧版密钥读写包装函数不再暴露', () => {
    expect(aoi.getTeamDataByMemberKey).toBeUndefined();
    expect(aoi.saveTeamDataByMemberKey).toBeUndefined();
  });
});
