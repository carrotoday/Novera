// Aoi-system — authenticated member portal (Phase 4).
// Read-only portal: all data is fetched through member_get_my_data(), which
// filters rows on the server. No legacy member-key writes are exposed here.
window.Aoi = window.Aoi || {};
Aoi.memberAuthPortal = {};

Aoi.memberAuthPortal._escape = function (value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
    return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
  });
};

Aoi.memberAuthPortal._date = function (batchId, batches) {
  var batch = (batches || []).find(function (b) { return b.id === batchId; });
  return batch && batch.date ? batch.date : '—';
};

Aoi.memberAuthPortal._paymentStatus = function (batchId, buyers, payments, scopeKey) {
  var statuses = buyers.map(function (buyer) {
    var record = (payments || []).find(function (item) {
      return item.batchId === batchId && item.buyer === buyer && (item.scopeKey || '') === (scopeKey || '');
    });
    return record ? record.status : '待交';
  });
  if (!statuses.length) return '待交';
  if (statuses.every(function (status) { return status === '已交'; })) return '已交';
  if (statuses.some(function (status) { return status === '已驳回'; })) return '已驳回';
  if (statuses.some(function (status) { return status === '待审核'; })) return '待审核';
  return '待交';
};

Aoi.memberAuthPortal.renderAnnouncements = function (data) {
  var ul = document.getElementById('memberAnnounce');
  var list = (data.announcements || []).slice().sort(function (a, b) {
    return String(b.date || '').localeCompare(String(a.date || ''));
  });
  ul.innerHTML = list.length ? list.map(function (a) {
    return '<li class="border-b border-gray-100 py-2"><p class="text-sm whitespace-pre-wrap">'
      + Aoi.memberAuthPortal._escape(a.text) + '</p><p class="text-xs text-gray-400 mt-1">'
      + Aoi.memberAuthPortal._escape(a.date || '') + '</p></li>';
  }).join('') : '<li class="text-sm text-gray-400 py-2">暂无公告</li>';
};

Aoi.memberAuthPortal.renderFees = function (data, cns) {
  var orders = data.orders || [], batches = data.batches || [], payments = data.payments || [], groups = {};
  orders.forEach(function (order) {
    if (!order.batchId || cns.indexOf(order.buyer) < 0) return;
    var scopeKey = order.activity || '';
    var key = JSON.stringify([order.batchId, scopeKey]);
    if (!groups[key]) groups[key] = { batchId: order.batchId, scopeKey: scopeKey, orders: [] };
    groups[key].orders.push(order);
  });
  var groupKeys = Object.keys(groups).sort(function (left, right) {
    var a = groups[left], b = groups[right];
    var dateA = Aoi.memberAuthPortal._date(a.batchId, batches);
    var dateB = Aoi.memberAuthPortal._date(b.batchId, batches);
    return dateA === dateB ? (a.scopeKey < b.scopeKey ? -1 : 1) : dateA.localeCompare(dateB);
  });
  var rows = groupKeys.map(function (key, index) {
    var group = groups[key], batchId = group.batchId, scopeKey = group.scopeKey, mine = group.orders;
    var buyers = Array.from(new Set(mine.map(function (order) { return order.buyer; })));
    var count = mine.reduce(function (sum, order) { return sum + (Number(order.count) || 0); }, 0);
    var fee = 0, feeKnown = buyers.length > 0;
    buyers.forEach(function (buyer) {
      var record = payments.find(function (item) { return item.batchId === batchId && item.buyer === buyer && (item.scopeKey || '') === (scopeKey || ''); });
      if (!record || record.intlFee == null || !Number.isFinite(Number(record.intlFee))) feeKnown = false;
      else fee += Number(record.intlFee);
    });
    var status = Aoi.memberAuthPortal._paymentStatus(batchId, buyers, payments, scopeKey);
    return '<tr class="border-b border-gray-100">'
      + '<td data-label="序号" class="px-2 py-2 text-right text-gray-400">' + (index + 1) + '</td>'
      + '<td data-label="到货批次" class="px-3 py-2">' + Aoi.memberAuthPortal._escape(Aoi.memberAuthPortal._date(batchId, batches)) + '</td>'
      + '<td data-label="团期" class="px-3 py-2">' + Aoi.memberAuthPortal._escape(scopeKey) + '</td>'
      + '<td data-label="我的件数" class="px-3 py-2 text-right">' + count + ' 件</td>'
      + '<td data-label="应付国际费" class="px-3 py-2 text-right font-semibold">' + (feeKnown ? '¥' + fee.toFixed(2) : '待团长核算') + '</td>'
      + '<td data-label="状态" class="px-3 py-2">' + Aoi.approval.statusBadge(status) + '</td>'
      + '<td data-label="操作" class="px-3 py-2 text-xs text-gray-400">请在上方选择对应团期 / CN 提交凭证</td></tr>';
  });
  rows.sort(function (x, y) { return x.scopeKey === y.scopeKey ? 0 : (x.scopeKey < y.scopeKey ? -1 : 1); });
  document.getElementById('memberFeeTbody').innerHTML = rows.length ? rows.join('')
    : '<tr><td colspan="7" class="px-3 py-2 text-gray-400">暂无到货批次</td></tr>';
  var stat = document.getElementById('memberFeeStat');
  if (stat) stat.textContent = rows.length ? '共 ' + rows.length + ' 个批次 / 团期账目' : '';
};

Aoi.memberAuthPortal.renderOrders = function (data) {
  var orders = (data.orders || []).slice().sort(function (a, b) {
    return String(a.date || '').localeCompare(String(b.date || ''));
  });
  var batches = data.batches || [];
  var payments = data.payments || [];
  var tbody = document.getElementById('memberOrderTbody');
  tbody.innerHTML = orders.length ? orders.map(function (o, i) {
    var price = o.price != null ? Number(o.price) : null;
    var count = Number(o.count) || 0;
    var subtotal = price == null ? '—' : '¥' + (price * count).toFixed(2);
    var priceText = price == null ? '待生成' : '¥' + price.toFixed(2);
    if (o.currency && o.currency !== 'cny' && o.priceOrig != null) {
      priceText += '<br><span class="text-xs text-gray-400">' + Aoi.memberAuthPortal._escape(o.priceOrig) + ' ' + Aoi.memberAuthPortal._escape(o.currency) + '</span>';
    }
    var payment = Aoi.memberAuthPortal._paymentStatus(o.batchId, [o.buyer], payments, o.activity);
    var shipped = (o.shipped || '未发') === '已发';
    var steps = [
      ['排单', true], ['到货', o.status === '已到货'], ['交费', payment === '已交'],
      ['发货', shipped], ['收货', !!o.received]
    ];
    var progress = steps.map(function (step) {
      var cls = step[1] ? 'text-green-600' : 'text-gray-300';
      if (step[0] === '交费' && payment === '待审核') cls = 'text-amber-500';
      if (step[0] === '交费' && payment === '已驳回') cls = 'text-red-500';
      return '<span class="' + cls + ' whitespace-nowrap">' + (step[1] ? '●' : '○') + step[0] + '</span>';
    }).join('<span class="text-gray-200 mx-0.5">›</span>');
    var receive = o.received ? '<span class="text-green-600 text-xs">已确认</span>'
      : shipped ? '<button type="button" data-member-receive="' + Aoi.memberAuthPortal._escape(o.id) + '" data-cn="' + Aoi.memberAuthPortal._escape(o.buyer) + '" data-scope="' + Aoi.memberAuthPortal._escape(o.activity) + '" class="px-2 py-1 rounded bg-blue-600 text-white text-xs">确认收货</button>'
        : '<span class="text-gray-400 text-xs">未发货</span>'; 
    return '<tr class="border-b border-gray-100">'
      + '<td data-label="序号" class="px-2 py-2 text-right text-gray-400">' + (i + 1) + '</td>'
      + '<td data-label="活动" class="px-3 py-2">' + Aoi.memberAuthPortal._escape(o.activity || '') + '</td>'
      + '<td data-label="制品" class="px-3 py-2">' + Aoi.memberAuthPortal._escape((o.type || '') + ' - ' + (o.model || '')) + '</td>'
      + '<td data-label="参考" class="px-3 py-2 text-gray-300">—</td>'
      + '<td data-label="单价" class="px-3 py-2 text-right">' + priceText + '</td>'
      + '<td data-label="数量" class="px-3 py-2 text-right">' + count + '</td>'
      + '<td data-label="小计" class="px-3 py-2 text-right">' + subtotal + '</td>'
      + '<td data-label="到货批次" class="px-3 py-2">' + Aoi.memberAuthPortal._escape(Aoi.memberAuthPortal._date(o.batchId, batches)) + '</td>'
      + '<td data-label="进度" class="px-3 py-2 text-xs whitespace-nowrap">' + progress + '</td>'
      + '<td data-label="快递单号" class="px-3 py-2">' + Aoi.memberAuthPortal._escape(o.tracking || '—') + '</td>'
      + '<td data-label="收货" class="px-3 py-2">' + receive + '</td></tr>';
  }).join('') : '<tr><td colspan="11" class="px-3 py-2 text-gray-400">当前账号没有匹配的订单</td></tr>';
};

Aoi.memberAuthPortal._bindings = [];
Aoi.memberAuthPortal._data = {};
Aoi.memberAuthPortal._teamId = null;
Aoi.memberAuthPortal._memberships = [];
Aoi.memberAuthPortal._loadSequence = 0;

Aoi.memberAuthPortal._clearTeamView = function () {
  Aoi.memberAuthPortal._data = {};
  Aoi.memberAuthPortal._bindings = [];
  Aoi.state.data = {};
  if (Aoi.member) {
    Aoi.member.state = {
      key: null,
      cn: null,
      teamName: null,
      teamId: null,
      authMode: true,
      bindings: []
    };
  }

  [
    'memberAnnounce', 'memberFeeTbody', 'memberOrderTbody'
  ].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.innerHTML = '';
  });

  [
    'memberFeeStat', 'memberCnLabel', 'memberTransferStatus',
    'memberWriteStatus'
  ].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.textContent = '';
  });

  [
    'memberWriteReceipt', 'memberWriteAddress', 'memberAuthTransferReason'
  ].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.value = '';
  });

  [
    'memberWriteBinding', 'memberWriteBatch', 'memberTransferWarehouse'
  ].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.innerHTML = '<option value="">请先选择团队</option>';
  });

  var name = document.getElementById('memberTeamName');
  if (name) name.textContent = '';
};

Aoi.memberAuthPortal._applyResult = function (result) {
  var data = result.data || {};
  var bindings = result.bindings || [];
  var cns = Array.from(new Set(bindings.map(function (b) {
    return b.cn;
  }).filter(Boolean)));

  Aoi.state.data = data;
  Aoi.member.ensure();
  Aoi.member.state = {
    key: null,
    cn: cns.join('、'),
    teamName: result.name || '团员中心',
    authMode: true,
    bindings: bindings,
    teamId: result.teamId
  };

  document.getElementById('memberTeamName').textContent = result.name || '团员中心';
  document.getElementById('memberCnLabel').textContent = '已绑定：' +
    bindings.map(function (b) { return b.scopeKey + ' · ' + b.cn; }).join('；');

  Aoi.memberAuthPortal.populateWriteControls(data, bindings);
  Aoi.memberAuthPortal.renderAnnouncements(data);
  Aoi.memberAuthPortal.renderFees(data, cns);
  Aoi.memberAuthPortal.renderOrders(data);

  var picker = document.getElementById('memberTeamSelect');
  if (picker) picker.value = result.teamId;
  var status = document.getElementById('memberTeamStatus');
  if (status) status.textContent = '当前团队：' + (result.name || '团员中心');
};

Aoi.memberAuthPortal.selectTeam = async function (teamId) {
  var membership = Aoi.memberAuthPortal._memberships.find(function (m) {
    return m.teamId === teamId && m.status === 'approved';
  });
  if (!membership) {
    Aoi.toast('该团队尚未审核通过，不能进入。', 'warning');
    return;
  }

  var sequence = ++Aoi.memberAuthPortal._loadSequence;
  Aoi.memberAuthPortal._teamId = teamId;
  Aoi.memberAuthPortal._clearTeamView();

  var status = document.getElementById('memberTeamStatus');
  if (status) status.textContent = '正在安全加载 ' + (membership.teamName || '所选团队') + ' 的数据…';

  try {
    Aoi.showLoading('正在安全加载团队数据…');
    var result = await Aoi.memberAuthData.loadMyData(teamId);
    if (sequence !== Aoi.memberAuthPortal._loadSequence) return;
    if (result.teamId !== teamId) throw new Error('服务器返回的团队不匹配，已停止显示数据。');

    Aoi.memberAuthPortal._applyResult(result);

    var board = document.getElementById('member-board');
    board.classList.remove('hidden');
    document.getElementById('member-entry').classList.add('hidden');
    Aoi.showScreen('screen-member');
  } catch (e) {
    if (sequence === Aoi.memberAuthPortal._loadSequence) {
      Aoi.memberAuthPortal._clearTeamView();
      if (status) status.textContent = e.message || '加载团队数据失败';
      Aoi.toast(e.message || '加载团队数据失败', 'error');
    }
  } finally {
    Aoi.hideLoading();
  }
};

Aoi.memberAuthPortal._selectedBinding = function () {
  var select = document.getElementById('memberWriteBinding');
  var index = select ? Number(select.value) : -1;
  return Number.isInteger(index) && index >= 0 ? Aoi.memberAuthPortal._bindings[index] || null : null;
};

Aoi.memberAuthPortal.populateWriteControls = function (data, bindings) {
  Aoi.memberAuthPortal._data = data || {};
  Aoi.memberAuthPortal._bindings = bindings || [];
  var bindingSelect = document.getElementById('memberWriteBinding');
  var batchSelect = document.getElementById('memberWriteBatch');
  if (!bindingSelect || !batchSelect) return;
  bindingSelect.innerHTML = Aoi.memberAuthPortal._bindings.map(function (b, i) {
    return '<option value="' + i + '">' + Aoi.memberAuthPortal._escape(b.scopeKey + ' · ' + b.cn) + '</option>';
  }).join('');
  if (!Aoi.memberAuthPortal._bindings.length) {
    bindingSelect.innerHTML = '<option value="">暂无可用绑定</option>';
    batchSelect.innerHTML = '<option value="">暂无批次</option>';
    return;
  }
  Aoi.memberAuthPortal.populateBatches();
  Aoi.memberAuthPortal.populateTransferWarehouses();
};

Aoi.memberAuthPortal.populateBatches = function () {
  var binding = Aoi.memberAuthPortal._selectedBinding();
  var select = document.getElementById('memberWriteBatch');
  if (!select) return;
  if (!binding) { select.innerHTML = '<option value="">暂无批次</option>'; return; }
  var ids = Array.from(new Set((Aoi.memberAuthPortal._data.orders || []).filter(function (o) {
    return o.buyer === binding.cn && o.activity === binding.scopeKey && o.batchId;
  }).map(function (o) { return String(o.batchId); })));
  ids.sort(function (a, b) {
    return Aoi.memberAuthPortal._date(a, Aoi.memberAuthPortal._data.batches || []).localeCompare(Aoi.memberAuthPortal._date(b, Aoi.memberAuthPortal._data.batches || []));
  });
  select.innerHTML = ids.length ? ids.map(function (id) {
    return '<option value="' + Aoi.memberAuthPortal._escape(id) + '">' + Aoi.memberAuthPortal._escape(Aoi.memberAuthPortal._date(id, Aoi.memberAuthPortal._data.batches || [])) + '</option>';
  }).join('') : '<option value="">该团期暂无到货批次</option>';
};

Aoi.memberAuthPortal.populateTransferWarehouses = async function () {
  var binding = Aoi.memberAuthPortal._selectedBinding();
  var select = document.getElementById('memberTransferWarehouse');
  var teamId = Aoi.memberAuthPortal._teamId;
  if (!select) return;
  if (!binding || !teamId) {
    select.innerHTML = '<option value="">暂无可用囤货地</option>';
    return;
  }

  var selectedTeam = teamId;
  select.innerHTML = '<option value="">正在加载…</option>';

  try {
    var result = await Aoi.db.rpc('member_get_transfer_options', {
      p_team_id: teamId,
      p_cn: binding.cn,
      p_scope_key: binding.scopeKey
    });
    if (selectedTeam !== Aoi.memberAuthPortal._teamId) return;
    if (result.error) throw new Error(result.error.message || '加载失败');

    var rows = result.data || [];
    select.innerHTML = rows.length
      ? '<option value="">请选择目标囤货地</option>' + rows.map(function (w) {
          return '<option value="' + Aoi.memberAuthPortal._escape(w.id) + '">' +
            Aoi.memberAuthPortal._escape(w.name) + '</option>';
        }).join('')
      : '<option value="">团长尚未设置可用囤货地</option>';
  } catch (e) {
    if (selectedTeam === Aoi.memberAuthPortal._teamId) {
      select.innerHTML = '<option value="">加载失败：' +
        Aoi.memberAuthPortal._escape(e.message) + '</option>';
    }
  }
};

Aoi.memberAuthPortal.submitTransferRequest = async function () {
  var binding = Aoi.memberAuthPortal._selectedBinding();
  var teamId = Aoi.memberAuthPortal._teamId;
  var batchId = document.getElementById('memberWriteBatch').value;
  var warehouseId = document.getElementById('memberTransferWarehouse').value;
  var reason = document.getElementById('memberAuthTransferReason').value.trim();

  if (!teamId || !binding || !batchId || !warehouseId) {
    Aoi.toast('请选择团队、团期 / CN、批次和目标囤货地', 'warning');
    return;
  }

  var button = document.getElementById('memberTransferRequestBtn');
  button.disabled = true;
  try {
    var result = await Aoi.db.rpc('member_submit_transfer_request', {
      p_team_id: teamId,
      p_cn: binding.cn,
      p_scope_key: binding.scopeKey,
      p_batch_id: batchId,
      p_warehouse_id: warehouseId,
      p_reason: reason
    });
    if (result.error) throw new Error(result.error.message || '提交失败');
    if (teamId !== Aoi.memberAuthPortal._teamId) return;

    document.getElementById('memberAuthTransferReason').value = '';
    document.getElementById('memberTransferStatus').textContent = '换仓申请已提交，等待团长审核。';
    Aoi.toast('换仓申请已提交', 'success');
  } catch (e) {
    if (teamId === Aoi.memberAuthPortal._teamId) Aoi.toast(e.message || '提交换仓申请失败', 'error');
  } finally {
    if (teamId === Aoi.memberAuthPortal._teamId) button.disabled = false;
  }
};

Aoi.memberAuthPortal.reload = async function () {
  var teamId = Aoi.memberAuthPortal._teamId;
  if (!teamId) throw new Error('请先选择团队');

  var sequence = ++Aoi.memberAuthPortal._loadSequence;
  var result = await Aoi.memberAuthData.loadMyData(teamId);

  if (sequence !== Aoi.memberAuthPortal._loadSequence) return;
  if (result.teamId !== teamId || teamId !== Aoi.memberAuthPortal._teamId) {
    throw new Error('团队状态已变化，请重新选择团队');
  }

  Aoi.memberAuthPortal._applyResult(result);
};

Aoi.memberAuthPortal.submitReceipt = async function () {
  var teamId = Aoi.memberAuthPortal._teamId;
  var binding = Aoi.memberAuthPortal._selectedBinding();
  var batch = document.getElementById('memberWriteBatch').value;
  var url = document.getElementById('memberWriteReceipt').value.trim();

  if (!teamId || !binding || !batch || !url) {
    Aoi.toast('请选择团队、团期 / CN、批次并填写凭证链接', 'warning');
    return;
  }

  var button = document.getElementById('memberWriteReceiptBtn');
  button.disabled = true;
  try {
    await Aoi.memberAuthWrites.submitReceipt(teamId, binding.cn, binding.scopeKey, batch, url);
    if (teamId !== Aoi.memberAuthPortal._teamId) return;
    document.getElementById('memberWriteReceipt').value = '';
    Aoi.toast('付款凭证已提交，等待团长审核', 'success');
    await Aoi.memberAuthPortal.reload();
  } catch (e) {
    if (teamId === Aoi.memberAuthPortal._teamId) Aoi.toast(e.message || '提交付款凭证失败', 'error');
  } finally {
    if (teamId === Aoi.memberAuthPortal._teamId) button.disabled = false;
  }
};

Aoi.memberAuthPortal.confirmReceived = async function (orderId, cn, scopeKey, button) {
  var teamId = Aoi.memberAuthPortal._teamId;
  if (!teamId) {
    Aoi.toast('当前没有选择团队，请重新进入团员中心', 'warning');
    return;
  }
  if (!(await Aoi.confirm('确认已经收到这笔订单吗？', { title: '确认收货' }))) return;
  if (teamId !== Aoi.memberAuthPortal._teamId) return;
  if (button) button.disabled = true;

  try {
    await Aoi.memberAuthWrites.confirmReceived(teamId, orderId, cn, scopeKey);
    if (teamId !== Aoi.memberAuthPortal._teamId) return;
    Aoi.toast('已确认收货', 'success');
    await Aoi.memberAuthPortal.reload();
  } catch (e) {
    if (teamId === Aoi.memberAuthPortal._teamId) {
      Aoi.toast(e.message || '确认收货失败', 'error');
    }
  } finally {
    if (teamId === Aoi.memberAuthPortal._teamId && button) button.disabled = false;
  }
};

Aoi.memberAuthPortal.submitAddress = async function () {
  var teamId = Aoi.memberAuthPortal._teamId;
  var binding = Aoi.memberAuthPortal._selectedBinding();
  var address = document.getElementById('memberWriteAddress').value.trim();

  if (!teamId || !binding || !address) {
    Aoi.toast('请选择团队、团期 / CN 并填写收件地址', 'warning');
    return;
  }

  var button = document.getElementById('memberWriteAddressBtn');
  button.disabled = true;
  try {
    await Aoi.memberAuthWrites.submitAddress(teamId, binding.cn, binding.scopeKey, address);
    if (teamId !== Aoi.memberAuthPortal._teamId) return;
    document.getElementById('memberWriteAddress').value = '';
    document.getElementById('memberWriteStatus').textContent =
      '地址申请已提交，团长审核通过后才会更新地址簿。';
    Aoi.toast('地址申请已提交，等待团长审核', 'success');
  } catch (e) {
    if (teamId === Aoi.memberAuthPortal._teamId) Aoi.toast(e.message || '地址申请提交失败', 'error');
  } finally {
    if (teamId === Aoi.memberAuthPortal._teamId) button.disabled = false;
  }
};

Aoi.memberAuthPortal.enter = async function (teamId) {
  try {
    Aoi.showLoading('正在读取团队权限…');

    var status = await Aoi.memberAuth.getStatus();
    var memberships = Array.isArray(status.memberships) ? status.memberships : [];
    var approved = memberships.filter(function (m) {
      return m.status === 'approved' && m.teamId;
    });

    Aoi.memberAuthPortal._memberships = approved;

    if (!approved.length) {
      throw new Error('目前没有审核通过的团队，请联系团长确认申请状态。');
    }

    var pickerCard = document.getElementById('memberTeamPickerCard');
    var picker = document.getElementById('memberTeamSelect');
    if (picker) {
      picker.innerHTML = approved.map(function (m) {
        return '<option value="' + Aoi.memberAuthPortal._escape(m.teamId) + '">' +
          Aoi.memberAuthPortal._escape(m.teamName || '未命名团队') + '</option>';
      }).join('');
    }
    if (pickerCard) pickerCard.classList.remove('hidden');

    var target = teamId || Aoi.memberAuthPortal._teamId;
    if (!target || !approved.some(function (m) { return m.teamId === target; })) {
      target = approved.length === 1 ? approved[0].teamId : null;
    }

    var board = document.getElementById('member-board');
    document.getElementById('member-entry').classList.add('hidden');
    board.classList.remove('hidden');
    Aoi.showScreen('screen-member');

    if (target) {
      await Aoi.memberAuthPortal.selectTeam(target);
    } else {
      Aoi.memberAuthPortal._teamId = null;
      Aoi.memberAuthPortal._clearTeamView();
      var statusEl = document.getElementById('memberTeamStatus');
      if (statusEl) statusEl.textContent = '该账号加入了多个团队，请在上方选择要进入的团队。';
    }
  } catch (e) {
    Aoi.toast(e.message || '加载团员中心失败', 'error');
  } finally {
    Aoi.hideLoading();
  }
};

Aoi.memberAuthPortal.logout = async function () {
  try {
    await Aoi.memberAuth.logout();
  } catch (e) {
    Aoi.toast(e.message || '退出失败', 'error');
    return;
  }

  Aoi.memberAuthPortal._loadSequence++;
  Aoi.memberAuthPortal._teamId = null;
  Aoi.memberAuthPortal._memberships = [];
  Aoi.memberAuthPortal._clearTeamView();
  Aoi.member.state = { key: null, cn: null, teamName: null, teamId: null };

  var board = document.getElementById('member-board');
  if (board) board.classList.add('hidden');
  var pickerCard = document.getElementById('memberTeamPickerCard');
  if (pickerCard) pickerCard.classList.add('hidden');

  document.getElementById('member-entry').classList.remove('hidden');
  Aoi.memberAuthUI.open();
};


// Phase 5 member write controls. Delegated handlers survive portal re-renders.
(function () {
  var teamSelect = document.getElementById('memberTeamSelect');
  if (teamSelect) teamSelect.addEventListener('change', function () {
    Aoi.memberAuthPortal.selectTeam(teamSelect.value);
  });
  var bindingSelect = document.getElementById('memberWriteBinding');
  if (bindingSelect) bindingSelect.addEventListener('change', function () { Aoi.memberAuthPortal.populateBatches(); Aoi.memberAuthPortal.populateTransferWarehouses(); });
  var receiptButton = document.getElementById('memberWriteReceiptBtn');
  if (receiptButton) receiptButton.addEventListener('click', function () { Aoi.memberAuthPortal.submitReceipt(); });
  var addressButton = document.getElementById('memberWriteAddressBtn');
  if (addressButton) addressButton.addEventListener('click', function () { Aoi.memberAuthPortal.submitAddress(); });
  var transferButton = document.getElementById('memberTransferRequestBtn');
  if (transferButton) transferButton.addEventListener('click', function () { Aoi.memberAuthPortal.submitTransferRequest(); });
  var orderBody = document.getElementById('memberOrderTbody');
  if (orderBody) orderBody.addEventListener('click', function (event) {
    var button = event.target.closest('button[data-member-receive]');
    if (!button) return;
    Aoi.memberAuthPortal.confirmReceived(
      button.getAttribute('data-member-receive'), button.getAttribute('data-cn'),
      button.getAttribute('data-scope'), button
    );
  });
})();

