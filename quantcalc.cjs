// 퀀트 계산 엔진 — 앱(electron/quantcalc.cjs)과 공개 저장소(vix-data/quant.mjs)가 같은 파일을 쓴다.
// 1) 한국 주식(코스피·코스닥 보통주, 시총 500억 원 이상): 네이버 증권 분기 재무 + 일별 주가 → 지표·전략별 순위
// 2) 자산배분(듀얼 모멘텀): Yahoo 월간 총수익 → 지금 신호·과거 성적
'use strict';

const UA = { 'User-Agent': 'Mozilla/5.0' };
const MIN_CAP = 500; // 억 원
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r1 = (x) => (x === null || x === undefined || !isFinite(x) ? null : Math.round(x * 10) / 10);
const r2 = (x) => (x === null || x === undefined || !isFinite(x) ? null : Math.round(x * 100) / 100);
const num = (s) => { if (s === null || s === undefined) return null; const v = Number(String(s).replace(/,/g, '')); return isFinite(v) && String(s).trim() !== '-' && String(s).trim() !== '' ? v : null; };

async function get(url, type = 'json', tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
      return type === 'json' ? await r.json() : await r.text();
    } catch (e) { if (i === tries - 1) throw e; await sleep(800 * (i + 1)); }
  }
}
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; try { out[k] = await fn(items[k], k); } catch { out[k] = null; } } }));
  return out;
}

/* ───────── 1. 종목 목록 ───────── */
const ETFS = []; // [코드, 이름] — 배당 달력 검색용
async function universe() {
  const all = [];
  ETFS.length = 0;
  for (const mkt of ['KOSPI', 'KOSDAQ']) {
    for (let page = 1; page < 60; page++) {
      const j = await get(`https://m.stock.naver.com/api/stocks/marketValue/${mkt}?page=${page}&pageSize=100`);
      for (const s of j.stocks || []) {
        const cap = num(s.marketValue); // 억 원
        if (s.stockEndType === 'etf' && mkt === 'KOSPI') { ETFS.push([s.itemCode, s.stockName]); continue; }
        if (s.stockEndType !== 'stock' || !/0$/.test(s.itemCode) || /스팩|SPAC|리츠/.test(s.stockName)) continue; // 보통주만
        if (s.tradeStopType && s.tradeStopType.name !== 'TRADING') continue;
        if (cap === null || cap < MIN_CAP) continue;
        all.push({ code: s.itemCode, name: s.stockName, mkt: mkt === 'KOSPI' ? 'P' : 'Q', price: num(s.closePrice), cap });
      }
      if (!j.stocks || j.stocks.length < 100 || (mkt === 'KOSDAQ' && num(j.stocks[j.stocks.length - 1].marketValue) < MIN_CAP)) break;
      await sleep(120);
    }
  }
  return all;
}

/* ───────── 2. 종목별 지표 ───────── */
// 필드 순서 (rows는 배열로 저장해 크기를 줄임)
const FIELDS = ['code', 'name', 'mkt', 'price', 'cap', 'per', 'pbr', 'psr', 'por', 'roe', 'opm', 'debt', 'div', 'growth', 'fscore', 'm12', 'm6', 'm3', 'vol', 'dd52', 'value20'];

async function detail(s) {
  const [fin, chart] = await Promise.all([
    get(`https://m.stock.naver.com/api/stock/${s.code}/finance/quarter`).catch(() => null),
    get(`https://fchart.stock.naver.com/sise.nhn?symbol=${s.code}&timeframe=day&count=270&requestType=0`, 'text').catch(() => ''),
  ]);
  const o = { ...s };
  // 분기 재무 (단위 억 원) — 실제 발표된 분기만(추정치 제외), 최근 4분기 합 = 최근 1년(TTM)
  const fi = fin && fin.financeInfo;
  if (fi && fi.trTitleList) {
    const keys = fi.trTitleList.filter((t) => t.isConsensus === 'N').map((t) => t.key).sort();
    const row = (title) => { const r = fi.rowList.find((x) => x.title === title); return keys.map((k) => (r && r.columns[k] ? num(r.columns[k].value) : null)); };
    const ttm = (arr) => { const l = arr.slice(-4); return l.length === 4 && l.every((v) => v !== null) ? l.reduce((a, b) => a + b, 0) : null; };
    const sales = row('매출액'), op = row('영업이익'), niC = row('지배주주순이익'), ni = row('당기순이익'), bps = row('BPS'), debt = row('부채비율'), dps = row('주당배당금');
    const ni2 = niC.map((v, i) => (v === null ? ni[i] : v));
    const tSales = ttm(sales), tOp = ttm(op), tNi = ttm(ni2);
    const lastBps = bps.filter((v) => v !== null).pop() ?? null;
    o.pbr = lastBps > 0 && s.price ? s.price / lastBps : null;
    o.per = tNi > 0 ? s.cap / tNi : null;
    o.psr = tSales > 0 ? s.cap / tSales : null;
    o.por = tOp > 0 ? s.cap / tOp : null;
    o.roe = o.per && o.pbr ? (o.pbr / o.per) * 100 : tNi !== null && tNi <= 0 ? -1 : null; // 자기자본 = 시총 ÷ PBR
    o.opm = tSales > 0 && tOp !== null ? (tOp / tSales) * 100 : null;
    o.debt = debt.filter((v) => v !== null).pop() ?? null;
    const d4 = dps.slice(-4).filter((v) => v !== null);
    o.div = s.price && d4.length ? (d4.reduce((a, b) => a + b, 0) / s.price) * 100 : 0;
    // 최근 분기 영업이익이 1년 전 같은 분기보다 몇 % (5분기 있어야)
    const n = op.length;
    o.growth = n >= 5 && op[n - 1] !== null && op[n - 5] ? ((op[n - 1] - op[n - 5]) / Math.abs(op[n - 5])) * 100 : null;
    // 재무 건전성 점수(0~5, 피오트로스키 F-스코어를 받을 수 있는 자료로 줄인 것)
    if (n >= 5) {
      const opm = (i) => (sales[i] ? op[i] / sales[i] : null);
      o.fscore = [tNi > 0, op[n - 1] > 0, op[n - 1] > op[n - 5], debt[n - 1] !== null && debt[n - 5] !== null && debt[n - 1] < debt[n - 5], opm(n - 1) !== null && opm(n - 5) !== null && opm(n - 1) > opm(n - 5)].filter(Boolean).length;
    }
  }
  // 일별 주가: 날짜|시가|고가|저가|종가|거래량
  const px = [...chart.matchAll(/data="(\d{8})\|[^|]*\|[^|]*\|[^|]*\|(\d+)\|(\d+)"/g)].map((m) => [m[1], Number(m[2]), Number(m[3])]);
  if (px.length > 130) {
    const c = px.map((p) => p[1]), L = c.length - 1;
    const back = (k) => (L - k >= 0 ? c[L - k] : null);
    o.m12 = L >= 252 ? (back(21) / back(252) - 1) * 100 : null; // 최근 1개월 뺀 12개월 (단기 되돌림 제외)
    o.m6 = (c[L] / back(126) - 1) * 100;
    o.m3 = (c[L] / back(63) - 1) * 100;
    const rets = [];
    for (let i = Math.max(1, L - 251); i <= L; i++) rets.push(Math.log(c[i] / c[i - 1]));
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    o.vol = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length) * Math.sqrt(252) * 100;
    o.dd52 = (c[L] / Math.max(...c.slice(-252)) - 1) * 100;
    o.value20 = px.slice(-20).reduce((a, p) => a + p[1] * p[2], 0) / 20 / 1e8; // 하루 평균 거래대금(억 원)
    if (!o.price) o.price = c[L];
  }
  return o;
}

/* ───────── 3. 전략 ───────── */
// 순위 합산: 각 지표를 백분위(0~1, 좋을수록 1)로 바꿔 평균 → 높은 순
const STRATEGIES = [
  { key: 'magic', label: '마법공식', who: '조엘 그린블랫', desc: '싸고(이익 대비 시총이 낮고) 돈 잘 버는(ROE 높은) 회사', factors: [['por', -1], ['roe', 1]], need: (s) => s.por > 0 && s.roe > 0 },
  { key: 'value', label: '가치 콤보', who: '강환국 등', desc: 'PER·PBR·PSR·POR 네 가지가 모두 싼 회사', factors: [['per', -1], ['pbr', -1], ['psr', -1], ['por', -1]], need: (s) => s.per > 0 && s.pbr > 0 },
  { key: 'quality', label: '퀄리티', who: '노비 마르크스 등', desc: '수익성 높고 빚 적고 재무가 좋아지는 회사', factors: [['roe', 1], ['opm', 1], ['debt', -1], ['fscore', 1]], need: (s) => s.roe > 0 && s.debt !== null },
  { key: 'momentum', label: '모멘텀', who: '제가디시·티트먼', desc: '지난 1년(최근 1개월 제외) 가장 많이 오른 회사 — 오르는 주식이 더 오르는 경향', factors: [['m12', 1], ['m6', 1]], need: (s) => s.m12 !== null },
  { key: 'lowvol', label: '저변동성', who: '하우건 등', desc: '주가 출렁임이 가장 작은 흑자 회사 — 덜 떨어져서 오래 남는 전략', factors: [['vol', -1]], need: (s) => s.vol !== null && s.per > 0 },
  { key: 'dividend', label: '고배당', who: '', desc: '배당수익률 높고 흑자·빚 적은 회사 (배당 함정 걸러냄)', factors: [['div', 1], ['debt', -1]], need: (s) => s.div >= 2 && s.per > 0 && s.debt !== null && s.debt < 200 },
  { key: 'smallvalue', label: '소형 가치', who: '강환국', desc: '시총 하위 20% 소형주 중 가치 콤보 상위 — 수익률은 높았지만 출렁임·유동성 주의', factors: [['per', -1], ['pbr', -1], ['psr', -1], ['por', -1]], need: (s) => s.per > 0 && s.pbr > 0, small: true },
  { key: 'growthvalue', label: '성장 가치', who: '신마법공식 변형', desc: '이익이 1년 전보다 늘었는데 아직 싼(PBR 낮은) 회사', factors: [['growth', 1], ['pbr', -1]], need: (s) => s.growth > 0 && s.pbr > 0 && s.per > 0 },
  { key: 'multi', label: '멀티팩터', who: '', desc: '가치 + 퀄리티 + 모멘텀을 고르게 — 한 팩터가 쉬는 해에도 덜 흔들림', factors: [['per', -1], ['pbr', -1], ['roe', 1], ['fscore', 1], ['m12', 1]], need: (s) => s.per > 0 && s.pbr > 0 && s.m12 !== null },
];
const MIN_VALUE20 = 3; // 하루 평균 거래대금 3억 원 이상만 (사고팔기 어려운 종목 제외)
const PICK = 30;

function rankStrategy(stocks, st) {
  let pool0 = stocks.filter((s) => (s.value20 ?? 0) >= MIN_VALUE20 && st.need(s));
  if (st.small) {
    const caps = stocks.map((s) => s.cap).sort((a, b) => a - b);
    const cut = caps[Math.floor(caps.length * 0.2)];
    pool0 = pool0.filter((s) => s.cap <= cut);
  }
  const pct = {};
  for (const [f, dir] of st.factors) {
    const vals = pool0.filter((s) => s[f] !== null && s[f] !== undefined).sort((a, b) => (a[f] - b[f]) * dir);
    const m = new Map(vals.map((s, i) => [s.code, vals.length > 1 ? i / (vals.length - 1) : 1]));
    pct[f] = m;
  }
  return pool0
    .map((s) => ({ code: s.code, score: st.factors.reduce((a, [f]) => a + (pct[f].get(s.code) ?? 0), 0) / st.factors.length }))
    .sort((a, b) => b.score - a.score)
    .slice(0, PICK)
    .map((x) => [x.code, Math.round(x.score * 1000) / 10]);
}

/* ───────── 4. 자산배분 (듀얼 모멘텀) ───────── */
const AA_TICKERS = ['SPY', 'EFA', 'EWY', 'AGG', 'IEF', 'SHY'];
const AA_NAMES = { SPY: '미국 주식(S&P500)', EFA: '선진국 주식(미국 제외)', EWY: '한국 주식(MSCI Korea)', AGG: '미국 종합채권', IEF: '미국 중기 국채', SHY: '미국 단기 국채(현금 대용)' };
const AA_STRATS = [
  { key: 'gem', label: '듀얼 모멘텀 (GEM)', who: '게리 안토나치', desc: '매달 말: 미국·선진국 주식 중 12개월 더 오른 쪽 → 그게 현금(단기 국채)보다 나으면 보유, 아니면 채권', risky: ['SPY', 'EFA'], safe: 'AGG' },
  { key: 'gemkr', label: '한국형 듀얼 모멘텀', who: '', desc: '매달 말: 미국·한국 주식 중 12개월 더 오른 쪽 → 현금보다 나으면 보유, 아니면 중기 국채', risky: ['SPY', 'EWY'], safe: 'IEF' },
];

async function yahooMonthly(t) {
  const j = await get(`https://query1.finance.yahoo.com/v8/finance/chart/${t}?range=max&interval=1mo&events=div,split`);
  const r = j.chart.result[0];
  const adj = r.indicators.adjclose[0].adjclose;
  const m = new Map();
  r.timestamp.forEach((ts, i) => { if (adj[i]) m.set(new Date(ts * 1000).toISOString().slice(0, 7), adj[i]); });
  return m;
}

function stats(nav, months) {
  const n = nav.length - 1;
  if (n < 1) return null;
  let peak = nav[0], mdd = 0;
  for (const v of nav) { peak = Math.max(peak, v); mdd = Math.min(mdd, v / peak - 1); }
  const rets = nav.slice(1).map((v, i) => v / nav[i] - 1);
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length) * Math.sqrt(12);
  const cagr = Math.pow(nav[n] / nav[0], 12 / n) - 1;
  const yr = (k) => (n >= k * 12 ? (Math.pow(nav[n] / nav[n - k * 12], 1 / k) - 1) * 100 : null);
  return { cagr: r1(cagr * 100), mdd: r1(mdd * 100), vol: r1(sd * 100), y1: r1(yr(1)), y5: r1(yr(5)), y10: r1(yr(10)), from: months[0], to: months[n] };
}

async function buildAA() {
  const data = {};
  for (const t of AA_TICKERS) { data[t] = await yahooMonthly(t); await sleep(300); }
  // 모든 자산이 있는 달만 (마지막 달은 진행 중일 수 있어도 그대로 씀)
  const months = [...data.SPY.keys()].filter((m) => AA_TICKERS.every((t) => data[t].has(m))).sort();
  const px = (t, i) => data[t].get(months[i]);
  const ret12 = (t, i) => (i >= 12 ? px(t, i) / px(t, i - 12) - 1 : null);
  const start = 12;
  const out = { months: months.slice(start), strategies: [] };
  const navs = {};
  for (const st of AA_STRATS) {
    const nav = [1], hold = [];
    for (let i = start; i < months.length - 1; i++) {
      const best = st.risky.reduce((a, b) => (ret12(b, i) > ret12(a, i) ? b : a));
      const pick = ret12(best, i) > ret12('SHY', i) ? best : st.safe;
      hold.push(pick);
      nav.push(nav[nav.length - 1] * (px(pick, i + 1) / px(pick, i)));
    }
    // 지금 신호 (가장 최근 달 기준)
    const L = months.length - 1;
    const rows = [...st.risky, 'SHY'].map((t) => ({ t, name: AA_NAMES[t], r12: r1(ret12(t, L) * 100) }));
    const best = st.risky.reduce((a, b) => (ret12(b, L) > ret12(a, L) ? b : a));
    const pick = ret12(best, L) > ret12('SHY', L) ? best : st.safe;
    const switches = hold.filter((h, i) => i > 0 && h !== hold[i - 1]).length;
    navs[st.key] = nav;
    out.strategies.push({ ...st, signal: pick, signalName: AA_NAMES[pick], asOf: months[L], prevSignal: hold[hold.length - 1], rows, stats: stats(nav, months.slice(start)), switchesPerYear: r1(switches / (hold.length / 12)), recent: hold.slice(-12).map((h, i) => [months[start + hold.length - 12 + i], h]) });
  }
  // 비교: S&P500 그대로, 60/40(매달 맞춤)
  const bh = [1], sixty = [1];
  for (let i = start; i < months.length - 1; i++) {
    const s = px('SPY', i + 1) / px('SPY', i), b = px('AGG', i + 1) / px('AGG', i);
    bh.push(bh[bh.length - 1] * s);
    sixty.push(sixty[sixty.length - 1] * (0.6 * s + 0.4 * b));
  }
  out.bench = [
    { key: 'spy', label: 'S&P500 그대로 보유', stats: stats(bh, months.slice(start)) },
    { key: '6040', label: '주식 60 · 채권 40', stats: stats(sixty, months.slice(start)) },
  ];
  // 그래프: 분기마다 하나
  out.chart = [];
  for (let i = 0; i < bh.length; i += 3) out.chart.push([months[start + i], r2(navs.gem[i]), r2(navs.gemkr[i]), r2(bh[i]), r2(sixty[i])]);
  return out;
}

/* ───────── 5. 코스피·코스닥 지수 (시장 온도·모의 투자 기준) ───────── */
async function indexInfo(sym) {
  const t = await get(`https://fchart.stock.naver.com/sise.nhn?symbol=${sym}&timeframe=day&count=300&requestType=0`, 'text');
  const px = [...t.matchAll(/data="(\d{8})\|[^|]*\|[^|]*\|[^|]*\|([\d.]+)\|/g)].map((m) => [`${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6)}`, Number(m[2])]);
  const c = px.map((p) => p[1]), L = c.length - 1;
  if (L < 200) return null;
  const ma200 = c.slice(-200).reduce((a, b) => a + b, 0) / 200;
  return {
    date: px[L][0], close: r2(c[L]), ma200: r2(ma200), x200: r2((c[L] / ma200 - 1) * 100),
    m12: L >= 252 ? r1((c[L] / c[L - 252] - 1) * 100) : null, dd52: r1((c[L] / Math.max(...c.slice(-252)) - 1) * 100),
    chart: px.filter((_, i) => (L - i) % 5 === 0).map(([d, v]) => [d, r2(v)]),
  };
}

/* ───────── 6. 전체 ───────── */
async function fetchAndBuild(source, onProgress) {
  const list = await universe();
  let done = 0;
  const stocks = (await pool(list, 6, async (s) => { const d = await detail(s); done++; if (onProgress && done % 100 === 0) onProgress(done, list.length); return d; })).filter(Boolean);
  const strategies = STRATEGIES.map((st) => ({ key: st.key, label: st.label, who: st.who, desc: st.desc, factors: st.factors.map(([f]) => f), small: !!st.small, picks: rankStrategy(stocks, st) }));
  let aa = null;
  try { aa = await buildAA(); } catch { /* 자산배분 자료 실패해도 종목 쪽은 저장 */ }
  const idx = {};
  for (const sym of ['KOSPI', 'KOSDAQ']) { try { idx[sym] = await indexInfo(sym); } catch { idx[sym] = null; } }
  const round = (f, v) => (typeof v === 'number' ? (['price', 'cap', 'fscore'].includes(f) ? Math.round(v) : f === 'pbr' ? r2(v) : r1(v)) : v ?? null);
  return {
    format: 'ff-quant', v: 1, builtAt: new Date().toISOString(), source,
    asOf: new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10),
    fields: FIELDS, minValue20: MIN_VALUE20, minCap: MIN_CAP, count: stocks.length,
    rows: stocks.map((s) => FIELDS.map((f) => round(f, s[f]))),
    strategies, aa, idx, etfs: ETFS.slice(),
  };
}

/** 관심 종목 지금 가격 (네이버 실시간, 여러 종목 한 번에) */
async function livePrices(codes) {
  if (!codes.length) return {};
  const j = await get(`https://polling.finance.naver.com/api/realtime/domestic/stock/${codes.join(',')}`);
  const out = {};
  for (const d of j.datas || []) out[d.itemCode] = { price: num(d.closePrice), name: d.stockName, chg: num(d.fluctuationsRatio) };
  return out;
}

module.exports = { fetchAndBuild, livePrices, STRATEGIES, FIELDS };
