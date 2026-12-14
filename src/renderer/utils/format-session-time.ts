// format-session-time.ts
// 侧栏与会话页时间列纯格式化 5 档无歧义阶梯（U7 2026-11-30）：
//   ago <= 0（今天，含时钟轻微超前）→ 'HH:mm'（24 小时两位补零）；
//   ago === 1 → '昨天'；ago === 2 → '前天'；
//   同年且 ago >= 3 → 'M月D日'；跨年且 ago >= 3 → 'YYYY年M月D日'。
// 非法/空 updatedAt → ''（不抛错）；now 可注入供测试。
// 日差按本地日历日（localMidnight 零点为界，非 24h 桶；Math.round 抵消 DST ±1h）。

const DAY_MS = 86400000;

function localMidnight(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function formatSessionTime(isoUpdatedAt: string | null | undefined, now: Date = new Date()): string {
  if (!isoUpdatedAt) return '';
  const t = Date.parse(isoUpdatedAt);
  if (Number.isNaN(t)) return '';

  const date = new Date(t);
  const nowMidnight = localMidnight(now);
  const dateMidnight = localMidnight(date);
  const ago = Math.round((nowMidnight - dateMidnight) / DAY_MS);

  if (ago <= 0) {
    // 今天（含时钟轻微超前的未来时间）：24 小时两位补零 HH:mm
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  }
  if (ago === 1) return '昨天';
  if (ago === 2) return '前天';
  const sameYear = date.getFullYear() === now.getFullYear();
  const md = `${date.getMonth() + 1}月${date.getDate()}日`;
  return sameYear ? md : `${date.getFullYear()}年${md}`;
}
