// tdd-background-tray-verify.ts
// 「离开会话后通知」+「后台运行（最小化到托盘）」两个配置开关的接线契约测试。
// 纯源码契约（readFileSync 钉住跨文件不变量），不 import Electron、不启动窗口——
// 托盘/close 事件是主进程运行时行为，纯 Node 无法真正创建 Tray，故用字符串级契约
// 验证「配置形状 → 主进程守卫 → 托盘菜单 → 打包资源 → 设置页 UI」整条链的接线正确。
// 运行：npx tsx scripts/tdd-background-tray-verify.ts
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail?: string): void {
  if (cond) {
    pass++;
    console.log(`  ✅ ${name}`);
  } else {
    fail++;
    console.log(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
function readRel(p: string): string {
  const fs = require('node:fs');
  const nodePath = require('node:path');
  const abs = nodePath.resolve(__dirname, '..', p);
  if (!fs.existsSync(abs)) return '';
  return fs.readFileSync(abs, 'utf8');
}

const configTypes = readRel('src/shared/types/config.ts');
const configManager = readRel('src/main/modules/config-manager.ts');
const configStore = readRel('src/renderer/stores/config-store.ts');
const configPage = readRel('src/renderer/pages/ConfigPage.vue');
const indexMain = readRel('src/main/index.ts');
const sessionNotif = readRel('src/shared/session-notification.ts');
const notifier = readRel('src/main/modules/session-completion-notifier.ts');
const builder = readRel('electron-builder.json5');

console.log('\n=== 1) AppConfig 公开形状含两个布尔开关 ===');
check('AppConfig 声明 notifyOnLeave: boolean', configTypes.includes('notifyOnLeave: boolean'));
check('AppConfig 声明 minimizeToTray: boolean', configTypes.includes('minimizeToTray: boolean'));

console.log('\n=== 2) 主进程 config-manager：默认值 + getConfig 回读 ===');
check('defaultConfig 默认 notifyOnLeave=true（保留既有通知行为）', configManager.includes('notifyOnLeave: true,'));
check('defaultConfig 默认 minimizeToTray=false（关闭即退出，不破坏现状）', configManager.includes('minimizeToTray: false,'));
check('getConfig 回读 notifyOnLeave（?? true 兜底脏值/旧库）', configManager.includes('notifyOnLeave: config.notifyOnLeave ?? true,'));
check('getConfig 回读 minimizeToTray（?? false 兜底脏值/旧库）', configManager.includes('minimizeToTray: config.minimizeToTray ?? false,'));

console.log('\n=== 3) renderer config-store 默认形状与主进程一致 ===');
check('config-store defaultConfig 含 notifyOnLeave: true', configStore.includes('notifyOnLeave: true,'));
check('config-store defaultConfig 含 minimizeToTray: false', configStore.includes('minimizeToTray: false,'));

console.log('\n=== 4) 设置页 UI：两个勾选项 + 自动保存字段 ===');
// round-004 G1 单源上移（J4 最小同步）：字段清单迁往 src/shared/config-editable-fields.ts，
// 页面挂单源——等强度改钉「页面挂单源 + 去注释后真实数组块含相邻两字段」（字段仅留注释不算在场）。
const pfArrTray = (readRel('src/shared/config-editable-fields.ts').match(/export const CONFIG_PERSISTED_FIELDS = \[[\s\S]*?\] as const;/)?.[0] ?? '')
  .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
check('PERSISTED_FIELDS 纳入 notifyOnLeave 与 minimizeToTray（自动保存）',
  configPage.includes('const PERSISTED_FIELDS = CONFIG_PERSISTED_FIELDS;')
  && pfArrTray.includes("'notifyOnLeave', 'minimizeToTray',"));
check('通知开关 checkbox 绑定 store.config.notifyOnLeave', configPage.includes('v-model="store.config.notifyOnLeave"'));
check('后台运行 checkbox 绑定 store.config.minimizeToTray', configPage.includes('v-model="store.config.minimizeToTray"'));
check('通知开关文案「离开会话后通知」存在', configPage.includes('离开会话后通知'));
check('后台运行文案「后台运行」存在', configPage.includes('后台运行'));

console.log('\n=== 5) 共享通知判定：notifyEnabled 守卫 ===');
check('SessionNotificationContext 声明 notifyEnabled: boolean', sessionNotif.includes('notifyEnabled: boolean'));
check('buildSessionNotification 首道守卫为 notifyEnabled 关闭即返回 null', /if \(!ctx\.notifyEnabled\) return null;/.test(sessionNotif));
check('notifier 从 config-manager 读 getConfig().notifyOnLeave', notifier.includes('notifyEnabled: getConfig().notifyOnLeave'));
check('notifier 导入 getConfig', notifier.includes("import { getConfig } from './config-manager';"));

console.log('\n=== 6) 主进程 index.ts：托盘常驻 + 关闭拦截 + 右键退出 ===');
check('index.ts 导入 Tray 与 nativeImage', indexMain.includes('import { app, BrowserWindow, Menu, Tray, nativeImage } from \'electron\';'));
check('声明托盘句柄 let tray: Tray | null', indexMain.includes('let tray: Tray | null = null;'));
check('声明真正退出标志 let quitting = false', indexMain.includes('let quitting = false;'));
// 2026-09-28 更新UX增强最小同步：index.ts 在 createWindow 后插入 initAppUpdater/scheduleStartupUpdateCheck
// 两行（应用内更新 R5），createWindow↔syncTrayWithConfig 间距 198→270，邻接窗口 200→320（语义不变：仍紧邻启动序列）。
// 2026-10-20 网页访问 P3 最小同步：index.ts 在 createWindow 后插入 syncWebAccessServer 启动同步块，
// 实测间距 270→464，邻接窗口 320→520（语义不变：仍紧邻启动序列）。
check('启动即同步托盘（createWindow 后调用 syncTrayWithConfig）', /createWindow\(\);[\s\S]{0,520}syncTrayWithConfig\(\);/.test(indexMain));
check('托盘生命周期挂接配置保存回调 onConfigSaved(syncTrayWithConfig)', indexMain.includes('onConfigSaved(syncTrayWithConfig);'));
check('syncTrayWithConfig：开关开→ensureTray（运行中托盘常驻可见）', /function syncTrayWithConfig\(\): void \{[\s\S]{0,120}ensureTray\(\);/.test(indexMain));
check('syncTrayWithConfig：开关关且窗口可见→销毁托盘（tray.destroy）', indexMain.includes('tray.destroy();'));
// hb12-SHL-02 最小同步：syncTrayWithConfig 守卫扩为 goneOrVisible（!mainWindow/isDestroyed/isVisible 合并短路），
// 原语义「窗口藏托盘时保留图标」保持不变。
check('syncTrayWithConfig：窗口藏托盘时保留图标守卫（goneOrVisible）', /if \(tray && goneOrVisible\)/.test(indexMain));
// hb13-v 批C 补钉：改钉后 isVisible 分量失防——goneOrVisible 本体须含 isVisible()（三合一守卫不退化）。
check('goneOrVisible 本体含 isVisible 分量', /const goneOrVisible = !mainWindow \|\| mainWindow\.isDestroyed\(\) \|\| mainWindow\.isVisible\(\);/.test(indexMain));
check('close 处理器挂到 mainWindow.on(\'close\')', indexMain.includes("mainWindow.on('close', (event) => {"));
check('close 守卫：quitting 或 minimizeToTray 关闭时放行（不拦截）', indexMain.includes('if (quitting || !getConfig().minimizeToTray) return;'));
check('close 拦截：event.preventDefault()', indexMain.includes('event.preventDefault();'));
check('close 拦截：隐藏窗口而非销毁（mainWindow?.hide()）', indexMain.includes('mainWindow?.hide();'));
check('close 拦截：兜底创建托盘（ensureTray()）', indexMain.includes('ensureTray();'));
check('ensureTray 创建 Tray（new Tray(trayIcon())）', indexMain.includes('tray = new Tray(trayIcon());'));
check('托盘菜单含「显示主窗口」', indexMain.includes("label: '显示主窗口'"));
check('托盘菜单含「退出」', indexMain.includes("label: '退出'"));
check('托盘「退出」先置 quitting=true 再 app.quit()（避免 close 拦截到退出）', /quitting = true;[\s\S]{0,40}app\.quit\(\);/.test(indexMain));
check('托盘图标路径按 packaged 区分（process.resourcesPath vs app.getAppPath）', indexMain.includes('app.isPackaged ? process.resourcesPath : app.getAppPath()'));

console.log('\n=== 6b) config-manager：保存后回调（托盘随开关实时增删） ===');
check('config-manager 导出 onConfigSaved 订阅', configManager.includes('export function onConfigSaved('));
// OPT-10/P3-6 同步：saveConfig 增加 getConfigForRenderer 说明与「掩码=不改动」注释后函数体变长，窗口 800→1400（断言语义不变）。
// hb10-CFG-04 同步：saveConfig 尾改为 return { ...getConfig(), projectionOk }（投影失败可见），尾形态钉随之演化（断言语义=emitConfigSaved 仍在末尾触发）。
// 2026-11-19 UI 五点批次 p5b 同步：saveConfig 增 tencent 凭据拦截块（加密入独立键后剥离）再致函数体
// 变长（实测锚距 2140 字符），窗口 1600→2600（断言语义不变：emitConfigSaved 仍在末尾触发、
// projectionOk 仍随保存返回）。
check('saveConfig 末尾触发 emitConfigSaved()', /export function saveConfig[\s\S]{0,2600}emitConfigSaved\(\);[\s\S]{0,120}return \{ \.\.\.getConfig\(\), projectionOk \};/.test(configManager));
// hb13-v B4 同步：clearConfig 增补旧目录重投影+快照清理（约 +600 字符），断言窗 1100→1900（必要扩窗）。
check('clearConfig 末尾触发 emitConfigSaved()', /export function clearConfig[\s\S]{0,1900}emitConfigSaved\(\);[\s\S]{0,60}return getConfig\(\);/.test(configManager));
check('回调异常不扩散（listener try/catch）', /for \(const listener of configSavedListeners\) \{[\s\S]{0,120}catch/.test(configManager));
check('设置页文案提示「开启后托盘图标常驻右下角」', configPage.includes('开启后托盘图标常驻右下角'));

console.log('\n=== 7) 打包：托盘图标资源随包分发 ===');
check('electron-builder 配置 extraResources 拷贝托盘图标', builder.includes('extraResources'));
check('extraResources 源指向 resources/icon.png', builder.includes('from: "resources/icon.png"'));
check('extraResources 目标为 icon.png（落入 process.resourcesPath）', builder.includes('to: "icon.png"'));
// hb10 P2-15 同步：trayIcon 打包分支运行时查找路径钉为 resourcesPath/icon.png（与上方 extraResources 实际落点一致；
// 原实现拼 <resourcesPath>/resources/icon.png 与落点错位致打包托盘空白——布局钉语义演化：钉「两侧一致」而非仅 builder 侧）。
check('trayIcon 打包分支运行时查找 process.resourcesPath/icon.png（与 extraResources 落点一致）', indexMain.includes("join(base, 'icon.png')"));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
