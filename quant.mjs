// 퀀트 자료 갱신 (클라우드 예약 작업이 매일 실행) → quant.json
//   (2026-12-16~ 듀얼 모멘텀 신호 알림 삭제 — 앱에서 자산배분 기능을 뺌)
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { fetchAndBuild } = require('./quantcalc.cjs');
const FILE = new URL('./quant.json', import.meta.url);

const t0 = Date.now();
const j = await fetchAndBuild('네이버 증권 · Yahoo Finance (클라우드 갱신)', (d, n) => console.log(`종목 ${d}/${n}`));
fs.writeFileSync(FILE, JSON.stringify(j) + '\n');

console.log(`QUANT_RESULT asOf=${j.asOf} stocks=${j.count} aa=${j.aa ? j.aa.strategies.map((s) => `${s.key}:${s.signal}`).join(',') : 'fail'} sec=${Math.round((Date.now() - t0) / 1000)}`);
