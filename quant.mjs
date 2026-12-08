// 퀀트 자료 갱신 (클라우드 예약 작업이 매일 실행) → quant.json
//   NTFY_TOPIC이 있으면 듀얼 모멘텀 신호가 바뀐 달에 휴대폰 알림
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { fetchAndBuild } = require('./quantcalc.cjs');
const FILE = new URL('./quant.json', import.meta.url);
const topic = (process.env.NTFY_TOPIC || '').trim();

const prev = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : null;
const t0 = Date.now();
const j = await fetchAndBuild('네이버 증권 · Yahoo Finance (클라우드 갱신)', (d, n) => console.log(`종목 ${d}/${n}`));
fs.writeFileSync(FILE, JSON.stringify(j) + '\n');

const sent = [];
if (topic && prev?.aa && j.aa) {
  for (const s of j.aa.strategies) {
    const p = prev.aa.strategies.find((x) => x.key === s.key);
    if (p && p.signal !== s.signal) {
      await fetch('https://ntfy.sh/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topic, title: `${s.label} 신호 바뀜`, message: `${p.signalName} → ${s.signalName}. 이번 달 말~다음 달 초에 갈아타기 (${s.asOf} 기준)`, priority: 4, tags: ['chart_with_upwards_trend'] }) });
      sent.push(s.key);
    }
  }
}
console.log(`QUANT_RESULT asOf=${j.asOf} stocks=${j.count} aa=${j.aa ? j.aa.strategies.map((s) => `${s.key}:${s.signal}`).join(',') : 'fail'} alerts=${sent.join('+') || 'none'} sec=${Math.round((Date.now() - t0) / 1000)}`);
