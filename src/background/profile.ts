// 每个 Chrome Profile 装一份扩展，chrome.storage.local 天然是 per-Profile 的，
// 所以下面这个 instanceId 就唯一标识"这个 Profile 上的这份扩展"。
// 用户可改的 label（"店2 小红书" 之类）让 UI 一眼能看出当前 Profile 是哪家店。
//
// 用途：录脚本时盖在 Script.ownerProfileId / ownerProfileLabel 上 → 云同步
// 后其他 Profile 拉到这条脚本也能显示「这是店2录的」，避免在错的 Profile
// 跑错店。

const ID_KEY = 'webxport.profile.id.v1';
const LABEL_KEY = 'webxport.profile.label.v1';

function shortRandomId(): string {
  // 8 字符就够区分了，纯本地用，不要 nanoid 这种依赖
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export interface ProfileInfo {
  id: string;
  label: string;
}

/** 第一次叫的时候自动生成 id；之后永远返回同一个。
 *  label 默认 "Profile-xxxx"，用户可改。 */
export async function getProfile(): Promise<ProfileInfo> {
  const out = await chrome.storage.local.get([ID_KEY, LABEL_KEY]);
  let id = out[ID_KEY] as string | undefined;
  if (!id) {
    id = shortRandomId();
    await chrome.storage.local.set({ [ID_KEY]: id });
  }
  const label = (out[LABEL_KEY] as string | undefined) ?? `Profile-${id.slice(0, 4)}`;
  return { id, label };
}

export async function setProfileLabel(label: string): Promise<void> {
  const trimmed = label.trim().slice(0, 40);
  if (!trimmed) return;
  await chrome.storage.local.set({ [LABEL_KEY]: trimmed });
}
