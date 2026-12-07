// VIX(공포지수) 계산 엔진 — 앱(electron/main.cjs)과 클라우드 갱신 저장소(vix-data/update.mjs)가 같은 파일을 쓴다.
// 입력: CBOE 공식 CSV 두 개 (VIX_History.csv, SPX_History.csv) → 출력: 화면·알림에 쓰는 vix.json 객체
'use strict';

/** 구간 (VIX 종가 기준). 행동 원칙은 '전량 매매'가 아니라 적립·대기자금 조절 */
const BANDS = [
  { key: 'calm', label: '안정', min: 0, max: 15, color: '#5b8def', mood: '시장이 매우 낙관적',
    action: '정기 적립은 그대로 · 새 목돈은 한 번에 넣지 말고 나눠서 · 비중이 커진 자산은 리밸런싱 점검' },
  { key: 'normal', label: '보통', min: 15, max: 20, color: '#3fb68b', mood: '평소 수준',
    action: '정기 적립 유지 · 매달 적립액의 일부(20%)를 대기자금으로 모아 두기' },
  { key: 'uneasy', label: '불안', min: 20, max: 30, color: '#d6a23a', mood: '흔들림이 커지는 중',
    action: '정기 적립 100% 투입 · 대기자금은 아직 유지 · 성급한 매도 금지' },
  { key: 'fear', label: '공포', min: 30, max: 40, color: '#e0703a', mood: '투매가 나오는 구간',
    action: '정기 적립 + 대기자금의 절반 분할 투입 · 과거엔 이 구간 매수가 1년 뒤 성적이 좋았음' },
  { key: 'panic', label: '극단 공포', min: 40, max: 999, color: '#e04848', mood: '역사적 폭락 국면',
    action: '대기자금 나머지 전부 분할 투입 (몇 주에 나눠서) · 뉴스보다 규칙을 따르기' },
];
const bandOf = (v) => BANDS.find((b) => v >= b.min && v < b.max) || BANDS[BANDS.length - 1];

/** 대기자금 전략: 매달 들어오는 돈 중 바로 투자하는 몫과 대기자금 투입 비율 */
const RULE = { calm: { invest: 0.8, reserve: 0 }, normal: { invest: 0.8, reserve: 0 }, uneasy: { invest: 1, reserve: 0 }, fear: { invest: 1, reserve: 0.5 }, panic: { invest: 1, reserve: 1 } };

const CASH_RATE = 0.025; // 대기자금 이자 연 2.5% 가정
const Y1 = 252; // 거래일 1년
const Y3 = 756;
const PEAK_LOOK = 20; // 정점 통과 신호: 최근 20거래일 최고치
const PEAK_DROP = 0.8; // 최고치의 80% 아래로 처음 내려온 날

function toIso(mdy) {
  const [m, d, y] = mdy.split('/');
  return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
}
function parseCsv(text, col) {
  const rows = text.trim().split(/\r?\n/);
  const head = rows.shift().split(',').map((s) => s.trim().toUpperCase());
  const ci = head.indexOf(col);
  const out = new Map();
  for (const r of rows) {
    const c = r.split(',');
    const v = Number(c[ci]);
    if (c[0] && Number.isFinite(v) && v > 0) out.set(toIso(c[0].trim()), v);
  }
  return out;
}
const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;
const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** 월 현금흐름의 연환산 수익률(내부수익률). flows: 매달 넣은 돈(+), last: 마지막 평가액 */
function irr(flows, last) {
  const npv = (r) => {
    const m = Math.pow(1 + r, 1 / 12);
    let v = 0;
    const n = flows.length;
    for (let i = 0; i < n; i++) v += flows[i] * Math.pow(m, n - i);
    return v - last;
  };
  let lo = -0.5, hi = 1;
  for (let k = 0; k < 100; k++) {
    const mid = (lo + hi) / 2;
    if (npv(mid) > 0) hi = mid; else lo = mid;
  }
  return (lo + hi) / 2;
}

function fwdStats(idx, series) {
  const n = series.length;
  const f1 = [], f3 = [];
  for (const i of idx) {
    if (i + Y1 < n) f1.push(series[i + Y1].spx / series[i].spx - 1);
    if (i + Y3 < n) f3.push(Math.pow(series[i + Y3].spx / series[i].spx, 1 / 3) - 1);
  }
  return {
    days: idx.length,
    n1: f1.length, avg1: f1.length ? r1(avg(f1) * 100) : null, med1: f1.length ? r1(median(f1) * 100) : null,
    up1: f1.length ? Math.round((f1.filter((x) => x > 0).length / f1.length) * 100) : null,
    worst1: f1.length ? r1(Math.min(...f1) * 100) : null,
    n3: f3.length, avg3: f3.length ? r1(avg(f3) * 100) : null,
    up3: f3.length ? Math.round((f3.filter((x) => x > 0).length / f3.length) * 100) : null,
  };
}

function backtest(series) {
  // 매달 첫 거래일에 100(만 원)씩
  const months = [];
  let last = '';
  series.forEach((p, i) => { const ym = p.date.slice(0, 7); if (ym !== last) { months.push(i); last = ym; } });
  const UNIT = 100;
  let sharesA = 0, sharesB = 0, reserve = 0, maxReserve = 0, deployed = 0;
  const flows = [];
  for (const i of months) {
    const p = series[i];
    reserve *= 1 + CASH_RATE / 12; // 대기자금은 CMA·MMF 이자
    flows.push(UNIT);
    sharesA += UNIT / p.spx;
    const rule = RULE[bandOf(p.vix).key];
    let buy = UNIT * rule.invest;
    reserve += UNIT - buy;
    if (rule.reserve > 0 && reserve > 0) { const use = reserve * rule.reserve; buy += use; reserve -= use; deployed += 1; }
    sharesB += buy / p.spx;
    maxReserve = Math.max(maxReserve, reserve);
  }
  const end = series[series.length - 1].spx;
  const valA = sharesA * end, valB = sharesB * end + reserve;
  const invested = UNIT * months.length;
  return {
    from: series[months[0]].date.slice(0, 7), to: series[series.length - 1].date, months: months.length, unit: UNIT, invested, cashRate: CASH_RATE * 100,
    plain: { value: Math.round(valA), irr: r2(irr(flows, valA) * 100) },
    vix: { value: Math.round(valB), irr: r2(irr(flows, valB) * 100), reserveLeft: Math.round(reserve), maxReserve: Math.round(maxReserve), deployMonths: deployed },
  };
}

function eventsAt(series, i) {
  const cur = series[i], prev = series[i - 1];
  const b = bandOf(cur.vix), pb = bandOf(prev.vix);
  const win = series.slice(Math.max(0, i - PEAK_LOOK), i + 1).map((p) => p.vix);
  const peak = Math.max(...win);
  const winPrev = series.slice(Math.max(0, i - 1 - PEAK_LOOK), i).map((p) => p.vix);
  const peakPrev = Math.max(...winPrev);
  const peakPassed = peak >= 30 && cur.vix <= peak * PEAK_DROP && prev.vix > peakPrev * PEAK_DROP;
  return { band: b.key, prevBand: pb.key, bandChanged: b.key !== pb.key, up: BANDS.indexOf(b) > BANDS.indexOf(pb), peak: r2(peak), peakPassed };
}

/** 알림 문구 (클라우드 휴대폰 알림·PC 알림 공통) */
function alertText(now, kind) {
  const b = BANDS.find((x) => x.key === now.band);
  if (kind === 'peak') {
    return { title: `VIX ${now.vix} · 공포 정점 통과 신호`, body: `최근 최고 ${now.peak}에서 20% 넘게 내려왔어요. 과거엔 이때부터 반등이 이어진 경우가 많았어요 — 남은 대기자금 투입 계획 점검.` };
  }
  const pb = BANDS.find((x) => x.key === now.prevBand);
  const dir = now.up ? '올라갔어요' : '내려왔어요';
  return { title: `VIX ${now.vix} · ${b.label} 구간`, body: `${pb ? pb.label : ''}에서 ${b.label}(으)로 ${dir}. ${b.action}` };
}

/**
 * @param {string} vixCsv CBOE VIX_History.csv
 * @param {string} spxCsv CBOE SPX_History.csv
 */
function buildVix(vixCsv, spxCsv, source) {
  const vix = parseCsv(vixCsv, 'CLOSE');
  const spx = parseCsv(spxCsv, 'SPX');
  const series = [];
  for (const [date, v] of vix) { const s = spx.get(date); if (s) series.push({ date, vix: v, spx: s }); }
  series.sort((a, b) => (a.date < b.date ? -1 : 1));
  if (series.length < Y3 + 10) throw new Error('data-too-short');
  const n = series.length;
  const last = series[n - 1];
  const ev = eventsAt(series, n - 1);
  const allVix = series.map((p) => p.vix);
  const below = allVix.filter((v) => v < last.vix).length;
  let hi = 0; for (const p of series) hi = Math.max(hi, p.spx);
  const y1 = series.slice(-Y1);

  const byBand = BANDS.map((b) => ({ band: b.key, idx: [] }));
  series.forEach((p, i) => byBand[BANDS.indexOf(bandOf(p.vix))].idx.push(i));
  const stats = byBand.map(({ band, idx }) => ({ band, share: Math.round((idx.length / n) * 1000) / 10, ...fwdStats(idx, series) }));
  const overall = fwdStats(series.map((_, i) => i), series);

  return {
    format: 'ff-vix', v: 1, source: source || 'CBOE', builtAt: new Date().toISOString(),
    first: series[0].date, asOf: last.date,
    bands: BANDS.map(({ key, label, min, max, color, mood, action }) => ({ key, label, min, max: max === 999 ? null : max, color, mood, action })),
    now: {
      date: last.date, vix: r2(last.vix), prevVix: r2(series[n - 2].vix), spx: r2(last.spx), spxHigh: r2(hi),
      drawdown: r1((last.spx / hi - 1) * 100), pct: Math.round((below / n) * 100), avgAll: r2(avg(allVix)),
      avg20: r2(avg(series.slice(-20).map((p) => p.vix))), low52: r2(Math.min(...y1.map((p) => p.vix))), high52: r2(Math.max(...y1.map((p) => p.vix))),
      ...ev,
    },
    recent: y1.map((p) => [p.date, r2(p.vix), r2(p.spx)]),
    stats, overall, backtest: backtest(series),
  };
}

module.exports = { BANDS, bandOf, buildVix, alertText };
