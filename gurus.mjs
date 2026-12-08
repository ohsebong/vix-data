// 미국 투자 대가 5명의 13F(분기 보유 종목 공시) → 최신 포트폴리오·변화·'따라 했다면' 수익률 → gurus.json
//   node gurus.mjs          새 공시가 있거나 7일 넘게 지났으면 다시 계산
//   node gurus.mjs --force  무조건 다시 계산
// 자료: SEC EDGAR(13F), OpenFIGI(CUSIP→티커), Yahoo Finance(배당 반영 주가). 모두 무료·키 없음
import fs from 'node:fs';

const OUT = new URL('./gurus.json', import.meta.url);
const FIGI_CACHE = new URL('./figi-cache.json', import.meta.url);
const UA = 'family-finance-app/1.0 (personal research tool)';
const TOP = 10; // 따라 하기는 비중 상위 10종목
const YEARS = 11; // 최근 11년치 공시
const GURUS = [
  { key: 'buffett', cik: 1067983, name: '워런 버핏', firm: 'Berkshire Hathaway', style: '좋은 기업을 적정 가격에 사서 오래 보유 (가치·장기)' },
  { key: 'ackman', cik: [1336528, 2026053], name: '빌 애크먼', firm: 'Pershing Square', style: '소수 우량 기업에 크게 집중 + 경영 개선 요구 (집중·행동주의)' },
  { key: 'tepper', cik: 1656456, name: '데이비드 테퍼', firm: 'Appaloosa', style: '위기 때 과감히 사는 역발상 + 시장 흐름 (역발상·매크로)' },
  { key: 'druck', cik: 1536411, name: '스탠리 드러켄밀러', firm: 'Duquesne Family Office', style: '큰 흐름(금리·유동성)을 보고 주도주로 빠르게 갈아탐 (매크로·성장)' },
  { key: 'lilu', cik: 1709323, name: '리 루', firm: 'Himalaya Capital', style: '버핏·멍거식 가치투자, 아주 적은 종목 장기 보유 (가치·집중)' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, opt = {}, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { ...opt, headers: { 'User-Agent': UA, ...(opt.headers || {}) }, signal: AbortSignal.timeout(30000) });
      if (r.status === 429) { await sleep(8000); continue; }
      if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
      return r;
    } catch (e) { if (i === tries - 1) throw e; await sleep(1500); }
  }
}
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10);

// ---------- 1. 13F 공시 목록 ----------
async function filingsOf(g) {
  // 회사 이름을 바꿔 공시하는 경우(애크먼: 2026-2분기부터 모회사 Pershing Square Inc.)는 CIK 여러 개를 이어 붙임
  const list = [];
  for (const cik of [].concat(g.cik)) {
    const j = await (await get(`https://data.sec.gov/submissions/CIK${String(cik).padStart(10, '0')}.json`)).json();
    const mine = [];
    const take = (f) => f.form.forEach((form, i) => { if (form === '13F-HR') mine.push({ cik, acc: f.accessionNumber[i], filed: f.filingDate[i], period: f.reportDate[i] }); });
    take(j.filings.recent);
    for (const more of j.filings.files || []) {
      if (mine.length && mine[mine.length - 1].filed < `${new Date().getFullYear() - YEARS}`) break;
      take(await (await get(`https://data.sec.gov/submissions/${more.name}`)).json());
      await sleep(150);
    }
    list.push(...mine);
  }
  // 같은 분기에 원본이 두 번이면 나중 것
  const byPeriod = new Map();
  for (const f of list) if (!byPeriod.has(f.period) || byPeriod.get(f.period).filed < f.filed) byPeriod.set(f.period, f);
  const cut = `${new Date().getFullYear() - YEARS}-01-01`;
  return [...byPeriod.values()].filter((f) => f.period >= cut).sort((a, b) => (a.filed < b.filed ? -1 : 1));
}

function parseInfoTable(xml, dollars) {
  const rows = [];
  for (const m of xml.matchAll(/<(?:\w+:)?infoTable>([\s\S]*?)<\/(?:\w+:)?infoTable>/g)) {
    const t = (tag) => (m[1].match(new RegExp(`<(?:\\w+:)?${tag}>([^<]*)<`)) || [])[1]?.trim() || '';
    if (t('putCall')) continue; // 옵션은 뺌
    const v = Number(t('value')) * (dollars ? 1 : 1000);
    if (v > 0) rows.push({ cusip: t('cusip').toUpperCase(), name: t('nameOfIssuer'), cls: t('titleOfClass'), value: v });
  }
  const by = new Map();
  for (const r of rows) { const o = by.get(r.cusip); if (o) o.value += r.value; else by.set(r.cusip, { ...r }); }
  return [...by.values()].sort((a, b) => b.value - a.value);
}

async function holdingsOf(cik, f) {
  const dir = `https://www.sec.gov/Archives/edgar/data/${cik}/${f.acc.replace(/-/g, '')}`;
  const idx = await (await get(`${dir}/index.json`)).json();
  const xmls = idx.directory.item.map((i) => i.name).filter((n) => /\.xml$/i.test(n) && !/primary_doc/i.test(n));
  const name = xmls.find((n) => /info/i.test(n)) || xmls[0];
  if (!name) return [];
  const xml = await (await get(`${dir}/${name}`)).text();
  const rows = parseInfoTable(xml, f.filed >= '2023-01-03');
  // 13F는 1억 달러 이상만 내는 공시 — 합이 그보다 작으면 2023년 뒤에도 천 달러 단위로 적은 것(드러켄밀러)
  if (rows.reduce((s, r) => s + r.value, 0) < 1e8) for (const r of rows) r.value *= 1000;
  return rows;
}

// ---------- 2. CUSIP → 티커 (OpenFIGI, 결과는 figi-cache.json에 기억) ----------
const FIGI_FIX = { '11271J107': 'BN' }; // OpenFIGI에 미국 거래소가 안 나오는 종목 (브룩필드)
async function mapCusips(cusips) {
  const cache = fs.existsSync(FIGI_CACHE) ? JSON.parse(fs.readFileSync(FIGI_CACHE, 'utf8')) : {};
  Object.assign(cache, FIGI_FIX);
  const need = [...new Set(cusips)].filter((c) => !(c in cache));
  for (let i = 0; i < need.length; i += 10) {
    const batch = need.slice(i, i + 10);
    const r = await get('https://api.openfigi.com/v3/mapping', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(batch.map((c) => ({ idType: /^[A-Z]/.test(c) ? 'ID_CINS' : 'ID_CUSIP', idValue: c }))) }); // 해외 종목(첫 글자 영문)은 CINS
    const j = await r.json();
    j.forEach((res, k) => {
      const d = (res.data || []).find((x) => x.exchCode === 'US') || (res.data || [])[0];
      cache[batch[k]] = d ? d.ticker.replace('/', '-') : null;
    });
    await sleep(2600); // 키 없이 분당 25번
  }
  fs.writeFileSync(FIGI_CACHE, JSON.stringify(cache, null, 0) + '\n');
  return cache;
}

// ---------- 3. 주간 주가 (배당 반영) ----------
async function weekly(ticker) {
  try {
    const r = await get(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=${YEARS + 1}y&interval=1wk&events=div,split`, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 2);
    const res = (await r.json()).chart.result?.[0];
    if (!res?.timestamp) return null;
    const adj = res.indicators.adjclose?.[0]?.adjclose || res.indicators.quote[0].close;
    const m = new Map();
    res.timestamp.forEach((t, i) => { if (adj[i] > 0) m.set(iso(t), adj[i]); });
    return m;
  } catch { return null; }
}

/** 날짜 d에 가장 가까운(그 전) 주가 */
function priceAt(series, dates, d) {
  let p = null;
  for (const x of dates) { if (x > d) break; const v = series.get(x); if (v) p = v; }
  return p;
}

// ---------- 4. 따라 하기 계산 ----------
// 공시가 나온 날(분기 끝 + 약 45일) 상위 10종목을 공시 비중대로 사서 다음 공시 날까지 보유 → 주간 평가액
function follow(periods, prices, weeks) {
  const nav = [];
  let v = 1;
  for (let k = 0; k < periods.length; k++) {
    const start = periods[k].filed, end = periods[k + 1]?.filed || '9999';
    const picks = periods[k].top.filter((h) => h.ticker && prices.get(h.ticker));
    const base = picks.map((h) => ({ h, p0: priceAt(prices.get(h.ticker), weeks, start) })).filter((x) => x.p0);
    const tw = base.reduce((s, x) => s + x.h.value, 0);
    if (!tw) continue;
    const startV = v;
    for (const w of weeks) {
      if (w <= start || w > end) continue;
      let r = 0;
      for (const x of base) r += (x.h.value / tw) * ((priceAt(prices.get(x.h.ticker), weeks, w) ?? x.p0) / x.p0);
      v = startV * r;
      nav.push([w, v]);
    }
  }
  return nav;
}

function stats(nav) {
  if (nav.length < 2) return null;
  const last = nav[nav.length - 1];
  const at = (yrs) => {
    const d = new Date(last[0]); d.setFullYear(d.getFullYear() - yrs);
    const s = d.toISOString().slice(0, 10);
    const first = nav.find((x) => x[0] >= s);
    if (!first || nav[0][0] > s) return null;
    const tot = last[1] / first[1];
    return Math.round((yrs > 1 ? Math.pow(tot, 1 / yrs) - 1 : tot - 1) * 1000) / 10;
  };
  let peak = 0, mdd = 0;
  for (const [, v] of nav) { peak = Math.max(peak, v); mdd = Math.min(mdd, v / peak - 1); }
  const yrs = (new Date(last[0]) - new Date(nav[0][0])) / 31557600000;
  return { y1: at(1), y3: at(3), y5: at(5), y10: at(10), all: Math.round((Math.pow(last[1] / nav[0][1], 1 / yrs) - 1) * 1000) / 10, from: nav[0][0], mdd: Math.round(mdd * 1000) / 10 };
}

/** 같은 날짜들로 맞춘 S&P500(SPY) 평가액 */
function bench(spy, weeks, from) {
  const p0 = priceAt(spy, weeks, from);
  return weeks.filter((w) => w > from).map((w) => [w, priceAt(spy, weeks, w) / p0]);
}
const monthly = (nav) => nav.filter((x, i) => i === nav.length - 1 || x[0].slice(0, 7) !== nav[i + 1][0].slice(0, 7)).map(([d, v]) => [d, Math.round(v * 1000) / 1000]);

// ---------- 실행 ----------
const force = process.argv.includes('--force');
const prev = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
const all = [];
for (const g of GURUS) { all.push({ g, fs: await filingsOf(g) }); await sleep(200); }
const newest = all.map((x) => x.fs.at(-1)?.acc).join(',');
const stale = !prev || Date.now() - new Date(prev.builtAt).getTime() > 7 * 86400000;
if (!force && prev && prev.newest === newest && !stale) {
  console.log(`GURUS_RESULT skip (새 공시 없음, ${prev.builtAt.slice(0, 10)} 계산본 유지)`);
  process.exit(0);
}

for (const x of all) {
  x.periods = [];
  for (const f of x.fs) {
    // 자기 회사 주식(애크먼 모회사가 Pershing Square Inc. 주식을 공시)은 따라 살 종목이 아니라 뺌
    const self = x.g.firm.toUpperCase();
    const h = (await holdingsOf(f.cik, f)).filter((r) => !r.name.toUpperCase().includes(self));
    const total = h.reduce((s, r) => s + r.value, 0);
    x.periods.push({ ...f, total, count: h.length, all: h, top: h.slice(0, TOP) });
    await sleep(150);
  }
  console.log(`${x.g.name}: 공시 ${x.periods.length}개`);
}
const figi = await mapCusips(all.flatMap((x) => x.periods.flatMap((p) => p.all.slice(0, 25).map((h) => h.cusip))));
for (const x of all) for (const p of x.periods) for (const h of p.all) h.ticker = figi[h.cusip] || null;

const tickers = [...new Set(all.flatMap((x) => x.periods.flatMap((p) => p.top.map((h) => h.ticker)).filter(Boolean)))];
const prices = new Map();
const spy = await weekly('SPY');
const weeks = [...spy.keys()].sort();
for (const t of tickers) { const s = await weekly(t); if (s) prices.set(t, s); await sleep(250); }
console.log(`주가: ${prices.size}/${tickers.length}종목`);

const gurus = all.map(({ g, periods }) => {
  const last = periods.at(-1), before = periods.at(-2);
  const prevW = new Map((before?.all || []).map((h) => [h.cusip, h.value / before.total]));
  const nowSet = new Set(last.all.map((h) => h.cusip));
  const holdings = last.all.slice(0, 20).map((h) => {
    const w = h.value / last.total, pw = prevW.get(h.cusip);
    const change = pw === undefined ? 'new' : w > pw * 1.1 ? 'up' : w < pw * 0.9 ? 'down' : 'same';
    return { ticker: h.ticker, name: h.name, value: Math.round(h.value), weight: Math.round(w * 1000) / 10, prevWeight: pw === undefined ? null : Math.round(pw * 1000) / 10, change };
  });
  const sold = (before?.all || []).filter((h) => !nowSet.has(h.cusip) && h.value / before.total >= 0.01)
    .map((h) => ({ ticker: h.ticker, name: h.name, prevWeight: Math.round((h.value / before.total) * 1000) / 10 }));
  const nav = follow(periods, prices, weeks);
  const spyNav = nav.length ? bench(spy, weeks, periods.find((p) => p.top.length)?.filed || weeks[0]) : [];
  const top10 = last.all.slice(0, 10).reduce((s, h) => s + h.value, 0) / last.total;
  return {
    ...g, period: last.period, filed: last.filed, total: Math.round(last.total), count: last.count, top10: Math.round(top10 * 1000) / 10,
    holdings, sold, perf: stats(nav), spy: stats(spyNav), nav: monthly(nav), spyNav: monthly(spyNav),
  };
});

// 대가 연합: 분기마다 다섯 명 상위 10종목 비중을 똑같이 섞어서
const combo = (() => {
  const pts = [];
  for (const x of all) for (const p of x.periods) pts.push({ ...p, who: x.g.key });
  const dates = [...new Set(all.flatMap((x) => x.periods.map((p) => p.filed)))].sort();
  const periods = dates.map((d) => {
    const latest = all.map((x) => x.periods.filter((p) => p.filed <= d).at(-1)).filter(Boolean);
    const m = new Map();
    for (const p of latest) {
      const tw = p.top.reduce((s, h) => s + h.value, 0);
      for (const h of p.top) if (h.ticker) m.set(h.ticker, (m.get(h.ticker) || 0) + h.value / tw / latest.length);
    }
    return { filed: d, top: [...m].map(([ticker, value]) => ({ ticker, value })) };
  });
  const start = periods.findIndex((p) => all.every((x) => x.periods.some((q) => q.filed <= p.filed)));
  const use = periods.slice(Math.max(0, start));
  const nav = follow(use, prices, weeks);
  const spyNav = bench(spy, weeks, use[0].filed);
  return { perf: stats(nav), spy: stats(spyNav), nav: monthly(nav), spyNav: monthly(spyNav) };
})();

// 여러 대가가 함께 가진 종목 (최신 공시 상위 20)
const cons = new Map();
for (const g of gurus) for (const h of g.holdings) if (h.ticker) {
  const c = cons.get(h.ticker) || { ticker: h.ticker, name: h.name, who: [], weightSum: 0, newBy: [] };
  c.who.push(g.key); c.weightSum += h.weight; if (h.change === 'new') c.newBy.push(g.key);
  cons.set(h.ticker, c);
}
const consensus = [...cons.values()].filter((c) => c.who.length >= 2).sort((a, b) => b.who.length - a.who.length || b.weightSum - a.weightSum)
  .map((c) => ({ ...c, weightSum: Math.round(c.weightSum * 10) / 10 }));
const newBuys = gurus.flatMap((g) => g.holdings.filter((h) => h.change === 'new' && h.weight >= 1).map((h) => ({ who: g.key, ticker: h.ticker, name: h.name, weight: h.weight }))).sort((a, b) => b.weight - a.weight);

const out = { format: 'ff-gurus', v: 1, builtAt: new Date().toISOString(), newest, top: TOP, gurus, combo, consensus, newBuys };
fs.writeFileSync(OUT, JSON.stringify(out) + '\n');
console.log(`GURUS_RESULT built gurus=${gurus.length} latest=${gurus.map((g) => g.period).sort().at(-1)} combo5y=${combo.perf?.y5} spy5y=${combo.spy?.y5}`);
