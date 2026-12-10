// Aoi-system — authenticated member write API (multi-team).
// Every operation is a narrow RPC. Never write a full team_data blob.
window.Aoi = window.Aoi || {};
Aoi.memberAuthWrites = Aoi.memberAuthWrites || {};

Aoi.memberAuthWrites._call = async function (name, args) {
  if (!args || !args.p_team_id) throw new Error('缺少团队信息，请重新选择团队');

  var sessionResult = await Aoi.db.auth.getSession();
  if (sessionResult.error) throw new Error(sessionResult.error.message || '读取登录状态失败');
  if (!sessionResult.data || !sessionResult.data.session) throw new Error('请先登录团员账号');

  var result = await Aoi.db.rpc(name, args);
  if (result.error) throw new Error(result.error.message || '提交失败');
  return result.data;
};

Aoi.memberAuthWrites.submitReceipt = function (teamId, cn, scopeKey, batchId, receiptUrl) {
  var safe = Aoi.safeUrl ? Aoi.safeUrl(receiptUrl) : String(receiptUrl || '').trim();
  if (!safe || !/^https?:\/\//i.test(safe)) return Promise.reject(new Error('凭证必须是 http / https 链接'));
  return Aoi.memberAuthWrites._call('member_submit_receipt', {
    p_team_id: teamId,
    p_cn: cn,
    p_scope_key: scopeKey,
    p_batch_id: batchId,
    p_receipt_url: safe
  });
};

Aoi.memberAuthWrites.confirmReceived = function (teamId, orderId, cn, scopeKey) {
  return Aoi.memberAuthWrites._call('member_confirm_received', {
    p_team_id: teamId,
    p_order_id: orderId,
    p_cn: cn,
    p_scope_key: scopeKey
  });
};

Aoi.memberAuthWrites.submitAddress = function (teamId, cn, scopeKey, address) {
  return Aoi.memberAuthWrites._call('member_submit_address', {
    p_team_id: teamId,
    p_cn: cn,
    p_scope_key: scopeKey,
    p_address: address
  });
};
