// 비트코인 자료 갱신 (클라우드 예약 작업이 매일 실행) → btc.json
//   NTFY_TOPIC이 있으면 국면이 바뀌거나 공포·탐욕 지수가 극단(10 이하·90 이상)에 처음 들어간 날 휴대폰 알림
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { fetchAndBuild } = require('./btccalc.cjs');
const FILE = new URL('./btc.json', import.meta.url);
const topic = (process.env.NTFY_TOPIC || '').trim();

const prev = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : null;
const j = await fetchAndBuild('blockchain.com · alternative.me (클라우드 갱신)');
fs.writeFileSync(FILE, JSON.stringify(j) + '\n');

const sent = [];
async function notify(title, message, priority = 4) {
  if (!topic) return;
  await fetch('https://ntfy.sh/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topic, title, message, priority, tags: ['coin'] }) });
}
if (prev && prev.asOf !== j.asOf) {
  const n = j.now, p = j.phases[n.phase];
  if (prev.now.phase !== n.phase) { await notify(`비트코인 · ${p.label}`, `반감기 후 ${n.daysSinceHalving}일째, 국면이 바뀌었어요. ${p.action}`); sent.push('phase'); }
  const extreme = (v) => (v === null ? '' : v <= 10 ? 'low' : v >= 90 ? 'high' : '');
  const e = extreme(n.fng);
  if (e && extreme(prev.now.fng) !== e) {
    await notify(`비트코인 공포·탐욕 ${n.fng}`, e === 'low' ? '극단적 공포예요. 과거엔 이런 날 산 비트코인의 1년 뒤 성적이 좋았어요 — 대기자금 분할 투입 검토.' : '극단적 탐욕이에요. 새로 사기보다 비중 점검·일부 이익 실현을 검토하세요.', 5);
    sent.push('fng');
  }
}
console.log(`BTC_RESULT asOf=${j.asOf} price=${j.now.price} phase=${j.now.phase} fng=${j.now.fng} alerts=${sent.join('+') || 'none'}`);
