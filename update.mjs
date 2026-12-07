// VIX 데이터 갱신 (클라우드 예약 작업이 매일 실행)
//   node update.mjs              → CBOE 자료 받아 vix.json 갱신, 새 거래일에 구간이 바뀌면 휴대폰 알림(ntfy)
//   node update.mjs --test-alert → 알림 시험 발송만
// 환경변수: NTFY_TOPIC (없으면 알림 안 보냄), ALERT_BANDS (예: "fear,panic" — 없으면 모든 구간 변화)
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildVix, alertText } = require('./vixcalc.cjs');
const BASE = 'https://cdn.cboe.com/api/global/us_indices/daily_prices/';
const FILE = new URL('./vix.json', import.meta.url);
const topic = (process.env.NTFY_TOPIC || '').trim();
const only = (process.env.ALERT_BANDS || '').split(',').map((s) => s.trim()).filter(Boolean);

async function get(name) {
  const r = await fetch(BASE + name, { headers: { 'User-Agent': 'vix-data-updater' } });
  if (!r.ok) throw new Error(`${name} HTTP ${r.status}`);
  return r.text();
}
async function notify(t, priority = 4) {
  if (!topic) return false;
  const r = await fetch('https://ntfy.sh/', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic, title: t.title, message: t.body, priority, tags: ['chart_with_downwards_trend'] }),
  });
  if (!r.ok) throw new Error(`ntfy HTTP ${r.status}`);
  return true;
}

if (process.argv.includes('--test-alert')) {
  const ok = await notify({ title: 'VIX 알림 시험', body: '클라우드에서 보낸 시험 알림이에요. 이 알림이 보이면 연결 완료!' }, 3);
  console.log(`VIX_RESULT test-alert sent=${ok}`);
  process.exit(0);
}

const prev = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : null;
const [vixCsv, spxCsv] = await Promise.all([get('VIX_History.csv'), get('SPX_History.csv')]);
const j = buildVix(vixCsv, spxCsv, 'CBOE (클라우드 갱신)');
const fresh = !prev || prev.asOf !== j.asOf; // 새 거래일 자료일 때만 알림
fs.writeFileSync(FILE, JSON.stringify(j) + '\n');

const sent = [];
if (fresh) {
  const n = j.now;
  if (n.bandChanged && (!only.length || only.includes(n.band))) { await notify(alertText(n, 'band'), n.band === 'panic' || n.band === 'fear' ? 5 : 4); sent.push('band'); }
  if (n.peakPassed) { await notify(alertText(n, 'peak'), 4); sent.push('peak'); }
}
console.log(`VIX_RESULT asOf=${j.asOf} vix=${j.now.vix} band=${j.now.band} new=${fresh} alerts=${sent.join('+') || 'none'} topic=${topic ? 'set' : 'none'}`);
