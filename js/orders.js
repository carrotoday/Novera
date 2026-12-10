// Aoi-system — 订单 / 周边 / 批次：导入确认、录入、展示、筛选、批量操作
window.Aoi = window.Aoi || {};
Aoi.orders = {};

// 制品类型常用标签（供 datalist 建议，可自由输入新类型）
Aoi.orders.TYPE_SUGGESTIONS = ['徽章', '立牌', '文件夹', '色纸', '明信片', '拍立得', '钥匙扣', '毛绒挂件', '吧唧', '亚克力挂件', '卡套'];

// 确保 Aoi.state.data 结构齐全
Aoi.orders.ensure = function () {
  var d = Aoi.state.data || {};
  if (!Array.isArray(d.orders)) d.orders = [];
  if (!Array.isArray(d.products)) d.products = [];
  if (!Array.isArray(d.activities)) d.activities = [];
  if (!Array.isArray(d.ips)) d.ips = [];
  if (!Array.isArray(d.batches)) d.batches = [];
  if (!d.activityMeta) d.activityMeta = {};
  if (!d.typeMeta) d.typeMeta = {};
  if (!d.ipTypes) d.ipTypes = {};
  if (!d.addresses) d.addresses = {};
  if (!d.memberMeta) d.memberMeta = {};
  if (!Array.isArray(d.cnChanges)) d.cnChanges = [];
  // v1.8.0 迁移：外币原价 / 币种 / 备注（旧数据视为人民币已换算）
  d.orders.forEach(function (o) {
    if (o.currency == null) o.currency = 'cny';
    if (o.remark == null) o.remark = '';
  });
  // 首次迁移：把内置常用类型并入类型库（线路=未分类）
  Aoi.orders.TYPE_SUGGESTIONS.forEach(function (t) {
    if (!d.typeMeta[t]) d.typeMeta[t] = { route: '未分类' };
  });
  // 反推活动：订单里出现但未登记进 d.activities 的活动补进列表（幂等）
  (d.orders || []).forEach(function (o) {
    if (o.activity && d.activities.indexOf(o.activity) < 0) d.activities.push(o.activity);
  });
  Aoi.state.data = d;
  return d;
};

// 收集去重 IP 列表（订单 + 周边 + 手动登记的 IP）
Aoi.orders.collectIps = function (d) {
  var set = {};
  (d.orders || []).forEach(function (o) { if (o.ip) set[o.ip] = 1; });
  (d.products || []).forEach(function (p) { if (p.ip) set[p.ip] = 1; });
  (d.ips || []).forEach(function (ip) { if (ip) set[ip] = 1; });
  return Object.keys(set);
};

// 刷新 datalist（IP；活动下拉按 IP 过滤，由 refillActivitySelect 负责；登记商品页活动候选）
Aoi.orders.refillDatalists = function () {
  var d = Aoi.orders.ensure();
  var ipList = document.getElementById('ipOptions');
  if (ipList) ipList.innerHTML = Aoi.orders.collectIps(d)
    .map(function (ip) { return '<option value="' + Aoi.escapeHtml(ip) + '">'; }).join('');
  var pAct = document.getElementById('pActivityOptions');
  if (pAct) pAct.innerHTML = d.activities
    .map(function (a) { return '<option value="' + Aoi.escapeHtml(a) + '">'; }).join('');
};

// —— 导入 ——

// 导入文件：解析 → 识别活动/IP → 弹窗确认
Aoi.orders.importFile = async function (file) {
  var buf = await file.arrayBuffer();
  var records = Aoi.import.parse(buf, file.name);
  if (!records.length) records = await Aoi.import.parseSmart(buf, file.name); // v3.19.0 T3：AI 模板识别兜底
  if (!records.length) { Aoi.toast('未识别到订单数据', 'warning'); return; }
  Aoi.orders.openImportModal(records);
};

// 从链接导入：排谷表/汇总表分享直链 → 拉取 → 复用文件导入的确认弹窗
Aoi.orders.importFromUrl = async function () {
  var url = (document.getElementById('importUrl').value || '').trim();
  if (!url) { Aoi.toast('请先粘贴表格链接', 'warning'); return; }
  Aoi.toast('正在拉取表格…', 'info');
  var got = await Aoi.import.fetchFromUrl(url);
  if (got.error) { Aoi.toast(got.error, 'error'); return; }
  var records;
  try { records = Aoi.import.parse(got.buffer, got.fileName); }
  catch (e) { Aoi.toast('表格解析失败，请确认链接指向的是排谷表/汇总表文件', 'error'); return; }
  if (!records.length) records = await Aoi.import.parseSmart(got.buffer, got.fileName); // v3.19.0 T3
  if (!records.length) { Aoi.toast('未识别到订单数据', 'warning'); return; }
  Aoi.orders.openImportModal(records);
};

// 填充并打开导入确认弹窗（文件导入 / 链接导入共用）
Aoi.orders.openImportModal = function (records) {
  Aoi.import.pending = records;
  Aoi.import.pendingTeamId = Aoi.getCurrentTeamId ? Aoi.getCurrentTeamId() : '';
  document.getElementById('importActivity').value = Aoi.import.detectActivity(records);
  document.getElementById('importIp').value = Aoi.import.detectIp(records);
  document.getElementById('importCount').textContent = records.length;
  document.getElementById('importModal').classList.remove('hidden');
};

// 确认导入：应用确认后的活动/IP，入库。
// v3.15.0 S2：写入前按「活动+型号」识别已有商品——缺失字段（类型/外币原价/人民币价）回填、
// 已有值不覆盖；未识别的新商品自动登记商品主档骨架（弹窗可关），保证后续导入/录入可识别。
Aoi.orders.confirmImport = async function () {
  var activity = document.getElementById('importActivity').value.trim();
  var ip = document.getElementById('importIp').value.trim();
  var records = Aoi.import.pending || [];
  var teamBound = !!Aoi.import.pendingTeamId;
  var teamId = Aoi.import.pendingTeamId || (Aoi.getCurrentTeamId ? Aoi.getCurrentTeamId() : '');
  document.getElementById('importModal').classList.add('hidden');
  if (!records.length) return;
  if (teamBound && Aoi.getCurrentTeamId && (!teamId || Aoi.getCurrentTeamId() !== teamId)) {
    Aoi.import.pending = []; Aoi.import.pendingTeamId = '';
    Aoi.toast('团队已切换，已取消这次导入，请在当前团队重新导入', 'warning');
    return;
  }
  records.forEach(function (r) { if (activity) r.activity = activity; if (ip) r.ip = ip; });
  var autoReg = true;
  var cb = document.getElementById('importAutoRegister');
  if (cb && !cb.checked) autoReg = false;
  var d = Aoi.orders.ensure();
  // v3.19.0 T4/T5：主档语义对齐 + 购买人归一（TypeSafe 关闭/不可用时静默跳过，行为同 v3.18.x）。
  // 高置信自动应用；中间带（0.5~0.85）进人工点选弹窗；任何失败回落原行为。
  var reviewItems = [];
  await Aoi.orders.alignImportProducts(records, reviewItems);
  if (teamBound && Aoi.getCurrentTeamId && Aoi.getCurrentTeamId() !== teamId) { Aoi.import.pending = []; Aoi.import.pendingTeamId = ''; return; }
  await Aoi.orders.normalizeImportBuyers(records, reviewItems);
  if (teamBound && Aoi.getCurrentTeamId && Aoi.getCurrentTeamId() !== teamId) { Aoi.import.pending = []; Aoi.import.pendingTeamId = ''; return; }
  if (reviewItems.length) await Aoi.orders.reviewModal(reviewItems);
  if (teamBound && Aoi.getCurrentTeamId && Aoi.getCurrentTeamId() !== teamId) { Aoi.import.pending = []; Aoi.import.pendingTeamId = ''; return; }
  var filled = 0, registered = 0;
  for (var i = 0; i < records.length; i++) {
    var r = records[i];
    var p = Aoi.orders.productFillFor(r.activity, r.model);
    if (p) {
      if (Aoi.orders.fillFromProduct(r, p)) filled++;
    } else if (autoReg && !r._aiAligned && r.activity && r.model && r.type) {
      // 直接登记骨架（不走 registerProduct：避免逐条 toast/逐条整包保存，导入末尾统一落库一次）
      var actName = r.activity;
      if (!d.activityMeta[actName]) d.activityMeta[actName] = {};
      if (!Array.isArray(d.activityMeta[actName].products)) d.activityMeta[actName].products = [];
      var meta = d.activityMeta[actName];
      var dup = meta.products.some(function (x) { return x.type === r.type && x.model === r.model; });
      if (!dup) {
        meta.products.push({ id: Aoi.genId(), type: r.type, model: r.model, refImage: '', refUrl: '' });
        registered++;
        if (d.activities.indexOf(actName) < 0) d.activities.push(actName);
      }
    }
  }
  d.orders = d.orders.concat(records);
  if (activity && d.activities.indexOf(activity) < 0) d.activities.push(activity);
  if (ip && d.ips.indexOf(ip) < 0) d.ips.push(ip);
  if (activity && ip) {
    if (!d.activityMeta[activity]) d.activityMeta[activity] = {};
    d.activityMeta[activity].ip = ip;
  }
  if (teamBound && Aoi.getCurrentTeamId && Aoi.getCurrentTeamId() !== teamId) { Aoi.import.pending = []; Aoi.import.pendingTeamId = ''; return; }
  await Aoi.saveTeamData(d);
  // 保存期间若已切换团队，不允许旧团队的完成回调覆盖新团队界面。
  if (teamBound && Aoi.getCurrentTeamId && Aoi.getCurrentTeamId() !== teamId) return;
  Aoi.import.pending = [];
  Aoi.import.pendingTeamId = '';
  Aoi.orders.render();
  Aoi.orders.refillDatalists();
  // v3.19.0：语义对齐/购买人归一计数进 toast（_aiAligned=语义匹配命中，buyerRaw=归一前原值留档）
  var aligned = records.filter(function (r) { return r._aiAligned; }).length;
  var buyerMerged = records.filter(function (r) { return r.buyerRaw; }).length;
  Aoi.toast('导入 ' + records.length + ' 条订单'
    + (filled ? '，按商品主档回填 ' + filled + ' 条' : '')
    + (registered ? '，新登记 ' + registered + ' 个商品' : '')
    + (aligned ? '，语义对齐 ' + aligned + ' 条' : '')
    + (buyerMerged ? '，购买人归一 ' + buyerMerged + ' 条' : ''), 'success');
};

Aoi.orders.cancelImport = function () {
  Aoi.import.pending = [];
  Aoi.import.pendingTeamId = '';
  document.getElementById('importModal').classList.add('hidden');
};

// —— 手动录入 ——

// 通用外币预览（周边预建商品表单仍在用；订单表单走下方 previewEntry 双模式）
Aoi.orders.previewRmb = function (priceId, currencyId, outId) {
  var price = parseFloat(document.getElementById(priceId).value);
  var currency = document.getElementById(currencyId).value;
  var out = document.getElementById(outId);
  if (!out) return;
  if (isNaN(price)) { out.textContent = ''; return; }
  out.textContent = '= ¥' + Aoi.calc.toRmb(price, currency).toFixed(2);
};

// 录入页：币种变化 → 切换人民币/外币两种录入形态（v1.8.0 取消自动转换）
Aoi.orders.onEntryCurrencyChange = function () {
  var currency = document.getElementById('oCurrency').value;
  var foreign = currency !== 'cny';
  ['oPriceModes', 'oPriceRmbWrap'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.classList.toggle('hidden', !foreign);
  });
  var price = document.getElementById('oPrice');
  if (price) price.placeholder = foreign ? '外币价格' : '价格（人民币）';
  if (!foreign) {
    var rmb = document.getElementById('oPriceRmb');
    if (rmb) rmb.value = '';
    var prev = document.getElementById('oPricePreview');
    if (prev) prev.textContent = '';
  }
  Aoi.orders.previewEntry();
};

// 录入页：外币模式下切换「直接输入」/「计算器计算」（计算器模式实时回填人民币价，可再改）
Aoi.orders.onEntryModeChange = function () {
  var mode = (document.querySelector('input[name="oPriceMode"]:checked') || {}).value;
  var rmb = document.getElementById('oPriceRmb');
  if (rmb && mode === 'calc') {
    var price = parseFloat(document.getElementById('oPrice').value);
    var currency = document.getElementById('oCurrency').value;
    rmb.value = isNaN(price) ? '' : Aoi.calc.toRmb(price, currency).toFixed(2);
  }
  Aoi.orders.previewEntry();
};

// 录入页：实时预览（非人民币显示两种模式的说明）
Aoi.orders.previewEntry = function () {
  var out = document.getElementById('oPricePreview');
  if (!out) return;
  var price = parseFloat(document.getElementById('oPrice').value);
  var currency = document.getElementById('oCurrency').value;
  if (currency === 'cny' || isNaN(price)) { out.textContent = ''; return; }
  var mode = (document.querySelector('input[name="oPriceMode"]:checked') || {}).value;
  var rmbEl = document.getElementById('oPriceRmb');
  var rmb = (rmbEl && rmbEl.value !== '') ? parseFloat(rmbEl.value) : Aoi.calc.toRmb(price, currency);
  out.textContent = mode === 'direct'
    ? '原币 ' + price + '（人民币价留空，稍后在订单管理批量生成）'
    : '原币 ' + price + ' = ¥' + (isNaN(rmb) ? '?' : rmb.toFixed(2));
};

// 录入价格解析：返回 { price(人民币价，null=待生成), priceOrig(外币原价) }
Aoi.orders.parseEntryOrder = function (currency, mode, priceForeign, priceRmb) {
  if (currency === 'cny') return { price: priceForeign, priceOrig: null };
  if (mode === 'direct') return { price: null, priceOrig: priceForeign };
  return { price: (priceRmb != null ? priceRmb : Aoi.calc.toRmb(priceForeign, currency)), priceOrig: priceForeign };
};

// —— 手动录入商品联动（v3.15.0 S1）：选活动带出已登记商品，选中即回填类型/币种/单价 ——

// 活动输入变化 → 商品候选 datalist（活动商品主档型号 + 原名；仍可自由输入非主档商品）
Aoi.orders.onActivityInput = function () {
  var dl = document.getElementById('oModelOptions');
  if (!dl) return;
  var activity = ((document.getElementById('oActivity') || {}).value || '').trim();
  var meta = activity ? (Aoi.orders.ensure().activityMeta || {})[activity] : null;
  var ps = (meta && meta.products) || [];
  dl.innerHTML = ps.map(function (p) {
    return '<option value="' + Aoi.escapeHtml(p.model) + '">' + Aoi.escapeHtml(p.nameOrig || p.type || '') + '</option>';
  }).join('');
};

// 按型号（或原语言名，忽略大小写）在该活动商品主档中精确匹配，命中返回商品对象
Aoi.orders.productFillFor = function (activity, model) {
  var d = Aoi.orders.ensure();
  var meta = activity ? (d.activityMeta || {})[activity] : null;
  var ps = (meta && meta.products) || [];
  var m = String(model || '').trim().toLowerCase();
  if (!m) return null;
  for (var i = 0; i < ps.length; i++) {
    var p = ps[i];
    if (String(p.model || '').trim().toLowerCase() === m) return p;
    if (p.nameOrig && String(p.nameOrig).trim().toLowerCase() === m) return p;
  }
  return null;
};

// —— v3.19.0 TypeSafe 语义增强（docs/PLAN-TYPESAFE.md T4/T5）——
// 三段式：精确匹配优先 → AI 判断增强（仅对未命中的少数项，批量并发 ≤3）→ 人工兜底。
// 高置信自动应用、中间带人工点选、低置信/失败/关闭 → 原行为；语义命中只回填缺失字段，
// 永不覆盖已有人工值；购买人归一原名一律留档 buyerRaw 可追溯。

// 名称归一：小写、去空白与常见装饰符（全半角/空格/表情/丶等差异抹平）
Aoi.orders.normName = function (s) {
  return String(s == null ? '' : s)
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[・丶･。．~～*＊☆★♡♥❤✧@＠_＿\-—－—]/g, '');
};

// 按主档商品回填订单缺失字段（与精确命中分支同语义：已有值不覆盖）
Aoi.orders.fillFromProduct = function (r, p) {
  if (!p) return false;
  var touched = false;
  if ((!r.type || r.type === '默认类型') && p.type) { r.type = p.type; touched = true; }
  if ((r.price == null || r.price === 0) && p.price != null) { r.price = p.price; touched = true; }
  if (r.priceOrig == null && p.priceOrig != null) {
    r.priceOrig = p.priceOrig;
    r.currency = p.currency || 'jpy';
    touched = true;
  }
  return touched;
};

// T4-G6：主档候选预筛（纯函数）——活动主档内与该型号归一化后互为子串或编辑距离相近者（≤8）
Aoi.orders.productCandidates = function (activity, model) {
  var d = Aoi.orders.ensure();
  var meta = activity ? (d.activityMeta || {})[activity] : null;
  var ps = (meta && meta.products) || [];
  var a = Aoi.orders.normName(model);
  if (!a) return [];
  var out = [];
  ps.forEach(function (p) {
    if (out.length >= 8) return;
    var hit = [Aoi.orders.normName(p.model), Aoi.orders.normName(p.nameOrig)].some(function (b) {
      if (!b || b === a) return false; // 精确相等早在 productFillFor 命中（防御）
      if (b.indexOf(a) >= 0 || a.indexOf(b) >= 0) return true;
      return Math.max(a.length, b.length) <= 40 && Aoi.catalog._ed(a, b) <= Math.min(6, Math.floor(Math.max(a.length, b.length) * 0.3));
    });
    if (hit) out.push(p);
  });
  return out;
};

// T5-G7：购买人候选池（memberMeta 圈名 ∪ 历史买家）
Aoi.orders.buyerPool = function (d) {
  var set = {};
  Object.keys(d.memberMeta || {}).forEach(function (k) { if (k) set[k] = 1; });
  (d.orders || []).forEach(function (o) { if (o.buyer) set[o.buyer] = 1; });
  return Object.keys(set);
};

// T5-G7：购买人候选预筛（纯函数）——归一化相等/互为子串/首字相同且编辑距离 ≤2（≤8）。
// 命名注意：v3.7.0 S3 已有 buyerCandidates(d)（录入页 datalist 的以往购买人候选），本函数语义不同，改名避让。
Aoi.orders.aiBuyerCandidates = function (pool, buyer) {
  var a = Aoi.orders.normName(buyer);
  if (!a) return [];
  var out = [];
  pool.forEach(function (name) {
    if (out.length >= 8) return;
    if (name === buyer) return; // 精确相等无需归一
    var b = Aoi.orders.normName(name);
    if (!b) return;
    if (b === a) { out.push(name); return; }
    if (b.indexOf(a) >= 0 || a.indexOf(b) >= 0) { out.push(name); return; }
    if (a.charAt(0) === b.charAt(0) && Aoi.catalog._ed(a, b) <= 2) out.push(name);
  });
  return out;
};

// choice 判定结果的统一决策（纯函数）：#k 候选 → 高置信 auto / 中间带 review / 低置信 none；
// 「都不是」类出口或解析失败 → none
Aoi.orders.decideChoice = function (ans, thAuto, thShow) {
  if (!ans || ans.type !== 'choice') return { action: 'none', idx: -1 };
  var conf = ans.confidence == null ? 1 : ans.confidence;
  var idx = /^#\d+$/.test(ans.choice) ? parseInt(ans.choice.slice(1), 10) - 1 : -1;
  if (idx < 0) return { action: 'none', idx: -1 };
  if (conf >= thAuto) return { action: 'auto', idx: idx };
  if (conf >= thShow) return { action: 'review', idx: idx };
  return { action: 'none', idx: idx };
};

// 购买人判断的统一问题（同一段 instructions 复用在导入与手动录入两条链路）
Aoi.orders.buyerQuestion = function (buyer, criteria) {
  return {
    type: 'choice',
    instructions: '团购表里写的购买人「' + buyer + '」和哪个现有购买人是同一个人？（昵称变体：多字少字、空格、表情符号、大小写、圈名与全名混用）都不是就是新购买人。',
    criteria: criteria
  };
};

// 通用人工点选弹窗（T4/T5 中间带）：items = [{ text, options:[{label,value}], apply(value) }]，
// 点击选项记值高亮，「完成」/点遮罩关闭时逐项回调 apply。任何一项未点 = 不应用（保留原样）。
Aoi.orders.reviewModal = function (items) {
  return new Promise(function (resolve) {
    var wrap = document.createElement('div');
    var settled = false;
    function finish(applyChoices) {
      if (settled) return;
      settled = true;
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
      if (Aoi.orders._reviewModalCancel === cancel) Aoi.orders._reviewModalCancel = null;
      if (applyChoices) items.forEach(function (it) { if (it.value && it.apply) it.apply(it.value); });
      resolve(items);
    }
    function cancel() { finish(false); }
    Aoi.orders._reviewModalCancel = cancel;
    wrap.className = 'fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4';
    var body = items.map(function (it, k) {
      return '<div class="border border-gray-200 rounded p-3 mb-3" data-item="' + k + '">'
        + '<div class="text-sm mb-2">' + Aoi.escapeHtml(it.text) + '</div>'
        + '<div class="flex flex-wrap gap-2">'
        + it.options.map(function (o) {
          return '<button type="button" class="rv-opt px-3 py-1.5 text-sm border border-gray-300 rounded hover:bg-gray-50" data-v="' + Aoi.escapeHtml(o.value) + '">' + Aoi.escapeHtml(o.label) + '</button>';
        }).join('')
        + '</div></div>';
    }).join('');
    wrap.innerHTML = '<div class="bg-white rounded-lg max-w-2xl w-full max-h-[80vh] overflow-y-auto p-6">'
      + '<h3 class="font-bold mb-3">导入确认——请逐项点选（不选 = 保留原样）</h3>' + body
      + '<div class="flex justify-end mt-2"><button type="button" id="rvDone" class="px-5 py-2 btn-primary text-sm font-bold rounded">完成</button></div></div>';
    document.body.appendChild(wrap);
    wrap.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('.rv-opt') : null;
      if (btn) {
        var holder = btn.closest('[data-item]');
        items[+holder.getAttribute('data-item')].value = btn.getAttribute('data-v');
        holder.querySelectorAll('.rv-opt').forEach(function (b) { b.classList.remove('border-gray-800', 'bg-gray-100'); });
        btn.classList.add('border-gray-800', 'bg-gray-100');
        return;
      }
      if (e.target.id === 'rvDone' || e.target === wrap) {
        finish(true);
      }
    });
  });
};

// T4：导入订单的型号语义对齐（仅精确匹配未命中、且有候选的组送判）。
// ≥auto 自动按主档回填并标 _aiAligned（抑制重复登记骨架）；中间带进 reviewItems 人工点选。
Aoi.orders.alignImportProducts = async function (records, reviewItems) {
  if (!Aoi.typesafe.available()) return;
  var groups = {};
  records.forEach(function (r) {
    if (!r.model || !r.activity) return;
    if (Aoi.orders.productFillFor(r.activity, r.model)) return;
    var k = r.activity + '|' + r.model;
    if (!groups[k]) groups[k] = { activity: r.activity, model: r.model, recs: [], candidates: Aoi.orders.productCandidates(r.activity, r.model) };
    groups[k].recs.push(r);
  });
  var jobs = [];
  Object.keys(groups).forEach(function (k) {
    var g = groups[k];
    if (!g.candidates.length) return;
    var criteria = { '都不是已有商品': '没有同款，作为新商品登记骨架' };
    g.candidates.forEach(function (p, i2) {
      criteria['#' + (i2 + 1)] = '已有主档：' + p.model + (p.nameOrig ? '（原名 ' + p.nameOrig + '）' : '') + (p.type ? '，类型 ' + p.type : '');
    });
    jobs.push({
      g: g,
      state: { activity: g.activity, model: g.model, candidates: g.candidates.map(function (p) { return { model: p.model, nameOrig: p.nameOrig || '', type: p.type || '' }; }) },
      questions: {
        same: {
          type: 'choice',
          instructions: '导入表格里的型号与哪个已有商品主档是同一款商品？写法可能略有出入（全半角、空格、别名、多后缀）。都不是就选「都不是已有商品」。',
          criteria: criteria
        }
      }
    });
  });
  if (!jobs.length) return;
  var answers = await Aoi.typesafe.judgeAll(jobs);
  answers.forEach(function (a, i) {
    var d2 = Aoi.orders.decideChoice(a && a.same, Aoi.typesafe.TH.auto, Aoi.typesafe.TH.show);
    var g = jobs[i].g;
    if (d2.action === 'auto') {
      g.recs.forEach(function (r) {
        Aoi.orders.fillFromProduct(r, g.candidates[d2.idx]);
        r._aiAligned = g.candidates[d2.idx].model;
      });
    } else if (d2.action === 'review') {
      var target = g.candidates[d2.idx];
      reviewItems.push({
        text: '型号「' + g.model + '」（' + g.recs.length + ' 条订单）疑似同款：',
        options: g.candidates.map(function (p, k) { return { label: '对齐到「' + p.model + '」', value: '#' + (k + 1) }; })
          .concat([{ label: '都不是，作为新商品', value: 'new' }]),
        apply: function (v) {
          if (v && v.charAt(0) === '#') {
            var p2 = g.candidates[parseInt(v.slice(1), 10) - 1];
            g.recs.forEach(function (r) {
              Aoi.orders.fillFromProduct(r, p2);
              r._aiAligned = p2.model;
            });
          }
        }
      });
    }
  });
};

// 购买人归一的落库动作：改为 canonical 名，原值留档 buyerRaw
Aoi.orders.applyBuyerMerge = function (recs, canonical) {
  recs.forEach(function (r) {
    if (r.buyer !== canonical) {
      r.buyerRaw = r.buyer;
      r.buyer = canonical;
    }
  });
};

// T5：导入订单的购买人归一（仅池外买家、且有候选的组送判；高置信自动、中间带人工）
Aoi.orders.normalizeImportBuyers = async function (records, reviewItems) {
  if (!Aoi.typesafe.available()) return;
  var pool = Aoi.orders.buyerPool(Aoi.orders.ensure());
  var groups = {};
  records.forEach(function (r) {
    if (!r.buyer || pool.indexOf(r.buyer) >= 0) return;
    var g = groups[r.buyer] || (groups[r.buyer] = { buyer: r.buyer, recs: [], candidates: Aoi.orders.aiBuyerCandidates(pool, r.buyer) });
    g.recs.push(r);
  });
  var jobs = [];
  Object.keys(groups).forEach(function (k) {
    var g = groups[k];
    if (!g.candidates.length) return;
    var criteria = { '新购买人': '现有购买人里没有这个人，保留原名' };
    g.candidates.forEach(function (name, i2) { criteria['#' + (i2 + 1)] = '现有购买人「' + name + '」'; });
    jobs.push({ g: g, state: { buyer: g.buyer, candidates: g.candidates }, questions: { person: Aoi.orders.buyerQuestion(g.buyer, criteria) } });
  });
  if (!jobs.length) return;
  var answers = await Aoi.typesafe.judgeAll(jobs);
  answers.forEach(function (a, i) {
    var d2 = Aoi.orders.decideChoice(a && a.person, Aoi.typesafe.TH.auto, Aoi.typesafe.TH.show);
    var g = jobs[i].g;
    if (d2.action === 'auto') {
      Aoi.orders.applyBuyerMerge(g.recs, g.candidates[d2.idx]);
    } else if (d2.action === 'review') {
      var canonical = g.candidates[d2.idx];
      reviewItems.push({
        text: '购买人「' + g.buyer + '」（' + g.recs.length + ' 条）疑似同一人：',
        options: g.candidates.map(function (name, k) { return { label: '同一人，归一为「' + name + '」', value: '#' + (k + 1) }; })
          .concat([{ label: '保留原样', value: 'keep' }]),
        apply: function (v) {
          if (v && v.charAt(0) === '#') Aoi.orders.applyBuyerMerge(g.recs, g.candidates[parseInt(v.slice(1), 10) - 1]);
        }
      });
    }
  });
};

// 手动录入的静默归一（v3.19.0 T5）：仅高置信自动合并；中间带/低置信保留原样，不打断录入
Aoi.orders.normalizeBuyersSilent = async function (buyers) {
  var uniq = [];
  buyers.forEach(function (b) { if (uniq.indexOf(b) < 0) uniq.push(b); });
  var out = uniq.map(function (b) { return { buyer: b, buyerRaw: '' }; });
  if (!Aoi.typesafe.available()) return out;
  var pool = Aoi.orders.buyerPool(Aoi.orders.ensure());
  var jobs = [];
  out.forEach(function (o) {
    if (pool.indexOf(o.buyer) >= 0) return;
    var cands = Aoi.orders.aiBuyerCandidates(pool, o.buyer);
    if (!cands.length) return;
    var criteria = { '新购买人': '现有购买人里没有这个人，保留原名' };
    cands.forEach(function (name, i2) { criteria['#' + (i2 + 1)] = '现有购买人「' + name + '」'; });
    jobs.push({ o: o, cands: cands, state: { buyer: o.buyer, candidates: cands }, questions: { person: Aoi.orders.buyerQuestion(o.buyer, criteria) } });
  });
  if (!jobs.length) return out;
  var answers = await Aoi.typesafe.judgeAll(jobs);
  answers.forEach(function (a, i) {
    var d2 = Aoi.orders.decideChoice(a && a.person, Aoi.typesafe.TH.auto, Aoi.typesafe.TH.show);
    if (d2.action === 'auto') {
      jobs[i].o.buyerRaw = jobs[i].o.buyer;
      jobs[i].o.buyer = jobs[i].cands[d2.idx];
    }
  });
  return out;
};

// 型号输入变化：命中主档商品 → 一次性回填（类型/币种/单价），手改不覆盖
// 外币商品按主档币种走对应录入形态：主档已有人民币价 → 计算器模式同时带出；
// 只有外币原价 → 直接输入模式（人民币价留待活动管理统一生成，与 v3.15.0 价格策略一致）
Aoi.orders.onModelInput = function () {
  var activity = ((document.getElementById('oActivity') || {}).value || '').trim();
  var model = ((document.getElementById('oModel') || {}).value || '').trim();
  var p = Aoi.orders.productFillFor(activity, model);
  if (!p) return;
  var set = function (id, v) { var el = document.getElementById(id); if (el != null) el.value = v; };
  if (p.type) set('oType', p.type);
  var currency = p.currency || (p.priceOrig != null ? 'jpy' : 'cny');
  set('oCurrency', currency);
  Aoi.orders.onEntryCurrencyChange();
  if (currency === 'cny') {
    if (p.price != null) set('oPrice', p.price);
    return;
  }
  if (p.priceOrig != null) set('oPrice', p.priceOrig);
  var radio = document.querySelector('input[name="oPriceMode"][value="' + (p.price != null ? 'calc' : 'direct') + '"]');
  if (radio) { radio.checked = true; Aoi.orders.onEntryModeChange(); }
  if (p.price != null) set('oPriceRmb', p.price);
  else set('oPriceRmb', ''); // 直接输入模式：清掉上次残留的人民币价
};

// 手动新增订单（v1.8.0）：
//  - 购买者 textarea 多行 = 多位用户，同款订单批量生成
//  - 取消录入时自动转换；非人民币两种模式：直接输入外币价（人民币留空）/
//    计算器计算（外币原价 + 人民币价同时入库，人民币可手改）
Aoi.orders.addManual = async function () {
  var get = function (id) { var el = document.getElementById(id); return el ? el.value.trim() : ''; };
  var ip = get('oIp'), activity = get('oActivity'), type = get('oType'),
      model = get('oModel');
  var currency = document.getElementById('oCurrency').value;
  var modeEl = document.querySelector('input[name="oPriceMode"]:checked');
  var mode = modeEl ? modeEl.value : 'calc';
  var priceForeign = parseFloat(get('oPrice'));
  var rmbRaw = get('oPriceRmb');
  var priceRmb = rmbRaw === '' ? null : parseFloat(rmbRaw);
  var count = parseInt(get('oCount'), 10);
  var buyers = get('oBuyer').split(/\r?\n+/).map(function (s) { return s.trim(); }).filter(Boolean);

  if (!type || !model || isNaN(count) || count <= 0 || !buyers.length) {
    Aoi.toast('请填写制品类型、型号、数量、购买者（每行一个）', 'warning'); return;
  }
  if (isNaN(priceForeign)) { Aoi.toast('请填写价格', 'warning'); return; }
  if (currency !== 'cny' && mode === 'calc' && priceRmb != null && isNaN(priceRmb)) {
    Aoi.toast('人民币价格格式不正确', 'warning'); return;
  }
  var prices = Aoi.orders.parseEntryOrder(currency, mode, priceForeign, priceRmb);

  var d = Aoi.orders.ensure();
  // v3.19.0 T5：手动录入购买人静默归一（仅高置信自动合并，原名留档 buyerRaw；
  // 中间带/低置信保留原样，不打断录入流程）
  var buyerObjs = await Aoi.orders.normalizeBuyersSilent(buyers);
  var buyerMerged = buyerObjs.filter(function (b) { return b.buyerRaw; }).length;
  if (buyerMerged) {
    Aoi.toast('购买人已按历史记录归一 ' + buyerMerged + ' 人（原名留档可追溯）', 'info');
  }
  buyerObjs.forEach(function (b) {
    d.orders.push({
      id: Aoi.genId(), ip: ip, activity: activity, type: type, model: model,
      price: prices.price, priceOrig: prices.priceOrig, currency: currency,
      count: count, buyer: b.buyer, buyerRaw: b.buyerRaw || undefined, remark: '',
      status: '未到货', batchId: null
    });
  });
  if (activity && d.activities.indexOf(activity) < 0) d.activities.push(activity);
  if (ip && d.ips.indexOf(ip) < 0) d.ips.push(ip);
  if (activity && ip) {
    if (!d.activityMeta[activity]) d.activityMeta[activity] = {};
    d.activityMeta[activity].ip = ip;
  }
  // v3.15.1：录入的订单商品同步登记进活动商品主档（与活动管理/表格导入同一份
  // activityMeta[].products，展开区即时可见，不再需要手动「从订单同步商品」）；
  // type+model 去重，已存在的只补缺失的价格字段
  var newProduct = false;
  if (activity) {
    if (!d.activityMeta[activity]) d.activityMeta[activity] = {};
    var pm = d.activityMeta[activity];
    if (!Array.isArray(pm.products)) pm.products = [];
    var found = null;
    for (var pi = 0; pi < pm.products.length; pi++) {
      if (pm.products[pi].type === type && pm.products[pi].model === model) { found = pm.products[pi]; break; }
    }
    if (!found) {
      found = { id: Aoi.genId(), type: type, model: model, refImage: '', refUrl: '' };
      pm.products.push(found);
      newProduct = true;
    }
    if (found.price == null && prices.price != null) found.price = prices.price;
    if (found.priceOrig == null && prices.priceOrig != null) {
      found.priceOrig = prices.priceOrig;
      found.currency = currency;
    }
  }
  await Aoi.saveTeamData(d);
  Aoi.orders.render();
  Aoi.orders.refillDatalists();
  Aoi.toast('已为 ' + buyers.length + ' 位购买者新增订单'
    + (newProduct ? '，商品「' + type + '-' + model + '」已登记进活动商品' : '')
    + (prices.price == null ? '（人民币价待活动管理统一生成）' : ''), 'success');
};

// 信息录入页：登记活动商品（v3.7.0 S4 统一入活动商品主档 activityMeta[].products，
// 取代旧「预建商品池」d.products 的读写；活动不存在时按名称新建）
Aoi.orders.addProduct = async function () {
  var get = function (id) { var el = document.getElementById(id); return el ? el.value.trim() : ''; };
  var activity = get('pActivity');
  var ip = get('pIp');
  var currency = document.getElementById('pCurrency').value;
  var price = parseFloat(get('pPrice'));
  var limitRaw = get('pLimit');
  var input = {
    type: get('pType'), model: get('pModel'),
    refImage: get('pImage'), refUrl: get('pUrl'),
    limit: limitRaw === '' ? null : parseInt(limitRaw, 10)
  };
  if (isNaN(price)) { input.price = null; }
  else if (currency === 'cny') { input.price = price; }
  else { input.priceOrig = price; input.currency = currency; input.price = Aoi.calc.toRmb(price, currency); }

  var d = Aoi.orders.ensure();
  if (activity && d.activities.indexOf(activity) < 0) d.activities.push(activity);
  if (activity && ip) {
    if (!d.activityMeta[activity]) d.activityMeta[activity] = {};
    if (!d.activityMeta[activity].ip) d.activityMeta[activity].ip = ip;
    if (ip && d.ips.indexOf(ip) < 0) d.ips.push(ip);
  }
  var p = await Aoi.orders.registerProduct(activity, input);
  if (!p) return;
  ['pModel', 'pPrice', 'pLimit', 'pImage', 'pUrl'].forEach(function (id) {
    var el = document.getElementById(id); if (el) el.value = '';
  });
  Aoi.orders.refillDatalists();
  Aoi.orders.renderActivities();
  Aoi.toast('已登记商品 ' + p.type + '-' + p.model + '（' + activity + '）', 'success');
};

// —— 批次（按到货日期划分）——

Aoi.orders.ensureBatch = function (date) {
  var d = Aoi.orders.ensure();
  for (var i = 0; i < d.batches.length; i++) {
    if (d.batches[i].date === date) return d.batches[i].id;
  }
  var b = { id: Aoi.genId(), date: date };
  d.batches.push(b);
  return b.id;
};

Aoi.orders.batchDate = function (batchId) {
  var d = Aoi.orders.ensure();
  for (var i = 0; i < d.batches.length; i++) {
    if (d.batches[i].id === batchId) return d.batches[i].date;
  }
  return '';
};

Aoi.orders.batchCount = function (batchId) {
  var d = Aoi.orders.ensure();
  return d.orders.filter(function (o) { return o.batchId === batchId; }).length;
};

// 批次显示名（有自定义名用名字，否则用日期）
Aoi.orders.batchLabel = function (b) {
  return b.name || b.date;
};

// 批次内包含的活动及订单数（展开查看用）
Aoi.orders.batchActivities = function (batchId) {
  var d = Aoi.orders.ensure();
  var map = {};
  d.orders.forEach(function (o) {
    if (o.batchId !== batchId) return;
    var a = o.activity || '（未填活动）';
    map[a] = (map[a] || 0) + 1;
  });
  return Object.keys(map).sort().map(function (a) { return { activity: a, count: map[a] }; });
};

// 新建批次（国际批次页，按日期，可选命名）
Aoi.orders.createBatch = async function () {
  var date = document.getElementById('newBatchDate').value;
  var name = ((document.getElementById('newBatchName') || {}).value || '').trim();
  if (!date) { Aoi.toast('请选择到货日期', 'warning'); return; }
  var d = Aoi.orders.ensure();
  if (d.batches.some(function (b) { return b.date === date; })) { Aoi.toast('该日期批次已存在', 'warning'); return; }
  d.batches.push({ id: Aoi.genId(), date: date, name: name || date });
  await Aoi.saveTeamData(d);
  Aoi.orders.renderBatches();
  Aoi.orders.refillAllBatchSelects();
  Aoi.toast('已新建批次 ' + (name || date), 'success');
};

// 从批次列表跳转订单管理，为该批次勾选具体到货商品
Aoi.orders.addToBatch = function (batchId) {
  Aoi.nav('view-orders');
  var fBatch = document.getElementById('fBatch');
  if (fBatch) fBatch.value = '__none__';  // 只看未分批商品
  var sel = document.getElementById('arriveBatchSel');
  if (sel) sel.value = batchId;
  Aoi.orders.render();
  Aoi.toast('勾选已到货的商品，点「标记到货」归入该批次', 'info');
};

// 删除批次：订单保留，取消分批
Aoi.orders.deleteBatch = async function (id) {
  if (!(await Aoi.confirm('确定删除该批次？其订单将变为未分批'))) return;
  var d = Aoi.orders.ensure();
  Aoi.undo.arm('删除批次', d);
  d.batches = d.batches.filter(function (b) { return b.id !== id; });
  d.orders.forEach(function (o) { if (o.batchId === id) o.batchId = null; });
  await Aoi.saveTeamData(d);
  Aoi.orders.renderBatches();
  Aoi.orders.refillAllBatchSelects();
  Aoi.orders.render();
  Aoi.toast('已删除批次', 'success');
};

// 改名批次
Aoi.orders.renameBatch = async function (id) {
  var d = Aoi.orders.ensure();
  var batch = null;
  for (var i = 0; i < d.batches.length; i++) if (d.batches[i].id === id) batch = d.batches[i];
  if (!batch) return;
  var name = window.prompt('批次名称（留空则用日期）', batch.name || batch.date);
  if (name === null) return;
  name = name.trim();
  batch.name = name || batch.date;
  await Aoi.saveTeamData(d);
  Aoi.orders.renderBatches();
  Aoi.orders.refillAllBatchSelects();
  Aoi.toast('已改名', 'success');
};

// 展开/收起批次明细行
Aoi.orders.toggleBatchDetail = function (id) {
  var el = document.getElementById('batchDetail_' + id);
  if (el) el.classList.toggle('hidden');
};

// 渲染批次列表
Aoi.orders.renderBatches = function () {
  var d = Aoi.orders.ensure();
  var tbody = document.getElementById('batchTbody');
  if (!tbody) return;
  var list = d.batches.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  tbody.innerHTML = list.map(function (b) {
    var acts = Aoi.orders.batchActivities(b.id);
    var detailHtml = acts.map(function (a) {
      return '<span class="inline-block bg-gray-100 rounded px-2 py-1 mr-1 mb-1 text-xs">' + Aoi.escapeHtml(a.activity) + ' ×' + a.count + '</span>';
    }).join('') || '<span class="text-xs text-gray-400">暂无活动</span>';
    var label = Aoi.orders.batchLabel(b);
    var sub = (b.name && b.name !== b.date) ? '<div class="text-xs text-gray-400">' + Aoi.escapeHtml(b.date) + '</div>' : '';
    return '<tr class="border-b border-gray-100 hover:bg-gray-50">'
      + '<td class="px-3 py-2">' + Aoi.escapeHtml(label) + sub + '</td>'
      + '<td class="px-3 py-2 text-right">' + Aoi.orders.batchCount(b.id) + '</td>'
      + '<td class="px-3 py-2 whitespace-nowrap">'
      + '<button class="text-blue-500 hover:underline mr-3" onclick="Aoi.orders.addToBatch(\'' + b.id + '\')">选货</button>'
      + '<button class="text-gray-500 hover:underline mr-3" onclick="Aoi.orders.toggleBatchDetail(\'' + b.id + '\')">展开</button>'
      + '<button class="text-gray-500 hover:underline mr-3" onclick="Aoi.orders.renameBatch(\'' + b.id + '\')">改名</button>'
      + '<button class="text-red-500 hover:underline" onclick="Aoi.orders.deleteBatch(\'' + b.id + '\')">删除</button>'
      + '</td></tr>'
      + '<tr id="batchDetail_' + b.id + '" class="hidden"><td colspan="3" class="px-3 py-2 bg-gray-50 text-sm">' + detailHtml + '</td></tr>';
  }).join('');
};

// 刷新批次下拉（筛选 + 标记到货选择器）
Aoi.orders.refillBatches = function () {
  var d = Aoi.orders.ensure();
  var opts = d.batches.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; })
    .map(function (b) { return '<option value="' + b.id + '">' + Aoi.escapeHtml(Aoi.orders.batchLabel(b) + '（' + Aoi.orders.batchCount(b.id) + '）') + '</option>'; })
    .join('');

  var sel = document.getElementById('fBatch');
  if (sel) {
    var cur = sel.value;
    sel.innerHTML = '<option value="">全部批次</option>' + opts + '<option value="__none__">未分批</option>';
    sel.value = cur;
  }
  var arrive = document.getElementById('arriveBatchSel');
  if (arrive) {
    arrive.innerHTML = '<option value="">标记到货：选择批次…</option>' + opts + '<option value="__new__">+ 新建批次（按日期）</option>';
  }
};

// 通用批次下拉填充（intl/approval/ship/notify 共用；按日期排序 + 恢复当前选中值）
Aoi.orders.refillBatchSelect = function (sel, placeholder) {
  if (!sel) return;
  var d = Aoi.orders.ensure();
  var cur = sel.value;
  var list = d.batches.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  sel.innerHTML = '<option value="">' + (placeholder || '选择批次…') + '</option>' + list.map(function (b) {
    return '<option value="' + b.id + '">' + Aoi.escapeHtml(Aoi.orders.batchLabel(b) + '（' + Aoi.orders.batchCount(b.id) + '）') + '</option>';
  }).join('');
  if (cur && d.batches.some(function (b) { return b.id === cur; })) sel.value = cur;
};

// 统一刷新所有批次下拉（订单筛选/标记到货/国际计算/审批/发货/通知）
Aoi.orders.refillAllBatchSelects = function () {
  Aoi.orders.refillBatches();
  Aoi.intl.refillBatches();
  Aoi.approval.refillBatches();
  Aoi.ship.refillBatches();
  if (Aoi.notify && Aoi.notify.refillBatches) Aoi.notify.refillBatches();
};

// —— 渲染 ——

// 组合状态（v3.6.0 S1）：到货 × 发货 × 收货 → 四态徽标（未到货灰 / 待发货琥珀 / 已发货绿 / 已收货深绿）
Aoi.orders.combinedStatus = function (o) {
  var arrived = (o.status || '未到货') === '已到货';
  if (!arrived) return { text: '未到货', cls: 'text-gray-400' };
  if ((o.shipped || '未发') !== '已发') return { text: '已到货·待发货', cls: 'text-amber-500' };
  return o.received
    ? { text: '已收货', cls: 'text-green-700 font-semibold' }
    : { text: '已发货', cls: 'text-green-600' };
};

Aoi.orders.statusBadge = function (o) {
  var s = Aoi.orders.combinedStatus(o);
  return '<span class="' + s.cls + '">' + Aoi.escapeHtml(s.text) + '</span>';
};

// 人民币价显示：未生成（null）时显示占位（v1.8.0 直输外币模式允许人民币价留空）
Aoi.orders.priceText = function (o) {
  return o.price == null ? '<span class="text-amber-500">待生成</span>' : o.price.toFixed(2);
};

// 外币原价显示（人民币单显示 —）
Aoi.orders.origText = function (o) {
  if (o.currency === 'cny' || o.priceOrig == null) return '—';
  var sym = Aoi.currencySymbol(o.currency);
  return sym + o.priceOrig;
};

// 备注：点击展开/收起（默认 2 行折叠）
Aoi.orders.toggleRemark = function (el) {
  el.classList.toggle('expanded');
};

// —— 表头排序（v3.6.2）：点击表头循环 不排→升→降；只作用于渲染副本，不写回 blob ——

var ORDERS_SORT_KEY = 'aoi_orders_sort';

// 中文/混合文本排序单例（zh 拼音序）；无 Intl.Collator 环境回退码点比较
Aoi.orders.collator = (typeof Intl !== 'undefined' && Intl.Collator)
  ? new Intl.Collator('zh-Hans-CN', { numeric: true }) : null;

// 到货状态生命周期阶段序（复用 combinedStatus 四态）
Aoi.orders.STATUS_STAGE = { '未到货': 0, '已到货·待发货': 1, '已发货': 2, '已收货': 3 };
Aoi.orders.statusStage = function (o) {
  return Aoi.orders.STATUS_STAGE[Aoi.orders.combinedStatus(o).text] || 0;
};

// 可排序字段：label 备用，get 取排序值（null/'' 视为空值恒排最后）
Aoi.orders.SORT_FIELDS = {
  activity: { label: '活动', get: function (o) { return o.activity || ''; } },
  type:     { label: '制品类型', get: function (o) { return o.type || ''; } },
  model:    { label: '型号', get: function (o) { return o.model || ''; } },
  price:    { label: '单价', get: function (o) { return o.price; } },
  count:    { label: '数量', get: function (o) { return o.count; } },
  buyer:    { label: '购买者', get: function (o) { return o.buyer || ''; } },
  status:   { label: '到货状态', get: Aoi.orders.statusStage },
  sum:      { label: '小计', get: function (o) { return (o.price != null) ? o.price * o.count : null; } }
};

// 比较器（dir=±1）：空值不受方向影响恒排最后；同值交由稳定排序保持录入序
Aoi.orders.compareBy = function (a, b, field, dir) {
  var f = Aoi.orders.SORT_FIELDS[field];
  if (!f) return 0;
  var va = f.get(a), vb = f.get(b);
  var ea = (va == null || va === ''), eb = (vb == null || vb === '');
  if (ea && eb) return 0;
  if (ea) return 1;
  if (eb) return -1;
  var r;
  if (typeof va === 'number' && typeof vb === 'number') {
    r = va - vb;
  } else {
    var sa = String(va), sb = String(vb);
    r = Aoi.orders.collator
      ? Aoi.orders.collator.compare(sa, sb)
      : (sa < sb ? -1 : sa > sb ? 1 : 0);
  }
  return r * (dir || 1);
};

// 返回排序后的新数组（slice，保证 d.orders 原序 = blob 录入序不被改动）
Aoi.orders.sortOrders = function (rows, sel) {
  var s = sel || Aoi.orders.sortSel;
  if (!s || !Aoi.orders.SORT_FIELDS[s.field]) return rows;
  return rows.slice().sort(function (a, b) {
    return Aoi.orders.compareBy(a, b, s.field, s.dir);
  });
};

Aoi.orders.loadSort = function () {
  try {
    var s = JSON.parse(localStorage.getItem(ORDERS_SORT_KEY) || 'null');
    if (s && Aoi.orders.SORT_FIELDS[s.field] && (s.dir === 1 || s.dir === -1)) return s;
  } catch (e) {}
  return null;
};
Aoi.orders.saveSort = function (s) {
  try {
    if (s) localStorage.setItem(ORDERS_SORT_KEY, JSON.stringify(s));
    else localStorage.removeItem(ORDERS_SORT_KEY);
  } catch (e) {}
};

// 当前排序 {field, dir} 或 null；启动时从 localStorage 恢复（跨刷新记忆）
Aoi.orders.sortSel = Aoi.orders.loadSort();

// 表头点击：同列循环 升→降→清除；异列直接升序
Aoi.orders.setSort = function (field) {
  if (!Aoi.orders.SORT_FIELDS[field]) return;
  var cur = Aoi.orders.sortSel;
  Aoi.orders.sortSel = (cur && cur.field === field)
    ? (cur.dir === 1 ? { field: field, dir: -1 } : null)
    : { field: field, dir: 1 };
  Aoi.orders.saveSort(Aoi.orders.sortSel);
  Aoi.orders.render();
};

// 移动端排序下拉（窄屏表头被卡片视图隐藏，与表头共享同一状态）
Aoi.orders.onSortMenu = function (el) {
  var v = el.value || '';
  if (!v) Aoi.orders.sortSel = null;
  else {
    var p = v.split(':');
    Aoi.orders.sortSel = { field: p[0], dir: parseInt(p[1], 10) === -1 ? -1 : 1 };
  }
  Aoi.orders.saveSort(Aoi.orders.sortSel);
  Aoi.orders.render();
};

// 表头箭头/高亮 + 下拉选中值与当前排序状态同步
Aoi.orders.syncSortUi = function () {
  var sel = Aoi.orders.sortSel;
  var ths = document.querySelectorAll('#orderTable thead th[data-sort]');
  for (var i = 0; i < ths.length; i++) {
    var th = ths[i];
    var on = !!sel && sel.field === th.getAttribute('data-sort');
    var arrow = th.querySelector('.sort-arrow');
    if (arrow) arrow.textContent = on ? (sel.dir === 1 ? '↑' : '↓') : '';
    th.classList.toggle('text-gray-800', on);
    th.classList.toggle('font-semibold', on);
  }
  var menu = document.getElementById('fSort');
  if (menu) menu.value = sel ? sel.field + ':' + sel.dir : '';
};

// 渲染订单表 + 筛选 + 排序 + 勾选（v1.8.0：外币原价/备注/编辑列；v3.6.2：表头排序）
Aoi.orders.render = function () {
  var d = Aoi.orders.ensure();
  Aoi.orders.refillActivities();

  var buyerFilter = (document.getElementById('fBuyer') || {}).value || '';
  var actFilter = (document.getElementById('fActivity') || {}).value || '';
  var batchFilter = (document.getElementById('fBatch') || {}).value || '';
  var modelFilter = (document.getElementById('fModel') || {}).value || '';

  var rows = d.orders.filter(function (o) {
    if (buyerFilter && o.buyer.indexOf(buyerFilter) < 0) return false;
    if (actFilter && o.activity !== actFilter) return false;
    if (modelFilter && (o.model || '').indexOf(modelFilter) < 0) return false;
    if (batchFilter === '__none__') { if (o.batchId) return false; }
    else if (batchFilter) { if (o.batchId !== batchFilter) return false; }
    return true;
  });
  rows = Aoi.orders.sortOrders(rows); // v3.6.2 表头排序（渲染副本，不写回）

  var tbody = document.getElementById('orderTbody');
  var total = 0, pending = 0;
  tbody.innerHTML = rows.map(function (o, i) {
    var sum = (o.price != null) ? o.price * o.count : 0;
    if (o.price != null) total += sum; else pending++;
    return '<tr class="border-b border-gray-100 hover:bg-gray-50 align-top">'
      + '<td data-label="行号" class="px-2 py-2 text-right text-gray-400 select-none">' + (i + 1) + '</td>'
      + '<td data-label="选择" class="px-2 py-2"><input type="checkbox" class="row-check" data-id="' + o.id + '"></td>'
      + '<td data-label="活动" class="px-3 py-2 wrap" title="' + Aoi.escapeHtml(o.activity || '—') + '">' + Aoi.escapeHtml(o.activity || '—') + '</td>'
      + '<td data-label="制品类型" class="px-3 py-2 wrap" title="' + Aoi.escapeHtml(o.type) + '">' + Aoi.escapeHtml(o.type) + '</td>'
      + '<td data-label="型号" class="px-3 py-2 wrap"><button data-product="' + o.id + '" class="product-link" title="点击查看商品详情">' + Aoi.escapeHtml(o.model) + '</button></td>'
      + '<td data-label="单价(¥)" class="px-3 py-2 text-right wrap">' + Aoi.orders.priceText(o) + '</td>'
      + '<td data-label="外币原价" data-lowpri class="px-3 py-2 text-right whitespace-nowrap">' + Aoi.orders.origText(o) + '</td>'
      + '<td data-label="数量" class="px-3 py-2 text-right">' + o.count + '</td>'
      + '<td data-label="购买者" class="px-3 py-2 wrap" title="' + Aoi.escapeHtml(o.buyer) + '">' + Aoi.escapeHtml(o.buyer) + '</td>'
      + '<td data-label="备注" class="px-3 py-2"><div class="remark-cell" title="点击展开/收起" onclick="Aoi.orders.toggleRemark(this)">' + Aoi.escapeHtml(o.remark || '—') + '</div></td>'
      + '<td data-label="到货状态" class="px-3 py-2">' + Aoi.orders.statusBadge(o) + '</td>'
      + '<td data-label="到货批次" class="px-3 py-2">' + Aoi.escapeHtml(o.batchId ? Aoi.orders.batchDate(o.batchId) : '—') + '</td>'
      + '<td data-label="小计" class="px-3 py-2 text-right wrap">' + (o.price != null ? sum.toFixed(2) : '—') + '</td>'
      + '<td data-label="操作" class="px-3 py-2"><button data-edit="' + o.id + '" class="text-blue-600 hover:underline text-xs whitespace-nowrap">编辑</button></td>'
      + '</tr>';
  }).join('');

  var stat = document.getElementById('orderStat');
  if (stat) stat.textContent = '共 ' + rows.length + ' 条，合计 ¥' + total.toFixed(2) + (pending ? '（' + pending + ' 条人民币价待生成）' : '');
  Aoi.orders.syncSortUi();
};

// —— 活动级批量生成人民币价（v3.15.0 S5，D2：自订单管理勾选版迁入活动管理）——
// 公式与 v1.8.0 订单版一致：roundHalf(外币原价 × (汇率+加价))；弹窗内可临时调整且不写回 d.calc；
// 作用对象可选：该活动商品主档 / 该活动外币订单；模式可选：仅补空缺 / 全部覆盖。

Aoi.orders.actGenActivity = null;

Aoi.orders.showActGenRmb = function (activity) {
  var d = Aoi.orders.ensure();
  var ps = (((d.activityMeta || {})[activity] || {}).products || []).filter(function (p) {
    return p.priceOrig != null && p.currency && p.currency !== 'cny';
  });
  var os = (d.orders || []).filter(function (o) {
    return o.activity === activity && o.currency !== 'cny' && o.priceOrig != null;
  });
  if (!ps.length && !os.length) { Aoi.toast('该活动没有含外币原价的商品或订单', 'warning'); return; }
  Aoi.orders.actGenActivity = activity;
  var t = document.getElementById('agTitle');
  if (t) t.textContent = '生成人民币价——' + activity;
  var lp = document.getElementById('agProductsLabel');
  if (lp) lp.textContent = '商品主档（' + ps.length + ' 件含外币原价）';
  var lo = document.getElementById('agOrdersLabel');
  if (lo) lo.textContent = '该活动外币订单（' + os.length + ' 条含外币原价）';
  var cbP = document.getElementById('agScopeProducts');
  if (cbP) { cbP.checked = ps.length > 0; cbP.disabled = !ps.length; }
  var cbO = document.getElementById('agScopeOrders');
  if (cbO) { cbO.checked = os.length > 0; cbO.disabled = !os.length; }
  // 预填最常见外币币种的计算器汇率（可临时改）
  var counter = {};
  ps.forEach(function (p) { counter[p.currency] = (counter[p.currency] || 0) + 1; });
  os.forEach(function (o) { counter[o.currency] = (counter[o.currency] || 0) + 1; });
  var best = null, bestN = 0;
  Object.keys(counter).forEach(function (c) { if (counter[c] > bestN) { best = c; bestN = counter[c]; } });
  document.getElementById('agCurrency').value = best || 'jpy';
  Aoi.orders.onAgCurrencyChange();
  var modal = document.getElementById('actGenRmbModal');
  if (modal) modal.classList.remove('hidden');
};

// 币种切换 → 回填计算器配置的汇率/加价（可在此基础上修改，仅本次生效）
Aoi.orders.onAgCurrencyChange = function () {
  var cfg = Aoi.calc.get()[document.getElementById('agCurrency').value];
  if (!cfg) return;
  document.getElementById('agRate').value = cfg.rate;
  document.getElementById('agMarkup').value = cfg.markup;
};

Aoi.orders.hideActGenRmb = function () {
  var modal = document.getElementById('actGenRmbModal');
  if (modal) modal.classList.add('hidden');
};

Aoi.orders.applyActGenRmb = async function () {
  var activity = Aoi.orders.actGenActivity;
  if (!activity) return;
  var rate = parseFloat(document.getElementById('agRate').value);
  var markup = parseFloat(document.getElementById('agMarkup').value) || 0;
  if (isNaN(rate) || rate <= 0) { Aoi.toast('请填写汇率', 'warning'); return; }
  var scopeP = document.getElementById('agScopeProducts');
  var scopeO = document.getElementById('agScopeOrders');
  var cover = ((document.querySelector('input[name="agCover"]:checked') || {}).value === 'all');
  var d = Aoi.orders.ensure();
  Aoi.undo.arm('生成人民币价（' + activity + '）', d);
  var nP = 0, nO = 0;
  if (scopeP && scopeP.checked) {
    (((d.activityMeta || {})[activity] || {}).products || []).forEach(function (p) {
      if (p.priceOrig == null || !p.currency || p.currency === 'cny') return;
      if (!cover && p.price != null) return;
      p.price = Aoi.calc.convert(p.priceOrig, rate, markup);
      nP++;
    });
  }
  if (scopeO && scopeO.checked) {
    (d.orders || []).forEach(function (o) {
      if (o.activity !== activity || o.currency === 'cny' || o.priceOrig == null) return;
      if (!cover && o.price != null) return;
      o.price = Aoi.calc.convert(o.priceOrig, rate, markup);
      nO++;
    });
  }
  await Aoi.saveTeamData(d);
  Aoi.orders.render();
  Aoi.orders.renderActivities();
  Aoi.orders.hideActGenRmb();
  var msg = [];
  if (nP) msg.push('商品 ' + nP + ' 件');
  if (nO) msg.push('订单 ' + nO + ' 条');
  Aoi.toast(msg.length
    ? '已为 ' + msg.join('、') + ' 生成人民币价（30 秒内可撤销）'
    : '没有可生成的对象（仅补空缺模式下已有人民币价的不动）', msg.length ? 'success' : 'warning');
};

// —— 批量生成人民币价（v3.17.0 恢复 v1.8.0 勾选版，v3.15.0 D2 曾移除；与活动级生成并存）——
// 公式与活动级一致：人民币 = 外币原价 × (汇率 + 加价)，0.5 圆整；弹层内临时调整不写回 d.calc；
// 只作用于勾选订单中的外币订单（人民币单 / 缺外币原价的不动）

Aoi.orders.showGenRmb = function () {
  var ids = Aoi.orders.selectedIds();
  if (!ids.length) { Aoi.toast('请先勾选订单', 'warning'); return; }
  var box = document.getElementById('genRmbBox');
  if (!box) return;
  // 预填汇率：取勾选订单中最常见的外币币种
  var d = Aoi.orders.ensure();
  var idSet = {};
  ids.forEach(function (id) { idSet[id] = 1; });
  var counter = {};
  d.orders.forEach(function (o) {
    if (idSet[o.id] && o.currency && o.currency !== 'cny') counter[o.currency] = (counter[o.currency] || 0) + 1;
  });
  var best = null, bestN = 0;
  Object.keys(counter).forEach(function (c) { if (counter[c] > bestN) { best = c; bestN = counter[c]; } });
  if (!best) Aoi.toast('勾选中没有外币订单，生成不会改动任何订单', 'info');
  document.getElementById('genCurrency').value = best || 'jpy';
  Aoi.orders.onGenCurrencyChange();
  box.classList.remove('hidden');
};

// 币种切换 → 回填计算器配置的汇率/加价（可在此基础上修改，仅本次生效）
Aoi.orders.onGenCurrencyChange = function () {
  var cfg = Aoi.calc.get()[document.getElementById('genCurrency').value];
  if (!cfg) return;
  document.getElementById('genRate').value = cfg.rate;
  document.getElementById('genMarkup').value = cfg.markup;
};

Aoi.orders.hideGenRmb = function () {
  var box = document.getElementById('genRmbBox');
  if (box) box.classList.add('hidden');
};

Aoi.orders.applyGenRmb = async function () {
  var ids = Aoi.orders.selectedIds();
  if (!ids.length) { Aoi.toast('请先勾选订单', 'warning'); return; }
  var rate = parseFloat(document.getElementById('genRate').value);
  var markup = parseFloat(document.getElementById('genMarkup').value) || 0;
  if (isNaN(rate) || rate <= 0) { Aoi.toast('请填写汇率', 'warning'); return; }
  var idSet = {};
  ids.forEach(function (id) { idSet[id] = 1; });
  var d = Aoi.orders.ensure();
  var n = 0;
  Aoi.undo.arm('批量生成人民币价', d);
  d.orders.forEach(function (o) {
    if (!idSet[o.id] || o.currency === 'cny' || o.priceOrig == null) return;
    o.price = Aoi.calc.convert(o.priceOrig, rate, markup);
    n++;
  });
  await Aoi.saveTeamData(d);
  Aoi.orders.render();
  Aoi.orders.hideGenRmb();
  Aoi.toast(n ? ('已为 ' + n + ' 条订单生成人民币价（30 秒内可撤销）') : '没有可生成的订单（需含外币原价）', n ? 'success' : 'warning');
};

// —— 勾选订单统计（v3.17.0）：物件总数量 / 本体总金额（原货币+人民币）/
// 国际邮费总金额 / 整体总金额（货物价格 + 邮费之和）——
// 本体总金额按订单人民币单价 × 数量累加；原货币合计按币种分列（外币原价 × 数量）；
// 国际邮费读分摊时写入的 o.intlFee（未分摊批次为 0）；人民币价待生成的件数单独提示不计入。

Aoi.orders.selectionStats = function () {
  var ids = Aoi.orders.selectedIds();
  if (!ids.length) { Aoi.toast('请先勾选订单', 'warning'); return; }
  var idSet = {};
  ids.forEach(function (id) { idSet[id] = 1; });
  var d = Aoi.orders.ensure();
  var n = 0, count = 0, rmb = 0, pendingCount = 0, intl = 0;
  var orig = {}; // 币种 → 外币原价小计
  d.orders.forEach(function (o) {
    if (!idSet[o.id]) return;
    n++;
    count += o.count || 0;
    if (o.price != null) rmb += o.price * o.count;
    else pendingCount += o.count || 0;
    if (o.priceOrig != null && o.currency && o.currency !== 'cny') {
      orig[o.currency] = (orig[o.currency] || 0) + o.priceOrig * o.count;
    }
    intl += (o.intlFee != null) ? o.intlFee : 0;
  });
  var box = document.getElementById('orderSelStat');
  var body = document.getElementById('orderSelStatBody');
  if (!box || !body) return;
  var origText = Object.keys(orig).map(function (c) {
    return Aoi.currencySymbol(c) + orig[c].toFixed(2);
  }).join(' + ');
  body.innerHTML = '选中 <b>' + n + '</b> 条 · 物件总数量 <b>' + count + '</b> 件'
    + ' · 本体总金额 ¥<b>' + rmb.toFixed(2) + '</b>'
    + (origText ? '（外币原价合计 ' + origText + '）' : '')
    + (pendingCount ? '<span class="text-amber-500">（' + pendingCount + ' 件人民币价待生成，未计入）</span>' : '')
    + ' · 国际邮费 ¥<b>' + intl.toFixed(2) + '</b>'
    + ' · 整体总金额 ¥<b>' + (rmb + intl).toFixed(2) + '</b>（货物 + 邮费）';
  box.classList.remove('hidden');
};

Aoi.orders.hideSelStats = function () {
  var box = document.getElementById('orderSelStat');
  if (box) box.classList.add('hidden');
};

// —— 订单编辑（v1.8.0）——

Aoi.orders.editingId = null;

Aoi.orders.openEdit = function (id) {
  var d = Aoi.orders.ensure();
  var o = null;
  d.orders.forEach(function (x) { if (x.id === id) o = x; });
  if (!o) return;
  Aoi.orders.editingId = id;
  var set = function (elId, v) { var el = document.getElementById(elId); if (el) el.value = v; };
  set('eActivity', o.activity || '');
  set('eType', o.type);
  set('eModel', o.model);
  set('eCount', o.count);
  set('eCurrency', o.currency || 'cny');
  set('ePriceOrig', o.priceOrig != null ? o.priceOrig : '');
  set('ePrice', o.price != null ? o.price : '');
  set('eRemark', o.remark || '');
  var modal = document.getElementById('orderEditModal');
  if (modal) modal.classList.remove('hidden');
};

Aoi.orders.closeEdit = function () {
  var modal = document.getElementById('orderEditModal');
  if (modal) modal.classList.add('hidden');
  Aoi.orders.editingId = null;
};

// —— 商品详情弹窗（v3.16.0）：订单表点击型号 → 商品主档 + 订单价一屏可见；
// 展开区放链接与限购；链接为普通超链接直接跳转（用户指定），页面本身不导航 ——

// 弹窗内链接行：有链接渲染为可直接跳转的 <a>（文本=完整 URL），无则显示 —
Aoi.orders._fillProductLink = function (elId, url) {
  var box = document.getElementById(elId);
  if (!box) return;
  box.innerHTML = '';
  if (!url) { box.textContent = '—'; return; }
  var a = document.createElement('a');
  a.href = url;
  a.className = 'text-blue-500 hover:underline';
  a.textContent = url;
  box.appendChild(a);
};

Aoi.orders.openProduct = function (orderId) {
  var d = Aoi.orders.ensure();
  var o = null;
  (d.orders || []).forEach(function (x) { if (x.id === orderId) o = x; });
  if (!o) return;
  var p = Aoi.orders.activityProduct(o.activity, o.type, o.model) || Aoi.orders.productFillFor(o.activity, o.model);
  var set = function (elId, v) { var el = document.getElementById(elId); if (el) el.textContent = v; };
  set('pdModel', o.model || '—');
  set('pdSub', (o.activity || '—') + ' · ' + (o.type || '—'));
  // 参考图（safeUrl 白名单校验，防 javascript: 伪链接）
  var img = Aoi.safeUrl(p && p.refImage);
  var imgLink = document.getElementById('pdImgLink');
  var imgEmpty = document.getElementById('pdImgEmpty');
  document.getElementById('pdImg').removeAttribute('src');
  if (img) {
    document.getElementById('pdImg').src = img;
    imgLink.href = img;
    imgLink.classList.remove('hidden');
    imgEmpty.classList.add('hidden');
  } else {
    imgLink.classList.add('hidden');
    imgEmpty.classList.remove('hidden');
  }
  // 参考价：主档价优先，无主档价回落订单人民币单价，仍无则待生成
  if (p && p.price != null) set('pdPrice', '¥' + p.price);
  else if (o.price != null) set('pdPrice', '¥' + o.price.toFixed(2) + '（订单价）');
  else set('pdPrice', '待生成');
  // 外币原价：同 origText 约定，人民币单显示 —
  var orig = (p && p.priceOrig != null) ? p.priceOrig : o.priceOrig;
  var cur = (p && p.currency) || o.currency;
  set('pdPriceOrig', (orig == null || cur === 'cny') ? '—' : Aoi.currencySymbol(cur) + orig);
  set('pdNameOrig', (p && p.nameOrig) || '—');
  // 当前订单行
  var sum = (o.price != null) ? o.price * o.count : null;
  set('pdOrder', '×' + o.count + (sum != null ? ' · 小计 ¥' + sum.toFixed(2) : '') + ' · ' + Aoi.orders.combinedStatus(o).text);
  // 展开区：链接（购买地址 refUrl 优先回落活动平台链接）与限购
  Aoi.orders._fillProductLink('pdImgUrl', img);
  Aoi.orders._fillProductLink('pdBuyUrl', Aoi.safeUrl(Aoi.orders.productLink(o.activity, p)));
  var actMeta = (d.activityMeta || {})[o.activity] || {};
  Aoi.orders._fillProductLink('pdActUrl', Aoi.safeUrl(actMeta.link));
  set('pdLimit', (p && p.limit != null) ? '每账号限 ' + p.limit + ' 件' : '—');
  // 每次打开重置为收起态
  document.getElementById('pdMore').classList.add('hidden');
  document.getElementById('pdToggle').textContent = '展开更多信息';
  document.getElementById('productModal').classList.remove('hidden');
};

Aoi.orders.closeProduct = function () {
  var modal = document.getElementById('productModal');
  if (modal) modal.classList.add('hidden');
};

Aoi.orders.toggleProductMore = function () {
  var more = document.getElementById('pdMore');
  var btn = document.getElementById('pdToggle');
  if (!more || !btn) return;
  var collapsed = more.classList.toggle('hidden');
  btn.textContent = collapsed ? '展开更多信息' : '收起';
};

Aoi.orders.saveEdit = async function () {
  var d = Aoi.orders.ensure();
  var o = null;
  d.orders.forEach(function (x) { if (x.id === Aoi.orders.editingId) o = x; });
  if (!o) { Aoi.orders.closeEdit(); return; }
  var get = function (id) { var el = document.getElementById(id); return el ? el.value.trim() : ''; };
  var type = get('eType'), model = get('eModel');
  var count = parseInt(get('eCount'), 10);
  if (!type || !model || isNaN(count) || count <= 0) { Aoi.toast('类型/型号/数量必填', 'warning'); return; }
  // v3.23.0：旧键 (活动|类型|型号) 记录在改前，保存后清理失去全部订单的商品残留
  var oldAct = o.activity, oldKey = o.type + '|' + o.model;
  var priceRaw = get('ePrice');
  var origRaw = get('ePriceOrig');
  o.type = type;
  o.model = model;
  o.count = count;
  o.activity = get('eActivity');
  o.remark = get('eRemark');
  o.currency = get('eCurrency') || 'cny';
  o.price = priceRaw === '' ? null : parseFloat(priceRaw);
  if (o.price != null && isNaN(o.price)) { Aoi.toast('人民币价格格式不正确', 'warning'); return; }
  o.priceOrig = origRaw === '' ? null : parseFloat(origRaw);
  if (o.priceOrig != null && isNaN(o.priceOrig)) { Aoi.toast('外币原价格式不正确', 'warning'); return; }
  var pruned = Aoi.orders.pruneOrphanProducts(d, oldAct, [oldKey]);
  await Aoi.saveTeamData(d);
  Aoi.orders.closeEdit();
  Aoi.orders.render();
  if (pruned) Aoi.orders.renderActivities();
  Aoi.toast('订单已更新' + (pruned ? '，同步清理无订单商品 ' + pruned + ' 个' : ''), 'success');
};

// —— 批量操作 ——

Aoi.orders.selectedIds = function () {
  return Array.prototype.map.call(document.querySelectorAll('.row-check:checked'), function (c) { return c.getAttribute('data-id'); });
};

Aoi.orders.toggleAll = function (checkbox) {
  document.querySelectorAll('.row-check').forEach(function (c) { c.checked = checkbox.checked; });
};

// 切换「新建批次」时的日期输入框显隐
Aoi.orders.onBatchSel = function (sel) {
  var dateInput = document.getElementById('arriveDate');
  if (dateInput) dateInput.classList.toggle('hidden', sel.value !== '__new__');
};

// 标记到货：指定批次（按日期）
Aoi.orders.markArrived = async function () {
  var ids = Aoi.orders.selectedIds();
  if (!ids.length) { Aoi.toast('请先勾选订单', 'warning'); return; }
  var sel = document.getElementById('arriveBatchSel');
  var batchId;
  if (sel.value === '__new__') {
    var date = document.getElementById('arriveDate').value;
    if (!date) { Aoi.toast('请选择到货日期', 'warning'); return; }
    batchId = Aoi.orders.ensureBatch(date);
  } else if (sel.value) {
    batchId = sel.value;
  } else {
    Aoi.toast('请选择批次或新建批次', 'warning'); return;
  }
  var idSet = {};
  ids.forEach(function (id) { idSet[id] = 1; });
  var d = Aoi.orders.ensure();
  // v3.4.0 F1：到货自动通知（按买家去重：type|buyer|batchId 已存在则不重复生成）
  var notified = {};
  d.notifications.forEach(function (n) { notified[Aoi.notify.keyOf(n)] = 1; });
  var buyers = {};
  d.orders.forEach(function (o) {
    if (idSet[o.id]) {
      o.status = '已到货'; o.batchId = batchId;
      if (o.buyer && !buyers[o.buyer]) {
        var n = Aoi.notify.buildAction('arrived', batchId, o.buyer,
          '你购买的商品已到货（批次 ' + Aoi.orders.batchDate(batchId) + '），交费/分摊完成后团长会安排发货');
        if (!notified[Aoi.notify.keyOf(n)]) { d.notifications.push(n); notified[Aoi.notify.keyOf(n)] = 1; }
        buyers[o.buyer] = 1;
      }
    }
  });
  await Aoi.saveTeamData(d);
  Aoi.orders.render();
  Aoi.orders.refillAllBatchSelects();
  Aoi.orders.renderBatches();
  Aoi.toast('已标记 ' + ids.length + ' 条到货', 'success');
};

// 设为未到货（清空批次）
Aoi.orders.markUnarrived = async function () {
  var ids = Aoi.orders.selectedIds();
  if (!ids.length) { Aoi.toast('请先勾选订单', 'warning'); return; }
  var idSet = {};
  ids.forEach(function (id) { idSet[id] = 1; });
  var d = Aoi.orders.ensure();
  d.orders.forEach(function (o) { if (idSet[o.id]) { o.status = '未到货'; o.batchId = null; } });
  await Aoi.saveTeamData(d);
  Aoi.orders.render();
  Aoi.orders.refillAllBatchSelects();
  Aoi.toast('已设为未到货', 'success');
};

// v3.20.0 T7：粘贴到货清单 → AI 预勾选匹配订单（只动勾选框，不落库；人工核对后走「标记到货」）
Aoi.orders.pasteArriveList = async function () {
  var ta = document.getElementById('arrivePaste');
  var text = ta ? ta.value.trim() : '';
  if (!text) { Aoi.toast('请先粘贴到货清单文本（每行一条）', 'warning'); return; }
  if (!Aoi.typesafe.available()) { Aoi.toast('AI 语义判断未启用/不可用，请手工勾选', 'warning'); return; }
  var lines = [];
  String(text).split(/\r?\n/).forEach(function (s) {
    s = s.trim();
    if (s.length >= 2 && lines.indexOf(s) < 0) lines.push(s);
  });
  lines = lines.slice(0, 30);
  if (!lines.length) { Aoi.toast('清单里没有有效行', 'warning'); return; }
  var d = Aoi.orders.ensure();
  var cands = d.orders.filter(function (o) { return o.status !== '已到货'; }).slice(0, 12);
  if (!cands.length) { Aoi.toast('没有未到货订单', 'warning'); return; }
  var candidates = cands.map(function (o) {
    return { label: o.buyer + ' · ' + o.type + '-' + o.model + (o.count > 1 ? ' ×' + o.count : '') };
  });
  var decisions = await Aoi.typesafe.matchToCandidates(lines, candidates, {
    what: '订单',
    instructions: '这是代购/仓库发来的到货清单里的一行（可能是买家名、商品名或组合）。它对应哪一笔订单？匹配不到就选「匹配不到」。'
  });
  var applied = 0, unmatched = 0;
  decisions.forEach(function (dec) {
    if (dec.idx < 0 || dec.conf < Aoi.typesafe.TH.col) { unmatched++; return; }
    var cb = document.querySelector('.row-check[data-id="' + cands[dec.idx].id + '"]');
    if (cb) { cb.checked = true; applied++; } else unmatched++;
  });
  ta.value = '';
  Aoi.toast('清单 ' + lines.length + ' 行：已预勾选 ' + applied + ' 笔' + (unmatched ? '，' + unmatched + ' 行未识别（请人工勾选）' : '') + '——核对后点「标记到货」', applied ? 'success' : 'warning');
};

Aoi.orders.batchDelete = async function () {
  var ids = Aoi.orders.selectedIds();
  if (!ids.length) { Aoi.toast('请先勾选订单', 'warning'); return; }
  if (!(await Aoi.confirm('确定删除选中的 ' + ids.length + ' 条订单？'))) return;
  var idSet = {};
  ids.forEach(function (id) { idSet[id] = 1; });
  var d = Aoi.orders.ensure();
  // v3.23.0：记录被删订单波及的 (活动, 商品键)，删除后同步清理失去全部订单的商品空卡
  var touched = {};
  d.orders.forEach(function (o) {
    if (idSet[o.id]) (touched[o.activity] = touched[o.activity] || {})[o.type + '|' + o.model] = 1;
  });
  Aoi.undo.arm('删除 ' + ids.length + ' 条订单', d);
  d.orders = d.orders.filter(function (o) { return !idSet[o.id]; });
  var pruned = 0;
  Object.keys(touched).forEach(function (act) {
    pruned += Aoi.orders.pruneOrphanProducts(d, act, Object.keys(touched[act]));
  });
  await Aoi.saveTeamData(d);
  Aoi.orders.render();
  if (pruned) Aoi.orders.renderActivities();
  Aoi.orders.refillAllBatchSelects();
  Aoi.toast('已删除 ' + ids.length + ' 条' + (pruned ? '，同步清理无订单商品 ' + pruned + ' 个' : '') + '（30 秒内可撤销）', 'success');
};

// —— 周边（旧预建商品池）：v3.7.0 S4 起录入统一走「登记活动商品」（addProduct），
// d.products 旧数据保留但不再读写与展示 ——

// 刷新活动下拉（去重）
Aoi.orders.refillActivities = function () {
  var d = Aoi.orders.ensure();
  var sel = document.getElementById('fActivity');
  if (!sel) return;
  var cur = sel.value;
  sel.innerHTML = '<option value="">全部活动</option>'
    + d.activities.map(function (a) { return '<option>' + Aoi.escapeHtml(a) + '</option>'; }).join('');
  sel.value = cur;
};

// —— 活动管理：购买时间 / 出货日期 / 平台链接 / 进度状态 ——

Aoi.orders.ACTIVITY_STATUSES = ['未开始', '进行中', '已下单', '已出货', '已完成'];

Aoi.orders.activityStatusOptions = function (cur) {
  return Aoi.orders.ACTIVITY_STATUSES.map(function (s) {
    return '<option value="' + s + '"' + (s === cur ? ' selected' : '') + '>' + s + '</option>';
  }).join('');
};

// 出货模糊日期建议（x年上/中/下旬、x年春夏秋冬、x年第N季度；近三年）
Aoi.orders.shipFuzzySuggestions = function (now) {
  var y = (now ? new Date(now) : new Date()).getFullYear();
  var out = [];
  [y - 1, y, y + 1].forEach(function (yy) {
    ['春', '夏', '秋', '冬'].forEach(function (s) { out.push(yy + '年' + s + '季'); });
    for (var q = 1; q <= 4; q++) out.push(yy + '年第' + q + '季度');
    for (var m = 1; m <= 12; m++) ['上旬', '中旬', '下旬'].forEach(function (x) { out.push(yy + '年' + m + '月' + x); });
  });
  return out;
};

Aoi.orders.renderActivities = function () {
  var d = Aoi.orders.ensure();
  var tbody = document.getElementById('activityTbody');
  if (!tbody) return;
  var fuzzyList = document.getElementById('shipFuzzyOptions');
  if (fuzzyList) fuzzyList.innerHTML = Aoi.orders.shipFuzzySuggestions()
    .map(function (s) { return '<option value="' + Aoi.escapeHtml(s) + '">'; }).join('');
  Aoi.orders.refillActProductTypes();
  tbody.innerHTML = d.activities.length ? d.activities.map(function (name, i) {
    var m = d.activityMeta[name] || {};
    var buyers = m.buyers || [];
    var sum = Aoi.orders.activityProductSummary(name);
    var expanded = !!Aoi.orders.expandedActivities[name];
    var row = '<tr class="border-b border-gray-100 align-top">'
      + '<td class="px-2 py-2 text-right text-gray-400 select-none">' + (i + 1) + '</td>'
      + '<td class="px-3 py-2 font-semibold whitespace-nowrap"><button data-expand="' + Aoi.escapeHtml(name) + '" class="text-blue-600 hover:underline text-left" title="点击展开/收起商品明细">' + (expanded ? '▾ ' : '▸ ') + Aoi.escapeHtml(name) + '</button></td>'
      + '<td class="px-3 py-2"><select data-activity="' + Aoi.escapeHtml(name) + '" data-field="ip" class="border border-gray-300 rounded px-2 py-1 text-sm">' + Aoi.orders.ipOptions(m.ip) + '</select></td>'
      + '<td class="px-3 py-2"><input type="date" value="' + Aoi.escapeHtml(m.buyDate || '') + '" data-activity="' + Aoi.escapeHtml(name) + '" data-field="buyDate" class="border border-gray-300 rounded px-2 py-1 text-sm"></td>'
      + '<td class="px-3 py-2"><input type="date" value="' + Aoi.escapeHtml(m.shipDate || '') + '" data-activity="' + Aoi.escapeHtml(name) + '" data-field="shipDate" class="border border-gray-300 rounded px-2 py-1 text-sm"></td>'
      + '<td data-lowpri class="px-3 py-2"><input type="text" list="shipFuzzyOptions" value="' + Aoi.escapeHtml(m.shipDateFuzzy || '') + '" placeholder="如 9月中旬" data-activity="' + Aoi.escapeHtml(name) + '" data-field="shipDateFuzzy" class="border border-gray-300 rounded px-2 py-1 text-sm w-28"></td>'
      + '<td class="px-3 py-2"><select data-activity="' + Aoi.escapeHtml(name) + '" data-field="status" class="border border-gray-300 rounded px-2 py-1 text-sm">' + Aoi.orders.activityStatusOptions(m.status) + '</select></td>'
      + '<td class="px-3 py-2"><button data-act-buyers="' + Aoi.escapeHtml(name) + '" class="px-2 py-1 border rounded text-xs ' + (buyers.length ? 'btn-outline' : 'border-gray-300 text-gray-500 hover:bg-gray-100') + ' whitespace-nowrap">' + (buyers.length ? buyers.length + ' 人' : '填写') + '</button></td>'
      + '<td class="px-3 py-2"><button data-expand="' + Aoi.escapeHtml(name) + '" class="px-2 py-1 border rounded text-xs ' + (sum.count ? 'btn-outline' : 'border-gray-300 text-gray-500 hover:bg-gray-100') + ' whitespace-nowrap">' + (sum.count ? sum.count + ' 款·' + sum.qty + ' 件' : '商品') + '</button></td>'
      + '<td class="px-3 py-2"><input type="text" value="' + Aoi.escapeHtml(m.remark || '') + '" placeholder="备注" data-activity="' + Aoi.escapeHtml(name) + '" data-field="remark" class="border border-gray-300 rounded px-2 py-1 text-sm w-32"></td>'
      + '<td class="px-3 py-2"><button data-remove="' + Aoi.escapeHtml(name) + '" class="text-red-500 hover:underline">删</button></td>'
      + '</tr>';
    if (expanded) {
      row += '<tr class="border-b border-gray-100"><td colspan="11" class="px-3 py-3 bg-gray-50/60 border-l-2 border-l-blue-200">' + Aoi.orders.actExpandHtml(name, i) + '</td></tr>';
    }
    return row;
  }).join('') : '<tr><td colspan="11" class="px-3 py-2 text-gray-400">暂无活动，录入订单或手动新增</td></tr>';
};

Aoi.orders.addActivity = async function () {
  var el = document.getElementById('newActivity');
  var name = el.value.trim();
  if (!name) { Aoi.toast('请输入活动名称', 'warning'); return; }
  var ipEl = document.getElementById('newActivityIp');
  var ip = ipEl ? ipEl.value.trim() : '';
  var d = Aoi.orders.ensure();
  if (d.activities.indexOf(name) >= 0) { Aoi.toast('该活动已存在', 'warning'); return; }
  d.activities.push(name);
  d.activityMeta[name] = { buyDate: '', shipDate: '', shipDateFuzzy: '', link: '', status: '未开始', ip: ip, remark: '', buyers: [], trackings: [] };
  await Aoi.saveTeamData(d);
  el.value = '';
  Aoi.orders.renderActivities();
  Aoi.orders.refillDatalists();
  Aoi.orders.refillActivities();
  Aoi.toast('已新增活动 ' + name, 'success');
};

Aoi.orders.removeActivity = async function (name) {
  var d = Aoi.orders.ensure();
  var targets = d.orders.filter(function (o) { return o.activity === name; });
  if (!(await Aoi.confirm('确定删除活动「' + name + '」？将同时删除其 ' + targets.length + ' 笔订单（30 秒内可撤销）'))) return;
  Aoi.undo.arm('删除活动', d);
  var affected = {};
  targets.forEach(function (o) { if (o.buyer) affected[o.buyer] = 1; });
  d.activities = d.activities.filter(function (a) { return a !== name; });
  delete d.activityMeta[name];
  delete Aoi.orders.expandedActivities[name];
  if (d.limitPlans) delete d.limitPlans[name];
  var removed = {};
  targets.forEach(function (o) { removed[o.id] = 1; });
  d.orders = d.orders.filter(function (o) { return !removed[o.id]; });
  // 级联清理：受影响买家若无未处理完订单，一并删除其 CN
  var purged = [];
  Object.keys(affected).forEach(function (buyer) {
    if (Aoi.orders.buyerUnfinished(d, buyer) === 0) { Aoi.orders.purgeBuyer(d, buyer); purged.push(buyer); }
  });
  await Aoi.saveTeamData(d);
  Aoi.orders.renderActivities();
  Aoi.orders.refillDatalists();
  Aoi.orders.refillActivities();
  Aoi.orders.render();
  Aoi.toast(purged.length ? '已删除活动，并清理 ' + purged.length + ' 位无待处理订单的买家' : '已删除活动', 'success');
};

// 跳转到订单管理并按活动筛选
Aoi.orders.jumpToActivity = function (name) {
  Aoi.nav('view-orders');
  Aoi.orders.refillActivities();
  var f = document.getElementById('fActivity');
  if (f) f.value = name;
  Aoi.orders.render();
};

// 删除 IP：清除其在订单/周边/活动/IP 列表/常用类型中的关联
Aoi.orders.removeIp = async function (ip) {
  if (!(await Aoi.confirm('确定删除 IP「' + ip + '」？相关订单/周边/活动将变为「未分类」'))) return;
  var d = Aoi.orders.ensure();
  Aoi.undo.arm('删除 IP', d);
  d.ips = d.ips.filter(function (x) { return x !== ip; });
  d.orders.forEach(function (o) { if (o.ip === ip) o.ip = ''; });
  d.products.forEach(function (p) { if (p.ip === ip) p.ip = ''; });
  Object.keys(d.activityMeta).forEach(function (a) { if (d.activityMeta[a].ip === ip) d.activityMeta[a].ip = ''; });
  delete d.ipTypes[ip];
  await Aoi.saveTeamData(d);
  Aoi.overview.render();
  Aoi.orders.refillDatalists();
  Aoi.orders.renderActivities();
  Aoi.toast('已删除 IP「' + ip + '」', 'success');
};

// —— 买家（CN）管理 ——

// 订单是否已处理完（已到货且已发货）
Aoi.orders.isOrderDone = function (o) {
  return (o.status || '未到货') === '已到货' && (o.shipped || '未发') === '已发';
};

// 收集去重买家（CN）
Aoi.orders.collectBuyers = function (d) {
  var set = {};
  (d.orders || []).forEach(function (o) { if (o.buyer) set[o.buyer] = 1; });
  return Object.keys(set).sort();
};

// 某买家未处理完的订单数
Aoi.orders.buyerUnfinished = function (d, buyer) {
  return (d.orders || []).filter(function (o) { return o.buyer === buyer && !Aoi.orders.isOrderDone(o); }).length;
};

// 清除买家在所有数据里的引用（不保存）
Aoi.orders.purgeBuyer = function (d, buyer) {
  d.orders = (d.orders || []).filter(function (o) { return o.buyer !== buyer; });
  ['payments', 'notifications', 'transfers'].forEach(function (k) {
    if (Array.isArray(d[k])) d[k] = d[k].filter(function (x) { return x.buyer !== buyer; });
  });
  if (d.addresses && d.addresses[buyer]) delete d.addresses[buyer];
  if (d.memberMeta && d.memberMeta[buyer]) delete d.memberMeta[buyer];
};

// 渲染买家列表（v3.6.0 S1：状态分桶计数 + 圈名点击筛选其订单 + 圈名搜索）
Aoi.orders.renderBuyers = function () {
  var d = Aoi.orders.ensure();
  var tbody = document.getElementById('buyerTbody');
  if (!tbody) return;
  var kwEl = document.getElementById('buyerSearch');
  var kw = kwEl ? kwEl.value.trim().toLowerCase() : '';
  var buyers = Aoi.orders.collectBuyers(d);
  if (kw) buyers = buyers.filter(function (b) { return b.toLowerCase().indexOf(kw) >= 0; });
  tbody.innerHTML = buyers.length ? buyers.map(function (buyer, i) {
    var mine = (d.orders || []).filter(function (o) { return o.buyer === buyer; });
    var bucket = { arrive: 0, toShip: 0, shipped: 0, done: 0 };
    mine.forEach(function (o) {
      var s = Aoi.orders.combinedStatus(o);
      if (s.text === '未到货') bucket.arrive++;
      else if (s.text === '已到货·待发货') bucket.toShip++;
      else if (s.text === '已发货') bucket.shipped++;
      else bucket.done++;
    });
    return '<tr class="border-b border-gray-100 hover:bg-gray-50">'
      + '<td class="px-2 py-2 text-right text-gray-400 select-none">' + (i + 1) + '</td>'
      + '<td class="px-3 py-2 font-medium"><button data-buyer-jump="' + Aoi.escapeHtml(buyer) + '" class="text-blue-600 hover:underline" title="查看该买家的全部订单">' + Aoi.escapeHtml(buyer) + '</button></td>'
      + '<td class="px-3 py-2 text-right">' + mine.length + '</td>'
      + '<td class="px-3 py-2 text-right ' + (bucket.arrive ? 'text-gray-500' : 'text-gray-300') + '">' + bucket.arrive + '</td>'
      + '<td class="px-3 py-2 text-right ' + (bucket.toShip ? 'text-amber-500' : 'text-gray-300') + '">' + bucket.toShip + '</td>'
      + '<td class="px-3 py-2 text-right ' + (bucket.shipped ? 'text-green-600' : 'text-gray-300') + '">' + bucket.shipped + '</td>'
      + '<td class="px-3 py-2 text-right ' + (bucket.done ? 'text-green-700' : 'text-gray-300') + '">' + bucket.done + '</td>'
      + '<td class="px-3 py-2 text-right"><button data-del-buyer="' + Aoi.escapeHtml(buyer) + '" class="text-red-500 hover:underline">删</button></td>'
      + '</tr>';
  }).join('') : '<tr><td colspan="8" class="px-3 py-2 text-gray-400">' + (kw ? '无匹配圈名' : '暂无买家') + '</td></tr>';
};

// 跳转订单管理并按该买家筛选（v3.6.0 S1）
Aoi.orders.jumpToBuyer = function (buyer) {
  Aoi.nav('view-orders');
  var f = document.getElementById('fBuyer');
  if (f) f.value = buyer;
  Aoi.orders.render();
};

// 手动删除买家（CN）
Aoi.orders.removeBuyer = async function (buyer) {
  var d = Aoi.approval.ensure();
  var total = (d.orders || []).filter(function (o) { return o.buyer === buyer; }).length;
  var unfinished = Aoi.orders.buyerUnfinished(d, buyer);
  var warn = unfinished > 0 ? '\n⚠️ 该买家仍有 ' + unfinished + ' 条未处理完的订单！' : '';
  if (!(await Aoi.confirm('确定删除买家「' + buyer + '」？将删除其 ' + total + ' 条订单及交费/地址/通知等记录' + warn, { title: '删除买家', okText: '删除', danger: true }))) return;
  Aoi.undo.arm('删除买家', d);
  Aoi.orders.purgeBuyer(d, buyer);
  await Aoi.saveTeamData(d);
  Aoi.orders.render();
  Aoi.orders.renderBuyers();
  Aoi.orders.refillAllBatchSelects();
  Aoi.overview.render();
  Aoi.toast('已删除买家「' + buyer + '」', 'success');
};

// —— 改圈名申请审核（团员申请 → 团长同意后全局迁移） ——

Aoi.orders.renderCnChanges = function () {
  var d = Aoi.orders.ensure();
  var tbody = document.getElementById('cnChangeTbody');
  if (!tbody) return;
  var rows = (d.cnChanges || []).filter(function (c) { return c.status === '待处理'; })
    .slice().sort(function (a, b) { return (b.date || '') < (a.date || '') ? -1 : 1; });
  tbody.innerHTML = rows.length ? rows.map(function (c, i) {
    return '<tr class="border-b border-gray-100 hover:bg-gray-50">'
      + '<td class="px-2 py-2 text-right text-gray-400 select-none">' + (i + 1) + '</td>'
      + '<td class="px-3 py-2">' + Aoi.escapeHtml(c.oldCn) + '</td>'
      + '<td class="px-3 py-2">' + Aoi.escapeHtml(c.newCn) + '</td>'
      + '<td class="px-3 py-2">' + Aoi.escapeHtml(c.qq || '—') + '</td>'
      + '<td class="px-3 py-2 whitespace-nowrap">'
      + '<button data-cnapprove="' + c.id + '" class="px-2 py-1 btn-primary text-xs rounded mr-1">同意</button>'
      + '<button data-cnreject="' + c.id + '" class="px-2 py-1 bg-red-600 text-white text-xs rounded hover:bg-red-700">驳回</button>'
      + '</td></tr>';
  }).join('') : '<tr><td colspan="5" class="px-3 py-2 text-gray-400">暂无改圈名申请</td></tr>';
};

// 把某买家在所有数据里的引用从 oldCn 迁移到 newCn（不保存）
Aoi.orders.migrateBuyer = function (d, oldCn, newCn) {
  d.orders.forEach(function (o) { if (o.buyer === oldCn) o.buyer = newCn; });
  ['payments', 'notifications', 'transfers'].forEach(function (k) {
    if (Array.isArray(d[k])) d[k].forEach(function (x) { if (x.buyer === oldCn) x.buyer = newCn; });
  });
  if (d.addresses && d.addresses[oldCn] != null) { d.addresses[newCn] = d.addresses[oldCn]; delete d.addresses[oldCn]; }
  if (d.memberMeta && d.memberMeta[oldCn]) { d.memberMeta[newCn] = d.memberMeta[oldCn]; delete d.memberMeta[oldCn]; }
};

Aoi.orders.approveCnChange = async function (id) {
  var d = Aoi.orders.ensure();
  var c = null;
  for (var i = 0; i < (d.cnChanges || []).length; i++) if (d.cnChanges[i].id === id) { c = d.cnChanges[i]; break; }
  if (!c) return;
  if (c.newCn !== c.oldCn && Aoi.orders.collectBuyers(d).indexOf(c.newCn) >= 0) {
    Aoi.toast('新圈名「' + c.newCn + '」已存在，无法合并', 'error'); return;
  }
  if (!(await Aoi.confirm('确认将「' + c.oldCn + '」改名为「' + c.newCn + '」？其订单/交费/地址/QQ 绑定将一并迁移', { title: '同意改圈名', okText: '同意', danger: true }))) return;
  c.status = '已同意';
  Aoi.orders.migrateBuyer(d, c.oldCn, c.newCn);
  await Aoi.saveTeamData(d);
  Aoi.orders.renderCnChanges();
  Aoi.orders.renderBuyers();
  Aoi.orders.render();
  Aoi.overview.render();
  Aoi.toast('已改名：' + c.oldCn + ' → ' + c.newCn, 'success');
};

Aoi.orders.rejectCnChange = async function (id) {
  var d = Aoi.orders.ensure();
  for (var i = 0; i < (d.cnChanges || []).length; i++) if (d.cnChanges[i].id === id) { d.cnChanges[i].status = '已驳回'; break; }
  await Aoi.saveTeamData(d);
  Aoi.orders.renderCnChanges();
  Aoi.toast('已驳回', 'success');
};

document.getElementById('cnChangeTbody').addEventListener('click', function (e) {
  var btn = e.target.closest('button');
  if (!btn) return;
  if (btn.hasAttribute('data-cnapprove')) Aoi.orders.approveCnChange(btn.getAttribute('data-cnapprove'));
  else if (btn.hasAttribute('data-cnreject')) Aoi.orders.rejectCnChange(btn.getAttribute('data-cnreject'));
});

Aoi.orders.setActivityField = async function (name, field, value) {
  var d = Aoi.orders.ensure();
  if (!d.activityMeta[name]) d.activityMeta[name] = {};
  if (field === 'link') value = Aoi.safeUrl(value); // v3.10.0：平台链接仅接受 http/https
  d.activityMeta[name][field] = value;
  await Aoi.saveTeamData(d);
};

// 事件委托：活动字段即时保存 / 删除
document.getElementById('activityTbody').addEventListener('change', function (e) {
  var el = e.target;
  if (!el.hasAttribute('data-activity')) return;
  Aoi.orders.setActivityField(el.getAttribute('data-activity'), el.getAttribute('data-field'), el.value);
});
document.getElementById('activityTbody').addEventListener('click', function (e) {
  var btn = e.target.closest('button[data-remove]');
  if (btn) { Aoi.orders.removeActivity(btn.getAttribute('data-remove')); return; }
  var ex = e.target.closest('button[data-expand]');
  if (ex) { Aoi.orders.toggleActivityExpand(ex.getAttribute('data-expand')); return; }
  var jump = e.target.closest('button[data-jump]');
  if (jump) { Aoi.orders.jumpToActivity(jump.getAttribute('data-jump')); return; }
  var b = e.target.closest('button[data-act-buyers]');
  if (b) { Aoi.orders.openActBuyers(b.getAttribute('data-act-buyers')); return; }
  var syn = e.target.closest('button[data-act-sync]');
  if (syn) { Aoi.orders.syncProductsFromOrders(syn.getAttribute('data-act-sync')); return; }
  var pr = e.target.closest('button[data-act-prune]');
  if (pr) { Aoi.orders.pruneNoOrderProducts(pr.getAttribute('data-act-prune')); return; }
  var es = e.target.closest('button[data-act-exportsummary]');
  if (es) { Aoi.exportSummary(es.getAttribute('data-act-exportsummary')); return; }
  var ap = e.target.closest('button[data-act-addproduct]');
  if (ap) { Aoi.orders.addActProduct(ap); return; }
  var ps = e.target.closest('button[data-psave]');
  if (ps) { Aoi.orders.saveActProduct(ps.getAttribute('data-psave')); return; }
  var pd = e.target.closest('button[data-pdel]');
  if (pd) { Aoi.orders.removeActProduct(pd.getAttribute('data-pdel')); return; }
  var pj = e.target.closest('button[data-pjump]');
  if (pj) {
    var loc = Aoi.orders.findProductById(Aoi.orders.ensure(), pj.getAttribute('data-pjump'));
    if (loc) Aoi.orders.jumpToProduct(loc.activity, loc.product.type, loc.product.model);
    return;
  }
  var pl = e.target.closest('button[data-act-plan]');
  if (pl) { Aoi.limits.openActPlan(pl.getAttribute('data-act-plan')); return; }
  var pe = e.target.closest('button[data-act-planexport]');
  if (pe && window.Aoi.planExport) { Aoi.planExport.exportAll(pe.getAttribute('data-act-planexport')); return; }
  var gp = e.target.closest('button[data-act-genprice]');
  if (gp) { Aoi.orders.showActGenRmb(gp.getAttribute('data-act-genprice')); return; }
  var ep = e.target.closest('button[data-act-exportproducts]');
  if (ep) { Aoi.orders.exportProductList(ep.getAttribute('data-act-exportproducts')); return; }
  var mx = e.target.closest('button[data-act-miniexport]');
  if (mx) { Aoi.orders.exportMiniProgram(mx.getAttribute('data-act-miniexport')); return; }
  var t = e.target.closest('button[data-act-track]');
  if (t) Aoi.orders.openActTrack(t.getAttribute('data-act-track'));
});

// —— 活动购买人信息 / 快递单号弹窗（v1.9.0）——

Aoi.orders.actTarget = null;

// 购买人一行：购买人 + 购买账号（邮箱）+ 送达地址
// 三个输入均支持搜索下拉（datalist）：圈名/邮箱候选取全站已知值，
// 选中已知圈名后自动带出团员端提交过的送达地址（可手改）
Aoi.orders.buyerRowHtml = function (b) {
  b = b || {};
  return '<div class="grid grid-cols-3 gap-2 act-buyer-row">'
    + '<input class="ab-buyer border border-gray-300 rounded px-2 py-1 text-sm" list="abBuyerOptions" placeholder="圈名（可搜索）" oninput="Aoi.orders.autofillBuyerAddress(this)" value="' + Aoi.escapeHtml(b.buyer || '') + '">'
    + '<input class="ab-account border border-gray-300 rounded px-2 py-1 text-sm" list="abAccountOptions" placeholder="邮箱（可搜索）" value="' + Aoi.escapeHtml(b.account || '') + '">'
    + '<input class="ab-address border border-gray-300 rounded px-2 py-1 text-sm" placeholder="送达地址" value="' + Aoi.escapeHtml(b.address || '') + '">'
    + '</div>';
};

// 购买人候选：仅取「以往活动登记过的购买人」（v3.7.0 S3——购买人=代购工作人员，
// 不再混入全部订单 CN / 团员圈名；新人直接空行手输）
Aoi.orders.buyerCandidates = function (d) {
  var set = {};
  Object.keys(d.activityMeta || {}).forEach(function (a) {
    ((d.activityMeta[a] || {}).buyers || []).forEach(function (b) { if (b.buyer) set[b.buyer] = 1; });
  });
  return Object.keys(set).sort();
};

// 购买账号（邮箱）候选：全站既有购买人信息中的账号去重
Aoi.orders.accountCandidates = function (d) {
  var set = {};
  Object.keys(d.activityMeta || {}).forEach(function (a) {
    ((d.activityMeta[a] || {}).buyers || []).forEach(function (b) { if (b.account) set[b.account] = 1; });
  });
  return Object.keys(set).sort();
};

// 某圈名在团员端提交过的送达地址（未登记返回空串）
Aoi.orders.addressFor = function (d, cn) {
  return (cn && d.addresses && d.addresses[cn]) || '';
};

// 圈名输入后自动带出送达地址（地址已填则不覆盖）
Aoi.orders.autofillBuyerAddress = function (input) {
  var row = input.closest ? input.closest('.act-buyer-row') : null;
  if (!row) return;
  var addr = row.querySelector('.ab-address');
  if (!addr || addr.value.trim()) return;
  var a = Aoi.orders.addressFor(Aoi.orders.ensure(), input.value.trim());
  if (a) addr.value = a;
};

// 填充弹窗内三个 datalist 候选（openActBuyers 时调用一次）
Aoi.orders.fillBuyerDatalists = function () {
  var d = Aoi.orders.ensure();
  var bl = document.getElementById('abBuyerOptions');
  if (bl) bl.innerHTML = Aoi.orders.buyerCandidates(d).map(function (cn) {
    return '<option value="' + Aoi.escapeHtml(cn) + '">';
  }).join('');
  var al = document.getElementById('abAccountOptions');
  if (al) al.innerHTML = Aoi.orders.accountCandidates(d).map(function (acc) {
    return '<option value="' + Aoi.escapeHtml(acc) + '">';
  }).join('');
};

Aoi.orders.openActBuyers = function (name) {
  var d = Aoi.orders.ensure();
  var m = d.activityMeta[name] || {};
  Aoi.orders.actTarget = name;
  var title = document.getElementById('actBuyersTitle');
  if (title) title.textContent = '活动：' + name;
  var box = document.getElementById('actBuyerRows');
  if (box) {
    var rows = (m.buyers && m.buyers.length) ? m.buyers : [{}];
    box.innerHTML = rows.map(Aoi.orders.buyerRowHtml).join('');
  }
  Aoi.orders.fillBuyerDatalists();
  Aoi.orders.renderBuyerSyncHint();
  document.getElementById('actBuyersModal').classList.remove('hidden');
};

// 购买人 ↔ 计划账号映射提示（v3.7.0 S3）：购买人按行序对应限购计划的账号 1..N
Aoi.orders.renderBuyerSyncHint = function () {
  var el = document.getElementById('actBuyersSync');
  if (!el) return;
  var name = Aoi.orders.actTarget;
  var d = Aoi.orders.ensure();
  var plan = name && d.limitPlans && d.limitPlans[name];
  var filled = document.querySelectorAll('#actBuyerRows .act-buyer-row').length;
  if (!plan) { el.textContent = '购买人按行序对应购买计划的账号 1..N（该活动暂无购买计划）'; return; }
  var slots = Math.max(plan.accountsCount || 0, (plan.items || []).length);
  el.textContent = '购买人按行序对应计划账号 1..' + slots + '：已填 ' + filled + ' 人 / 计划 ' + slots + ' 个账号'
    + (filled !== slots ? '（数量不一致，可与计划核对）' : '（数量一致）');
};

// 从计划生成购买人行：按计划账号数生成行，已有购买人按行序带入（名称/账号可再改）
Aoi.orders.genBuyersFromPlan = function () {
  var name = Aoi.orders.actTarget;
  if (!name) return;
  var d = Aoi.orders.ensure();
  var plan = d.limitPlans && d.limitPlans[name];
  if (!plan) { Aoi.toast('该活动还没有购买计划——先到「工具 → 限购计划」计算', 'warning'); return; }
  var cur = Aoi.orders.readBuyerRows();
  var slots = Math.max(plan.accountsCount || 0, (plan.items || []).length);
  if (slots < 1) { Aoi.toast('该计划没有可用账号', 'warning'); return; }
  var rows = [];
  for (var i = 0; i < slots; i++) rows.push(cur[i] || {});
  var box = document.getElementById('actBuyerRows');
  if (box) box.innerHTML = rows.map(Aoi.orders.buyerRowHtml).join('');
  Aoi.orders.renderBuyerSyncHint();
  Aoi.toast('已按计划生成 ' + slots + ' 行购买人（账号列请补齐邮箱）', 'success');
};

// 读取弹窗内购买人行（保存 / 从计划带入共用）：圈名为空的行丢弃
Aoi.orders.readBuyerRows = function () {
  var rows = [];
  document.querySelectorAll('#actBuyerRows .act-buyer-row').forEach(function (row) {
    var buyer = row.querySelector('.ab-buyer').value.trim();
    if (!buyer) return;
    rows.push({
      buyer: buyer,
      account: row.querySelector('.ab-account').value.trim(),
      address: row.querySelector('.ab-address').value.trim()
    });
  });
  return rows;
};

Aoi.orders.addBuyerRow = function () {
  var box = document.getElementById('actBuyerRows');
  if (box) box.insertAdjacentHTML('beforeend', Aoi.orders.buyerRowHtml({}));
  Aoi.orders.renderBuyerSyncHint();
};

Aoi.orders.closeActBuyers = function () {
  document.getElementById('actBuyersModal').classList.add('hidden');
  Aoi.orders.actTarget = null;
};

// 保存购买人（v3.7.0 S3 加固）：一个购买人对应一个账号——账号必填、圈名/账号均不得重复
Aoi.orders.saveActBuyers = async function () {
  var name = Aoi.orders.actTarget;
  if (!name) return;
  var rows = Aoi.orders.readBuyerRows();
  var seenBuyer = {}, seenAccount = {};
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (!r.account) { Aoi.toast('第 ' + (i + 1) + ' 位购买人「' + r.buyer + '」未填账号（一人一账号）', 'warning'); return; }
    if (seenBuyer[r.buyer]) { Aoi.toast('购买人「' + r.buyer + '」重复', 'warning'); return; }
    if (seenAccount[r.account]) { Aoi.toast('账号「' + r.account + '」重复（一个账号只对应一位购买人）', 'warning'); return; }
    seenBuyer[r.buyer] = 1;
    seenAccount[r.account] = 1;
  }
  if (!rows.length) { Aoi.toast('请至少填写一位购买人', 'warning'); return; }
  var d = Aoi.orders.ensure();
  if (!d.activityMeta[name]) d.activityMeta[name] = {};
  d.activityMeta[name].buyers = rows;
  await Aoi.saveTeamData(d);
  Aoi.orders.closeActBuyers();
  Aoi.orders.renderActivities();
  Aoi.toast('已保存「' + name + '」购买人信息（' + rows.length + ' 人）', 'success');
};

Aoi.orders.openActTrack = function (name) {
  var d = Aoi.orders.ensure();
  var m = d.activityMeta[name] || {};
  Aoi.orders.actTarget = name;
  var title = document.getElementById('actTrackTitle');
  if (title) title.textContent = '活动：' + name + '（每行一个单号，可随时添加行数）';
  var input = document.getElementById('actTrackInput');
  if (input) input.value = (m.trackings || []).join('\n');
  document.getElementById('actTrackModal').classList.remove('hidden');
};

Aoi.orders.closeActTrack = function () {
  document.getElementById('actTrackModal').classList.add('hidden');
  Aoi.orders.actTarget = null;
};

Aoi.orders.saveActTrack = async function () {
  var name = Aoi.orders.actTarget;
  if (!name) return;
  var d = Aoi.orders.ensure();
  if (!d.activityMeta[name]) d.activityMeta[name] = {};
  var input = document.getElementById('actTrackInput');
  d.activityMeta[name].trackings = (input ? input.value : '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
  await Aoi.saveTeamData(d);
  Aoi.orders.closeActTrack();
  Aoi.orders.renderActivities();
  Aoi.toast('已保存快递单号 ' + d.activityMeta[name].trackings.length + ' 个', 'success');
};

// —— 活动商品管理（v3.6.0 S2 引入；v3.7.0 S2 起展开区承载）——

// 确保活动 meta 结构齐全（products/buyers/trackings 数组化）
Aoi.orders.ensureActMeta = function (d, name) {
  if (!d.activityMeta[name]) d.activityMeta[name] = {};
  var m = d.activityMeta[name];
  if (!Array.isArray(m.products)) m.products = [];
  if (!Array.isArray(m.buyers)) m.buyers = [];
  if (!Array.isArray(m.trackings)) m.trackings = [];
  return m;
};

// 查某活动某 (类型, 型号) 的商品登记（无则 null；团员端展示用）
Aoi.orders.activityProduct = function (activity, type, model) {
  var d = Aoi.orders.ensure();
  var m = d.activityMeta && d.activityMeta[activity];
  if (!m || !Array.isArray(m.products)) return null;
  for (var i = 0; i < m.products.length; i++) {
    if (m.products[i].type === type && m.products[i].model === model) return m.products[i];
  }
  return null;
};

// 商品跳转链接：refUrl 优先，空则回落活动平台链接（再无则空串）
Aoi.orders.productLink = function (activity, p) {
  if (p && p.refUrl) return p.refUrl;
  var d = Aoi.orders.ensure();
  var m = d.activityMeta && d.activityMeta[activity];
  return (m && m.link) || '';
};

// 某 (类型, 型号) 的购买者去重列表（依据订单，按活动筛选）
Aoi.orders.productBuyers = function (activity, type, model) {
  var d = Aoi.orders.ensure();
  var set = {};
  (d.orders || []).forEach(function (o) {
    if (o.activity === activity && o.type === type && o.model === model && o.buyer) set[o.buyer] = 1;
  });
  return Object.keys(set).sort();
};

// —— 商品主档聚合（v3.7.0 S1）：数量/购买人/购买情况一律从订单与限购计划实时聚合，不在商品上存副本 ——

// 单商品聚合：qty 购买件数(Σcount)、buyers 购买者去重、priceAvg 人民币均价(按件加权，无订单价时回落商品登记价)、
// plan 购买情况（有限购计划时按状态累计件数 {pending,bought,failed}；无计划为 null，展示层改用订单到货状态）
Aoi.orders.productStats = function (activity, p) {
  var d = Aoi.orders.ensure();
  var qty = 0, arrived = 0, priceSum = 0, priceN = 0, buyers = {};
  (d.orders || []).forEach(function (o) {
    if (o.activity !== activity || o.type !== p.type || o.model !== p.model) return;
    qty += o.count || 0;
    if ((o.status || '未到货') === '已到货') arrived += (o.count || 0);
    if (o.price != null) { priceSum += o.price * (o.count || 0); priceN += (o.count || 0); }
    if (o.buyer) buyers[o.buyer] = 1;
  });
  var reg = Aoi.orders.activityProduct(activity, p.type, p.model) || {};
  var stats = {
    qty: qty,
    arrived: arrived,
    buyers: Object.keys(buyers).sort(),
    priceAvg: priceN ? Math.round(priceSum / priceN * 100) / 100
      : (p.price != null ? p.price : (reg.price != null ? reg.price : null)),
    plan: null
  };
  var plan = d.limitPlans && d.limitPlans[activity];
  if (plan) {
    var acc = { pending: 0, bought: 0, failed: 0 };
    (plan.items || []).forEach(function (a) {
      (a.items || []).forEach(function (it) {
        if (it.type !== p.type || it.model !== p.model) return;
        var q = it.qty || 0;
        if (it.status === '已购买') acc.bought += q;
        else if (it.status === '购买失败') acc.failed += q;
        else acc.pending += q;
      });
    });
    stats.plan = acc;
  }
  return stats;
};

// 扫描活动订单中「未登记进商品主档」的 (类型,型号) 组合（从订单同步商品的数据源）
Aoi.orders.missingProducts = function (activity) {
  var d = Aoi.orders.ensure();
  var m = d.activityMeta && d.activityMeta[activity];
  var reg = {};
  ((m && m.products) || []).forEach(function (p) { reg[p.type + '|' + p.model] = 1; });
  var map = {};
  (d.orders || []).forEach(function (o) {
    if (o.activity !== activity || !o.type || !o.model) return;
    var key = o.type + '|' + o.model;
    if (reg[key] || map[key]) return;
    map[key] = { type: o.type, model: o.model };
  });
  return Object.keys(map).sort().map(function (k) { return map[k]; });
};

// 统一商品登记入口（活动管理展开区 / 信息录入页 / F9 目录推入共用）：
// type+model 去重；price/priceOrig/currency/limit 为可选扩展字段（v3.7.0，向后兼容）；
// 重复型号：补充缺失字段而非跳过（v3.8.0——目录重复推入时回填参考图/链接/价格/限购）
Aoi.orders.registerProduct = async function (activity, input) {
  input = input || {};
  if (!activity) { Aoi.toast('请先选择活动', 'warning'); return null; }
  var type = (input.type || '').trim(), model = (input.model || '').trim();
  if (!type || !model) { Aoi.toast('请填写制品类型和型号', 'warning'); return null; }
  // v3.10.0：参考图/跳转链接仅接受 http/https（统一写入口，覆盖信息录入/展开区/目录推入三路）
  input.refImage = Aoi.safeUrl(input.refImage);
  input.refUrl = Aoi.safeUrl(input.refUrl);
  var d = Aoi.orders.ensure();
  var m = Aoi.orders.ensureActMeta(d, activity);
  var existing = null;
  for (var i = 0; i < m.products.length; i++) {
    if (m.products[i].type === type && m.products[i].model === model) { existing = m.products[i]; break; }
  }
  if (existing) {
    var filled = [];
    [['refImage', input.refImage], ['refUrl', input.refUrl], ['price', input.price],
     ['priceOrig', input.priceOrig], ['currency', input.currency], ['limit', input.limit],
     ['nameOrig', input.nameOrig]].forEach(function (pair) {
      if ((existing[pair[0]] == null || existing[pair[0]] === '') && pair[1] != null && pair[1] !== '') {
        existing[pair[0]] = pair[1];
        filled.push(pair[0]);
      }
    });
    if (filled.length) {
      await Aoi.saveTeamData(d);
      Aoi.toast('已存在同型号商品「' + type + '-' + model + '」，补充了 ' + filled.join('/'), 'success');
    } else {
      Aoi.toast('已存在同型号商品「' + type + '-' + model + '」，信息完整无需补充', 'info');
    }
    return existing;
  }
  var p = { id: Aoi.genId(), type: type, model: model, refImage: input.refImage || '', refUrl: input.refUrl || '' };
  if (input.price != null && !isNaN(input.price)) p.price = input.price;
  if (input.priceOrig != null && !isNaN(input.priceOrig)) p.priceOrig = input.priceOrig;
  if (input.currency) p.currency = input.currency;
  if (input.limit != null && !isNaN(input.limit)) p.limit = input.limit;
  if (input.nameOrig) p.nameOrig = String(input.nameOrig).trim();
  m.products.push(p);
  await Aoi.saveTeamData(d);
  return p;
};

// 从订单同步商品：把活动订单中未登记的 (类型,型号) 一次性补进商品主档，返回补登数量
Aoi.orders.syncProductsFromOrders = async function (activity) {
  var missing = Aoi.orders.missingProducts(activity);
  if (!missing.length) { Aoi.toast('订单中的商品均已登记', 'info'); return 0; }
  var d = Aoi.orders.ensure();
  var m = Aoi.orders.ensureActMeta(d, activity);
  missing.forEach(function (x) {
    m.products.push({ id: Aoi.genId(), type: x.type, model: x.model, refImage: '', refUrl: '' });
  });
  await Aoi.saveTeamData(d);
  Aoi.orders.renderActivities();
  Aoi.toast('已从订单补登记 ' + missing.length + ' 款商品', 'success');
  return missing.length;
};

// 无订单商品查询（v3.23.0）：主档中「无任何订单 ∧ 不在购买计划 ∧ 未上架橱窗」的商品——
// 订单删改后残留的空卡即属此类；keys 传 'type|model' 数组时只查这些键（订单变动波及面），
// 不传查整个活动。手工预登记商品只要还在计划里就不会命中。
Aoi.orders.noOrderProducts = function (d, activity, keys) {
  var m = d.activityMeta && d.activityMeta[activity];
  if (!m || !m.products || !m.products.length) return [];
  var keySet = null;
  if (keys) { keySet = {}; keys.forEach(function (k) { keySet[k] = 1; }); }
  var hasOrder = {};
  (d.orders || []).forEach(function (o) {
    if (o.activity !== activity) return;
    hasOrder[o.type + '|' + o.model] = 1;
  });
  var inPlan = {};
  var plan = d.limitPlans && d.limitPlans[activity];
  if (plan) (plan.items || []).forEach(function (a) {
    (a.items || []).forEach(function (it) { inPlan[it.type + '|' + it.model] = 1; });
  });
  return m.products.filter(function (p) {
    var k = p.type + '|' + p.model;
    if (keySet && !keySet[k]) return false;
    return !hasOrder[k] && !inPlan[k] && !p.listed;
  });
};

// 把命中 keys 的无订单商品从主档移除，返回清理数量（只改内存，落库由调用方负责）
Aoi.orders.pruneOrphanProducts = function (d, activity, keys) {
  var m = d.activityMeta && d.activityMeta[activity];
  if (!m || !m.products || !m.products.length) return 0;
  var orphans = Aoi.orders.noOrderProducts(d, activity, keys);
  if (!orphans.length) return 0;
  var ids = {};
  orphans.forEach(function (p) { ids[p.id] = 1; });
  m.products = m.products.filter(function (p) { return !ids[p.id]; });
  return orphans.length;
};

// 手动清理：整个活动的全部无订单商品（确认 + 30 秒撤销保护）
Aoi.orders.pruneNoOrderProducts = async function (activity) {
  var d = Aoi.orders.ensure();
  var orphans = Aoi.orders.noOrderProducts(d, activity, null);
  if (!orphans.length) { Aoi.toast('没有可清理的商品（仅计「无订单 且 不在购买计划 且 未上架」的商品）', 'info'); return 0; }
  var names = orphans.slice(0, 5).map(function (p) { return p.type + '-' + p.model; }).join('、');
  if (!(await Aoi.confirm('清理活动「' + activity + '」的 ' + orphans.length + ' 个无订单商品？\n'
    + names + (orphans.length > 5 ? ' 等' : '')
    + '\n仅清理「无订单 且 不在购买计划 且 未上架橱窗」的商品；30 秒内可撤销。',
    { title: '清理无订单商品', okText: '清理', danger: true }))) return 0;
  Aoi.undo.arm('清理无订单商品', d);
  var n = Aoi.orders.pruneOrphanProducts(d, activity, null);
  await Aoi.saveTeamData(d);
  Aoi.orders.renderActivities();
  Aoi.toast('已清理 ' + n + ' 个无订单商品（30 秒内可撤销）', 'success');
  return n;
};

// —— 活动商品展开区（v3.7.0 S2，取代 v3.6.0 商品弹窗）：点击活动名行内展开商品卡片 ——

// 展开状态（活动名 → true；重渲染后保持）
Aoi.orders.expandedActivities = {};

Aoi.orders.toggleActivityExpand = function (name) {
  if (Aoi.orders.expandedActivities[name]) delete Aoi.orders.expandedActivities[name];
  else Aoi.orders.expandedActivities[name] = true;
  Aoi.orders.renderActivities();
};

// 活动商品摘要：登记款数 + 订单聚合件数 + 购买人数（活动行「商品」按钮文案）
Aoi.orders.activityProductSummary = function (name) {
  var d = Aoi.orders.ensure();
  var m = d.activityMeta[name] || {};
  var qty = 0, buyers = {};
  (d.orders || []).forEach(function (o) {
    if (o.activity !== name) return;
    qty += o.count || 0;
    if (o.buyer) buyers[o.buyer] = 1;
  });
  return { count: (m.products || []).length, qty: qty, buyers: Object.keys(buyers).length };
};

// 按 id 在全站活动商品主档中定位商品
Aoi.orders.findProductById = function (d, pid) {
  var names = Object.keys(d.activityMeta || {});
  for (var i = 0; i < names.length; i++) {
    var m = d.activityMeta[names[i]];
    var arr = (m && m.products) || [];
    for (var j = 0; j < arr.length; j++) if (arr[j].id === pid) return { activity: names[i], meta: m, product: arr[j] };
  }
  return null;
};

// 购买情况徽标：有限购计划按状态件数（已购/待购/失败），否则按订单到货件数
Aoi.orders.productStatusBadge = function (activity, p, s) {
  if (s.plan) {
    var parts = [];
    if (s.plan.bought) parts.push('<span class="text-green-600">已购 ' + s.plan.bought + ' 件</span>');
    if (s.plan.pending) parts.push('<span class="text-amber-500">待购 ' + s.plan.pending + ' 件</span>');
    if (s.plan.failed) parts.push('<span class="text-red-500">失败 ' + s.plan.failed + ' 件</span>');
    return parts.join(' / ') || '<span class="text-gray-400">计划待购</span>';
  }
  if (!s.qty) return '<span class="text-gray-400">暂无订单</span>';
  if (s.arrived >= s.qty) return '<span class="text-green-600">已到货</span>';
  return '<span class="text-amber-500">到货 ' + s.arrived + '/' + s.qty + ' 件</span>';
};

// 商品卡片：缩略图 + 元数据行内编辑 + 聚合信息（件数/人数/购买情况）+ 查订单/删除
Aoi.orders.actProductCardHtml = function (activity, p) {
  var s = Aoi.orders.productStats(activity, p);
  var imgId = 'apImg_' + p.id;
  var thumbUrl = Aoi.safeUrl(p.refImage); // v3.10.0：渲染侧兜底旧数据中的危险协议
  var thumb = thumbUrl
    ? '<a href="' + Aoi.escapeHtml(thumbUrl) + '" target="_blank" title="查看大图"><img src="' + Aoi.escapeHtml(thumbUrl) + '" alt="参考图" class="w-14 h-14 object-cover rounded border border-gray-200 shrink-0"></a>'
    : '<span class="w-14 h-14 flex items-center justify-center text-gray-300 text-xs bg-gray-100 rounded border border-gray-100 shrink-0">无图</span>';
  var link = Aoi.safeUrl(Aoi.orders.productLink(activity, p));
  var chips = s.buyers.slice(0, 6).map(function (b) {
    return '<span class="inline-block bg-blue-100 text-blue-700 rounded px-1.5 py-0.5 text-xs">' + Aoi.escapeHtml(b) + '</span>';
  }).join('');
  if (s.buyers.length > 6) chips += '<span class="text-xs text-gray-400">等 ' + s.buyers.length + ' 人</span>';
  return '<div class="border border-gray-200 rounded-lg p-3 bg-white flex flex-col gap-2" data-pcard="' + p.id + '">'
    + '<div class="flex items-start gap-2">'
    + thumb
    + '<div class="flex-1 min-w-0">'
    + '<input data-ptype="' + p.id + '" list="actProductTypeOptions" value="' + Aoi.escapeHtml(p.type) + '" title="制品类型（可修改，下拉选类型库）" class="block w-full text-xs text-gray-500 bg-transparent border-0 border-b border-transparent focus:border-blue-400 p-0">'
    + '<input data-pmodel="' + p.id + '" value="' + Aoi.escapeHtml(p.model) + '" placeholder="型号" class="block w-full font-semibold text-sm bg-transparent border-0 border-b border-transparent focus:border-blue-400 p-0">'
    + (p.nameOrig ? '<div class="text-[11px] text-gray-400 mt-0.5" title="原语言名称">原名：' + Aoi.escapeHtml(p.nameOrig) + '</div>' : '')
    + '<div class="text-xs text-gray-500 mt-0.5">'
    + (s.priceAvg != null ? '参考单价 ¥' + s.priceAvg : '单价未登记')
    + (p.limit != null ? ' · 限购 ' + p.limit : '')
    + (link ? ' · <a href="' + Aoi.escapeHtml(link) + '" target="_blank" class="text-blue-500 hover:underline">购买链接</a>' : '')
    + '</div>'
    + '</div></div>'
    + '<div class="text-xs text-gray-600">已订 <b>' + s.qty + '</b> 件 · ' + s.buyers.length + ' 人 · ' + Aoi.orders.productStatusBadge(activity, p, s) + '</div>'
    + (chips ? '<div class="flex flex-wrap gap-1">' + chips + '</div>' : '')
    + '<div class="grid grid-cols-2 gap-1.5">'
    + '<input data-pprice="' + p.id + '" type="number" step="0.01" value="' + (p.price != null ? p.price : '') + '" placeholder="登记单价¥" class="w-full border border-gray-300 rounded px-2 py-1 text-xs">'
    + '<input data-plimit="' + p.id + '" type="number" step="1" value="' + (p.limit != null ? p.limit : '') + '" placeholder="单账号限购" class="w-full border border-gray-300 rounded px-2 py-1 text-xs">'
    + '<label class="col-span-2 flex items-center gap-1.5 text-xs text-gray-600 select-none"><input type="checkbox" data-plisted="' + p.id + '" ' + (p.listed ? 'checked' : '') + ' class="rounded border-gray-300">上架到 C 端商城橱窗（买家可见并下单，需已登记单价）</label>'
    + '<input id="' + imgId + '" data-img-paste value="' + Aoi.escapeHtml(p.refImage || '') + '" placeholder="参考图 URL" class="col-span-2 w-full border border-gray-300 rounded px-2 py-1 text-xs">'
    + '<input data-purl="' + p.id + '" value="' + Aoi.escapeHtml(p.refUrl || '') + '" placeholder="跳转链接（空=平台链接）" class="col-span-2 w-full border border-gray-300 rounded px-2 py-1 text-xs">'
    + '</div>'
    + '<div class="flex items-center gap-2">'
    + '<button data-psave="' + p.id + '" class="px-3 py-1 btn-primary text-xs font-bold rounded">保存</button>'
    + '<button type="button" onclick="Aoi.img.openPicker(\'' + imgId + '\')" class="px-2 py-1 bg-gray-200 text-gray-700 text-xs font-bold rounded hover:bg-gray-300">图片…</button>'
    + '<button data-pjump="' + p.id + '" class="text-blue-600 hover:underline text-xs whitespace-nowrap">查订单</button>'
    + '<button data-pdel="' + p.id + '" class="ml-auto text-red-500 hover:underline text-xs">删</button>'
    + '</div></div>';
};

// 展开区内容：操作行（查订单/平台链接/单号/计划/同步商品）+ 新增商品表单 + 商品卡片栅格
Aoi.orders.actExpandHtml = function (name, idx) {
  var d = Aoi.orders.ensure();
  var m = Aoi.orders.ensureActMeta(d, name);
  var plan = (d.limitPlans && d.limitPlans[name]) || null;
  var trackings = m.trackings || [];
  var sfx = '_' + idx;
  var head = '<div class="flex flex-wrap items-center gap-2 mb-3">'
    + '<button data-jump="' + Aoi.escapeHtml(name) + '" class="px-3 py-1.5 bg-gray-800 text-white text-xs font-bold rounded hover:bg-gray-900 whitespace-nowrap">查订单</button>'
    + '<input type="text" value="' + Aoi.escapeHtml(m.link || '') + '" placeholder="平台链接" data-activity="' + Aoi.escapeHtml(name) + '" data-field="link" class="w-48 border border-gray-300 rounded px-2 py-1.5 text-sm">'
    + '<button data-act-track="' + Aoi.escapeHtml(name) + '" class="px-2 py-1.5 border rounded text-xs ' + (trackings.length ? 'btn-outline' : 'border-gray-300 text-gray-500 hover:bg-gray-100') + ' whitespace-nowrap">' + (trackings.length ? '单号 ' + trackings.length + ' 个' : '快递单号') + '</button>'
    + '<button data-act-plan="' + Aoi.escapeHtml(name) + '" class="px-2 py-1.5 border rounded text-xs ' + (plan ? 'btn-outline' : 'border-gray-300 text-gray-500 hover:bg-gray-100') + ' whitespace-nowrap">' + (plan ? '计划·' + plan.items.length + '账号' : '购买计划') + '</button>'
    + '<button data-act-planexport="' + Aoi.escapeHtml(name) + '" class="px-2 py-1.5 btn-outline rounded text-xs whitespace-nowrap" title="按已存购买计划导出 xlsx：每个账号一个 Sheet（参考图内嵌 + 外文原名/外币价/件数/外币总价）">导出购买清单表</button>'
    + '<button data-act-genprice="' + Aoi.escapeHtml(name) + '" class="px-2 py-1.5 btn-outline rounded text-xs whitespace-nowrap" title="整个活动批量生成人民币价：商品主档 + 外币订单，公式（汇率/加价）可临时调整">生成人民币价</button>'
    + '<button data-act-exportproducts="' + Aoi.escapeHtml(name) + '" class="px-2 py-1.5 border border-gray-300 rounded text-xs text-gray-600 hover:bg-gray-100 whitespace-nowrap" title="导出该活动商品主档 xlsx（类型/型号/原名/价格/限购/参考图/链接）">导出商品列表</button>'
    + '<button data-act-miniexport="' + Aoi.escapeHtml(name) + '" class="px-2 py-1.5 btn-outline rounded text-xs whitespace-nowrap" title="按小程序模板导出该活动全部商品（说明 6 行 + 表头 + 数据）">导出到小程序</button>'
    + '<button data-act-sync="' + Aoi.escapeHtml(name) + '" class="px-2 py-1.5 border border-gray-300 rounded text-xs text-gray-600 hover:bg-gray-100 whitespace-nowrap">从订单同步商品</button>'
    + '<button data-act-prune="' + Aoi.escapeHtml(name) + '" class="px-2 py-1.5 border border-gray-300 rounded text-xs text-gray-600 hover:bg-gray-100 whitespace-nowrap" title="清理「无订单 且 不在购买计划 且 未上架」的商品主档（订单删改后的残留空卡），30 秒内可撤销">清理无订单商品</button>'
    + '<button data-act-exportsummary="' + Aoi.escapeHtml(name) + '" class="px-2 py-1.5 btn-outline rounded text-xs whitespace-nowrap">导出汇总表</button>'
    + '</div>';
  var form = '<div class="flex flex-wrap items-center gap-2 mb-3">'
    + '<input id="apNewType' + sfx + '" list="actProductTypeOptions" placeholder="制品类型" class="w-28 border border-gray-300 rounded px-2 py-1.5 text-sm">'
    + '<input id="apNewModel' + sfx + '" placeholder="型号" class="w-28 border border-gray-300 rounded px-2 py-1.5 text-sm">'
    + '<input id="apNewPrice' + sfx + '" type="number" step="0.01" placeholder="单价¥（选填）" class="w-28 border border-gray-300 rounded px-2 py-1.5 text-sm">'
    + '<input id="apNewLimit' + sfx + '" type="number" step="1" placeholder="限购（选填）" class="w-24 border border-gray-300 rounded px-2 py-1.5 text-sm">'
    + '<input id="apNewImage' + sfx + '" data-img-paste placeholder="参考图 URL（可上传/粘贴）" class="w-44 border border-gray-300 rounded px-2 py-1.5 text-sm">'
    + '<button type="button" onclick="Aoi.img.openPicker(\'apNewImage' + sfx + '\')" class="px-2 py-1.5 bg-gray-200 text-gray-700 text-xs font-bold rounded hover:bg-gray-300 whitespace-nowrap">图片…</button>'
    + '<input id="apNewUrl' + sfx + '" placeholder="跳转链接（空=平台链接）" class="w-44 border border-gray-300 rounded px-2 py-1.5 text-sm">'
    + '<button data-act-addproduct="' + Aoi.escapeHtml(name) + '" data-suffix="' + sfx + '" class="px-3 py-1.5 btn-primary text-xs font-bold rounded whitespace-nowrap">添加商品</button>'
    + '</div>';
  var cards = m.products.length
    ? '<div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">' + m.products.map(function (p) { return Aoi.orders.actProductCardHtml(name, p); }).join('') + '</div>'
    : '<p class="text-sm text-gray-400 py-2">还没有登记商品——在上方添加，或点「从订单同步商品」把订单里已有的商品补登记进来</p>';
  return head + form + cards;
};

// 商品类型候选 = 制品类型库（展开区新增商品表单的 datalist）
Aoi.orders.refillActProductTypes = function () {
  var d = Aoi.orders.ensure();
  var dl = document.getElementById('actProductTypeOptions');
  if (dl) dl.innerHTML = Object.keys(d.typeMeta).map(function (t) {
    return '<option value="' + Aoi.escapeHtml(t) + '">';
  }).join('');
};

// 展开区新增商品（按钮带 data-act-addproduct=活动名 + data-suffix=行内表单 id 后缀）
Aoi.orders.addActProduct = async function (btn) {
  var activity = btn.getAttribute('data-act-addproduct');
  var sfx = btn.getAttribute('data-suffix') || '';
  var get = function (id) { var el = document.getElementById(id + sfx); return el ? el.value.trim() : ''; };
  var priceRaw = get('apNewPrice');
  var limitRaw = get('apNewLimit');
  var p = await Aoi.orders.registerProduct(activity, {
    type: get('apNewType'), model: get('apNewModel'),
    refImage: get('apNewImage'), refUrl: get('apNewUrl'),
    price: priceRaw === '' ? null : parseFloat(priceRaw),
    limit: limitRaw === '' ? null : parseInt(limitRaw, 10)
  });
  if (!p) return;
  ['apNewType', 'apNewModel', 'apNewPrice', 'apNewLimit', 'apNewImage', 'apNewUrl'].forEach(function (id) {
    var el = document.getElementById(id + sfx); if (el) el.value = '';
  });
  Aoi.orders.renderActivities();
  Aoi.toast('已添加商品 ' + p.type + '-' + p.model, 'success');
};

// 卡内保存：型号/单价/限购/参考图/跳转链接
Aoi.orders.saveActProduct = async function (pid) {
  var d = Aoi.orders.ensure();
  var loc = Aoi.orders.findProductById(d, pid);
  if (!loc) return;
  var p = loc.product;
  var card = document.querySelector('[data-pcard="' + pid + '"]');
  var field = function (sel) { var el = card ? card.querySelector(sel) : null; return el ? el.value.trim() : null; };
  // v3.23.0：制品类型卡内可改——类型与型号先校验（查重按新 type+model）再写回，拒绝时不污染内存数据
  var newType = field('[data-ptype="' + pid + '"]');
  if (newType != null) {
    if (!newType) { Aoi.toast('制品类型不能为空', 'warning'); return; }
  }
  var newModel = field('[data-pmodel="' + pid + '"]');
  if (newModel != null) {
    if (!newModel) { Aoi.toast('型号不能为空', 'warning'); return; }
  }
  var finalType = newType != null ? newType : p.type;
  var finalModel = newModel != null ? newModel : p.model;
  var dup = loc.meta.products.some(function (x) { return x.id !== pid && x.type === finalType && x.model === finalModel; });
  if (dup) { Aoi.toast('已存在同型号商品「' + finalType + '-' + finalModel + '」', 'warning'); return; }
  if (newType != null) p.type = newType;
  if (newModel != null) p.model = newModel;
  var img = document.getElementById('apImg_' + pid);
  if (img) {
    var rawImg = img.value.trim();
    p.refImage = Aoi.safeUrl(rawImg);
    if (rawImg && !p.refImage) Aoi.toast('参考图 URL 不合法（仅支持 http/https），已按空处理', 'warning');
  }
  var url = field('[data-purl="' + pid + '"]');
  if (url != null) {
    p.refUrl = Aoi.safeUrl(url);
    if (url && !p.refUrl) Aoi.toast('跳转链接不合法（仅支持 http/https），已按空处理', 'warning');
  }
  var priceRaw = field('[data-pprice="' + pid + '"]');
  if (priceRaw != null) {
    if (priceRaw === '') delete p.price;
    else { var v = parseFloat(priceRaw); if (isNaN(v)) { Aoi.toast('单价格式不正确', 'warning'); return; } p.price = v; }
  }
  var limitRaw = field('[data-plimit="' + pid + '"]');
  if (limitRaw != null) {
    if (limitRaw === '') delete p.limit;
    else { var l = parseInt(limitRaw, 10); if (isNaN(l)) { Aoi.toast('限购格式不正确', 'warning'); return; } p.limit = l; }
  }
  // F12 C 端橱窗上架开关（缺省未上架；C 端 RPC 按 listed is true 过滤）
  var listed = card ? card.querySelector('[data-plisted="' + pid + '"]') : null;
  if (listed) p.listed = !!listed.checked;
  await Aoi.saveTeamData(d);
  Aoi.orders.renderActivities();
  Aoi.toast('已保存商品 ' + p.type + '-' + p.model, 'success');
};

Aoi.orders.removeActProduct = async function (pid) {
  var d = Aoi.orders.ensure();
  var loc = Aoi.orders.findProductById(d, pid);
  if (!loc) return;
  var p = loc.product;
  if (!(await Aoi.confirm('确定删除商品「' + p.type + '-' + p.model + '」？其参考图与跳转链接将一并移除（订单不受影响）', { title: '删除商品', okText: '删除', danger: true }))) return;
  loc.meta.products = loc.meta.products.filter(function (x) { return x.id !== pid; });
  await Aoi.saveTeamData(d);
  Aoi.orders.renderActivities();
  Aoi.toast('已删除商品', 'success');
};

// —— 活动级导出（v3.15.0 S3/S6）——

// 导出该活动商品主档列表：点下即取当前数据（商品名/原名/价格/限购/参考图/链接天然同步）
Aoi.orders.exportProductList = function (activity) {
  var X = window.XLSX;
  if (!X || !X.utils) { Aoi.toast('表格组件（XLSX）未加载', 'error'); return; }
  var d = Aoi.orders.ensure();
  var ps = ((d.activityMeta || {})[activity] || {}).products || [];
  if (!ps.length) { Aoi.toast('该活动还没有登记商品——可先「从订单同步商品」或手工添加', 'warning'); return; }
  var aoa = [['类型', '型号', '原语言名', '币种', '外币原价', '人民币价', '限购', '参考图', '商品链接']];
  ps.forEach(function (p) {
    var cur = (p.currency && p.currency !== 'cny') ? Aoi.currencySymbol(p.currency) : '¥';
    aoa.push([
      p.type || '', p.model || '', p.nameOrig || '', cur,
      p.priceOrig != null ? p.priceOrig : '',
      p.price != null ? p.price : '',
      p.limit != null ? p.limit : '',
      Aoi.safeUrl(p.refImage) || '', Aoi.safeUrl(p.refUrl) || ''
    ]);
  });
  var ws = X.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 14 }, { wch: 42 }, { wch: 42 }, { wch: 6 }, { wch: 10 }, { wch: 10 }, { wch: 6 }, { wch: 44 }, { wch: 44 }];
  var wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, ws, 'Sheet1');
  var name = activity.replace(/[\\/:*?"<>|]/g, '-') + '-商品列表';
  X.writeFile(wb, name + '.xlsx');
  Aoi.toast('已导出「' + activity + '」商品列表（' + ps.length + ' 件）', 'success');
};

// 导出到小程序（v3.15.0 S6 自 PCO 页迁入，适用所有活动）：模板 = 说明 6 行 + 表头 + 数据（Sheet1）。
// 价格必填：商品缺人民币价时确认后按计算器当前汇率临时换算写入导出表（不改商品数据）；
// 要把价格固化到主档请先用「生成人民币价」。
Aoi.orders.TEMPLATE_NOTES = [
  ['【使用说明】请在电脑或者手机上使用Excel软件编辑，并按照数据格式要求导入谷子商品。'],
  ['【注意事项】本模版的使用说明部分的文字请勿删除。'],
  ['【谷子分类】[选填] 谷子分类，不填则分类为：默认分类'],
  ['【谷子价格】[必填] 谷子的价格，最多只支持2位小数点'],
  ['【谷子库存】[选填] 不填表示不限库存 '],
  ['【是否冻结】[选填] 默认为否，冻结的话表示该谷子暂不可购买']
];
Aoi.orders.TEMPLATE_HEADER = ['谷子分类（选填）', '谷子名称（必填）', '价格（必填）', '库存（选填）', '冻结（选填：是或否）', '采购状态（选填）'];

Aoi.orders.exportMiniProgram = async function (activity) {
  var X = window.XLSX;
  if (!X || !X.utils) { Aoi.toast('表格组件（XLSX）未加载', 'error'); return; }
  var d = Aoi.orders.ensure();
  var ps = ((d.activityMeta || {})[activity] || {}).products || [];
  if (!ps.length) { Aoi.toast('该活动还没有登记商品——可先「从订单同步商品」或手工添加', 'warning'); return; }
  var missing = ps.filter(function (p) { return p.price == null; }).length;
  if (missing && !(await Aoi.confirm(
    '有 ' + missing + ' 件商品缺人民币价（小程序模板价格必填）。\n'
    + '确定 = 按计算器当前汇率临时换算写入导出表（不修改商品数据）；\n'
    + '取消 = 中止导出（可先点「生成人民币价」把价格固化到主档）。',
    { title: '缺人民币价', okText: '临时换算导出' }
  ))) {
    Aoi.toast('已中止导出——可先「生成人民币价」后再导出', 'info');
    return;
  }
  var aoa = Aoi.orders.TEMPLATE_NOTES.slice();
  aoa.push(Aoi.orders.TEMPLATE_HEADER);
  ps.forEach(function (p) {
    var price = p.price;
    if (price == null && p.priceOrig != null) price = Aoi.calc.toRmb(p.priceOrig, p.currency || 'jpy');
    aoa.push([p.type || '', p.model || p.nameOrig || '', price != null ? price : '', '', '', '备货中']);
  });
  var ws = X.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 18 }, { wch: 46 }, { wch: 10 }, { wch: 8 }, { wch: 8 }, { wch: 12 }];
  var wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, ws, 'Sheet1');
  var name = activity.replace(/[\\/:*?"<>|]/g, '-') + '-小程序商品导入表';
  X.writeFile(wb, name + '.xlsx');
  Aoi.toast('已导出「' + activity + '」小程序商品表（' + ps.length + ' 件' + (missing ? '，其中 ' + missing + ' 件按当前汇率临时换算' : '') + '）', 'success');
};

// 依据商品筛选购买者：跳订单管理，按活动 + 型号过滤
Aoi.orders.jumpToProduct = function (activity, type, model) {
  Aoi.nav('view-orders');
  Aoi.orders.refillActivities();
  var set = function (id, v) { var el = document.getElementById(id); if (el) el.value = v; };
  set('fBuyer', '');
  set('fActivity', activity);
  set('fModel', model);
  Aoi.orders.render();
  Aoi.toast('已按商品「' + type + '-' + model + '」筛选购买者', 'info');
};

document.getElementById('buyerTbody').addEventListener('click', function (e) {
  var jump = e.target.closest('button[data-buyer-jump]');
  if (jump) { Aoi.orders.jumpToBuyer(jump.getAttribute('data-buyer-jump')); return; }
  var btn = e.target.closest('button[data-del-buyer]');
  if (btn) Aoi.orders.removeBuyer(btn.getAttribute('data-del-buyer'));
});

// 事件委托：订单行「编辑」按钮 + 型号「商品详情」按钮（v3.16.0）
document.getElementById('orderTbody').addEventListener('click', function (e) {
  var btn = e.target.closest('button[data-edit]');
  if (btn) Aoi.orders.openEdit(btn.getAttribute('data-edit'));
  var pd = e.target.closest('button[data-product]');
  if (pd) Aoi.orders.openProduct(pd.getAttribute('data-product'));
});

// Esc 关闭商品详情弹窗（v3.16.0）
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape' && !document.getElementById('productModal').classList.contains('hidden')) Aoi.orders.closeProduct();
});

// 事件委托：表头点击排序（v3.6.2）
var orderThead = document.querySelector('#orderTable thead');
if (orderThead) orderThead.addEventListener('click', function (e) {
  var th = e.target.closest('th[data-sort]');
  if (th) Aoi.orders.setSort(th.getAttribute('data-sort'));
});

// —— 分级选择：IP → 活动（按 IP 过滤）、类型（线路分组 + 搜索） ——

Aoi.orders.ROUTES = ['常规二次元线路', '一般线路发送', '大件类', '名贵类', '未分类'];

Aoi.orders.ipOptions = function (cur) {
  var d = Aoi.orders.ensure();
  var ips = Aoi.orders.collectIps(d);
  if (cur && ips.indexOf(cur) < 0) ips.push(cur);
  return '<option value="">（未分类）</option>' + ips.map(function (ip) {
    return '<option value="' + Aoi.escapeHtml(ip) + '"' + (ip === cur ? ' selected' : '') + '>' + Aoi.escapeHtml(ip) + '</option>';
  }).join('');
};

Aoi.orders.activitiesByIp = function (ip) {
  var d = Aoi.orders.ensure();
  return d.activities.filter(function (a) {
    var m = d.activityMeta[a] || {};
    return (m.ip || '') === ip;
  });
};

// IP 常用类型优先，其余兜底
Aoi.orders.typesByIp = function (ip) {
  var d = Aoi.orders.ensure();
  var all = Object.keys(d.typeMeta);
  var common = (d.ipTypes && d.ipTypes[ip]) || [];
  var seen = {}, result = [];
  common.forEach(function (t) { if (d.typeMeta[t] && !seen[t]) { seen[t] = 1; result.push(t); } });
  all.forEach(function (t) { if (!seen[t]) result.push(t); });
  return result;
};

Aoi.orders.typeRoute = function (type) {
  var d = Aoi.orders.ensure();
  var m = d.typeMeta[type];
  return (m && m.route) ? m.route : '未分类';
};

// IP 输入变化 → 刷新活动 select + 类型面板
Aoi.orders.onIpChange = function (ipId) {
  var typeId = ipId === 'oIp' ? 'oType' : 'pType';
  if (ipId === 'oIp') Aoi.orders.refillActivitySelect();
  var panel = document.getElementById(typeId + 'Panel');
  if (panel && !panel.classList.contains('hidden')) Aoi.orders.renderTypePanel(typeId);
};

Aoi.orders.refillActivitySelect = function () {
  var ip = (document.getElementById('oIp') || {}).value.trim();
  var dl = document.getElementById('oActivityOptions');
  if (!dl) return;
  var acts = ip ? Aoi.orders.activitiesByIp(ip) : [];
  dl.innerHTML = acts.map(function (a) {
    return '<option value="' + Aoi.escapeHtml(a) + '">';
  }).join('');
};

// —— 类型选择面板：显式 × 关闭，点空白不关闭 ——

Aoi.orders.toggleTypePanel = function (typeId) {
  var panel = document.getElementById(typeId + 'Panel');
  if (!panel) return;
  if (!panel.classList.contains('hidden')) { Aoi.orders.closeTypePanel(typeId); return; }
  ['oType', 'pType'].forEach(function (id) { if (id !== typeId) Aoi.orders.closeTypePanel(id); });
  var routeSel = document.getElementById(typeId + 'NewRoute');
  if (routeSel && !routeSel.options.length) routeSel.innerHTML = Aoi.orders.routeOptions();
  Aoi.orders.renderTypePanel(typeId);
  panel.classList.remove('hidden');
};

Aoi.orders.closeTypePanel = function (typeId) {
  var panel = document.getElementById(typeId + 'Panel');
  if (panel) panel.classList.add('hidden');
};

Aoi.orders.filterTypePanel = function (typeId) {
  Aoi.orders.renderTypePanel(typeId);
};

Aoi.orders.renderTypePanel = function (typeId) {
  var list = document.getElementById(typeId + 'List');
  if (!list) return;
  var ipId = typeId === 'oType' ? 'oIp' : 'pIp';
  var ip = (document.getElementById(ipId) || {}).value.trim();
  var kwEl = document.getElementById(typeId + 'Search');
  var kw = kwEl ? kwEl.value.trim().toLowerCase() : '';
  var types = ip ? Aoi.orders.typesByIp(ip) : Object.keys(Aoi.orders.ensure().typeMeta);
  if (kw) types = types.filter(function (t) { return t.toLowerCase().indexOf(kw) >= 0; });
  var groups = {};
  types.forEach(function (t) { var r = Aoi.orders.typeRoute(t); if (!groups[r]) groups[r] = []; groups[r].push(t); });
  var html = '';
  Aoi.orders.ROUTES.forEach(function (route, idx) {
    if (!groups[route] || !groups[route].length) return;
    html += '<div class="text-xs font-bold text-gray-400 px-2 mt-2 mb-1 cursor-pointer select-none" onclick="Aoi.orders.toggleTypeGroup(\'' + typeId + '\',' + idx + ')">▾ ' + Aoi.escapeHtml(route) + '</div>';
    html += '<div id="typeGroup_' + typeId + '_' + idx + '" class="flex flex-wrap gap-1 px-2">';
    groups[route].forEach(function (t) {
      html += '<button class="px-2 py-1 bg-gray-100 hover:bg-blue-100 rounded text-sm" data-input="' + typeId + '" data-type="' + Aoi.escapeHtml(t) + '">' + Aoi.escapeHtml(t) + '</button>';
    });
    html += '</div>';
  });
  list.innerHTML = html || '<div class="px-2 py-2 text-sm text-gray-400">无匹配类型</div>';
};

// 折叠/展开类型面板的某一大类（按线路分组）
Aoi.orders.toggleTypeGroup = function (typeId, idx) {
  var el = document.getElementById('typeGroup_' + typeId + '_' + idx);
  if (el) el.classList.toggle('hidden');
};

// 事件委托：点类型 chip → 填入 input 并关闭
document.addEventListener('click', function (e) {
  var chip = e.target.closest('button[data-type]');
  if (!chip) return;
  var input = document.getElementById(chip.getAttribute('data-input'));
  if (input) input.value = chip.getAttribute('data-type');
  Aoi.orders.closeTypePanel(chip.getAttribute('data-input'));
});

// —— 类型管理：线路标签 + 按 IP 常用类型 ——

Aoi.orders.routeOptions = function (cur) {
  return Aoi.orders.ROUTES.map(function (r) {
    return '<option value="' + r + '"' + (r === cur ? ' selected' : '') + '>' + r + '</option>';
  }).join('');
};

Aoi.orders.renderTypes = function () {
  var d = Aoi.orders.ensure();
  var kwEl = document.getElementById('typeSearch');
  var kw = kwEl ? kwEl.value.trim().toLowerCase() : '';
  var types = Object.keys(d.typeMeta);
  if (kw) types = types.filter(function (t) {
    return t.toLowerCase().indexOf(kw) >= 0 || Aoi.orders.typeRoute(t).toLowerCase().indexOf(kw) >= 0;
  });

  var groups = {};
  types.forEach(function (t) { var r = Aoi.orders.typeRoute(t); if (!groups[r]) groups[r] = []; groups[r].push(t); });

  var box = document.getElementById('typeGroups');
  if (box) {
    var html = '';
    var idx = 0;
    Aoi.orders.ROUTES.forEach(function (route) {
      var list = groups[route];
      if (!list || !list.length) return;
      html += '<div class="mt-3"><div class="flex items-center gap-1 text-xs font-bold text-gray-500 cursor-pointer select-none" data-tgroup="' + idx + '">▾ ' + Aoi.escapeHtml(route) + ' <span class="text-gray-300">(' + list.length + ')</span></div>';
      html += '<div id="typeGroup_' + idx + '" class="mt-1 border border-gray-100 rounded divide-y divide-gray-100">';
      list.forEach(function (t) {
        var m = d.typeMeta[t];
        html += '<div class="flex items-center justify-between px-3 py-2">'
          + '<span class="text-sm font-semibold">' + Aoi.escapeHtml(t) + '</span>'
          + '<div class="flex items-center gap-2">'
          + '<select data-type="' + Aoi.escapeHtml(t) + '" data-field="route" class="border border-gray-300 rounded px-2 py-1 text-xs">' + Aoi.orders.routeOptions(m.route) + '</select>'
          + '<button data-remove-type="' + Aoi.escapeHtml(t) + '" class="text-red-500 hover:underline text-xs">删</button>'
          + '</div></div>';
      });
      html += '</div></div>';
      idx++;
    });
    box.innerHTML = html || '<div class="text-sm text-gray-400 py-2">无匹配类型</div>';
  }
  var ipSel = document.getElementById('typeIpSel');
  if (ipSel) {
    var ips = Aoi.orders.collectIps(d);
    var cur = ipSel.value;
    ipSel.innerHTML = '<option value="">选择 IP…</option>' + ips.map(function (ip) {
      return '<option value="' + Aoi.escapeHtml(ip) + '">' + Aoi.escapeHtml(ip) + '</option>';
    }).join('');
    if (cur && ips.indexOf(cur) >= 0) ipSel.value = cur;
  }
  Aoi.orders.renderTypeIp();
};

Aoi.orders.renderTypeIp = function () {
  var ip = document.getElementById('typeIpSel').value;
  var box = document.getElementById('typeIpBox');
  if (!box) return;
  if (!ip) { box.innerHTML = '<div class="text-gray-400 text-sm">先选择 IP</div>'; return; }
  var kwEl = document.getElementById('typeIpSearch');
  var kw = kwEl ? kwEl.value.trim().toLowerCase() : '';
  var d = Aoi.orders.ensure();
  var common = d.ipTypes[ip] || [];
  var set = {}; common.forEach(function (t) { set[t] = 1; });
  var types = Object.keys(d.typeMeta);
  if (kw) types = types.filter(function (t) { return t.toLowerCase().indexOf(kw) >= 0; });
  box.innerHTML = types.map(function (t) {
    var on = set[t] ? ' checked' : '';
    return '<label class="inline-flex items-center gap-1 mr-3 mb-2 text-sm cursor-pointer"><input type="checkbox" data-iptype="' + Aoi.escapeHtml(t) + '"' + on + '>' + Aoi.escapeHtml(t) + '</label>';
  }).join('') || '<div class="text-gray-400 text-sm">无匹配类型</div>';
};

// 按关键词过滤常用类型勾选
Aoi.orders.filterTypeIp = function () {
  Aoi.orders.renderTypeIp();
};

Aoi.orders.toggleTypeIp = async function (type) {
  var ip = document.getElementById('typeIpSel').value;
  if (!ip) return;
  var d = Aoi.orders.ensure();
  if (!d.ipTypes[ip]) d.ipTypes[ip] = [];
  var i = d.ipTypes[ip].indexOf(type);
  if (i >= 0) d.ipTypes[ip].splice(i, 1); else d.ipTypes[ip].push(type);
  await Aoi.saveTeamData(d);
};

Aoi.orders.addType = async function () {
  var nameEl = document.getElementById('newType');
  var name = nameEl.value.trim();
  var route = document.getElementById('newTypeRoute').value;
  if (!name) { Aoi.toast('请输入类型名称', 'warning'); return; }
  var d = Aoi.orders.ensure();
  if (d.typeMeta[name]) { Aoi.toast('该类型已存在', 'warning'); return; }
  d.typeMeta[name] = { route: route };
  await Aoi.saveTeamData(d);
  nameEl.value = '';
  Aoi.orders.renderTypes();
  Aoi.toast('已新增类型 ' + name, 'success');
};

// 类型面板内快捷新建：输入名称 + 选线路，即建即选（v1.8.0）
Aoi.orders.quickAddType = async function (typeId) {
  var nameEl = document.getElementById(typeId + 'NewName');
  var routeEl = document.getElementById(typeId + 'NewRoute');
  var name = nameEl ? nameEl.value.trim() : '';
  if (!name) { Aoi.toast('请输入类型名称', 'warning'); return; }
  var d = Aoi.orders.ensure();
  if (!d.typeMeta[name]) {
    d.typeMeta[name] = { route: routeEl ? routeEl.value : '未分类' };
    await Aoi.saveTeamData(d);
    Aoi.orders.renderTypes();
  }
  var input = document.getElementById(typeId);
  if (input) input.value = name;
  if (nameEl) nameEl.value = '';
  Aoi.orders.closeTypePanel(typeId);
  Aoi.toast('已新建类型 ' + name, 'success');
};

Aoi.orders.removeType = async function (name) {
  if (!(await Aoi.confirm('确定删除类型「' + name + '」？'))) return;
  var d = Aoi.orders.ensure();
  Aoi.undo.arm('删除类型', d);
  delete d.typeMeta[name];
  Object.keys(d.ipTypes).forEach(function (ip) {
    d.ipTypes[ip] = d.ipTypes[ip].filter(function (t) { return t !== name; });
  });
  await Aoi.saveTeamData(d);
  Aoi.orders.renderTypes();
  Aoi.toast('已删除类型', 'success');
};

Aoi.orders.setTypeRoute = async function (name, route) {
  var d = Aoi.orders.ensure();
  if (!d.typeMeta[name]) return;
  d.typeMeta[name].route = route;
  await Aoi.saveTeamData(d);
};

// 事件委托：类型字段即时保存 / 删除 / 分组折叠 / 常用类型勾选
document.getElementById('typeGroups').addEventListener('change', function (e) {
  var el = e.target;
  if (!el.hasAttribute('data-type')) return;
  Aoi.orders.setTypeRoute(el.getAttribute('data-type'), el.value);
});
document.getElementById('typeGroups').addEventListener('click', function (e) {
  var btn = e.target.closest('button[data-remove-type]');
  if (btn) { Aoi.orders.removeType(btn.getAttribute('data-remove-type')); return; }
  var grp = e.target.closest('[data-tgroup]');
  if (grp) {
    var g = document.getElementById('typeGroup_' + grp.getAttribute('data-tgroup'));
    if (g) g.classList.toggle('hidden');
  }
});
document.getElementById('typeIpBox').addEventListener('change', function (e) {
  var el = e.target;
  if (!el.hasAttribute('data-iptype')) return;
  Aoi.orders.toggleTypeIp(el.getAttribute('data-iptype'));
});
