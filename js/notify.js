// Aoi-system — 通知公告：自动提醒（催缴/发货）+ QQ 机器人推送入口
window.Aoi = window.Aoi || {};
Aoi.notify = {};

Aoi.notify.TYPES = {
  remind: { label: '催缴通知', color: 'text-amber-500' },
  shipped: { label: '发货通知', color: 'text-green-600' },
  address: { label: '收件地址更新', color: 'text-blue-500' },
  cnchange: { label: '改圈名申请', color: 'text-purple-500' },
  paid: { label: '交费确认', color: 'text-green-600' },
  rejected: { label: '交费驳回', color: 'text-red-500' },
  arrived: { label: '到货通知', color: 'text-blue-500' }
};

// 补齐 notifications 结构
Aoi.notify.ensure = function () {
  var d = Aoi.orders.ensure();
  if (!Array.isArray(d.notifications)) d.notifications = [];
  return d;
};

// —— 通知治理（v3.11.0 B6）：此前只增不减，blob 无限膨胀、整包下发变慢 ——
Aoi.notify.MAX_KEEP = 500;

// 清理：①已发超 30 天的删除；②总量超 MAX_KEEP 时按「已发优先、组内最旧优先」裁剪。
// 返回删除条数（sync 落库时用）。date 为 YYYY-MM-DD 字符串，可直接字典序比较。
Aoi.notify.prune = function (d) {
  var before = d.notifications.length;
  var cutoff = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  d.notifications = d.notifications.filter(function (n) {
    return !(n.sent && (n.date || '') < cutoff);
  });
  if (d.notifications.length > Aoi.notify.MAX_KEEP) {
    var ordered = d.notifications.slice().sort(function (a, b) {
      var ga = a.sent ? 0 : 1, gb = b.sent ? 0 : 1; // 已发组排前 = 先丢
      if (ga !== gb) return ga - gb;
      return (a.date || '') < (b.date || '') ? -1 : 1;
    });
    var dropIds = {};
    for (var i = 0; i < ordered.length - Aoi.notify.MAX_KEEP; i++) dropIds[ordered[i].id] = 1;
    d.notifications = d.notifications.filter(function (n) { return !dropIds[n.id]; });
  }
  return before - d.notifications.length;
};

// 去重键：同类型 × 买家 × 批次只自动提醒一次
Aoi.notify.keyOf = function (n) {
  return n.type + '|' + (n.buyer || '') + '|' + (n.batchId || '') + '|' + (n.scopeKey || '');
};

Aoi.notify.buildRemind = function (batchId, buyer, fee, status, scopeKey) {
  return {
    id: Aoi.genId(), type: 'remind', buyer: buyer, batchId: batchId, scopeKey: scopeKey === '__legacy__' ? '' : (scopeKey || ''),
    title: '催缴通知',
    body: buyer + '（' + (scopeKey === '__legacy__' ? '未指定团期' : (scopeKey || '未指定团期')) + '）：应付国际费 ¥' + fee.toFixed(2)
      + (status === '已驳回' ? '（此前已驳回，请重新交费）' : '（请尽快交费）'),
    date: new Date().toISOString().slice(0, 10), sent: false
  };
};

// 发货文案（同批次同买家聚合）
Aoi.notify.buildShipped = function (batchId, buyer, orders, scopeKey) {
  var tracks = orders.map(function (o) { return o.tracking || '（无单号）'; }).join('、');
  return {
    id: Aoi.genId(), type: 'shipped', buyer: buyer, batchId: batchId, scopeKey: scopeKey === '__legacy__' ? '' : (scopeKey || ''),
    title: '发货通知',
    body: buyer + '（' + (scopeKey === '__legacy__' ? '未指定团期' : (scopeKey || '未指定团期')) + '）：你的 ' + orders.length + ' 件商品已发货，快递单号：' + tracks,
    date: new Date().toISOString().slice(0, 10), sent: false
  };
};

// 动作触发的通知（v3.4.0 F1）：审批结果 / 标记到货。type ∈ paid | rejected | arrived
Aoi.notify.buildAction = function (type, batchId, buyer, detail, scopeKey) {
  var titles = { paid: '交费确认', rejected: '交费驳回', arrived: '到货通知' };
  return {
    id: Aoi.genId(), type: type, buyer: buyer, batchId: batchId, scopeKey: scopeKey === '__legacy__' ? '' : (scopeKey || ''),
    title: titles[type] || type,
    body: buyer + '：' + detail,
    date: new Date().toISOString().slice(0, 10), sent: false
  };
};

// 自动同步：按当前数据补齐未通知的催缴/发货（幂等去重）
Aoi.notify.sync = async function () {
  try {
    var d = Aoi.notify.ensure(), seen = {}, added = 0, remindKeys = {};
    d.notifications.forEach(function (item) { seen[Aoi.notify.keyOf(item)] = 1; });
    d.batches.forEach(function (batch) {
      var scopes = Aoi.approval.batchScopes(batch.id);
      if (!scopes.length) scopes = [null];
      scopes.forEach(function (scopeKey) {
        Aoi.approval.buyerSummary(batch.id, scopeKey).forEach(function (row) {
          if (row.status !== '待交' && row.status !== '已驳回') return;
          remindKeys[row.buyer + '|' + batch.id + '|' + scopeKey] = 1;
          var item = Aoi.notify.buildRemind(batch.id, row.buyer, row.intlFee, row.status, scopeKey);
          if (seen[Aoi.notify.keyOf(item)]) return;
          d.notifications.push(item); seen[Aoi.notify.keyOf(item)] = 1; added++;
        });
      });
    });
    var pruned = 0;
    d.notifications = d.notifications.filter(function (item) {
      if (item.type !== 'remind' || item.sent) return true;
      var key = (item.buyer || '') + '|' + (item.batchId || '') + '|' + (item.scopeKey || '');
      if (remindKeys[key]) return true;
      pruned++; return false;
    });
    var byBuyer = {};
    d.orders.forEach(function (order) {
      if ((order.shipped || '未发') !== '已发' || !order.activity) return;
      var key = order.buyer + '|' + (order.batchId || '') + '|' + order.activity;
      if (!byBuyer[key]) byBuyer[key] = { buyer: order.buyer, batchId: order.batchId, scopeKey: order.activity, orders: [] };
      byBuyer[key].orders.push(order);
    });
    Object.keys(byBuyer).forEach(function (key) {
      var group = byBuyer[key], item = Aoi.notify.buildShipped(group.batchId, group.buyer, group.orders, group.scopeKey);
      if (seen[Aoi.notify.keyOf(item)]) return;
      d.notifications.push(item); seen[Aoi.notify.keyOf(item)] = 1; added++;
    });
    if (added || pruned) await Aoi.saveTeamData(d);
    var removed = Aoi.notify.prune(d);
    if (removed) await Aoi.saveTeamData(d);
    Aoi.notify.render();
  } catch (e) {
    if (typeof console !== 'undefined' && console.warn) console.warn('[aoi] 自动通知同步失败：', e);
    if (!Aoi.notify._syncWarned) {
      Aoi.notify._syncWarned = true;
      Aoi.toast('自动通知同步失败（不影响本次操作），可稍后在通知页手动生成', 'warning');
    }
  }
};

// 手动补发催缴：所选批次内按团期分别生成。
Aoi.notify.generate = async function (type) {
  var batchId = document.getElementById('notifyBatch').value;
  if (!batchId) { Aoi.toast('请先选择批次', 'warning'); return; }
  var d = Aoi.notify.ensure(), created = 0;
  if (type === 'remind') {
    var scopes = Aoi.approval.batchScopes(batchId);
    if (!scopes.length) scopes = [null];
    scopes.forEach(function (scopeKey) {
      Aoi.approval.buyerSummary(batchId, scopeKey).forEach(function (row) {
        if (row.status !== '待交' && row.status !== '已驳回') return;
        d.notifications.push(Aoi.notify.buildRemind(batchId, row.buyer, row.intlFee, row.status, scopeKey));
        created++;
      });
    });
  } else if (type === 'shipped') {
    var byBuyer = {};
    d.orders.forEach(function (order) {
      if (order.batchId !== batchId || (order.shipped || '未发') !== '已发' || !order.activity) return;
      var key = order.buyer + '|' + order.activity;
      if (!byBuyer[key]) byBuyer[key] = { buyer: order.buyer, scopeKey: order.activity, orders: [] };
      byBuyer[key].orders.push(order);
    });
    Object.keys(byBuyer).forEach(function (key) {
      var group = byBuyer[key];
      d.notifications.push(Aoi.notify.buildShipped(batchId, group.buyer, group.orders, group.scopeKey));
      created++;
    });
  }
  await Aoi.saveTeamData(d); Aoi.notify.render();
  Aoi.toast(created ? '已生成 ' + created + ' 条通知' : '没有需要通知的对象', created ? 'success' : 'info');
};

// 渲染通知列表（新→旧；v3.13.0 支持全部/仅未发筛选）
Aoi.notify.filter = 'all';

Aoi.notify.setFilter = function (f) {
  Aoi.notify.filter = f === 'unsent' ? 'unsent' : 'all';
  Aoi.notify.render();
  document.querySelectorAll('[data-notify-filter]').forEach(function (b) {
    var on = b.getAttribute('data-notify-filter') === Aoi.notify.filter;
    b.classList.toggle('bg-gray-800', on);
    b.classList.toggle('text-white', on);
    b.classList.toggle('bg-gray-100', !on);
    b.classList.toggle('text-gray-600', !on);
  });
};

Aoi.notify.render = function () {
  var d = Aoi.notify.ensure();
  var tbody = document.getElementById('notifyTbody');
  if (!tbody) return;
  var list = d.notifications.slice().sort(function (a, b) { return (b.date || '') < (a.date || '') ? -1 : 1; });
  if (Aoi.notify.filter === 'unsent') list = list.filter(function (n) { return !n.sent; });
  tbody.innerHTML = list.length ? list.map(function (n) {
    var t = Aoi.notify.TYPES[n.type] || { label: n.type, color: 'text-gray-500' };
    return '<tr class="border-b border-gray-100 hover:bg-gray-50">'
      + '<td class="px-3 py-2 whitespace-nowrap"><span class="' + t.color + ' text-xs font-semibold">' + Aoi.escapeHtml(t.label) + '</span></td>'
      + '<td class="px-3 py-2 whitespace-nowrap">' + Aoi.escapeHtml(n.buyer) + '</td>'
      + '<td class="px-3 py-2 text-sm">' + Aoi.escapeHtml(n.body) + '</td>'
      + '<td class="px-3 py-2 whitespace-nowrap text-xs text-gray-400">' + Aoi.escapeHtml(n.date || '') + '</td>'
      + '<td class="px-3 py-2 whitespace-nowrap">'
      + '<button data-copy="' + n.id + '" class="px-2 py-1 btn-primary text-xs rounded">复制</button> '
      + '<button data-toggle="' + n.id + '" class="px-2 py-1 ' + (n.sent ? 'btn-primary' : 'bg-gray-400') + ' text-white text-xs rounded hover:opacity-90">' + (n.sent ? '已发' : '未发') + '</button> '
      + '<button data-del="' + n.id + '" class="px-2 py-1 text-red-500 text-xs hover:underline">删</button>'
      + '</td></tr>';
  }).join('') : '<tr><td colspan="5" class="px-3 py-2 text-gray-400">' + (Aoi.notify.filter === 'unsent' ? '没有未发送的通知' : '暂无通知（点「同步生成」或上方按钮生成）') + '</td></tr>';
  var stat = document.getElementById('notifyStat');
  if (stat) stat.textContent = d.notifications.length ? '共 ' + d.notifications.length + ' 条 · 未发 ' + d.notifications.filter(function (n) { return !n.sent; }).length : '';
};

// 筛选切换（事件委托，v3.13.0）
document.querySelectorAll('[data-notify-filter]').forEach(function (b) {
  b.addEventListener('click', function () { Aoi.notify.setFilter(b.getAttribute('data-notify-filter')); });
});

// 刷新批次下拉（通用实现见 orders.refillBatchSelect）
Aoi.notify.refillBatches = function () {
  Aoi.orders.refillBatchSelect(document.getElementById('notifyBatch'), '选择批次…');
};

Aoi.notify.byId = function (id) {
  var d = Aoi.notify.ensure();
  for (var i = 0; i < d.notifications.length; i++) if (d.notifications[i].id === id) return d.notifications[i];
  return null;
};

Aoi.notify.copy = function (id) {
  var n = Aoi.notify.byId(id);
  if (!n) return;
  Aoi.copyText(n.body).then(function () { Aoi.toast('已复制', 'success'); });
};

Aoi.notify.copyAll = function () {
  var d = Aoi.notify.ensure();
  var unsent = d.notifications.filter(function (n) { return !n.sent; });
  if (!unsent.length) { Aoi.toast('没有未发送的通知', 'info'); return; }
  Aoi.copyText(unsent.map(function (n) { return n.body; }).join('\n'))
    .then(function () { Aoi.toast('已复制 ' + unsent.length + ' 条', 'success'); });
};

Aoi.notify.toggleSent = async function (id) {
  var d = Aoi.notify.ensure();
  for (var i = 0; i < d.notifications.length; i++) {
    if (d.notifications[i].id === id) { d.notifications[i].sent = !d.notifications[i].sent; break; }
  }
  await Aoi.saveTeamData(d);
  Aoi.notify.render();
};

Aoi.notify.remove = async function (id) {
  var d = Aoi.notify.ensure();
  d.notifications = d.notifications.filter(function (n) { return n.id !== id; });
  await Aoi.saveTeamData(d);
  Aoi.notify.render();
};

Aoi.notify.clearSent = async function () {
  var d = Aoi.notify.ensure();
  var before = d.notifications.length;
  d.notifications = d.notifications.filter(function (n) { return !n.sent; });
  await Aoi.saveTeamData(d);
  Aoi.notify.render();
  Aoi.toast('已清除 ' + (before - d.notifications.length) + ' 条已发送', 'success');
};

// 通过 QQ 机器人推送未发通知。mode：
//   'all'（默认/推荐）— 双通道：先尽力私聊已绑定 QQ 的人，随后群发并 @ 所有绑定者；
//                       私聊失败/未绑定的人由群 @ 兜底，群发成功即全部标记已发送
//   'group'          — 仅群发一条，@ 已绑定 QQ 的人
//   'private'        — 仅逐人私聊（未绑定的保持未发）
Aoi.notify.pushBot = async function (mode) {
  mode = mode || 'all';
  var d = Aoi.notify.ensure();
  // 收件地址更新（address）属管理员内部信息：仅显示在网页通知列表，不进任何 QQ 推送
  var unsent = d.notifications.filter(function (n) { return !n.sent && n.type !== 'address'; });
  var heldBack = d.notifications.filter(function (n) { return !n.sent && n.type === 'address'; }).length;
  if (!unsent.length) { Aoi.toast(heldBack ? ('没有可推送的通知（' + heldBack + ' 条收件地址更新仅管理员可见）') : '没有未发送的通知', 'info'); return; }
  var markSent = function (ids) {
    d.notifications.forEach(function (n) { if (ids.indexOf(n.id) >= 0) n.sent = true; });
  };
  var suffix = heldBack ? '；另有 ' + heldBack + ' 条收件地址更新仅管理员可见，未推送' : '';
  try {
    if (mode === 'all') {
      // ① 自动检测可私聊的人（memberMeta 绑定即视为可私聊），逐人尝试；单条失败只计数
      var p = { sent: 0, failed: 0, unbound: [] };
      try {
        p = await Aoi.bot.pushPrivate(unsent);
      } catch (e) {
        if (Aoi.bot.isAuthError(e)) throw e; // 登录态失效：整体中止提示重新登录，群发也不发
        // 私聊通道整体异常（网络等）：降级为纯群发，不让推送失败
      }
      // ② 群 @ 兜底：所有人（含私聊已成功的）都在群里被 @ 一次
      await Aoi.bot.pushAll(unsent);
      markSent(unsent.map(function (n) { return n.id; }));
      await Aoi.saveTeamData(d);
      Aoi.notify.render();
      var msg = '已群发 ' + unsent.length + ' 条';
      if (p.sent) msg += '，私聊成功 ' + p.sent + ' 条';
      if (p.failed) msg += '，私聊失败 ' + p.failed + ' 条';
      if (p.unbound.length) msg += '；未绑定 QQ：' + p.unbound.join('、');
      Aoi.toast(msg + suffix, p.failed || p.unbound.length ? 'warning' : 'success');
      return;
    }
    if (mode === 'private') {
      var pr = await Aoi.bot.pushPrivate(unsent);
      markSent(pr.sentIds);
      await Aoi.saveTeamData(d);
      Aoi.notify.render();
      var m = '私聊成功 ' + pr.sent + ' 条';
      if (pr.failed) m += '，失败 ' + pr.failed + ' 条';
      if (pr.unbound.length) m += '；未绑定 QQ（保持未发）：' + pr.unbound.join('、');
      Aoi.toast(m + suffix, pr.failed || pr.unbound.length ? 'warning' : 'success');
      return;
    }
    // group
    await Aoi.bot.pushAll(unsent);
    markSent(unsent.map(function (n) { return n.id; }));
    await Aoi.saveTeamData(d);
    Aoi.notify.render();
    Aoi.toast('已群发 ' + unsent.length + ' 条' + suffix, 'success');
  } catch (e) {
    Aoi.toast(e.message || 'QQ 机器人未接入', 'warning');
  }
};

// 事件委托：通知列表操作
document.getElementById('notifyTbody').addEventListener('click', function (e) {
  var btn = e.target.closest('button');
  if (!btn) return;
  if (btn.hasAttribute('data-copy')) Aoi.notify.copy(btn.getAttribute('data-copy'));
  else if (btn.hasAttribute('data-toggle')) Aoi.notify.toggleSent(btn.getAttribute('data-toggle'));
  else if (btn.hasAttribute('data-del')) Aoi.notify.remove(btn.getAttribute('data-del'));
});
