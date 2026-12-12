// 미 하원의원 주식 보유 추정 (낸시 펠로시) — 13F가 없는 대신 하원 공식 신고서 두 가지로 만든다
//   1) 연간 재산 신고(Annual Report, 12월 31일 보유 자산과 금액 범위) → 그해 말 보유 종목
//   2) 주식 거래 신고(PTR, 거래 뒤 45일 안) → 신고가 나올 때마다 산 것은 더하고 판 것은 뺌
// 금액은 '$1,000,001 - $5,000,000'처럼 범위로만 공개 → 가운데 값으로 비중을 추정. 자료: disclosures-clerk.house.gov (무료·키 없음)
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
const { pdfText } = createRequire(import.meta.url)('./pdftext.cjs');

const BASE = 'https://disclosures-clerk.house.gov/public_disc';
// 이름이 바뀐 종목 (Yahoo에서 옛 티커로는 주가가 안 나옴)
const RENAME = { FB: 'META', SQ: 'XYZ', TWTR: null };

async function get(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (family-finance research)' }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) { if (i === tries - 1) throw e; await new Promise((s) => setTimeout(s, 1500)); }
  }
}

/** zip 안 파일 하나 꺼내기 (중앙 디렉터리 읽기, 외부 라이브러리 없음) */
function unzipOne(buf, test) {
  let e = buf.length - 22; while (e > 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  let p = buf.readUInt32LE(e + 16); const n = buf.readUInt16LE(e + 10);
  for (let i = 0; i < n; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nl).toString();
    if (test(name)) {
      const ds = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
      const data = buf.slice(ds, ds + csize);
      return method === 8 ? zlib.inflateRawSync(data) : data;
    }
    p += 46 + nl + xl + cl;
  }
  return null;
}

const iso = (mdy) => { const [m, d, y] = mdy.split('/').map(Number); return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; };
/** 금액 범위 → 가운데 값 */
function mid(t) {
  const n = (t.match(/\$[\d,]+/g) || []).map((x) => Number(x.replace(/[$,]/g, '')));
  if (!n.length) return 0;
  if (/over/i.test(t) || n.length === 1) return n[0];
  return (n[0] + n[1]) / 2;
}
const fixT = (t) => (t in RENAME ? RENAME[t] : t);
const clean = (s) => s.replace(/\s+/g, ' ').trim();
/** 종목 이름 앞에 붙어 온 앞 칸 글자(소유자 SP·JT, 설명문, 체크박스 gfedc) 떼기 */
const nameOf = (s) => clean(clean(s).split(/gfedcb?/).pop()).split(/(?:^|\s)(?:SP|JT|DC)\s+/).pop().replace(/^[^A-Za-z]+/, '').trim();

/** 신고 목록 (연도별 색인 zip의 XML) */
async function filings(last, first, fromYear) {
  const out = [];
  for (let y = fromYear; y <= new Date().getFullYear(); y++) {
    let xml;
    try { xml = unzipOne(await get(`${BASE}/financial-pdfs/${y}FD.zip`), (n) => /\.xml$/i.test(n))?.toString('utf8'); } catch { continue; }
    if (!xml) continue;
    for (const [, b] of xml.matchAll(/<Member>([\s\S]*?)<\/Member>/g)) {
      const g = (t) => (b.match(new RegExp(`<${t}>([^<]*)</${t}>`)) || [])[1] || '';
      if (g('Last') !== last || !g('First').startsWith(first)) continue;
      const type = g('FilingType');
      if (type !== 'O' && type !== 'P') continue; // O 연간 재산 · P 거래
      out.push({ type, year: y, doc: g('DocID'), filed: iso(g('FilingDate')) });
    }
  }
  return out.sort((a, b) => (a.filed < b.filed ? -1 : 1));
}

/** 연간 재산 신고 → 주식·옵션 보유 [{ticker, name, value}] */
function parseAnnual(text) {
  const t = clean(text.join(' '));
  const a = t.search(/S\s*c\s*H\s*e\s*D\s*u\s*l\s*e\s*b|SCHEDULE B/i); // 거래(Schedule B) 앞까지만
  const body = a > 0 ? t.slice(0, a) : t;
  const out = new Map();
  const re = /([A-Za-z0-9&.,'\- ]{2,90}?)\s*\(([A-Z]{1,5}(?:[.\-][A-Z])?)\)\s*(?:\[(\w\w)\])?\s*(?:SP|JT|DC)?\s*(Over \$[\d,]+|\$[\d,]+\s*-\s*\$[\d,]+|None)/g;
  for (const m of body.matchAll(re)) {
    if (m[3] && m[3] !== 'ST' && m[3] !== 'OP') continue; // 펀드·부동산·예금 등은 뺌
    const tk = fixT(m[2]); if (!tk) continue;
    const v = mid(m[4]); if (!v) continue;
    const o = out.get(tk) || { ticker: tk, name: nameOf(m[1]), value: 0 };
    o.value += v; out.set(tk, o);
  }
  return [...out.values()];
}

/** 거래 신고 → [{ticker, name, side 'P'|'S'|'SP', date, amount}] */
function parsePtr(text) {
  const t = clean(text.join(' '));
  const re = /([A-Za-z0-9&.,'\- ]{2,90}?)\s*\(([A-Z]{1,5}(?:[.\-][A-Z])?)\)\s*\[(ST|OP)\]\s*(P|S\s*\(partial\)|S|E)\s*(\d{2}\/\d{1,2}\/\d{4})\s*(?:\d{2}\/\d{1,2}\/\d{4})?\s*(Over \$[\d,]+|\$[\d,]+\s*-\s*\$[\d,]+)/g;
  const out = [];
  for (const m of t.matchAll(re)) {
    const tk = fixT(m[2]); if (!tk) continue;
    const side = m[4].startsWith('S') ? (/partial/.test(m[4]) ? 'SP' : 'S') : m[4];
    if (side === 'E') continue; // 교환(합병 등)은 뺌
    out.push({ ticker: tk, name: nameOf(m[1]), side, date: iso(m[5]), amount: mid(m[6]) });
  }
  return out;
}

/** 신고 시점마다 추정 보유 → gurus.mjs의 periods와 같은 모양 */
export async function housePeriods({ last = 'Pelosi', first = 'Nancy', years = 11 } = {}) {
  const fromYear = new Date().getFullYear() - years;
  const list = await filings(last, first, fromYear);
  const docs = [];
  for (const f of list) {
    const url = f.type === 'O' ? `${BASE}/financial-pdfs/${f.year}/${f.doc}.pdf` : `${BASE}/ptr-pdfs/${f.year}/${f.doc}.pdf`;
    try {
      const text = pdfText(await get(url));
      docs.push(f.type === 'O' ? { ...f, asOf: `${f.year}-12-31`, holdings: parseAnnual(text) } : { ...f, trades: parsePtr(text) });
    } catch (e) { console.log(`  신고서 못 읽음 ${f.doc}: ${e.message}`); }
    await new Promise((s) => setTimeout(s, 200));
  }
  // 첫 연간 신고부터 시작
  const periods = [];
  let cur = null, asOf = null;
  const seenTrades = []; // 이미 공개된 거래 (연간 신고로 다시 맞출 때 그 뒤 거래를 다시 반영)
  const apply = (m, tr) => {
    const o = m.get(tr.ticker);
    if (tr.side === 'P') m.set(tr.ticker, { ticker: tr.ticker, name: o?.name || tr.name, value: (o?.value || 0) + tr.amount });
    else if (tr.side === 'S') m.delete(tr.ticker);
    else if (o) { o.value -= tr.amount; if (o.value <= 0) m.delete(tr.ticker); }
  };
  for (const d of docs) {
    if (d.type === 'O') {
      if (!d.holdings.length) continue;
      cur = new Map(d.holdings.map((h) => [h.ticker, { ...h }]));
      asOf = d.asOf;
      for (const tr of seenTrades) if (tr.date > d.asOf) apply(cur, tr);
    } else {
      seenTrades.push(...d.trades);
      if (!cur || !d.trades.length) continue;
      for (const tr of d.trades) apply(cur, tr);
      asOf = d.trades.map((x) => x.date).sort().at(-1);
    }
    const all = [...cur.values()].filter((h) => h.value > 0).sort((a, b) => b.value - a.value).map((h) => ({ ...h, cusip: h.ticker }));
    const total = all.reduce((s, h) => s + h.value, 0);
    const p = { filed: d.filed, period: asOf, total, count: all.length, all, kind: d.type };
    if (periods.at(-1)?.filed === p.filed) periods[periods.length - 1] = p; else periods.push(p);
  }
  // 최근 1년 거래 (최신순)
  const cut = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
  const recent = seenTrades.filter((t) => t.date >= cut).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 20);
  return { periods, newest: list.at(-1)?.doc || '', recent };
}

// 따로 실행하면 확인용 출력
if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('house.mjs')) {
  const r = await housePeriods();
  for (const p of r.periods) console.log(p.filed, p.kind, p.period, p.count, p.all.slice(0, 6).map((h) => `${h.ticker}:${(h.value / p.total * 100).toFixed(0)}%`).join(' '));
  console.log('recent', r.recent.slice(0, 5));
}
