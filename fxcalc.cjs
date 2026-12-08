// 원/달러 환율 계산 — 앱(electron/fxcalc.cjs)과 공개 저장소(vix-data/summary.mjs)가 같은 파일을 쓴다.
// Yahoo Finance KRW=X 주간 종가(15년) + 지금 값 → 기간별 위치(백분위)·구간·그래프
'use strict';

const r1 = (x) => Math.round(x * 10) / 10;
const BANDS = [
  { key: 'low', label: '낮음 (달러 쌈)', max: 20, color: '#3fb68b', mult: 1.5, action: '달러 모으기 늘리기 — 계획 금액의 1.5배' },
  { key: 'mid', label: '보통', max: 80, color: '#8a98a8', mult: 1, action: '계획대로 — 매달 같은 금액' },
  { key: 'high', label: '높음 (달러 비쌈)', max: 101, color: '#e0703a', mult: 0.5, action: '달러 모으기 줄이기 — 계획 금액의 절반, 나머지는 원화로 대기' },
];
const bandOf = (pct) => BANDS.find((b) => pct < b.max) || BANDS[1];

async function buildFx() {
  const get = async (u) => {
    const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };
  const [wk, dy] = await Promise.all([
    get('https://query1.finance.yahoo.com/v8/finance/chart/KRW=X?range=15y&interval=1wk'),
    get('https://query1.finance.yahoo.com/v8/finance/chart/KRW=X?range=1mo&interval=1d'),
  ]);
  const w = wk.chart.result[0];
  const px = w.timestamp.map((t, i) => [new Date(t * 1000).toISOString().slice(0, 10), w.indicators.quote[0].close[i]]).filter((p) => p[1] > 500 && p[1] < 3000);
  const d = dy.chart.result[0];
  const now = d.meta.regularMarketPrice || px[px.length - 1][1];
  const asOf = new Date((d.meta.regularMarketTime || Date.now() / 1000) * 1000).toISOString().slice(0, 10);
  // 기간별: 지금 환율보다 낮았던 주의 비율(백분위) · 최저 · 최고 · 평균
  const per = (years) => {
    const from = new Date(Date.now() - years * 365.25 * 864e5).toISOString().slice(0, 10);
    const v = px.filter((p) => p[0] >= from).map((p) => p[1]);
    if (v.length < 20) return null;
    return { years, pct: r1((v.filter((x) => x < now).length / v.length) * 100), min: r1(Math.min(...v)), max: r1(Math.max(...v)), avg: r1(v.reduce((a, b) => a + b, 0) / v.length) };
  };
  const periods = [1, 3, 5, 10].map(per).filter(Boolean);
  const p10 = periods.find((p) => p.years === 10) || periods[periods.length - 1];
  const band = bandOf(p10.pct);
  const ma52 = px.slice(-52).reduce((a, p) => a + p[1], 0) / Math.min(52, px.length);
  return {
    format: 'ff-fx', builtAt: new Date().toISOString(), asOf, now: r1(now), band: band.key, pct10: p10.pct,
    ma52: r1(ma52), chg1m: r1((now / d.indicators.quote[0].close.find((x) => x) - 1) * 100),
    periods, bands: BANDS,
    chart: px.filter((p) => p[0] >= new Date(Date.now() - 10 * 365.25 * 864e5).toISOString().slice(0, 10)).map(([dt, v]) => [dt, r1(v)]),
  };
}

module.exports = { buildFx, BANDS, bandOf };
