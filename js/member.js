// Aoi-system — safe compatibility helpers for authenticated member portal.

window.Aoi = window.Aoi || {};

var Aoi = window.Aoi;

Aoi.member = Aoi.member || {};

Aoi.member.state = Aoi.member.state || { key: null, cn: null, teamName: null, updatedAt: null };



Aoi.member.ensure = function () {
  var d = Aoi.orders.ensure();
  if (!Array.isArray(d.announcements)) d.announcements = [];
  Aoi.approval.ensure();
  Aoi.notify.ensure();
  return d;
};

Aoi.member.mask = function (s) {
  s = String(s || '');
  if (s.length <= 4) return '***';
  return s.slice(0, 2) + '****' + s.slice(-2);
};

Aoi.member.renderAnnounce = function () {
  var d = Aoi.orders.ensure();
  var list = (d.announcements || []).slice().sort(function (a, b) {
    return (b.date || '').localeCompare(a.date || '');
  });
  var ul = document.getElementById('memberAnnounce');
  ul.innerHTML = list.length ? list.map(function (a) {
    return '<li class="border-b border-gray-100 py-2">'
      + '<p class="text-sm whitespace-pre-wrap">' + Aoi.escapeHtml(a.text) + '</p>'
      + '<p class="text-xs text-gray-400 mt-1">' + Aoi.escapeHtml(a.date || '') + '</p>'
      + '</li>';
  }).join('') : '<li class="text-sm text-gray-400 py-2">暂无公告</li>';
};

Aoi.member.renderFees = function (cn) {
  var d = Aoi.orders.ensure();
  var myBatches = {};
  var myCounts = {};
  d.orders.forEach(function (o) {
    if (o.buyer !== cn || !o.batchId) return;
    if (!myBatches[o.batchId]) {
      var b = Aoi.intl.getBatch(o.batchId);
      if (b) myBatches[o.batchId] = b;
    }
    myCounts[o.batchId] = (myCounts[o.batchId] || 0) + (o.count || 0);
  });

  var ids = Object.keys(myBatches).sort(function (a, b) {
    return (myBatches[a].date || '') < (myBatches[b].date || '') ? -1 : 1;
  });

  var tbody = document.getElementById('memberFeeTbody');
  tbody.innerHTML = ids.length ? ids.map(function (batchId, i) {
    var batch = myBatches[batchId];
    var rec = Aoi.approval.getRecord(batchId, cn);
    var items = Aoi.intl.buildItems(batch);
    var totals = Aoi.intl.buyerTotals(batchId, items);
    var fee = (rec && rec.intlFee != null) ? rec.intlFee : (totals[cn] || 0);
    var status = rec ? rec.status : '待交';
    var receipt = rec ? rec.receipt : null;

    var action;
    if (status !== '已交') {
      action = '<input id="receipt_' + batchId + '" type="text" data-img-paste placeholder="付款凭证 URL（可上传/粘贴）" class="w-40 border border-gray-300 rounded px-2 py-1 text-xs">'
        + '<button type="button" data-imgpicker="receipt_' + batchId + '" class="ml-2 px-2 py-1 bg-gray-200 text-gray-700 text-xs font-bold rounded hover:bg-gray-300">图片…</button>'
        + '<button data-batch="' + batchId + '" class="ml-2 px-3 py-1 btn-primary text-xs rounded">提交凭证</button>';
    } else if (receipt && Aoi.safeUrl(receipt)) {
      action = '<a href="' + Aoi.escapeHtml(Aoi.safeUrl(receipt)) + '" target="_blank" class="text-blue-500 hover:underline text-xs">查看凭证</a>';
    } else {
      action = '<span class="text-gray-400 text-xs">已交</span>';
    }

    return '<tr class="border-b border-gray-100">'
      + '<td data-label="序号" class="px-2 py-2 text-right text-gray-400 select-none">' + (i + 1) + '</td>'
      + '<td data-label="到货日期" class="px-3 py-2">' + Aoi.escapeHtml(batch.date || '') + '</td>'
      + '<td data-label="我的件数" class="px-3 py-2 text-right">' + (myCounts[batchId] || 0) + ' 件</td>'
      + '<td data-label="应付国际费" class="px-3 py-2 text-right font-semibold">¥' + fee.toFixed(2) + '</td>'
      + '<td data-label="状态" class="px-3 py-2">' + Aoi.approval.statusBadge(status) + '</td>'
      + '<td data-label="操作" class="px-3 py-2">' + action + '</td>'
      + '</tr>';
  }).join('') : '<tr><td colspan="6" class="px-3 py-2 text-gray-400">暂无到货批次（该圈名还没有已到货的订单）</td></tr>';

  var stat = document.getElementById('memberFeeStat');
  if (stat) stat.textContent = ids.length ? '共 ' + ids.length + ' 个到货批次' : '';
};

Aoi.member.progressChain = function (o, cn) {
  var rec = o.batchId ? Aoi.approval.getRecord(o.batchId, cn) : null;
  var payStatus = rec ? rec.status : '待交';
  var pay = { t: '交费', on: payStatus === '已交', cls: '' };
  if (payStatus === '待审核') pay.cls = 'text-amber-500';
  else if (payStatus === '已驳回') pay.cls = 'text-red-500';
  else if (payStatus === '待交') pay.cls = 'text-gray-400';
  var steps = [
    { t: '排单', on: true },
    { t: '到货', on: o.status === '已到货' },
    pay,
    { t: '发货', on: (o.shipped || '未发') === '已发' },
    { t: '收货', on: !!o.received }
  ];
  return steps.map(function (s) {
    return '<span class="' + (s.on ? 'text-green-600' : (s.cls || 'text-gray-300')) + ' whitespace-nowrap">'
      + (s.on ? '●' : '○') + s.t + '</span>';
  }).join('<span class="text-gray-200 mx-0.5">›</span>');
};

Aoi.member.renderOrders = function (cn) {
  var d = Aoi.orders.ensure();
  var rows = d.orders.filter(function (o) { return o.buyer === cn; });
  var tbody = document.getElementById('memberOrderTbody');
  tbody.innerHTML = rows.length ? rows.map(function (o, i) {
    var sum = (o.price != null) ? o.price * o.count : 0;
    var priceCell = (o.price != null) ? '¥' + o.price.toFixed(2) : '<span class="text-amber-500">待生成</span>';
    if (o.currency && o.currency !== 'cny' && o.priceOrig != null) {
      priceCell += '<br><span class="text-xs text-gray-400">' + Aoi.orders.origText(o) + '</span>';
    }
    var shipped = (o.shipped || '未发') === '已发';
    var confirm;
    if (shipped && !o.received) {
      confirm = '<button data-order="' + o.id + '" class="px-2 py-1 btn-primary text-xs rounded">确认收货</button>';
    } else if (o.received) {
      confirm = '<span class="text-green-600 text-xs">已确认</span>';
    } else {
      confirm = '<span class="text-gray-400 text-xs">未发货</span>';
    }
    var tracking = o.tracking || '—';
    // v3.6.0 S2：参考列——命中商品登记显示参考图缩略图 + 商品链接（跳转链接空则回落活动平台链接）
    var prod = Aoi.orders.activityProduct(o.activity, o.type, o.model);
    var link = Aoi.safeUrl(Aoi.orders.productLink(o.activity, prod)); // v3.10.0：协议白名单兜底
    var refImg = prod ? Aoi.safeUrl(prod.refImage) : '';
    var ref = '';
    if (refImg) {
      ref += '<a href="' + Aoi.escapeHtml(refImg) + '" target="_blank" class="mr-1" title="查看参考图">'
        + '<img src="' + Aoi.escapeHtml(refImg) + '" alt="参考图" class="w-9 h-9 object-cover rounded border border-gray-200 align-middle inline-block"></a>';
    }
    if (link) {
      ref += '<a href="' + Aoi.escapeHtml(link) + '" target="_blank" class="text-blue-500 hover:underline text-xs whitespace-nowrap">' + (prod && prod.refUrl ? '商品链接' : '平台链接') + '</a>';
    }
    if (!ref) ref = '<span class="text-gray-300 text-xs">—</span>';
    return '<tr class="border-b border-gray-100">'
      + '<td data-label="序号" class="px-2 py-2 text-right text-gray-400 select-none">' + (i + 1) + '</td>'
      + '<td data-label="活动" class="px-3 py-2">' + Aoi.escapeHtml(o.activity) + '</td>'
      + '<td data-label="制品" class="px-3 py-2">' + Aoi.escapeHtml(o.type + ' - ' + o.model) + '</td>'
      + '<td data-label="参考" class="px-3 py-2 whitespace-nowrap">' + ref + '</td>'
      + '<td data-label="单价" class="px-3 py-2 text-right">' + priceCell + '</td>'
      + '<td data-label="数量" class="px-3 py-2 text-right">' + o.count + '</td>'
      + '<td data-label="小计" class="px-3 py-2 text-right">' + ((o.price != null) ? sum.toFixed(2) : '—') + '</td>'
      + '<td data-label="批次" class="px-3 py-2">' + Aoi.escapeHtml(o.batchId ? Aoi.orders.batchDate(o.batchId) : '—') + '</td>'
      + '<td data-label="进度" class="px-3 py-2 text-xs whitespace-nowrap">' + Aoi.member.progressChain(o, cn) + '</td>'
      + '<td data-label="快递单号" class="px-3 py-2">' + Aoi.escapeHtml(tracking) + '</td>'
      + '<td data-label="收货" class="px-3 py-2">' + confirm + '</td>'
      + '</tr>';
  }).join('') : '<tr><td colspan="11" class="px-3 py-2 text-gray-400">没有找到该圈名的订单，请确认 CN 是否正确</td></tr>';
};

Aoi.member.address = function (cn) {
  var d = Aoi.orders.ensure();
  return (d.addresses && d.addresses[cn]) || '';
};

Aoi.member.renderAddress = function (cn) {
  var addr = Aoi.member.address(cn);
  var status = document.getElementById('memberAddrStatus');
  if (status) status.textContent = addr ? '已保存（回执）：' + Aoi.member.mask(addr) : '未填写';
};

