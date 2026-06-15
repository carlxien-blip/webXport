// 已验证可走 API replay 的平台域名（见 decisions.md ADR-006）。
//
// 默认重放路径「平台感知」：这些平台 → API（秒级 + AI 任意日期）；其余新平台
// → click（重放录制动作、第一次就成、建立信任）。新增平台前先在真实脚本上验证
// API 跑得通，再往这里加一行——这是个**保守白名单**，宁可漏放不可错放。
//
// 匹配按域名后缀：`host === domain` 或 `host.endsWith('.' + domain)`。

const VERIFIED_DOMAINS = [
  'xiaohongshu.com', // 小红书（蒲公英 / 千帆 / 创作中心）
  'taobao.com', // 天猫生意参谋 sycm.taobao.com
  'tmall.com',
  'alimama.com', // 万相台 / 阿里妈妈广告
  'jinritemai.com', // 抖店罗盘 / 巨量百应
  'jd.com', // 京准通 jzt / 商智 jdsz / szgateway
  'bigseller.com', // BigSeller ERP
] as const;

export function isApiVerifiedHost(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return VERIFIED_DOMAINS.some((d) => host === d || host.endsWith('.' + d));
}
