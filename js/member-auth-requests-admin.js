// Aoi-system Phase 6 — administrator review queue for authenticated member requests.
window.Aoi = window.Aoi || {};
Aoi.memberRequestAdmin = {};
Aoi.memberRequestAdmin._esc = function (v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
    return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
  });
};
Aoi.memberRequestAdmin.render = async function () {
  var list = document.getElementById('memberRequestList');
  if (!list) return;
  var session = Aoi.adminLoadSession() || {};
  var teamId = Aoi.state.team && Aoi.state.team.id;
  if (!teamId) { list.innerHTML = ''; return; }
  list.innerHTML = '<li class="text-sm text-gray-400">正在加载申请…</li>';
  var result = await Aoi.db.rpc('admin_list_member_requests', { p_token: session.token, p_team_id: teamId });
  if (String((Aoi.state.team && Aoi.state.team.id) || '') !== String(teamId)) return;
  if (result.error) { list.textContent = '加载失败：' + result.error.message; return; }
  var rows = result.data || [];
  if (!rows.length) { list.innerHTML = '<li class="text-sm text-gray-400">暂无待审核的地址或换仓申请。</li>'; return; }
  list.innerHTML = rows.map(function (r) {
    var payload = r.payload || {};
    var isAddress = r.type === 'address';
    var warehouseName = payload.warehouseId || '';
    var warehouses = (Aoi.state.data && Aoi.state.data.warehouses) || [];
    var found = warehouses.find(function (w) { return w.id === payload.warehouseId; });
    if (found) warehouseName = found.name;
    var details = isAddress
      ? '<p class="mt-2 text-sm whitespace-pre-wrap break-words">收件地址：' + Aoi.memberRequestAdmin._esc(payload.address || '') + '</p>'
      : '<p class="mt-2 text-sm">目标囤货地：' + Aoi.memberRequestAdmin._esc(warehouseName) + '</p><p class="text-xs text-gray-500">理由：' + Aoi.memberRequestAdmin._esc(payload.reason || '未填写') + '</p>';
    var title = isAddress ? '收件地址申请' : '换仓申请';
    return '<li class="border rounded p-3"><div class="flex flex-wrap gap-2 items-center"><strong class="text-sm">' + title + '</strong><span class="text-xs text-gray-500">' + Aoi.memberRequestAdmin._esc(r.email) + '</span><span class="text-xs text-gray-500 ml-auto">' + Aoi.memberRequestAdmin._esc(r.createdAt || '') + '</span></div>'
      + '<p class="text-xs text-gray-600 mt-1">' + Aoi.memberRequestAdmin._esc(r.scopeKey) + ' · ' + Aoi.memberRequestAdmin._esc(r.cn) + (r.batchId ? ' · 批次 ' + Aoi.memberRequestAdmin._esc(r.batchId) : '') + '</p>'
      + details + '<div class="flex gap-2 mt-3"><button type="button" data-member-request="' + Aoi.memberRequestAdmin._esc(r.id) + '" data-decision="approved" class="px-3 py-1.5 rounded bg-green-600 text-white text-xs">批准</button><button type="button" data-member-request="' + Aoi.memberRequestAdmin._esc(r.id) + '" data-decision="rejected" class="px-3 py-1.5 rounded bg-red-600 text-white text-xs">驳回</button></div></li>';
  }).join('');
};
Aoi.memberRequestAdmin.review = async function (id, decision) {
  var teamId = Aoi.state.team && Aoi.state.team.id;
  if (!teamId) return;
  var promptText = decision === 'rejected' ? '驳回原因（选填）' : '审核备注（选填）';
  var note = typeof Aoi.prompt === 'function' ? (await Aoi.prompt(promptText) || '') : '';
  if (String((Aoi.state.team && Aoi.state.team.id) || '') !== String(teamId)) return;
  var session = Aoi.adminLoadSession() || {};
  var result = await Aoi.db.rpc('admin_review_member_request', {
    p_token: session.token, p_team_id: teamId, p_request_id: id, p_decision: decision, p_note: note
  });
  if (String((Aoi.state.team && Aoi.state.team.id) || '') !== String(teamId)) return;
  if (result.error) { Aoi.toast('处理申请失败：' + result.error.message, 'error'); return; }
  Aoi.toast(decision === 'approved' ? '申请已批准' : '申请已驳回', 'success');
  if (typeof Aoi.enterApp === 'function') await Aoi.enterApp();
  await Aoi.memberRequestAdmin.render();
};
(function () {
  var list = document.getElementById('memberRequestList');
  if (!list) return;
  list.addEventListener('click', function (event) {
    var button = event.target.closest('button[data-member-request]');
    if (!button) return;
    Aoi.memberRequestAdmin.review(button.getAttribute('data-member-request'), button.getAttribute('data-decision'));
  });
})();

// Include the request queue whenever the super-admin refreshes member accounts.
(function () {
  if (!Aoi.memberAccountAdmin || typeof Aoi.memberAccountAdmin.render !== 'function') return;
  var originalRender = Aoi.memberAccountAdmin.render;
  Aoi.memberAccountAdmin.render = async function () {
    await originalRender.apply(this, arguments);
    await Aoi.memberRequestAdmin.render();
  };
})();
