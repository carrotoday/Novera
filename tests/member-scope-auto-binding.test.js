import { describe, it, expect, beforeAll } from 'vitest';
import { aoi, win, doc } from './helpers/aoi.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('付款记录按批次 + CN + 团期隔离', () => {
  function setup() {
    aoi.state.data = {
      batches: [{ id: 'b1', date: '2026-12-01', targetAmount: 100 }],
      activities: ['CP27', 'CP28'],
      orders: [
        { id: 'o1', batchId: 'b1', activity: 'CP27', buyer: '小樱', type: '吧唧', model: 'A', price: 10, count: 2 },
        { id: 'o2', batchId: 'b1', activity: 'CP28', buyer: '小樱', type: '吧唧', model: 'A', price: 10, count: 3 }
      ],
      payments: [
        { id: 'p1', batchId: 'b1', buyer: '小樱', scopeKey: 'CP27', status: '已交', intlFee: 12 },
        { id: 'p2', batchId: 'b1', buyer: '小樱', scopeKey: 'CP28', status: '待审核', intlFee: 18 }
      ]
    };
  }

  it('同一 CN 在同一批次的不同团期读取不同付款状态和金额', () => {
    setup();
    const first = aoi.approval.buyerSummary('b1', 'CP27')[0];
    const second = aoi.approval.buyerSummary('b1', 'CP28')[0];
    expect(first.status).toBe('已交');
    expect(first.intlFee).toBe(12);
    expect(second.status).toBe('待审核');
    expect(second.intlFee).toBe(18);
  });

  it('国际费明细按团期拆分，不把两期金额合并', () => {
    setup();
    const rows = aoi.intl.buyerRows('b1', []);
    expect(rows).toHaveLength(2);
    expect(rows.map(row => row.scopeKey).sort()).toEqual(['CP27', 'CP28']);
    expect(rows.find(row => row.scopeKey === 'CP27').domestic).toBe('');
  });

  it('通知去重键包含团期', () => {
    const first = aoi.notify.buildRemind('b1', '小樱', 12, '待交', 'CP27');
    const second = aoi.notify.buildRemind('b1', '小樱', 18, '待交', 'CP28');
    expect(aoi.notify.keyOf(first)).not.toBe(aoi.notify.keyOf(second));
    expect(first.scopeKey).toBe('CP27');
    expect(second.scopeKey).toBe('CP28');
  });
});

describe('015 数据库迁移包含自动绑定和付款团期隔离', () => {
  const sql = readFileSync(resolve(__dirname, '../supabase/migrations/20261210133328_member_scope_auto_binding_015.sql'), 'utf8');
  it('在管理员保存事务内为已有 CN 自动追加新团期绑定', () => {
    expect(sql).toMatch(/insert into public\.member_cn_bindings\(team_id, user_id, cn, scope_key\)/);
    expect(sql).toMatch(/cardinality\(v_users\) > 1/);
    expect(sql).toMatch(/on conflict \(team_id, user_id, cn, scope_key\) do nothing/);
  });
  it('CN 改名与团期删除同步处理绑定', () => {
    expect(sql).toMatch(/CN 改名/);
    expect(sql).toMatch(/删除团期时/);
  });
  it('团员付款读取和提交均使用 scopeKey', () => {
    expect(sql).toMatch(/'scopeKey', coalesce/);
    expect(sql).toMatch(/'scopeKey', trim\(p_scope_key\)/);
    expect(sql).not.toMatch(/同一批次涉及其他团期，付款记录无法安全区分/);
  });
});

describe('016 账号和团队审核状态保护', () => {
  const sql = readFileSync(resolve(__dirname, '../supabase/migrations/20261210133452_member_scope_approval_guard_016.sql'), 'utf8');
  it('自动绑定只为全局账号和团队资格均已批准的成员增加团期', () => {
    expect(sql).toMatch(/a\.status = 'approved'/);
    expect(sql).toMatch(/m\.status = 'approved'/);
  });
  it('团员读取与写入都要求全局账号通过审核', () => {
    expect(sql).toMatch(/join public\.member_accounts account[\s\S]*account\.status = 'approved'/);
    expect(sql).toMatch(/团员账号尚未通过审核或已被停用/);
  });
});

describe('017 全局账号状态与首次团队审核衔接', () => {
  const sql = readFileSync(resolve(__dirname, '../supabase/migrations/20261210133622_member_account_first_approval_017.sql'), 'utf8');
  it('首次批准任一团队时只把 pending 全局账号转为 approved', () => {
    expect(sql).toMatch(/if p_status = 'approved' then[\s\S]*status = 'approved'[\s\S]*status = 'pending'/);
  });
  it('不因一个团队的审核自动批准其他团队', () => {
    expect(sql).toMatch(/member_team_memberships/);
    expect(sql).not.toMatch(/update public\.member_team_memberships[\s\S]*where user_id = p_user_id and team_id <> p_team_id/);
  });
});

describe('018 团队审核审计参数类型', () => {
  const sql = readFileSync(resolve(__dirname, '../supabase/migrations/20261210140523_member_review_audit_cast_018.sql'), 'utf8');
  it('审核成功时将 admin session JSON 转为 jsonb 写入审计', () => {
    expect(sql).toContain('admin_audit(v_admin::jsonb');
  });
});

describe('团员门户付款列表按团期拆分', () => {
  beforeAll(() => {
    win.eval(readFileSync(resolve(__dirname, '../js/member-auth-portal-v1.js'), 'utf8'));
  });

  it('同一 CN 同一批次的两个团期分别显示付款金额和状态', () => {
    const data = {
      orders: [
        { id: 'm27', buyer: '小樱', activity: 'CP27', batchId: 'B1', count: 2 },
        { id: 'm28', buyer: '小樱', activity: 'CP28', batchId: 'B1', count: 3 }
      ],
      batches: [{ id: 'B1', date: '2026-12-10' }],
      payments: [
        { batchId: 'B1', buyer: '小樱', scopeKey: 'CP27', intlFee: 12, status: '已交' },
        { batchId: 'B1', buyer: '小樱', scopeKey: 'CP28', intlFee: 18, status: '待审核' }
      ]
    };
    aoi.memberAuthPortal.renderFees(data, ['小樱']);
    const rows = Array.from(doc.querySelectorAll('#memberFeeTbody tr'));
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('CP27');
    expect(rows[0].textContent).toContain('¥12.00');
    expect(rows[0].textContent).toContain('已交');
    expect(rows[1].textContent).toContain('CP28');
    expect(rows[1].textContent).toContain('¥18.00');
    expect(rows[1].textContent).toContain('待审核');
  });

  it('订单进度按当前订单团期读取付款状态', () => {
    const payments = [
      { batchId: 'B1', buyer: '小樱', scopeKey: 'CP27', status: '已交' },
      { batchId: 'B1', buyer: '小樱', scopeKey: 'CP28', status: '待审核' }
    ];
    expect(aoi.memberAuthPortal._paymentStatus('B1', ['小樱'], payments, 'CP27')).toBe('已交');
    expect(aoi.memberAuthPortal._paymentStatus('B1', ['小樱'], payments, 'CP28')).toBe('待审核');
  });
});
