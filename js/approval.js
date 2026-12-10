// Aoi-system — 事务审批：按批次逐人核实国际费交费（标记已交 / 驳回 / 催缴）
window.Aoi = window.Aoi || {};
Aoi.approval = {};

Aoi.approval.ensure = function () {
  var d = Aoi.orders.ensure();
  if (!Array.isArray(d.payments)) d.payments = [];
  return d;
};

// 付款记录按批次 + 团期 + CN 唯一识别。旧记录仅在单团期场景下兼容。
Aoi.approval.getRecord = function (batchId, buyer, scopeKey) {
  var d = Aoi.approval.ensure();
  var matches = d.payments.filter(function (p) { return p.batchId === batchId && p.buyer === buyer; });
  if (scopeKey != null) {
    var exact = matches.find(function (p) { return p.scopeKey === scopeKey; });
    if (exact) return exact;
    var legacy = matches.find(function (p) { return !p.scopeKey; });
    var acts = Aoi.approval.activitiesForBatch(batchId, buyer);
    return legacy && acts.length === 1 && acts[0] === scopeKey ? legacy : null;
  }
  if (matches.length === 1) return matches[0];
  var legacyOnly = matches.filter(function (p) { return !p.scopeKey; });
  return legacyOnly.length === 1 && Aoi.approval.activitiesForBatch(batchId, buyer).length <= 1 ? legacyOnly[0] : null;
};
Aoi.approval.activitiesForBatch = function (batchId, buyer) {
  var found = {};
  Aoi.orders.ensure().orders.forEach(function (o) {
    if (o.batchId === batchId && (!buyer || o.buyer === buyer) && o.activity) found[o.activity] = 1;
  });
  return Object.keys(found).sort();
};

// 每人应付汇总：货款（订单小计）+ 国际费（复用 intl 分摊）
// v3.15.0 S8：按数据信号记忆化——总览/复盘/通知三方对同一批次重复调用只算一次；
// 失效依据 = Aoi.dataSig（版本/数据代数/行数）+ 同 tick 自动过期（行内原地改动场景兜底）。
// 返回数组为共享只读结果，调用方不得原地修改（现有调用方均只读或 filter/sort 拷贝）。
Aoi.approval._summaryMemo = null;
Aoi.approval._summaryTick = 0;

Aoi.approval.clearSummaryCache = function () {
  Aoi.approval._summaryMemo = null;
};

Aoi.approval.buyerSummary = function (batchId, scopeKey) {
  var sig = Aoi.dataSig(), memo = Aoi.approval._summaryMemo;
  if (!memo || memo._sig !== sig) {
    memo = Aoi.approval._summaryMemo = { _sig: sig };
    var tick = ++Aoi.approval._summaryTick;
    setTimeout(function () { if (Aoi.approval._summaryTick === tick) Aoi.approval._summaryMemo = null; }, 0);
  }
  var memoKey = JSON.stringify([batchId, scopeKey == null ? null : scopeKey]);
  if (memo[memoKey]) return memo[memoKey];
  var d = Aoi.orders.ensure(), batch = Aoi.intl.getBatch(batchId);
  var items = batch ? Aoi.intl.buildItems(batch) : [], feeByKey = {}, map = {};
  items.forEach(function (it) { feeByKey[it.key] = it.weightedIntlFee; });
  d.orders.forEach(function (o) {
    if (o.batchId !== batchId || (scopeKey === '__legacy__' ? !!o.activity : (scopeKey != null && (o.activity || '') !== scopeKey))) return;
    if (!map[o.buyer]) map[o.buyer] = { buyer: o.buyer, goods: 0, intlFee: 0 };
    map[o.buyer].goods += (o.price != null) ? o.price * o.count : 0;
    map[o.buyer].intlFee += (feeByKey[o.type + '|' + o.model] || 0) * (o.count || 0);
  });
  var rows = Object.keys(map).map(function (buyer) {
    var m = map[buyer], rec = Aoi.approval.getRecord(batchId, buyer, scopeKey);
    m.intlFee = rec && rec.intlFee != null ? rec.intlFee : m.intlFee;
    m.status = rec ? rec.status : '待交'; m.receipt = rec ? rec.receipt : null; m.scopeKey = scopeKey === '__legacy__' ? '' : (scopeKey || '');
    return m;
  }).sort(function (x, y) { return x.buyer < y.buyer ? -1 : 1; });
  memo[memoKey] = rows; return rows;
};
Aoi.approval.selection = function () {
  var el = document.getElementById('approvalBatch');
  if (!el || !el.value) return null;
  try { var v = JSON.parse(el.value); return Array.isArray(v) && v.length === 2 ? { batchId: String(v[0]), scopeKey: String(v[1]) } : null; }
  catch (e) { return null; }
};
Aoi.approval.batchScopes = function (batchId) {
  var scopes = Aoi.approval.activitiesForBatch(batchId);
  var hasLegacyOrders = Aoi.orders.ensure().orders.some(function (order) {
    return order.batchId === batchId && !order.activity;
  });
  if (hasLegacyOrders) scopes.push('__legacy__');
  return scopes;
};

Aoi.approval.statusBadge = function (status) {
  var map = { '待交': 'text-gray-400', '待审核': 'text-amber-500', '已交': 'text-green-600', '已驳回': 'text-red-500' };
  return '<span class="' + (map[status] || 'text-gray-400') + '">' + Aoi.escapeHtml(status) + '</span>';
};

// 操作按钮点击（事件委托，买家名走 data 属性避免注入）
Aoi.approval.onAction = function (e) {
  var btn = e.target.closest('button'); if (!btn) return;
  var selected = Aoi.approval.selection(); if (!selected) return;
  Aoi.approval.setStatus(selected.batchId, btn.getAttribute('data-buyer'), btn.getAttribute('data-status'), selected.scopeKey);
};

// 渲染审批列表
Aoi.approval.render = function () {
  var selected = Aoi.approval.selection(), batchId = selected && selected.batchId, scopeKey = selected && selected.scopeKey;
  var tbody = document.getElementById('approvalTbody');
  if (!batchId || !scopeKey) {
    if (tbody) tbody.innerHTML = '';
    var stat = document.getElementById('approvalStat'); if (stat) stat.textContent = '';
    var remind = document.getElementById('approvalRemind'); if (remind) remind.value = '';
    return;
  }
  var rows = Aoi.approval.buyerSummary(batchId, scopeKey), paid = 0, pending = 0;
  tbody.innerHTML = rows.map(function (r, i) {
    if (r.status === '已交') paid++; if (r.status === '待审核') pending++;
    var b = Aoi.escapeHtml(r.buyer), receiptUrl = Aoi.safeUrl(r.receipt);
    var receipt = receiptUrl ? ' <a href="' + Aoi.escapeHtml(receiptUrl) + '" target="_blank" rel="noopener" class="text-blue-500 hover:underline text-xs">凭证</a>' : '';
    var actions = '';
    if (r.status !== '已交') actions += '<button data-buyer="' + b + '" data-status="已交" class="px-2 py-1 btn-primary text-xs rounded mr-1">标记已交</button>';
    if (r.status !== '已驳回') actions += '<button data-buyer="' + b + '" data-status="已驳回" class="px-2 py-1 bg-red-600 text-white text-xs rounded hover:bg-red-700">驳回</button>';
    return '<tr class="border-b border-gray-100 hover:bg-gray-50"><td class="px-2 py-2 text-right text-gray-400 select-none">' + (i + 1) + '</td><td class="px-3 py-2">' + b + '</td><td class="px-3 py-2 text-right text-gray-400">' + r.goods.toFixed(2) + '</td><td class="px-3 py-2 text-right font-semibold">' + r.intlFee.toFixed(2) + '</td><td class="px-3 py-2">' + Aoi.approval.statusBadge(r.status) + receipt + '</td><td class="px-3 py-2">' + actions + '</td></tr>';
  }).join('');
  var d = Aoi.approval.ensure();
  var unresolved = d.payments.filter(function (p) { return !p.scopeKey && p.batchId === batchId && Aoi.approval.activitiesForBatch(batchId, p.buyer).length > 1; }).length;
  document.getElementById('approvalStat').textContent = (rows.length
    ? '团期「' + scopeKey + '」：共 ' + rows.length + ' 人 · 已交 ' + paid + ' · 待审核 ' + pending + ' · 待交/驳回 ' + (rows.length - paid - pending)
    : '该团期暂无订单') + (unresolved ? '；另有 ' + unresolved + ' 笔旧付款记录无法自动判断团期，请团长核对' : '');
};

// 写入交费状态
Aoi.approval.setStatus = async function (batchId, buyer, status, scopeKey) {
  if (!batchId || !buyer) return;
  var activities = Aoi.approval.activitiesForBatch(batchId, buyer);
  if (!scopeKey) {
    if (activities.length > 1) return; // 多团期必须明确选择，禁止误改其他团期账目。
    scopeKey = activities.length === 1 ? activities[0] : '';
  }
  var storedScopeKey = scopeKey === '__legacy__' ? '' : scopeKey;
  var scopeLabel = scopeKey === '__legacy__' ? '在未指定团期的' : (scopeKey ? '在团期「' + scopeKey + '」的' : '');
  var d = Aoi.approval.ensure(), p = Aoi.approval.getRecord(batchId, buyer, storedScopeKey || null);
  var ok = await Aoi.confirm('确认将「' + buyer + '」' + scopeLabel + '付款状态标记为「' + status + '」？', {
    title: status === '已交' ? '确认收款' : '确认驳回',
    okText: status === '已交' ? '确认已交' : '确认驳回', danger: status === '已驳回'
  });
  if (!ok) return;
  if (p) { if (storedScopeKey) p.scopeKey = storedScopeKey; p.status = status; }
  else d.payments.push({ id: Aoi.genId(), batchId: batchId, buyer: buyer, scopeKey: storedScopeKey || '', status: status });
  d.notifications = d.notifications || [];
  d.notifications.push(Aoi.notify.buildAction(
    status === '已交' ? 'paid' : 'rejected', batchId, buyer,
    status === '已交'
      ? '你的国际费已确认到账' + (storedScopeKey ? '（团期 ' + storedScopeKey + '）' : '') + '（批次 ' + Aoi.orders.batchDate(batchId) + '），无需再操作'
      : '你的交费凭证被驳回' + (storedScopeKey ? '（团期 ' + storedScopeKey + '）' : '') + '（批次 ' + Aoi.orders.batchDate(batchId) + '），请重新提交付款凭证',
    storedScopeKey || ''
  ));
  await Aoi.saveTeamData(d); Aoi.approval.render();
  Aoi.toast(buyer + (scopeKey === '__legacy__' ? '（未指定团期）' : (scopeKey ? '（' + scopeKey + '）' : '')) + ' → ' + status, 'success');
  Aoi.overview.render(); Aoi.notify.sync();
};

// 生成催缴名单（待交 + 已驳回，含国际费金额）
Aoi.approval.remind = function () {
  var selected = Aoi.approval.selection(); if (!selected) return;
  var unpaid = Aoi.approval.buyerSummary(selected.batchId, selected.scopeKey).filter(function (r) { return r.status === '待交' || r.status === '已驳回'; });
  document.getElementById('approvalRemind').value = unpaid.map(function (r) {
    return r.buyer + '（' + selected.scopeKey + '）：应付国际费 ¥' + r.intlFee.toFixed(2) + (r.status === '已驳回' ? '（已驳回）' : '');
  }).join('\n');
  Aoi.toast(unpaid.length ? '已生成 ' + unpaid.length + ' 条催缴名单' : '全部已交，无需催缴', unpaid.length ? 'success' : 'info');
};

Aoi.approval.copyRemind = function () {
  var ta = document.getElementById('approvalRemind');
  Aoi.copyText(ta.value).then(function () { Aoi.toast('已复制', 'success'); }, function () { ta.select(); });
};

// 刷新批次下拉（通用实现见 orders.refillBatchSelect）
Aoi.approval.refillBatches = function () {
  var el = document.getElementById('approvalBatch'); if (!el) return;
  var previous = el.value, d = Aoi.orders.ensure(), options = [];
  (d.batches || []).forEach(function (batch) {
    Aoi.approval.batchScopes(batch.id).forEach(function (scopeKey) {
      options.push({ value: JSON.stringify([batch.id, scopeKey]), label: Aoi.orders.batchDate(batch.id) + ' · ' + (scopeKey === '__legacy__' ? '未指定团期（旧订单）' : scopeKey) });
    });
  });
  el.innerHTML = '<option value="">选择批次 / 团期…</option>' + options.map(function (o) {
    return '<option value="' + Aoi.escapeHtml(o.value) + '">' + Aoi.escapeHtml(o.label) + '</option>';
  }).join('');
  if (options.some(function (o) { return o.value === previous; })) el.value = previous;
  else if (options.length) el.value = options[0].value;
  Aoi.approval.render();
};
