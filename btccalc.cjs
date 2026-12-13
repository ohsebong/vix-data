// 비트코인 계산 엔진 — 앱(electron/btccalc.cjs)과 공개 저장소(vix-data/btc.mjs)가 같은 파일을 쓴다.
// 입력: 일별 가격 [[YYYY-MM-DD, USD]], 공포·탐욕 지수 [[YYYY-MM-DD, 0~100]], 실시간 {krw, usdkrw}
'use strict';

const HALVINGS = ['2012-11-28', '2016-07-09', '2020-05-11', '2024-04-20'];
const NEXT_HALVING = '2028-04-15'; // 예상 (블록 생성 속도에 따라 몇 주 달라질 수 있음)
const CASH_RATE = 0.025;
const DAY = 86400000;
const days = (a, b) => Math.round((new Date(b) - new Date(a)) / DAY);
const addDays = (d, n) => new Date(new Date(d).getTime() + n * DAY).toISOString().slice(0, 10);
const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;

const FNG_BANDS = [
  { key: 'xfear', label: '극단 공포', min: 0, max: 25, color: '#e04848' },
  { key: 'fear', label: '공포', min: 25, max: 45, color: '#e0703a' },
  { key: 'neutral', label: '중립', min: 45, max: 56, color: '#8a98a8' },
  { key: 'greed', label: '탐욕', min: 56, max: 76, color: '#3fb68b' },
  { key: 'xgreed', label: '극단 탐욕', min: 76, max: 101, color: '#5b8def' },
];
const fngBand = (v) => FNG_BANDS.find((b) => v >= b.min && v < b.max) || FNG_BANDS[2];

function irr(flows, last) {
  const npv = (r) => { const m = Math.pow(1 + r, 1 / 12); let v = 0; const n = flows.length; for (let i = 0; i < n; i++) v += flows[i] * Math.pow(m, n - i); return v - last; };
  let lo = -0.9, hi = 5;
  for (let k = 0; k < 120; k++) { const mid = (lo + hi) / 2; if (npv(mid) > 0) hi = mid; else lo = mid; }
  return (lo + hi) / 2;
}

/** 반감기마다: 반감기 가격·고점(날짜·배수·며칠 뒤)·고점 뒤 바닥(하락률·며칠 뒤) */
function cycles(px, idx) {
  return HALVINGS.map((h, i) => {
    const end = HALVINGS[i + 1] || '9999';
    const win = px.filter(([d]) => d >= h && d < end);
    if (!win.length) return null;
    const hp = win[0][1];
    // 주기 고점 = 반감기 뒤 2년 안 최고가, 바닥 = 그 고점 뒤 1년 반 안 최저가 (2024년 3월처럼 다음 반감기 직전 신고가는 다음 주기 몫)
    let peak = win[0];
    const peakEnd = addDays(h, 730);
    for (const p of win) if (p[0] <= peakEnd && p[1] > peak[1]) peak = p;
    const bottomEnd = addDays(peak[0], 548);
    const after = win.filter(([d]) => d > peak[0] && d <= bottomEnd);
    let bottom = null;
    for (const p of after) if (!bottom || p[1] < bottom[1]) bottom = p;
    const done = !!HALVINGS[i + 1];
    return {
      halving: h, halvingPrice: r2(hp), done,
      peak: { date: peak[0], price: r2(peak[1]), days: days(h, peak[0]), x: r1(peak[1] / hp) },
      bottom: done && bottom ? { date: bottom[0], price: r2(bottom[1]), days: days(h, bottom[0]), dd: r1((bottom[1] / peak[1] - 1) * 100) } : null,
      overlay: win.filter((_, k) => k % 7 === 0).map(([d, v]) => [days(h, d), Math.round((v / hp) * 1000) / 1000]),
    };
  }).filter(Boolean);
}

/** 반감기 뒤 며칠째인지로 국면 정하기 (끝난 주기들의 고점·바닥 시점 범위 기준) */
function phaseRanges(cs) {
  const done = cs.filter((c) => c.done && c.bottom);
  const pk = done.map((c) => c.peak.days), bt = done.map((c) => c.bottom.days);
  return { peakMin: Math.min(...pk), peakMax: Math.max(...pk), bottomMin: Math.min(...bt), bottomMax: Math.max(...bt) };
}
const PHASES = {
  rise: { label: '상승기', color: '#3fb68b', action: '정기 적립 유지 · 새 목돈은 나눠서 · 아직 팔 때는 아님' },
  hot: { label: '과열 경계 (역대 고점 구간)', color: '#e0703a', action: '새로 사는 건 멈추거나 줄이기 · 비중이 목표를 넘었으면 일부 이익 실현(예: 늘어난 만큼) · 대출·몰빵 금지' },
  fall: { label: '하락기', color: '#e04848', action: '적립은 작게 유지 · 현금(대기자금) 모으기 · 반등을 고점 재돌파로 착각하지 않기' },
  bottom: { label: '바닥 구간 (역대 매수 적기)', color: '#5b8def', action: '적립 금액 늘리기 + 모아 둔 대기자금 몇 달에 나눠 투입' },
  accum: { label: '축적기 (다음 반감기 준비)', color: '#3fae8c', action: '정기 적립 꾸준히 · 반감기 전후 6개월이 역대로 무난한 매수 시기' },
};
function phaseAt(d, ranges) {
  const h = [...HALVINGS].reverse().find((x) => x <= d) || HALVINGS[0];
  const n = days(h, d);
  const { peakMin, peakMax, bottomMin, bottomMax } = ranges;
  if (n < peakMin - 120) return { key: 'rise', n, h };
  if (n <= peakMax + 60) return { key: 'hot', n, h };
  if (n < bottomMin - 60) return { key: 'fall', n, h };
  if (n <= bottomMax + 90) return { key: 'bottom', n, h };
  return { key: 'accum', n, h };
}

function ma(px, i, n) {
  if (i + 1 < n) return null;
  let s = 0; for (let k = i - n + 1; k <= i; k++) s += px[k][1];
  return s / n;
}

/** 매달 100(만 원) — A 정액 적립 / B 4년 주기 / C 200주 이동평균 */
function backtest(px, ranges, from) {
  const months = [];
  let last = '';
  px.forEach((p, i) => { const ym = p[0].slice(0, 7); if (p[0] >= from && ym !== last) { months.push(i); last = ym; } });
  const U = 100;
  const st = () => ({ btc: 0, cash: 0, flows: [], vals: [] });
  const A = st(), B = st(), C = st();
  for (const i of months) {
    const [d, p] = px[i];
    for (const s of [A, B, C]) { s.cash *= 1 + CASH_RATE / 12; s.flows.push(U); }
    A.btc += U / p;
    const ph = phaseAt(d, ranges).key;
    if (ph === 'hot') { B.cash += U; const sell = B.btc * 0.15; B.btc -= sell; B.cash += sell * p; }
    else if (ph === 'fall') { B.cash += U; }
    else if (ph === 'bottom') { const use = B.cash / 3; B.btc += (U + use) / p; B.cash -= use; }
    else { const use = B.cash / 6; B.btc += (U + use) / p; B.cash -= use; }
    const m200 = ma(px, i, 1400);
    const ratio = m200 ? p / m200 : 2;
    if (ratio < 1.2) { C.btc += (U + C.cash) / p; C.cash = 0; }
    else if (ratio > 4) C.cash += U;
    else C.btc += U / p;
    for (const s of [A, B, C]) s.vals.push(s.btc * p + s.cash);
  }
  const end = px[px.length - 1][1];
  const sum = (s) => {
    const value = s.btc * end + s.cash;
    let peak = 0, mdd = 0;
    for (const v of s.vals) { peak = Math.max(peak, v); mdd = Math.min(mdd, v / peak - 1); }
    return { value: Math.round(value), irr: r1(irr(s.flows, value) * 100), mdd: r1(mdd * 100), cashLeft: Math.round(s.cash) };
  };
  return { from: px[months[0]][0].slice(0, 7), to: px[px.length - 1][0], months: months.length, unit: U, invested: U * months.length, cashRate: CASH_RATE * 100, dca: sum(A), cycle: sum(B), ma200: sum(C) };
}

/** 공포·탐욕 구간별로 그날 샀다면 1년(365일) 뒤 */
function fngStats(px, fng) {
  const pm = new Map(px);
  const out = FNG_BANDS.map((b) => ({ band: b.key, r: [] }));
  for (const [d, v] of fng) {
    const p0 = pm.get(d), p1 = pm.get(addDays(d, 365));
    if (p0 && p1) out[FNG_BANDS.indexOf(fngBand(v))].r.push(p1 / p0 - 1);
  }
  return out.map(({ band, r }) => ({
    band, n: r.length,
    avg1: r.length ? r1((r.reduce((s, x) => s + x, 0) / r.length) * 100) : null,
    up1: r.length ? Math.round((r.filter((x) => x > 0).length / r.length) * 100) : null,
    worst1: r.length ? r1(Math.min(...r) * 100) : null,
  }));
}

/**
 * @param {[string, number][]} px 일별 USD 가격 (오래된 순)
 * @param {[string, number][]} fng 일별 공포·탐욕 (오래된 순)
 * @param {{krw?: number, usdkrw?: number}} live
 */
function buildBtc(px, fng, live, source) {
  px = px.filter(([, v]) => v > 0);
  const n = px.length;
  const [date, price] = px[n - 1];
  const cs = cycles(px);
  const ranges = phaseRanges(cs);
  const ph = phaseAt(date, ranges);
  const lastH = HALVINGS[HALVINGS.length - 1];
  let ath = px[0]; for (const p of px) if (p[1] > ath[1]) ath = p;
  const m200w = ma(px, n - 1, 1400), m200d = ma(px, n - 1, 200);
  const fNow = fng.length ? fng[fng.length - 1] : null;
  const krw = live && live.krw, fx = live && live.usdkrw;
  // 주간 차트(가격이 생긴 2010년부터): 가격·200주 이동평균
  const chart = [];
  for (let i = 0; i < n; i += 7) { const m = ma(px, i, 1400); chart.push([px[i][0], r2(px[i][1]), m ? r2(m) : null]); }
  if (chart[chart.length - 1][0] !== date) chart.push([date, r2(price), m200w ? r2(m200w) : null]);
  return {
    format: 'ff-btc', v: 1, source: source || 'blockchain.com · alternative.me', builtAt: new Date().toISOString(), asOf: date,
    halvings: HALVINGS, nextHalving: NEXT_HALVING,
    now: {
      date, price: r2(price), ath: r2(ath[1]), athDate: ath[0], dd: r1((price / ath[1] - 1) * 100),
      ma200w: m200w ? r2(m200w) : null, x200w: m200w ? r2(price / m200w) : null, mayer: m200d ? r2(price / m200d) : null,
      fng: fNow ? fNow[1] : null, fngDate: fNow ? fNow[0] : null,
      krw: krw || null, usdkrw: fx || null, kimchi: krw && fx ? r1((krw / (price * fx) - 1) * 100) : null,
      daysSinceHalving: days(lastH, date), daysToNext: days(date, NEXT_HALVING),
      phase: ph.key,
    },
    phases: PHASES, ranges,
    windows: {
      peak: [addDays(lastH, ranges.peakMin), addDays(lastH, ranges.peakMax)],
      bottom: [addDays(lastH, ranges.bottomMin), addDays(lastH, ranges.bottomMax)],
    },
    cycles: cs, chart,
    fngBands: FNG_BANDS, fngStats: fngStats(px, fng), fngRecent: fng.slice(-365),
    backtest: backtest(px, ranges, '2015-01-01'),
  };
}

/** 실시간 원화 시세(업비트)·환율(야후) — 실패하면 빈 값 */
async function fetchLive() {
  const j = async (u) => (await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000) })).json();
  const out = {};
  try { out.krw = (await j('https://api.upbit.com/v1/ticker?markets=KRW-BTC'))[0].trade_price; } catch { /* 무시 */ }
  try { out.usdkrw = (await j('https://query1.finance.yahoo.com/v8/finance/chart/KRW=X?range=5d&interval=1d')).chart.result[0].meta.regularMarketPrice; } catch { /* 무시 */ }
  return out;
}

/** 자료 받기 + 계산 (클라우드·앱 공통) */
async function fetchAndBuild(source) {
  const get = async (u) => {
    const r = await fetch(u, { headers: { 'User-Agent': 'family-finance-app' }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`HTTP ${r.status} ${u}`);
    return r.json();
  };
  const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10);
  const [bc, fg, live] = await Promise.all([
    get('https://api.blockchain.info/charts/market-price?timespan=all&format=json&sampled=false'),
    get('https://api.alternative.me/fng/?limit=0&format=json'),
    fetchLive(),
  ]);
  const px = bc.values.map((v) => [iso(v.x), v.y]);
  const fng = fg.data.map((d) => [iso(Number(d.timestamp)), Number(d.value)]).reverse();
  // 오늘 가격은 업비트·환율이 있으면 거기서(원화÷환율) 대신 blockchain 마지막 값 그대로 — 원화는 따로 표시
  return buildBtc(px, fng, live, source);
}

module.exports = { buildBtc, fetchAndBuild, fetchLive, HALVINGS, FNG_BANDS };
