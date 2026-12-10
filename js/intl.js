// Aoi-system — 国际计算：按重量分摊国际运费（公式复用自 intl-freight-calc 计算引擎）
window.Aoi = window.Aoi || {};
Aoi.intl = {};

// 从选中批次的订单聚合条目（按 制品类型|型号 去重，数量累加）
Aoi.intl.itemsForBatch = function (batchId) {
  var d = Aoi.orders.ensure();
  var map = {};
  d.orders.forEach(function (o) {
    if (o.batchId !== batchId) return;
    var key = o.type + '|' + o.model;
    if (!map[key]) map[key] = { key: key, type: o.type, model: o.model, quantity: 0 };
    map[key].quantity += o.count;
  });
  return Object.keys(map).map(function (k) { return map[k]; });
};

// 取批次（返回 data 内引用，便于读写配置）
Aoi.intl.getBatch = function (batchId) {
  var d = Aoi.orders.ensure();
  for (var i = 0; i < d.batches.length; i++) if (d.batches[i].id === batchId) return d.batches[i];
  return null;
};

// 核心分摊（复用 ifcRecalcAll）：每单位国际费 = 总额/总重 × 单位重
Aoi.intl.recalc = function (items, targetAmount) {
  var tareTotal = 0;
  items.forEach(function (it) { it.totalWeight = it.unitWeight * it.quantity; tareTotal += it.totalWeight; });
  items.forEach(function (it) {
    it.avgIntlFee = (tareTotal > 0 && targetAmount > 0) ? (targetAmount / tareTotal) * it.unitWeight : 0;
    it.weightedIntlFee = it.manual ? it.manualFee : it.avgIntlFee;
    it.weightedTotalFee = it.weightedIntlFee * it.quantity;
  });
  return tareTotal;
};

// 组装完整条目：注入单位重量 + 手动覆盖，再分摊
Aoi.intl.buildItems = function (batch) {
  var items = Aoi.intl.itemsForBatch(batch.id);
  var weights = batch.weights || {};
  var manual = batch.manualFees || {};
  items.forEach(function (it) {
    it.unitWeight = parseFloat(weights[it.key]) || 0;
    if (manual[it.key] != null) { it.manual = true; it.manualFee = parseFloat(manual[it.key]) || 0; }
  });
  Aoi.intl.recalc(items, batch.targetAmount || 0);
  return items;
};

// 每人应付国际费（按订单归属累加）
Aoi.intl.buyerTotalsByScope = function (batchId, items) {
  var feeByKey = {}; items.forEach(function (it) { feeByKey[it.key] = it.weightedIntlFee; });
  var totals = {};
  Aoi.orders.ensure().orders.forEach(function (o) {
    if (o.batchId !== batchId) return;
    var scopeKey = o.activity || '';
    var key = JSON.stringify([o.buyer, scopeKey]);
    if (!totals[key]) totals[key] = { buyer: o.buyer, scopeKey: scopeKey, intlFee: 0 };
    totals[key].intlFee += (feeByKey[o.type + '|' + o.model] || 0) * (o.count || 0);
  });
  return Object.keys(totals).map(function (key) { return totals[key]; });
};

// 旧版模块兼容接口。新账目应使用 buyerTotalsByScope，避免跨团期合并。
Aoi.intl.buyerTotals = function (batchId, items) {
  var totals = {};
  Aoi.intl.buyerTotalsByScope(batchId, items).forEach(function (row) {
    totals[row.buyer] = (totals[row.buyer] || 0) + row.intlFee;
  });
  return totals;
};

// 每人应付国际费明细：购买内容聚合 + 货物件数（v3.17.0，买家/发货核对用）+ 国际金额 + 国内额外金额（读交费记录）
Aoi.intl.buyerRows = function (batchId, items) {
  var feeByKey = {}; items.forEach(function (it) { feeByKey[it.key] = it.weightedIntlFee; });
  var map = {};
  Aoi.orders.ensure().orders.forEach(function (o) {
    if (o.batchId !== batchId) return;
    var scopeKey = o.activity || '';
    var key = JSON.stringify([o.buyer, scopeKey]);
    if (!map[key]) map[key] = { buyer: o.buyer, scopeKey: scopeKey, content: {}, intl: 0, count: 0 };
    var m = map[key], itemKey = o.type + '|' + o.model;
    m.intl += (feeByKey[itemKey] || 0) * (o.count || 0); m.count += o.count || 0;
    if (!m.content[itemKey]) m.content[itemKey] = { type: o.type, model: o.model, count: 0 };
    m.content[itemKey].count += o.count || 0;
  });
  return Object.keys(map).map(function (key) {
    var m = map[key], rec = Aoi.approval.getRecord(batchId, m.buyer, m.scopeKey);
    return {
      buyer: m.buyer, scopeKey: m.scopeKey,
      content: Object.keys(m.content).map(function (k) {
        var c = m.content[k]; return c.type + '-' + c.model + ' ×' + c.count;
      }).join('，'),
      count: m.count, intl: m.intl,
      domestic: rec && rec.domesticFee != null ? rec.domesticFee : ''
    };
  }).sort(function (x, y) { return x.scopeKey === y.scopeKey ? (x.buyer < y.buyer ? -1 : 1) : (x.scopeKey < y.scopeKey ? -1 : 1); });
};

// 仪表盘数据：已分摊 / 目标金额 插值与正负差值（v1.9.0 恢复缺失的差值显示）
Aoi.intl.gaugeData = function (items, targetAmount) {
  var feeTotal = 0;
  items.forEach(function (it) { feeTotal += it.weightedTotalFee; });
  var diff = (targetAmount || 0) - feeTotal;
  return {
    tareTotal: items.reduce(function (s, it) { return s + it.totalWeight; }, 0),
    feeTotal: feeTotal,
    diff: diff,
    pct: targetAmount > 0 ? Math.min(100, Math.round(feeTotal / targetAmount * 100)) : 0
  };
};

// 悬浮仪表盘（fixed 右下角，可收起）：表格滚动时仍可查阅目标金额插值
Aoi.intl.renderGauge = function (g) {
  var gauge = document.getElementById('intlGauge');
  if (!gauge) return;
  gauge.classList.remove('hidden');
  var bar = document.getElementById('intlGaugeBar');
  if (bar) bar.style.width = g.pct + '%';
  var text = document.getElementById('intlGaugeText');
  if (text) {
    text.textContent = '已分摊 ¥' + g.feeTotal.toFixed(2) + ' / ¥' + (g.targetAmount || 0).toFixed(2)
      + '（' + g.pct + '%）· 差值 ' + (g.diff >= 0 ? '+' : '') + g.diff.toFixed(2)
      + ' · 总重 ' + g.tareTotal.toFixed(2);
  }
};

Aoi.intl.toggleGauge = function () {
  var body = document.getElementById('intlGaugeBody');
  var btn = document.getElementById('intlGaugeToggle');
  if (!body) return;
  var collapsed = body.classList.toggle('hidden');
  if (btn) btn.textContent = collapsed ? '展开' : '收起';
};

// 渲染国际计算页（v1.9.0：均价列只读展示、加权单价列可编辑覆盖、差值 + 悬浮仪表盘）
Aoi.intl.render = function () {
  var batch = Aoi.intl.getBatch(document.getElementById('intlBatch').value);
  if (!batch) { Aoi.intl.clear(); return; }
  document.getElementById('intlTarget').value = batch.targetAmount || '';

  var items = Aoi.intl.buildItems(batch);
  var tbody = document.getElementById('intlTbody');
  tbody.innerHTML = items.map(function (it, i) {
    return '<tr class="border-b border-gray-100 hover:bg-gray-50">'
      + '<td class="px-2 py-2 text-right text-gray-400 select-none">' + (i + 1) + '</td>'
      + '<td class="px-3 py-2">' + Aoi.escapeHtml(it.type + ' - ' + it.model) + '</td>'
      + '<td class="px-3 py-2 text-right">' + it.quantity + '</td>'
      + '<td class="px-3 py-2"><input type="number" step="0.01" value="' + (it.unitWeight || '') + '" onchange="Aoi.intl.setWeight(\'' + it.key + '\', this.value)" class="w-20 border border-gray-300 rounded px-2 py-1 text-sm"></td>'
      + '<td class="px-3 py-2 text-right">' + it.totalWeight.toFixed(2) + '</td>'
      + '<td class="px-3 py-2 text-right text-gray-400">' + it.avgIntlFee.toFixed(2) + '</td>'
      + '<td class="px-3 py-2"><input type="number" step="0.01" value="' + it.weightedIntlFee.toFixed(2) + '" onchange="Aoi.intl.setFee(\'' + it.key + '\', this.value)" class="w-20 border border-gray-300 rounded px-2 py-1 text-sm">'
      + (it.manual ? ' <button title="清除手动覆盖，恢复均价" onclick="Aoi.intl.resetFee(\'' + it.key + '\')" class="text-xs text-gray-400 hover:text-blue-600">↺</button>' : '')
      + '</td>'
      + '<td class="px-3 py-2 text-right">' + it.weightedTotalFee.toFixed(2) + '</td>'
      + '</tr>';
  }).join('');

  var g = Aoi.intl.gaugeData(items, batch.targetAmount || 0);
  g.targetAmount = batch.targetAmount || 0;
  // v3.17.0：批次货物总件数（各制品数量累加），分摊核对与买家/发货清点共用
  var totalQty = items.reduce(function (s, it) { return s + it.quantity; }, 0);
  var stat = document.getElementById('intlStat');
  if (stat) {
    stat.textContent = items.length
      ? '共 ' + items.length + ' 种制品 · 合计 ' + totalQty + ' 件 · 总重量 ' + g.tareTotal.toFixed(2)
        + ' · 已分摊 ' + g.feeTotal.toFixed(2) + ' / 目标 ' + (batch.targetAmount || 0).toFixed(2)
        + ' · 差值 ' + (g.diff >= 0 ? '+' : '') + g.diff.toFixed(2) + (g.diff >= 0 ? '（未分摊完）' : '（超出目标）')
      : '该批次暂无订单';
  }
  Aoi.intl.renderGauge(g);

  var rows = Aoi.intl.buyerRows(batch.id, items);
  var btbody = document.getElementById('intlBuyerTbody');
  btbody.innerHTML = rows.map(function (r, i) {
    var b = encodeURIComponent(r.buyer).replace(/'/g, '%27');
    var scopeArg = encodeURIComponent(r.scopeKey).replace(/'/g, '%27');
    return '<tr class="border-b border-gray-100 hover:bg-gray-50">'
      + '<td class="px-2 py-2 text-right text-gray-400 select-none">' + (i + 1) + '</td>'
      + '<td class="px-3 py-2">' + Aoi.escapeHtml(r.buyer) + '</td>'
      + '<td class="px-3 py-2">' + Aoi.escapeHtml(r.scopeKey) + '</td>'
      + '<td class="px-3 py-2 intl-content-cell">' + Aoi.escapeHtml(r.content) + '</td>'
      + '<td class="px-3 py-2 text-right">' + r.count + ' 件</td>'
      + '<td class="px-3 py-2 text-right">' + r.intl.toFixed(2) + '</td>'
      + '<td class="px-3 py-2"><input type="number" step="0.01" value="' + (r.domestic || '') + '" onchange="Aoi.intl.setDomesticFee(\'' + batch.id + '\', decodeURIComponent(\'' + b + '\'), decodeURIComponent(\'' + scopeArg + '\'), this.value)" class="w-24 border border-gray-300 rounded px-2 py-1 text-sm"></td>'
      + '</tr>';
  }).join('');
};

Aoi.intl.clear = function () {
  var t = document.getElementById('intlTbody'); if (t) t.innerHTML = '';
  var b = document.getElementById('intlBuyerTbody'); if (b) b.innerHTML = '';
  var s = document.getElementById('intlStat'); if (s) s.textContent = '';
  var tg = document.getElementById('intlTarget'); if (tg) tg.value = '';
  var gauge = document.getElementById('intlGauge'); if (gauge) gauge.classList.add('hidden');
};

// 保存目标运费总额
Aoi.intl.saveTarget = async function () {
  var batch = Aoi.intl.getBatch(document.getElementById('intlBatch').value);
  if (!batch) return;
  batch.targetAmount = parseFloat(document.getElementById('intlTarget').value) || 0;
  await Aoi.saveTeamData(Aoi.state.data);
  Aoi.intl.render();
  Aoi.toast('国际运费总额已保存', 'success');
};

// 保存分摊结果：写入每件商品国际费 + 每人待交国际运费（审批/团员端/通知据此显示）
Aoi.intl.saveAllocation = async function () {
  var batchId = document.getElementById('intlBatch').value, batch = Aoi.intl.getBatch(batchId);
  if (!batch) { Aoi.toast('请先选择批次', 'warning'); return; }
  var d = Aoi.approval.ensure(), items = Aoi.intl.buildItems(batch), feeByKey = {};
  items.forEach(function (it) { feeByKey[it.key] = it.weightedIntlFee; });
  d.orders.forEach(function (o) { if (o.batchId === batchId) o.intlFee = (feeByKey[o.type + '|' + o.model] || 0) * o.count; });
  Aoi.intl.buyerTotalsByScope(batchId, items).forEach(function (summary) {
    var rec = Aoi.approval.getRecord(batchId, summary.buyer, summary.scopeKey);
    if (!rec) d.payments.push({
      id: Aoi.genId(), batchId: batchId, buyer: summary.buyer,
      scopeKey: summary.scopeKey, status: '待交', intlFee: summary.intlFee
    });
    else { rec.scopeKey = summary.scopeKey; rec.intlFee = summary.intlFee; }
  });
  await Aoi.saveTeamData(d);
  if (Aoi.notify && Aoi.notify.sync) Aoi.notify.sync();
  if (Aoi.overview) Aoi.overview.render();
  Aoi.toast('已按团期保存每人应付国际运费', 'success');
};

// 设置单位重量
Aoi.intl.setWeight = async function (key, value) {
  var batch = Aoi.intl.getBatch(document.getElementById('intlBatch').value);
  if (!batch) return;
  batch.weights = batch.weights || {};
  batch.weights[key] = parseFloat(value) || 0;
  await Aoi.saveTeamData(Aoi.state.data);
  Aoi.intl.render();
};

// 手动覆盖单位国际费
Aoi.intl.setFee = async function (key, value) {
  var batch = Aoi.intl.getBatch(document.getElementById('intlBatch').value);
  if (!batch) return;
  batch.manualFees = batch.manualFees || {};
  batch.manualFees[key] = parseFloat(value) || 0;
  await Aoi.saveTeamData(Aoi.state.data);
  Aoi.intl.render();
};

// 清除手动覆盖，恢复按重量均价（v1.9.0）
Aoi.intl.resetFee = async function (key) {
  var batch = Aoi.intl.getBatch(document.getElementById('intlBatch').value);
  if (!batch || !batch.manualFees) return;
  delete batch.manualFees[key];
  await Aoi.saveTeamData(Aoi.state.data);
  Aoi.intl.render();
  Aoi.toast('已恢复按重量均价', 'success');
};

// 保存某买家国内额外金额（写入交费记录，不重算分摊）
Aoi.intl.setDomesticFee = async function (batchId, buyer, scopeKey, value) {
  var d = Aoi.approval.ensure();
  var rec = Aoi.approval.getRecord(batchId, buyer, scopeKey);
  var val = parseFloat(value) || 0;
  if (rec) { rec.scopeKey = scopeKey; rec.domesticFee = val; }
  else d.payments.push({ id: Aoi.genId(), batchId: batchId, buyer: buyer, scopeKey: scopeKey, status: '待交', domesticFee: val });
  await Aoi.saveTeamData(d);
  Aoi.toast(buyer + ' 国内额外金额已保存', 'success');
};

// 刷新批次下拉（通用实现见 orders.refillBatchSelect）
Aoi.intl.refillBatches = function () {
  Aoi.orders.refillBatchSelect(document.getElementById('intlBatch'), '选择批次…');
};
