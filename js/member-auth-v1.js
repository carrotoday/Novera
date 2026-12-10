// Aoi-system — independent member account API (Phase 1 scaffold).
// This module intentionally does not replace js/member.js yet.
// It is loaded only after the database migration is applied and the UI is wired in a later phase.
window.Aoi = window.Aoi || {};
Aoi.memberAuth = Aoi.memberAuth || {};

Aoi.memberAuth.signup = async function (email, password) {
  email = String(email || '').trim();
  if (!email || !/^\S+@\S+\.\S+$/.test(email)) throw new Error('请输入有效邮箱');
  if (!password || String(password).length < 10) throw new Error('密码至少需要 10 位');
  var result = await Aoi.db.auth.signUp({ email: email, password: password });
  if (result.error) throw new Error(result.error.message || '注册失败');
  return {
    user: result.data && result.data.user,
    needsEmailConfirmation: !(result.data && result.data.session)
  };
};

Aoi.memberAuth.login = async function (email, password) {
  var result = await Aoi.db.auth.signInWithPassword({
    email: String(email || '').trim(),
    password: String(password || '')
  });
  if (result.error) throw new Error(result.error.message || '登录失败');
  return Aoi.memberAuth.getStatus();
};

Aoi.memberAuth.claimInvite = async function (inviteCode) {
  var session = await Aoi.db.auth.getSession();
  if (session.error) throw new Error(session.error.message || '读取登录状态失败');
  if (!session.data || !session.data.session) throw new Error('请先登录团员账号，再领取邀请');
  var result = await Aoi.db.rpc('member_claim_invite', { p_invite_code: String(inviteCode || '').trim() });
  if (result.error) throw new Error(result.error.message || '邀请领取失败');
  return result.data;
};

Aoi.memberAuth.getStatus = async function () {
  var result = await Aoi.db.rpc('member_get_my_status');
  if (result.error) throw new Error(result.error.message || '读取团员审核状态失败');
  return result.data;
};

Aoi.memberAuth.logout = async function () {
  var result = await Aoi.db.auth.signOut();
  if (result.error) throw new Error(result.error.message || '退出失败');
  return true;
};
