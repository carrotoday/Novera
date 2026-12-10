// Aoi-system — authenticated member data API (multi-team).
window.Aoi = window.Aoi || {};
Aoi.memberAuthData = Aoi.memberAuthData || {};

Aoi.memberAuthData.loadMyData = async function (teamId) {
  if (!teamId) throw new Error('请先选择要进入的团队');

  var sessionResult = await Aoi.db.auth.getSession();
  if (sessionResult.error) throw new Error(sessionResult.error.message || '读取登录状态失败');
  if (!sessionResult.data || !sessionResult.data.session) throw new Error('请先登录团员账号');

  var result = await Aoi.db.rpc('member_get_my_data', {
    p_team_id: teamId
  });

  if (result.error) throw new Error(result.error.message || '读取个人订单失败');
  if (!result.data || !result.data.data) throw new Error('个人数据返回格式不正确');
  if (result.data.teamId !== teamId) throw new Error('服务器返回的团队与当前选择不一致');

  return result.data;
};
