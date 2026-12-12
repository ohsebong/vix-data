// 아주 작은 PDF 글자 추출기 (외부 라이브러리 없음): 표준 암호(RC4) + FlateDecode + Type0/ToUnicode 글꼴 + Tj/TJ — 미 하원 재산·거래 신고서 읽기용
const zlib = require('zlib');
const crypto = require('crypto');
const PAD = Buffer.from('28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A', 'hex');
const rc4 = (key, data) => { const S = [...Array(256).keys()]; let j = 0; for (let i = 0; i < 256; i++) { j = (j + S[i] + key[i % key.length]) & 255; [S[i], S[j]] = [S[j], S[i]]; } const out = Buffer.alloc(data.length); let i = 0; j = 0; for (let k = 0; k < data.length; k++) { i = (i + 1) & 255; j = (j + S[i]) & 255; [S[i], S[j]] = [S[j], S[i]]; out[k] = data[k] ^ S[(S[i] + S[j]) & 255]; } return out; };
const md5 = (...b) => crypto.createHash('md5').update(Buffer.concat(b)).digest();
function pdfText(buf) {
  const s = buf.toString('latin1');
  const objs = new Map();
  const re = /(\d+)\s+0\s+obj\b/g; let m;
  while ((m = re.exec(s))) { const end = s.indexOf('endobj', m.index); objs.set(+m[1], { start: m.index + m[0].length, end }); re.lastIndex = end; }
  const body = (n) => { const o = objs.get(n); return o ? s.slice(o.start, o.end) : ''; };
  // 표준 암호(빈 사용자 비밀번호, RC4 V1·V2) — 하원 연간 재산 신고서가 이 방식
  let fileKey = null;
  const enc = s.match(/\/Encrypt\s+(\d+)\s+0\s+R/);
  if (enc) {
    const e = body(+enc[1]);
    const O = Buffer.from(e.match(/\/O\s*<([0-9a-fA-F]+)>/)[1], 'hex');
    const P = +e.match(/\/P\s+(-?\d+)/)[1], R = +e.match(/\/R\s+(\d+)/)[1];
    const n = R >= 3 ? (+(e.match(/\/Length\s+(\d+)/) || [0, 40])[1]) / 8 : 5;
    const id = Buffer.from(s.match(/\/ID\s*\[\s*<([0-9a-fA-F]+)>/)[1], 'hex');
    const pb = Buffer.alloc(4); pb.writeInt32LE(P);
    let k = md5(PAD, O, pb, id);
    if (R >= 3) for (let i = 0; i < 50; i++) k = md5(k.slice(0, n));
    fileKey = k.slice(0, n);
  }
  const objKey = (num) => { const b = Buffer.alloc(5); b.writeUIntLE(num, 0, 3); b.writeUIntLE(0, 3, 2); return md5(fileKey, b).slice(0, Math.min(fileKey.length + 5, 16)); };
  const stream = (n) => {
    const o = objs.get(n); if (!o) return '';
    const t = s.slice(o.start, o.end); const i = t.search(/stream\r?\n/); if (i < 0) return '';
    const st = o.start + i + t.slice(i).match(/stream\r?\n/)[0].length; const en = s.indexOf('endstream', st);
    let d = buf.slice(st, en);
    if (fileKey) d = rc4(objKey(n), d);
    if (/FlateDecode/.test(t.slice(0, i))) { try { d = zlib.inflateSync(d); } catch { try { d = zlib.inflateSync(d.slice(0, -1)); } catch { return ''; } } }
    return d.toString('latin1');
  };
  const cmapOf = (n) => {
    const c = stream(n), map = new Map();
    for (const b of c.match(/beginbfchar([\s\S]*?)endbfchar/g) || []) for (const [, a, u] of b.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) map.set(parseInt(a, 16), hexU(u));
    for (const b of c.match(/beginbfrange([\s\S]*?)endbfrange/g) || []) for (const [, a, z, u] of b.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) { const lo = parseInt(a, 16), hi = parseInt(z, 16), base = parseInt(u, 16); for (let k = lo; k <= hi; k++) map.set(k, String.fromCodePoint(base + k - lo)); }
    return map;
  };
  const hexU = (h) => { let r = ''; for (let i = 0; i < h.length; i += 4) r += String.fromCharCode(parseInt(h.slice(i, i + 4), 16)); return r; };
  const lines = [];
  const fontsOf = (res) => {
    let fd = res.match(/\/Font\s*(<<[\s\S]*?>>|\d+\s+0\s+R)/); if (!fd) return {};
    fd = fd[1].startsWith('<<') ? fd[1] : body(+fd[1].match(/\d+/)[0]);
    const fonts = {};
    for (const [, name, ref] of fd.matchAll(/\/(\w+)\s+(\d+)\s+0\s+R/g)) { const fb = body(+ref); const tu = fb.match(/\/ToUnicode\s+(\d+)\s+0\s+R/); fonts[name] = { cmap: tu ? cmapOf(+tu[1]) : null, two: /Type0/.test(fb) }; }
    return fonts;
  };
  // 글자가 든 내용: 쪽(Page)의 Contents + 폼(XObject Form) 스트림
  const jobs = [];
  for (const [n] of objs) {
    const b = body(n);
    if (/\/Type\s*\/Page\b/.test(b)) {
      let res = b.match(/\/Resources\s+(\d+)\s+0\s+R/); res = res ? body(+res[1]) : b;
      const cs = b.match(/\/Contents\s*(\[[^\]]*\]|\d+\s+0\s+R)/); if (!cs) continue;
      jobs.push({ fonts: fontsOf(res), c: [...cs[1].matchAll(/(\d+)\s+0\s+R/g)].map((x) => stream(+x[1])).join('\n') });
    } else if (/\/Subtype\s*\/Form/.test(b.slice(0, b.search(/stream\r?\n/) + 1 || undefined))) {
      const head = b.slice(0, b.search(/stream\r?\n/));
      let res = head.match(/\/Resources\s+(\d+)\s+0\s+R/); res = res ? body(+res[1]) : head;
      jobs.push({ fonts: fontsOf(res), c: stream(n) });
    }
  }
  for (const { fonts, c } of jobs) {
    let f = null, line = '', lastY = null;
    const dec = (tok) => {
      if (tok.startsWith('<')) { const h = tok.slice(1, -1); let r = ''; const w = f && f.two ? 4 : 2; for (let i = 0; i < h.length; i += w) { const code = parseInt(h.slice(i, i + w), 16); r += f && f.cmap && f.cmap.has(code) ? f.cmap.get(code) : String.fromCharCode(code); } return r; }
      const raw = tok.slice(1, -1).replace(/\\([nrtbf()\\]|\d{1,3})/g, (_, e) => (/\d/.test(e) ? String.fromCharCode(parseInt(e, 8)) : { n: '\n', r: '', t: ' ', b: '', f: '' }[e] ?? e));
      if (f && f.cmap) { let r = ''; if (f.two) { for (let i = 0; i + 1 < raw.length; i += 2) { const code = raw.charCodeAt(i) * 256 + raw.charCodeAt(i + 1); r += f.cmap.get(code) ?? ''; } } else for (const ch of raw) r += f.cmap.get(ch.charCodeAt(0)) ?? ch; return r; }
      return raw;
    };
    const tk = /\/(\w+)\s+[\d.]+\s+Tf|(-?[\d.]+)\s+(-?[\d.]+)\s+Td|(?:-?[\d.]+\s+){5}(-?[\d.]+)\s+Tm|T\*|(<[0-9a-fA-F]*>|\((?:\\.|[^\\)])*\))\s*(?:Tj|'|")|\[((?:\\.|[^\]])*)\]\s*TJ|ET/g;
    let k;
    const nl = () => { if (line.trim()) lines.push(line.trim()); line = ''; };
    while ((k = tk.exec(c))) {
      if (k[1]) { f = fonts[k[1]] || null; continue; }
      if (k[2] !== undefined) { if (Math.abs(+k[3]) > 0.1) nl(); else line += ' '; continue; }
      if (k[4] !== undefined) { const y = +k[4]; if (lastY !== null && Math.abs(y - lastY) > 2) nl(); else if (line) line += ' '; lastY = y; continue; }
      if (k[0] === 'T*') { nl(); continue; }
      if (k[5]) { line += dec(k[5]); continue; }
      if (k[6] !== undefined) { for (const p of k[6].match(/<[0-9a-fA-F]*>|\((?:\\.|[^\\)])*\)|-?[\d.]+/g) || []) { if (/^-?[\d.]+$/.test(p)) { if (+p < -200) line += ' '; } else line += dec(p); } continue; }
    }
    nl();
  }
  return lines;
}
module.exports = { pdfText };
if (require.main === module) console.log(pdfText(require('fs').readFileSync(process.argv[2])).join('\n'));
