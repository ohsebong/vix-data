// 주간 시장 요약 (클라우드 예약 작업이 매일 부르지만 한국 시간 월요일에만 보냄, --force면 언제든)
//   vix.json·btc.json·quant.json(이미 갱신된 파일) + 환율 → ntfy 휴대폰 알림 한 통
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildFx } = require('./fxcalc.cjs');
const topic = (process.env.NTFY_TOPIC || '').trim();
const kst = new Date(Date.now() + 9 * 3600 * 1000);
if (kst.getUTCDay() !== 1 && !process.argv.includes('--force')) {
  console.log('SUMMARY_RESULT skip (월요일 아님)');
  process.exit(0);
}

const read = (f) => { try { return JSON.parse(fs.readFileSync(new URL(`./${f}`, import.meta.url), 'utf8')); } catch { return null; } };
const vix = read('vix.json'), btc = read('btc.json'), q = read('quant.json');
let fx = null;
try { fx = await buildFx(); } catch { /* 환율 실패해도 나머지는 보냄 */ }
const sg = (v) => (v === null || v === undefined ? '–' : `${v >= 0 ? '+' : ''}${v}%`);

const lines = [];
if (vix?.now) { const b = vix.bands.find((x) => x.key === vix.now.band); lines.push(`VIX ${vix.now.vix} (${b?.label ?? vix.now.band}) · S&P500 고점 대비 ${sg(vix.now.drawdown)}`); }
const k = q?.idx?.KOSPI;
if (k) lines.push(`코스피 ${k.close.toLocaleString()} · 200일선 대비 ${sg(k.x200)} · 1년 ${sg(k.m12)}`);
if (q?.aa) for (const s of q.aa.strategies) lines.push(`${s.label}: ${s.signalName}`);
if (btc?.now) lines.push(`비트코인 $${Math.round(btc.now.price).toLocaleString()} · ${btc.phases[btc.now.phase].label} · 공포탐욕 ${btc.now.fng ?? '–'}`);
if (fx) lines.push(`환율 ${fx.now.toLocaleString()}원 · 10년 중 하위 ${fx.pct10}% (${fx.bands.find((b) => b.key === fx.band).label})`);

if (topic && lines.length) {
  await fetch('https://ntfy.sh/', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic, title: `주간 시장 온도 (${kst.toISOString().slice(5, 10).replace('-', '/')})`, message: lines.join('\n'), priority: 3, tags: ['thermometer'] }),
  });
}
console.log(`SUMMARY_RESULT sent=${topic && lines.length ? 'yes' : 'no'} lines=${lines.length}`);
console.log(lines.join('\n'));
