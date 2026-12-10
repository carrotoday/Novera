// Aoi-system — 管理员认证与多团队入口
// 管理员登录 → 获取团队列表 → 选择团队 → 加载该团队数据
window.Aoi = window.Aoi || {};

Aoi.auth = {};

Aoi.adminSession = null;
Aoi.adminUpdatedAt = null;
Aoi.adminTeams = Aoi.adminTeams || [];
Aoi._adminTeamLoadSequence = 0;

Aoi.adminLoadSession = function () {
  if (!Aoi.adminSession) {
    try {
      Aoi.adminSession = JSON.parse(localStorage.getItem('aoi_admin_session') || 'null');
    } catch (e) {
      Aoi.adminSession = null;
    }
    if (Aoi.adminSession && new Date(Aoi.adminSession.expiresAt) <= new Date()) {
      Aoi.adminSession = null;
    }
  }
  return Aoi.adminSession;
};

Aoi.adminSaveSession = function (s) {
  Aoi.adminSession = s;
  localStorage.setItem('aoi_admin_session', JSON.stringify(s));
};

Aoi.adminClearSession = function () {
  Aoi.adminSession = null;
  Aoi.adminUpdatedAt = null;
  Aoi.adminTeams = [];
  Aoi._adminTeamLoadSequence++;
  localStorage.removeItem('aoi_admin_session');
  localStorage.removeItem('aoi_admin_selected_team');
};

Aoi.auth.sessionError = function (msg) {
  return /会话已过期/.test(msg || '');
};

// 登录
Aoi.auth.login = async function () {
  var username = document.getElementById('loginUsername').value.trim();
  var pwd = document.getElementById('loginPassword').value;

  if (!username || !pwd) {
    Aoi.toast('请输入用户名和密码', 'warning');
    return;
  }

  Aoi.showLoading('登录中...');

  var r;
  try {
    r = await Aoi.db.rpc('admin_login', {
      p_username: username,
      p_password: pwd
    });
  } catch (e) {
    Aoi.hideLoading();
    Aoi.toast('登录失败：网络异常，请检查网络后重试', 'error');
    return;
  }

  Aoi.hideLoading();

  if (r.error) {
    Aoi.toast(r.error.message || '登录失败', 'error');
    return;
  }

  Aoi.adminSaveSession(r.data);
  Aoi.state.user = {
    id: r.data.username,
    username: r.data.username,
    role: r.data.role
  };

  await Aoi.enterApp();
};

// 修改密码
Aoi.auth.changePassword = async function () {
  var pwd = document.getElementById('newPassword').value;

  if (pwd.length < 6) {
    Aoi.toast('密码至少 6 位', 'warning');
    return;
  }

  var s = Aoi.adminLoadSession();
  if (!s) {
    Aoi.toast('会话已过期，请重新登录', 'error');
    return;
  }

  Aoi.showLoading('修改中...');

  var r = await Aoi.db.rpc('admin_change_password', {
    p_token: s.token,
    p_new_password: pwd
  });

  Aoi.hideLoading();

  if (r.error) {
    Aoi.toast('修改失败：' + r.error.message, 'error');
    return;
  }

  Aoi.toast('密码已修改', 'success');
  document.getElementById('newPassword').value = '';
};

// 退出
Aoi.auth.logout = async function () {
  var s = Aoi.adminLoadSession();

  // 先使所有未完成的团队加载请求失效
  Aoi._adminTeamLoadSequence++;

  if (s) {
    try {
      await Aoi.db.rpc('admin_logout', { p_token: s.token });
    } catch (e) {
      // 本地清理优先
    }
  }

  Aoi.adminClearSession();
  Aoi.state.user = null;
  Aoi.state.team = null;
  Aoi.state.role = null;
  Aoi.state.data = {};
  Aoi.showScreen('screen-auth');
};

// 渲染团队选择器
Aoi.renderAdminTeamPicker = function () {
  var box = document.getElementById('adminTeamPickerBox');
  var select = document.getElementById('adminTeamSelect');

  if (!box || !select) return;

  var isSuper = Aoi.state.role === 'super';
  box.classList.toggle('hidden', !isSuper);

  if (!isSuper) return;

  var currentId = Aoi.getCurrentTeamId();

  select.innerHTML = Aoi.adminTeams.map(function (team) {
    var selected = String(team.id) === currentId ? ' selected' : '';
    return '<option value="' + Aoi.escapeHtml(String(team.id)) + '"' + selected + '>'
      + Aoi.escapeHtml(team.name || '未命名团队')
      + '</option>';
  }).join('');

  select.disabled = Aoi.adminTeams.length <= 1;
};

// 加载指定团队的数据
Aoi.loadAdminTeam = async function (teamId) {
  var s = Aoi.adminLoadSession();

  if (!s) {
    Aoi.showScreen('screen-auth');
    return false;
  }

  teamId = String(teamId || '');

  if (!teamId) {
    Aoi.toast('请先选择团队', 'warning');
    return false;
  }

  var team = Aoi.adminTeams.find(function (item) {
    return String(item.id) === teamId;
  });

  if (!team) {
    Aoi.toast('团队列表中不存在该团队，请刷新后重试', 'error');
    return false;
  }

  // 每次加载递增序号，旧请求即使后返回也不能覆盖新选择。
  var sequence = ++Aoi._adminTeamLoadSequence;

  // 切换团队时，丢弃属于旧团队的撤销快照和待确认导入，防止跨团队写入。
  if (Aoi.orders && Aoi.orders._reviewModalCancel) Aoi.orders._reviewModalCancel();
  if (Aoi.undo && Aoi.undo.clear) Aoi.undo.clear();
  if (Aoi.import) { Aoi.import.pending = []; Aoi.import.pendingTeamId = ''; }
  var importModal = document.getElementById('importModal');
  if (importModal) importModal.classList.add('hidden');

  // 立即清空旧团队上下文，避免切换期间继续显示旧数据。
  Aoi.state.team = {
    id: teamId,
    name: team.name || '我的团'
  };
  Aoi.state.data = {};
  Aoi.adminUpdatedAt = null;

  Aoi.renderAdminTeamPicker();
  Aoi.showLoading('正在加载团队：' + (team.name || '我的团'));

  var r;

  try {
    r = await Aoi.db.rpc('admin_get_team_data', {
      p_token: s.token,
      p_team_id: teamId
    });
  } catch (e) {
    if (sequence !== Aoi._adminTeamLoadSequence) return false;

    Aoi.hideLoading();
    Aoi.state.team = null;
    Aoi.state.data = {};
    Aoi.adminUpdatedAt = null;
    Aoi.toast('团队数据加载失败：网络异常，请重试', 'error');
    return false;
  }

  // 旧请求返回：不允许修改当前界面。
  if (sequence !== Aoi._adminTeamLoadSequence) return false;

  Aoi.hideLoading();

  if (r.error || !r.data) {
    var msg = (r.error && r.error.message) || '团队数据加载失败';

    Aoi.state.team = null;
    Aoi.state.data = {};
    Aoi.adminUpdatedAt = null;

    if (Aoi.auth.sessionError(msg)) {
      Aoi.adminClearSession();
      Aoi.toast('会话已过期，请重新登录', 'error');
      Aoi.showScreen('screen-auth');
      return false;
    }

    Aoi.toast(msg, 'error');
    return false;
  }

  // 防止服务端返回了其他团队的数据。
  if (String(r.data.teamId) !== teamId) {
    Aoi.state.team = null;
    Aoi.state.data = {};
    Aoi.adminUpdatedAt = null;
    Aoi.toast('服务端返回的团队身份不匹配，已阻止加载', 'error');
    return false;
  }

  // 再次检查序号，确保只应用最新请求。
  if (sequence !== Aoi._adminTeamLoadSequence) return false;

  Aoi.state.team = {
    id: teamId,
    name: r.data.name || team.name || '我的团'
  };

  Aoi.state.role = s.role;
  Aoi.adminUpdatedAt = r.data.updatedAt || null;
  Aoi.state.data = r.data.data || {};

  // 记住当前团队，下次登录优先恢复。
  try {
    localStorage.setItem('aoi_admin_selected_team', teamId);
  } catch (e) {}

  // 同步团队列表中的最新团名。
  Aoi.adminTeams = Aoi.adminTeams.map(function (item) {
    if (String(item.id) !== teamId) return item;
    return Object.assign({}, item, { name: Aoi.state.team.name });
  });

  Aoi.renderAdminTeamPicker();

  // 所有业务视图都在团队数据加载完成后重新渲染。
  Aoi.renderSettings();
  Aoi.announce.render();
  Aoi.orders.render();
  Aoi.orders.refillDatalists();
  Aoi.orders.refillBatches();
  Aoi.orders.renderBatches();
  Aoi.orders.renderActivities();
  Aoi.orders.renderTypes();
  Aoi.intl.refillBatches();
  Aoi.approval.refillBatches();
  Aoi.ship.refillBatches();
  Aoi.notify.refillBatches();

  // 自动通知同步延后到首帧之后。
  setTimeout(function () {
    if (sequence !== Aoi._adminTeamLoadSequence) return;
    if (Aoi.getCurrentTeamId() !== teamId) return;
    Aoi.notify.sync();
  }, 1500);

  Aoi.warehouse.render();
  Aoi.warehouse.renderTransfers();
  Aoi.orders.renderCnChanges();
  Aoi.orders.renderBuyers();
  Aoi.img.renderSettings();
  Aoi.bot.renderSettings();
  Aoi.typesafe.renderSettings();
  Aoi.calc.fillForm();
  Aoi.overview.render();
  Aoi.limits.render();

  Aoi.showScreen('screen-app');
  return true;
};

// 切换团队
Aoi.selectAdminTeam = async function (teamId) {
  teamId = String(teamId || '');

  if (!teamId || teamId === Aoi.getCurrentTeamId()) return;

  if (Aoi.state.role !== 'super') {
    Aoi.toast('只有超级管理员可以切换团队', 'error');
    return;
  }

  await Aoi.loadAdminTeam(teamId);
};

// 创建团队
Aoi.createAdminTeam = async function () {
  if (Aoi.state.role !== 'super') {
    Aoi.toast('只有超级管理员可以创建团队', 'error');
    return;
  }

  var input = document.getElementById('adminNewTeamName');
  var name = input ? input.value.trim() : '';

  if (!name) {
    Aoi.toast('请输入新团队名称', 'warning');
    return;
  }

  if (name.length > 80) {
    Aoi.toast('团队名称不能超过 80 个字符', 'warning');
    return;
  }

  var s = Aoi.adminLoadSession();
  if (!s) {
    Aoi.toast('登录会话已过期，请重新登录', 'error');
    return;
  }

  var button = document.getElementById('adminCreateTeamButton');
  if (button) button.disabled = true;

  try {
    var r = await Aoi.db.rpc('admin_create_team', {
      p_token: s.token,
      p_name: name
    });

    if (r.error) throw new Error(r.error.message || '创建团队失败');

    if (!r.data || !r.data.teamId) {
      throw new Error('服务端没有返回新团队 ID，不能自动切换');
    }

    if (input) input.value = '';

    Aoi.toast('团队已创建，正在切换...', 'success');

    // 重新读取权威团队列表。
    var listResult = await Aoi.db.rpc('admin_list_teams', {
      p_token: s.token
    });

    if (listResult.error) {
      throw new Error('团队已创建，但刷新团队列表失败：' + listResult.error.message);
    }

    Aoi.adminTeams = Array.isArray(listResult.data) ? listResult.data : [];
    Aoi.renderAdminTeamPicker();

    await Aoi.loadAdminTeam(r.data.teamId);

  } catch (e) {
    Aoi.toast(e.message || '创建团队失败', 'error');
  } finally {
    if (button) button.disabled = false;
  }
};

// 登录后：先获取团队列表，再加载选中的团队。
Aoi.enterApp = async function () {
  var s = Aoi.adminLoadSession();

  if (!s) {
    Aoi.showScreen('screen-auth');
    return;
  }

  var sequence = ++Aoi._adminTeamLoadSequence;

  Aoi.showLoading('正在读取团队列表...');

  var r;

  try {
    r = await Aoi.db.rpc('admin_list_teams', {
      p_token: s.token
    });
  } catch (e) {
    if (sequence !== Aoi._adminTeamLoadSequence) return;
    Aoi.hideLoading();
    Aoi.toast('团队列表读取失败：网络异常，请重试', 'error');
    Aoi.showScreen('screen-auth');
    return;
  }

  if (sequence !== Aoi._adminTeamLoadSequence) return;

  Aoi.hideLoading();

  if (r.error) {
    var msg = r.error.message || '团队列表读取失败';

    if (Aoi.auth.sessionError(msg)) {
      Aoi.adminClearSession();
      Aoi.toast('会话已过期，请重新登录', 'error');
      Aoi.showScreen('screen-auth');
      return;
    }

    Aoi.toast(msg, 'error');
    Aoi.showScreen('screen-auth');
    return;
  }

  Aoi.adminTeams = Array.isArray(r.data) ? r.data : [];

  if (!Aoi.adminTeams.length) {
    Aoi.state.team = null;
    Aoi.state.data = {};
    Aoi.adminUpdatedAt = null;
    Aoi.toast('当前没有可管理的团队，请检查团队初始化状态', 'error');
    Aoi.showScreen('screen-auth');
    return;
  }

  // 优先恢复上次选择的团队；不存在时选择列表第一项。
  var savedTeamId = '';
  try {
    savedTeamId = localStorage.getItem('aoi_admin_selected_team') || '';
  } catch (e) {}

  var selected = Aoi.adminTeams.find(function (team) {
    return String(team.id) === String(savedTeamId);
  });

  if (!selected) selected = Aoi.adminTeams[0];

  Aoi.state.role = s.role;
  Aoi.state.user = {
    id: s.username,
    username: s.username,
    role: s.role
  };

  await Aoi.loadAdminTeam(selected.id);
};

// 启动：恢复管理员会话
(async function () {
  var session = Aoi.adminLoadSession();

  if (session && session.username === 'debug') {
    Aoi.adminClearSession();
    session = null;
  }

  if (session) {
    Aoi.state.user = {
      id: session.username,
      username: session.username,
      role: session.role
    };

    await Aoi.enterApp();
    return;
  }

  if (new URLSearchParams(window.location.search || '').has('memberInvite')
      && Aoi.memberAuthUI) {
    Aoi.memberAuthUI.open();
  } else {
    Aoi.showScreen('screen-auth');
  }
})();
