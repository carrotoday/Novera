// Aoi-system — member account UI (Phase 2).
// Authentication is separate from the legacy team-key member portal.
window.Aoi = window.Aoi || {};
Aoi.memberAuthUI = {};
Aoi.memberAccountAdmin = {};

Aoi.memberAuthUI._inviteCode = null;
Aoi.memberAuthUI._message = function (message, kind) {
  var el = document.getElementById('memberAuthMessage');
  if (!el) return;
  el.textContent = message || '';
  el.className = 'mt-4 rounded border p-3 text-sm ' + (kind === 'error'
    ? 'border-red-200 bg-red-50 text-red-700'
    : kind === 'success' ? 'border-green-200 bg-green-50 text-green-700'
      : 'border-blue-200 bg-blue-50 text-blue-700');
  el.classList.toggle('hidden', !message);
};

Aoi.memberAuthUI.setMode = function (mode) {
  var login = mode !== 'signup';
  document.getElementById('memberAuthLoginForm').classList.toggle('hidden', !login);
  document.getElementById('memberAuthSignupForm').classList.toggle('hidden', login);
  document.getElementById('memberAuthTabLogin').className = 'flex-1 py-2 rounded border text-sm font-bold ' + (login ? 'bg-gray-900 text-white' : '');
  document.getElementById('memberAuthTabSignup').className = 'flex-1 py-2 rounded border text-sm font-bold ' + (!login ? 'bg-gray-900 text-white' : '');
  Aoi.memberAuthUI._message('', 'info');
};

Aoi.memberAuthUI.open = async function () {
  var params = new URLSearchParams(window.location.search || '');
  var code = params.get('memberInvite');
  if (code) {
    Aoi.memberAuthUI._inviteCode = code;
    try { sessionStorage.setItem('aoi_member_invite', code); } catch (e) { /* optional */ }
  } else {
    try { Aoi.memberAuthUI._inviteCode = sessionStorage.getItem('aoi_member_invite'); } catch (e) { Aoi.memberAuthUI._inviteCode = null; }
  }
  var notice = document.getElementById('memberAuthInviteNotice');
  notice.textContent = Aoi.memberAuthUI._inviteCode
    ? '已识别团长邀请。注册并完成邮箱验证后登录，即可提交加入申请。'
    : '目前没有识别到邀请链接。请先向团长索取专属邀请链接。';
  notice.classList.remove('hidden');
  Aoi.memberAuthUI.setMode('login');
  document.getElementById('memberAuthStatus').classList.add('hidden');
  document.getElementById('memberAuthLogout').classList.add('hidden');
  var oldEnterButton = document.getElementById('memberAuthEnterPortal'); if (oldEnterButton) oldEnterButton.remove();
  Aoi.showScreen('screen-member-account');
  try {
    var session = await Aoi.db.auth.getSession();
    if (session.data && session.data.session) {
      if (Aoi.memberAuthUI._inviteCode) await Aoi.memberAuthUI._claimAndShow();
      else await Aoi.memberAuthUI.refreshStatus();
    }
  } catch (e) { /* not logged in */ }
};

Aoi.memberAuthUI.signup = async function () {
  var email = document.getElementById('memberAuthSignupEmail').value.trim();
  var password = document.getElementById('memberAuthSignupPassword').value;
  var confirm = document.getElementById('memberAuthSignupConfirm').value;
  if (password !== confirm) { Aoi.memberAuthUI._message('两次输入的密码不一致。', 'error'); return; }
  if (!Aoi.memberAuthUI._inviteCode) { Aoi.memberAuthUI._message('没有有效邀请链接。请向团长索取邀请后再注册。', 'error'); return; }
  try {
    var result = await Aoi.memberAuth.signup(email, password);
    if (result.needsEmailConfirmation) {
      Aoi.memberAuthUI.setMode('login');
      Aoi.memberAuthUI._message('注册信息已提交。请先打开邮箱中的验证邮件，完成验证后回到这里登录；邀请会暂存在当前浏览器中。', 'success');
      document.getElementById('memberAuthEmail').value = email;
      return;
    }
    await Aoi.memberAuthUI._claimAndShow();
  } catch (e) { Aoi.memberAuthUI._message(e.message || '注册失败', 'error'); }
};

Aoi.memberAuthUI.login = async function () {
  var email = document.getElementById('memberAuthEmail').value.trim();
  var password = document.getElementById('memberAuthPassword').value;
  try {
    await Aoi.memberAuth.login(email, password);
    await Aoi.memberAuthUI._claimAndShow();
  } catch (e) { Aoi.memberAuthUI._message(e.message || '登录失败', 'error'); }
};

Aoi.memberAuthUI._claimAndShow = async function () {
  if (Aoi.memberAuthUI._inviteCode) {
    try {
      var claimed = await Aoi.memberAuth.claimInvite(Aoi.memberAuthUI._inviteCode);
      Aoi.memberAuthUI._message(claimed.message || '邀请申请已提交。', 'success');
      Aoi.memberAuthUI._inviteCode = null;
      try { sessionStorage.removeItem('aoi_member_invite'); } catch (e) { /* optional */ }
      var url = new URL(window.location.href); url.searchParams.delete('memberInvite');
      window.history.replaceState({}, '', url.toString());
    } catch (e) {
      // Existing accounts may already have claimed the invite; status lookup below remains useful.
      Aoi.memberAuthUI._message(e.message || '邀请领取失败。', 'error');
    }
  }
  await Aoi.memberAuthUI.refreshStatus();
};

Aoi.memberAuthUI.refreshStatus = async function () {
  var box = document.getElementById('memberAuthStatus');
  var logout = document.getElementById('memberAuthLogout');
  try {
    var status = await Aoi.memberAuth.getStatus();
    var memberships = Array.isArray(status.memberships) ? status.memberships : [];
    var labels = {
      pending: '待团长审核',
      approved: '审核已通过',
      rejected: '申请未通过',
      disabled: '团队成员资格已停用'
    };

    var lines = [];
    if (status.status === 'unregistered') {
      lines.push('尚未提交邀请申请');
    } else if (!memberships.length) {
      lines.push('账号已注册，但暂时没有团队加入记录');
    }

    memberships.forEach(function (m) {
      lines.push(
        (m.teamName || '未命名团队') + '：' +
        (labels[m.status] || m.status || '状态未知')
      );
      (m.bindings || []).forEach(function (b) {
        lines.push('  ' + b.scopeKey + ' · ' + b.cn);
      });
    });

    box.textContent = lines.join('\n');
    box.classList.remove('hidden');
    box.style.whiteSpace = 'pre-line';
    logout.classList.remove('hidden');
    document.getElementById('memberAuthLoginForm').classList.add('hidden');
    document.getElementById('memberAuthSignupForm').classList.add('hidden');

    var enterButton = document.getElementById('memberAuthEnterPortal');
    if (enterButton) enterButton.remove();

    var approved = memberships.filter(function (m) {
      return m.status === 'approved';
    });

    if (approved.length) {
      enterButton = document.createElement('button');
      enterButton.id = 'memberAuthEnterPortal';
      enterButton.type = 'button';
      enterButton.className = 'mt-3 w-full py-2 rounded btn-primary text-sm font-bold';
      enterButton.textContent = approved.length > 1
        ? '选择团队并进入团员中心'
        : '进入 ' + (approved[0].teamName || '我的团员中心');
      enterButton.onclick = function () {
        Aoi.memberAuthPortal.enter();
      };
      box.insertAdjacentElement('afterend', enterButton);
    }
  } catch (e) {
    Aoi.memberAuthUI._message(e.message || '读取账号状态失败', 'error');
  }
};

Aoi.memberAuthUI.logout = async function () {
  try { await Aoi.memberAuth.logout(); } catch (e) { Aoi.memberAuthUI._message(e.message || '退出失败', 'error'); return; }
  document.getElementById('memberAuthStatus').classList.add('hidden');
  document.getElementById('memberAuthLogout').classList.add('hidden');
  var enterButton = document.getElementById('memberAuthEnterPortal'); if (enterButton) enterButton.remove();
  Aoi.memberAuthUI.setMode('login');
  Aoi.memberAuthUI._message('已退出团员账号。', 'success');
};

Aoi.memberAccountAdmin._escape = function (value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; });
};

Aoi.memberAccountAdmin.render = async function () {
  var listEl = document.getElementById('memberAccountList');
  if (!listEl) return;
  if (Aoi.state.user && Aoi.state.user.isDebug) { listEl.textContent = '调试模式不连接真实团员账号服务。'; return; }
  var session = Aoi.adminLoadSession() || {};
  var teamId = Aoi.state.team && Aoi.state.team.id;
  if (!teamId) { listEl.innerHTML = ''; return; }
  listEl.innerHTML = '<li class="text-sm text-gray-400">正在加载…</li>';
  var result = await Aoi.db.rpc('admin_list_member_accounts', { p_token: session.token, p_team_id: teamId });
  if (String((Aoi.state.team && Aoi.state.team.id) || '') !== String(teamId)) return;
  if (result.error) { listEl.textContent = '加载失败：' + result.error.message; return; }
  var accounts = result.data || [];
  if (!accounts.length) { listEl.innerHTML = '<li class="text-sm text-gray-400">还没有团员账号。先生成邀请链接。</li>'; return; }
  listEl.innerHTML = accounts.map(function (account) {
    var statusLabel = { pending: '待审核', approved: '已通过', rejected: '未通过', disabled: '已停用' }[account.status] || account.status;
    var bindings = (account.bindings || []).map(function (b) { return Aoi.memberAccountAdmin._escape(b.scopeKey + ' · ' + b.cn); }).join('；') || '暂无绑定';
    var uid = Aoi.memberAccountAdmin._escape(account.userId);
    var email = Aoi.memberAccountAdmin._escape(account.email);
    var actions = account.status === 'pending'
      ? '<button class="px-2 py-1 rounded bg-green-600 text-white text-xs" onclick="Aoi.memberAccountAdmin.review(\'' + uid + '\',\'approved\')">通过</button> <button class="px-2 py-1 rounded border text-xs" onclick="Aoi.memberAccountAdmin.review(\'' + uid + '\',\'rejected\')">拒绝</button>'
      : account.status === 'approved'
        ? '<button class="px-2 py-1 rounded border text-xs text-red-600" onclick="Aoi.memberAccountAdmin.review(\'' + uid + '\',\'disabled\')">停用</button>'
        : '<button class="px-2 py-1 rounded border text-xs" onclick="Aoi.memberAccountAdmin.review(\'' + uid + '\',\'approved\')">重新启用 / 通过</button>';
    return '<li class="border border-gray-200 rounded p-3"><div class="flex flex-wrap items-center gap-2"><strong class="text-sm break-all">' + email + '</strong><span class="text-xs px-2 py-1 rounded bg-gray-100">' + statusLabel + '</span><span class="ml-auto">' + actions + '</span></div><p class="mt-2 text-xs text-gray-500 break-all">' + bindings + '</p></li>';
  }).join('');
};

Aoi.memberAccountAdmin.createInvite = async function () {
  var cn = document.getElementById('memberInviteCn').value.trim();
  var scope = document.getElementById('memberInviteScope').value.trim();
  var hours = Number(document.getElementById('memberInviteHours').value || 72);
  if (!cn || !scope) { Aoi.toast('请填写 CN 和团期名称', 'warning'); return; }
  if (Aoi.state.user && Aoi.state.user.isDebug) { Aoi.toast('调试模式不能生成真实邀请链接', 'warning'); return; }
  var session = Aoi.adminLoadSession() || {};
  var teamId = Aoi.state.team && Aoi.state.team.id;
  if (!teamId) return;
  var result = await Aoi.db.rpc('admin_create_member_invite', { p_token: session.token, p_team_id: teamId, p_cn: cn, p_scope_key: scope, p_hours_valid: hours });
  if (String((Aoi.state.team && Aoi.state.team.id) || '') !== String(teamId)) return;
  if (result.error) { Aoi.toast('生成邀请失败：' + result.error.message, 'error'); return; }
  var link = new URL(window.location.href); link.search = ''; link.hash = ''; link.searchParams.set('memberInvite', result.data.inviteCode);
  var box = document.getElementById('memberInviteResult');
  box.innerHTML = '<p class="font-bold text-green-800 mb-1">邀请链接已生成（仅可使用一次）</p><p class="text-xs break-all mb-2">' + Aoi.memberAccountAdmin._escape(link.toString()) + '</p><button id="memberInviteCopy" class="px-3 py-1.5 bg-white border rounded text-xs">复制邀请链接</button><p class="text-xs text-gray-500 mt-2">绑定：' + Aoi.memberAccountAdmin._escape(scope + ' · ' + cn) + '；有效期：' + hours + ' 小时。请只发给对应团员。</p>';
  box.classList.remove('hidden');
  document.getElementById('memberInviteCopy').onclick = async function () {
    try { await navigator.clipboard.writeText(link.toString()); Aoi.toast('邀请链接已复制', 'success'); }
    catch (e) { Aoi.toast('浏览器不允许自动复制，请手动复制上方链接', 'warning'); }
  };
};

Aoi.memberAccountAdmin.review = async function (userId, status) {
  var teamId = Aoi.state.team && Aoi.state.team.id;
  if (!teamId) return;
  var note = '';
  if (status === 'rejected' && typeof Aoi.prompt === 'function') note = await Aoi.prompt('拒绝原因（选填）') || '';
  if (String((Aoi.state.team && Aoi.state.team.id) || '') !== String(teamId)) return;
  var session = Aoi.adminLoadSession() || {};
  var result = await Aoi.db.rpc('admin_review_member_account', { p_token: session.token, p_team_id: teamId, p_user_id: userId, p_status: status, p_note: note });
  if (String((Aoi.state.team && Aoi.state.team.id) || '') !== String(teamId)) return;
  if (result.error) { Aoi.toast('更新账号状态失败：' + result.error.message, 'error'); return; }
  Aoi.toast('团员账号状态已更新', 'success');
  await Aoi.memberAccountAdmin.render();
};

// 修复启动顺序：auth.js 执行时团员 UI 尚未加载。
(function () {
  var params = new URLSearchParams(window.location.search || '');
  if (params.has('memberInvite') && !Aoi.adminLoadSession()) {
    Aoi.memberAuthUI.open();
  }
})();

