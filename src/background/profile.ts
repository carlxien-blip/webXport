// Profile = 用户给「这个 Chrome」起的店铺名，**纯 opt-in**。
//
// 只有真要在同平台隔离多个店（每店一个 Chrome profile / 一套登录态）的用户才需要
// 起名。绝大多数单店用户永远不设——这时 profile 为空，脚本无归属，MCP 不做任何
// 过滤，所有脚本都可见。
//
// 关键：身份 = 用户输入的名字本身（id === label）。所以换电脑 / 重装扩展后，只要
// 重新输入同一个店名，旧脚本的 ownerProfileId 立刻对得上——身份可重建，不靠任何
// 系统自动生成的随机串。
//
// 旧版本曾经每个 Chrome 自动生成一个随机 id 当隔离钥匙，导致 storage 一清空（换
// 未打包目录 / 重装）就换钥匙、旧脚本全失配。这一版彻底去掉自动生成。

const LABEL_KEY = 'webxport.profile.label.v1';

export interface ProfileInfo {
  /** 用户起的店名；没起名时为空串。id === label。 */
  id: string;
  label: string;
}

/** 没起名 → { id: '', label: '' }。起了名 → id 和 label 都等于那个名字。 */
export async function getProfile(): Promise<ProfileInfo> {
  const out = await chrome.storage.local.get(LABEL_KEY);
  const label = ((out[LABEL_KEY] as string | undefined) ?? '').trim();
  return { id: label, label };
}

/** 传空串 = 取消命名（变回无 profile 状态）。 */
export async function setProfileLabel(label: string): Promise<void> {
  const trimmed = label.trim().slice(0, 40);
  await chrome.storage.local.set({ [LABEL_KEY]: trimmed });
}
