// 构建期开关：区分「服务端引擎」发布版与本地 / 自托管构建。
//
// 发布版（MRW_REMOTE=1）里，判断链、规则原文、洞察表、写话术全部在 Worker 上算，
// 浏览器只剩渲染器 —— 也就是说「断网时自己算一遍」这条路已经不存在了。
// 界面和逻辑都按这个常量走，别再用 localStorage 里的 enabled 猜。

declare const __MRW_REMOTE__: boolean | undefined;

/** 这是不是「服务端引擎」发布版 */
export const REMOTE_BUILD = __MRW_REMOTE__ === true;

/** 浏览器里是否还留着完整的离线内核（只有本地 / 自托管构建为真） */
export const OFFLINE_CAPABLE = !REMOTE_BUILD;
