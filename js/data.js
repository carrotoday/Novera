// Aoi-system — 数据层：团队业务数据读写（多团队 RPC + 乐观锁）
window.Aoi = window.Aoi || {};

Aoi.getCurrentTeamId = function () {
  return Aoi.state && Aoi.state.team && Aoi.state.team.id
    ? String(Aoi.state.team.id) : '';
};

// RPC 错误分类
Aoi.explainRpcError = function (msg, context) {
  msg = msg || '';
  if (/Could not find the function|schema cache|function .* does not exist/i.test(msg)) {
    return '服务端缺少' + context + '接口（RPC 不存在）——请确认多团队迁移已正确部署';
  }
  if (/已被他人修改/.test(msg)) {
    return '数据已被他人修改，请刷新页面重新进入后重试';
  }
  if (/圈名缺失或不合法/.test(msg)) {
    return '保存被拒绝：本页版本过旧（缺少圈名标识）。为防止旧页面覆盖新数据，请刷新页面重新进入后再试';
  }
  if (/会话已过期/.test(msg)) {
    return '登录会话已过期，请重新登录';
  }
  if (/密钥无效/.test(msg)) {
    return '团员密钥无效，请向团长确认后重新输入';
  }
  if (/Failed to fetch|NetworkError|network/i.test(msg)) {
    return '网络连接失败，请检查网络后重试';
  }
  return null;
};

// 保存当前团队业务数据。
// 在请求开始时固定 teamId 和版本号，避免切换团队后旧请求污染新团队状态。
Aoi.saveTeamData = async function (data) {
  var s = Aoi.adminLoadSession();
  if (!s) throw new Error('登录会话已失效，请重新登录');

  var teamId = Aoi.getCurrentTeamId();
  if (!teamId) throw new Error('尚未选择团队，不能保存数据');

  var expectedUpdatedAt = Aoi.adminUpdatedAt || null;

  var bytes = 0;
  try { bytes = JSON.stringify(data).length; } catch (e) { /* 不可序列化按 0 处理 */ }
  if (bytes > 2 * 1024 * 1024 && !Aoi._blobWarned) {
    Aoi._blobWarned = true;
    Aoi.toast('警告：团队数据已超过 2MB，保存会变慢；建议到通知页清理旧通知或精简数据', 'warning');
  }

  var params = {
    p_token: s.token,
    p_team_id: teamId,
    p_data: data,
    p_expected_updated_at: expectedUpdatedAt
  };

  var r;
  try {
    r = await Aoi.db.rpc('admin_save_team_data', params);
  } catch (e) {
    if (Aoi.getCurrentTeamId() === teamId) {
      Aoi.toast('数据保存失败：网络异常或服务不可用，本次改动未上传——请检查网络后重试', 'error');
    }
    throw e;
  }

  if (r.error) {
    var hint = Aoi.explainRpcError(r.error.message, '数据保存');
    if (/会话已过期/.test(hint || '')) Aoi.adminClearSession();

    if (Aoi.getCurrentTeamId() === teamId && /已被他人修改/.test(hint || '')) {
      Aoi.adminUpdatedAt = null;
    }

    var msg = hint || ('保存失败：' + r.error.message);
    if (Aoi.getCurrentTeamId() === teamId) {
      Aoi.toast('数据保存失败：' + msg, 'error');
    }
    throw new Error(msg);
  }

  // 只有当前仍是发起请求的团队，才更新当前页面的版本号和视图缓存。
  if (Aoi.getCurrentTeamId() === teamId) {
    Aoi.adminUpdatedAt = r.data;
    Aoi.bumpDataVersion();
  }

  return r.data;
};

// 修改指定团队的团名
Aoi.renameTeam = async function (name) {
  var s = Aoi.adminLoadSession();
  if (!s) throw new Error('登录会话已失效，请重新登录');

  var teamId = Aoi.getCurrentTeamId();
  if (!teamId) throw new Error('尚未选择团队，不能修改团名');

  var r = await Aoi.db.rpc('admin_rename_team', {
    p_token: s.token,
    p_team_id: teamId,
    p_name: name
  });

  if (r.error) throw new Error(r.error.message);
  return r.data;
};

// 读取当前团队的历史快照列表
Aoi.listDataHistory = async function (limit) {
  var s = Aoi.adminLoadSession();
  if (!s) throw new Error('登录会话已失效，请重新登录');

  var teamId = Aoi.getCurrentTeamId();
  if (!teamId) throw new Error('尚未选择团队，不能读取历史记录');

  var r = await Aoi.db.rpc('admin_list_team_data_history', {
    p_token: s.token,
    p_team_id: teamId,
    p_limit: limit || 20
  });

  if (r.error) {
    var hint = Aoi.explainRpcError(r.error.message, '历史快照读取');
    throw new Error(hint || ('读取历史快照失败：' + r.error.message));
  }

  // 团队切换后，旧列表不再交给调用方展示。
  if (Aoi.getCurrentTeamId() !== teamId) return [];
  return r.data || [];
};

// 读取当前团队的一份历史快照全文
Aoi.getDataHistorySnapshot = async function (id) {
  var s = Aoi.adminLoadSession();
  if (!s) throw new Error('登录会话已失效，请重新登录');

  var teamId = Aoi.getCurrentTeamId();
  if (!teamId) throw new Error('尚未选择团队，不能读取历史快照');

  var r = await Aoi.db.rpc('admin_get_team_data_history', {
    p_token: s.token,
    p_team_id: teamId,
    p_id: id
  });

  if (r.error) {
    var hint = Aoi.explainRpcError(r.error.message, '历史快照读取');
    throw new Error(hint || ('读取历史快照失败：' + r.error.message));
  }

  if (Aoi.getCurrentTeamId() !== teamId) {
    throw new Error('读取期间团队已切换，已取消本次恢复');
  }

  if (!r.data || String(r.data.teamId) !== teamId) {
    throw new Error('历史快照所属团队不匹配，已阻止恢复');
  }

  return r.data;
};
