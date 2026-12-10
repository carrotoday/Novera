# supabase/migrations — 增量迁移目录（v3.12.0 B5）

全量基线是仓库根目录的 `supabase-schema.sql`（保持可独立重复执行）；本目录只放**增量**变更。

## 纪律（2026-09-10 固化的流程，见 docs/STATUS.md「下一步目标」）

1. 改 schema 时：更新全量基线 **并** 在本目录新增 `NNN-描述.sql`（三位序号，文件名即版本号）。
2. 随提交立即应用线上，不再积压：
   - 全量重跑：`node scripts/sb.js -f supabase-schema.sql`
   - 增量应用：`node scripts/sb.js --migrate`（按文件名序执行 `schema_migrations` 表中未登记的脚本并登记）
3. 每个 RPC 变更的**每个执行分支**都要有线上探针（scripts/sb.js 可直查/直调）。
4. 高风险变更前先建快照表（先例：`team_data_bak_20260912` 等）。

当前目录同时包含既有业务增量脚本与团员独立账号增量迁移；执行前应核对 `schema_migrations` 已登记版本，避免重复或跳过。


## 团员独立账号增量迁移

- `001-member-accounts-invitations.sql`：团员账号、邀请、审核与 CN/团期绑定。
- `002-member-private-data-read.sql`：按已审核账号绑定关系读取个人数据（只读，Phase 3 初版）。
- `003-member-portal-read-hardening.sql`：修正 CN/团期必须按配对关系过滤的问题，并最小化团员端返回字段。
- 脚本按 `supabase-schema.sql`、001、002、003 顺序执行。
- 当前团员端为只读；付款凭证提交、确认收货、地址修改等写入功能尚未迁移到安全 RPC。旧版团员密钥后端接口仍存在，但新页面不再提供入口。未经双账号交叉测试，不得投入真实团员使用。
- `004-member-safe-writes.sql`：新增已审核团员的窄权限写入 RPC（提交付款凭证、确认本人已发货订单收货、提交收件地址）。每次写入均核验登录身份、邮箱验证、审核状态和精确 CN/团期绑定；不接受浏览器提交整份 `team_data`。

**Phase 5 限制：** 换仓申请和改 CN 申请暂未接入账号端。旧版 `cnChanges` 审核会全局迁移 CN，不适合一个账号多个 CN / 多团期的模型，必须先重构为带 scope 的审核流程。换仓数据目前也缺少稳定的团期归属字段。地址写入会拒绝被多个账号共用的 CN，因为旧版地址簿仅以 CN 为键。迁移 `004` 必须在测试项目执行并完成双账号越权测试后才能考虑生产部署。

- `005-member-admin-requests.sql`：地址提交改为待审核申请；新增账号版团员换仓申请、可用囤货地选项读取、团长审核队列。批准地址后才写入旧地址簿；批准换仓按 CN + 团期 + 批次精确更新订单。团长付款凭证审核继续使用原有国际费审核页面（付款记录仍在 team_data.payments）。

**Phase 6 安全边界：** 地址和换仓申请通过 `member_requests` 私有表保存，浏览器角色没有表级读写权限，只能调用经过登录/绑定校验的团员 RPC；管理员 RPC 仍要求有效超级管理员会话。换仓只允许未发货订单。必须在全新测试 Supabase 项目按基线、001、002、003、004、005 顺序验证后再考虑部署。

- `006-member-review-history-compat.sql`：修复 Phase 6 审核 RPC 写入不受支持的历史来源值的问题；已执行旧版 005 的测试库也必须执行 006。

**Phase 7 检查提醒：** `team_data_history.source` 在全量基线中仅允许 `admin` / `member`。成员申请审核快照必须使用 `member`，不得使用自定义来源字符串。静态检查脚本：`node scripts/verify-member-auth-phase7.cjs`。
