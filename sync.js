/* 手機和電腦同步：資料在裝置上先加密（AES-GCM），再存到 Firebase（Firestore）。
   index.html 透過 window.allenApp 提供讀寫資料的方法，這個檔案只管登入、加密、合併和傳送。

   雲端的樣子：users/{uid}/r/head 是目錄 {s 資料版本, r {名稱: 版本代號}, moved：pw 換過密碼、wipe 資料已清除}，其他每一份是 {rev, n, d}，太大的切成 名稱~1、名稱~2…
   每次寫入都連目錄一起、而且限定目錄沒被別台改過，所以兩台同時存也不會互相蓋掉。
   合併是三方比對：上次同步的內容（base）、這台、雲端。沒有 base（第一次同步）就取聯集，不刪任何東西。 */
(() => {
const KEY = 'AIzaSyDrfsQjxQ7l9YIfSPq5kgF37UaLiIY5DHw', PROJECT = 'allenwu320-27d49'; // Firebase 的 apiKey 和 projectId。這兩個本來就是公開的，資料靠登入、規則和加密保護
const SCHEMA = 1; // 有同步的資料新增欄位時加一，舊版 app 會先停下來等更新，不會把新欄位洗掉
const AUTH = 'https://identitytoolkit.googleapis.com/v1/accounts:', TOKEN = 'https://securetoken.googleapis.com/v1/token', FS = 'https://firestore.googleapis.com/v1/';
const DOCS = `projects/${PROJECT}/databases/(default)/documents`;
const EVERY = 15000, CHUNK = 700000, MAX = 6500000;
const NAMES = { me: '個人資產', watch: '自選', career: '職涯', days: '倒數日', ledger: '記帳', drill: '演練紀錄', tax: '報稅設定', quiz: '考考你成績', prefs: '名稱與外觀', photo: '大頭貼' };
const FIELDS = { income: '每月收入', expense: '每月支出', budget: '每月預算', title: '名稱或職稱', intro: '簡介', nick: '稱呼', hex: '顏色', us: '漲跌顏色', skin: '主題風格' };
const app = window.allenApp, $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const label = n => n.startsWith('card-') ? '名片' : NAMES[n] || n;

/* ---------- 比對與合併 ---------- */
const isObj = v => !!v && typeof v == 'object' && !Array.isArray(v);
// 欄位順序不同也算一樣
const str = v => JSON.stringify(v, (k, x) => isObj(x) ? Object.fromEntries(Object.keys(x).sort().map(y => [y, x[y]])) : x);
const same = (a, b) => str(a) === str(b);
const empty = v => v == null || v === '' || (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length);
const count = a => { const m = new Map(); for (const x of a) { const k = str(x); m.set(k, (m.get(k) || 0) + 1) } return m };
// 清單：兩邊各自新增的都留、各自刪掉的都刪；同一筆兩邊都改過就兩個版本都留
function mergeList(b, l, r, name, note) {
  const B = count(b), L = count(l), R = count(r), left = new Map(), n = k => [B.get(k) || 0, L.get(k) || 0, R.get(k) || 0];
  for (const k of new Set([...L.keys(), ...R.keys()])) {
    const [x, y, z] = n(k);
    // 上次傳到一半斷線時，兩邊會有同一筆新增，取多的那邊就不會變兩筆
    left.set(k, y >= x && z >= x ? Math.max(y, z) : y <= x && z <= x ? Math.min(y, z) : Math.max(0, y + z - x));
  }
  const out = [], take = a => { for (const x of a) { const k = str(x), c = left.get(k); if (c > 0) { left.set(k, c - 1); out.push(x) } } };
  take(r); take(l);
  const gone = [...B.keys()].some(k => !L.has(k) && !R.has(k)), add = (A, Z) => [...A.keys()].some(k => !B.has(k) && !Z.has(k));
  if (gone && add(L, R) && add(R, L)) note(`${label(name)}：可能有同一筆在兩台都改過，兩個版本都留著，請刪掉不要的那筆。`);
  return out;
}
// base 是 undefined 代表沒有共同的起點
function merge(b, l, r, name, note, key) {
  if (same(l, r)) return r;
  if (b !== undefined && same(l, b)) return r;
  if (b !== undefined && same(r, b)) return l;
  if (Array.isArray(l) && Array.isArray(r)) return mergeList(Array.isArray(b) ? b : [], l, r, name, note);
  if (isObj(l) && isObj(r)) {
    const o = {}, B = isObj(b) ? b : {};
    for (const k of new Set([...Object.keys(r), ...Object.keys(l)])) { const v = merge(B[k], l[k], r[k], name, note, k); if (v !== undefined) o[k] = v }
    return o;
  }
  if (empty(l)) return b === undefined || empty(b) ? r : r ?? l;
  if (empty(r)) return l;
  if (name == 'quiz') return Math.max(+l || 0, +r || 0);
  // 只能留一個：第一次同步以雲端為準，之後以這台為準；沒留的那個寫進紀錄
  const [keep, lost] = b === undefined ? [r, l] : [l, r];
  if (name != 'tax') note(`${label(name)}${FIELDS[key] ? '的' + FIELDS[key] : ''}：兩台不一樣，留下「${String(keep).slice(0, 200)}」，沒留的是「${String(lost).slice(0, 2000)}」。`);
  return keep;
}
function mergeRec(name, b, l, r, note) {
  // 這台讀不到（例如瀏覽器清掉了資料）不算刪除，從雲端拿回來
  if (l === undefined) return r;
  if (r === undefined) return l;
  if (b !== undefined && (same(l, b) || same(r, b))) return same(l, b) ? r : l;
  if (name == 'photo') { if (same(l, r)) return r; if (empty(l.photo)) return b === undefined ? r : l; if (empty(r.photo)) return l; note('大頭貼：兩台放了不同的照片，留下' + (b === undefined ? '雲端' : '這台') + '的。'); return b === undefined ? r : l }
  if (b === undefined && name == 'watch' && app.isDefaultWatch(l)) return r;
  const m = merge(b, l, r, name, note);
  if (b === undefined && name == 'tax' && Array.isArray(r.on)) m.on = r.on;
  if (name == 'drill') m.sort((x, y) => x.d < y.d ? -1 : x.d > y.d ? 1 : 0);
  return m;
}

/* ---------- 加密 ---------- */
const te = new TextEncoder(), td = new TextDecoder();
const b64 = u => { let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s) };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), x => x.toString(16).padStart(2, '0')).join('');
// 一組密碼算出三樣東西：雲端登入用的代號和密碼、只留在裝置上的加密鑰匙。真正的 Email 和密碼都不會送出去
async function derive(email, pw) {
  const salt = te.encode('allen-sync-v1:' + email.trim().toLowerCase()), k = await crypto.subtle.importKey('raw', te.encode(pw.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const m = await crypto.subtle.importKey('raw', await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 }, k, 256), 'HKDF', false, ['deriveBits', 'deriveKey']);
  const p = info => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: te.encode(info) });
  const hex = async info => Array.from(new Uint8Array(await crypto.subtle.deriveBits(p(info), m, 256)), x => x.toString(16).padStart(2, '0')).join('');
  return { user: 'u' + (await hex('id')).slice(0, 40) + '@example.com', pass: await hex('login'), key: await crypto.subtle.deriveKey(p('data'), m, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']) };
}
const aad = (n, rev) => te.encode(n + '|' + rev);
async function seal(key, n, rev, v) {
  const iv = crypto.getRandomValues(new Uint8Array(12)), c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(n, rev) }, key, te.encode(JSON.stringify(v)))), o = new Uint8Array(12 + c.length);
  o.set(iv); o.set(c, 12); return o;
}
const unseal = async (key, n, rev, u) => JSON.parse(td.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(0, 12), additionalData: aad(n, rev) }, key, u.subarray(12))));

/* ---------- 這台裝置的同步狀態（IndexedDB allen-sync） ----------
   auth {uid, refresh, key, email}、b:名稱 = {rev, v} 上次同步的內容、log 兩邊都改過的紀錄、before 第一次同步前的備份、stamp 給其他分頁看有沒有變 */
let dbp = null;
const db = () => dbp ||= new Promise((ok, no) => { const r = indexedDB.open('allen-sync', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => { r.result.onclose = () => dbp = null; ok(r.result) }; r.onerror = () => { dbp = null; no(r.error) } });
async function kv(mode, fn) {
  const d = await db();
  return new Promise((ok, no) => { let t; try { t = d.transaction('kv', mode) } catch (e) { dbp = null; no(e); return } const r = fn(t.objectStore('kv')); t.oncomplete = () => ok(r && r.result); t.onerror = t.onabort = () => no(t.error) });
}
const kGet = k => kv('readonly', s => s.get(k)), kPut = (k, v) => kv('readwrite', s => s.put(v, k));
let auth = null, base = new Map(), stamp = null;
async function loadState() {
  const a = await kGet('auth'), st = await kGet('stamp');
  if (st !== stamp || !a !== !auth) {
    const ks = await kv('readonly', s => s.getAllKeys()), vs = await kv('readonly', s => s.getAll());
    base = new Map(ks.map((k, i) => [k, vs[i]]).filter(([k]) => k.startsWith('b:')).map(([k, v]) => [k.slice(2), v]));
    tok = null;
  }
  auth = a || null; stamp = st;
}
async function saveBase(ch) { // ch：[名稱, {rev,v} 或 null（刪掉）]
  if (!ch.length) return;
  const st = rid();
  await kv('readwrite', s => { for (const [n, x] of ch) x ? s.put(x, 'b:' + n) : s.delete('b:' + n); s.put(st, 'stamp') });
  for (const [n, x] of ch) x ? base.set(n, x) : base.delete(n);
  stamp = st;
}
// 重試時會再遇到同一件事，一樣的只記一次
async function addLog(L) {
  if (!L.length) return 0;
  const o = await kGet('log') || [], t = Date.now(), N = [...new Set(L)].filter(m => !o.some(x => x.m == m));
  if (N.length) await kPut('log', [...N.map(m => ({ t, m })), ...o].slice(0, 50));
  return N.length;
}

/* ---------- 連線 ---------- */
class Stop extends Error { constructor(code) { super(code); this.code = code } }
let tok = null;
async function http(url, opt = {}) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 45000);
  let r, j;
  try { r = await fetch(url, { ...opt, signal: c.signal, cache: 'no-store' }); j = await r.json().catch(() => ({})) } catch (e) { throw new Stop('net') } finally { clearTimeout(t) }
  return { ok: r.ok, st: r.status, j, err: String((j.error && (j.error.status || '') + ' ' + (j.error.message || '')) || '') };
}
const post = (url, body, h = {}) => http(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...h }, body: JSON.stringify(body) });
async function sign(kind, d) { // kind：signUp 建立、signInWithPassword 登入
  const r = await post(AUTH + kind + '?key=' + KEY, { email: d.user, password: d.pass, returnSecureToken: true });
  if (!r.ok) throw new Stop(/EMAIL_EXISTS/.test(r.err) ? 'exists' : /EMAIL_NOT_FOUND|INVALID_PASSWORD|INVALID_LOGIN_CREDENTIALS/.test(r.err) ? 'wrong' : /TOO_MANY|QUOTA/.test(r.err) || r.st == 429 ? 'busy' : 'server');
  return { uid: r.j.localId, refresh: r.j.refreshToken, tok: { uid: r.j.localId, t: r.j.idToken, end: Date.now() + (r.j.expiresIn - 120) * 1000 } };
}
async function token() {
  if (tok && tok.uid == auth.uid && Date.now() < tok.end) return tok.t;
  const r = await http(TOKEN + '?key=' + KEY, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: auth.refresh }) });
  if (!r.ok) throw new Stop(/TOKEN_EXPIRED|USER_DISABLED|USER_NOT_FOUND|INVALID_REFRESH_TOKEN/.test(r.err) ? 'login' : 'server');
  tok = { uid: auth.uid, t: r.j.id_token, end: Date.now() + (r.j.expires_in - 120) * 1000 };
  if (r.j.refresh_token && r.j.refresh_token != auth.refresh) { auth.refresh = r.j.refresh_token; await kPut('auth', auth) }
  return tok.t;
}
const path = n => `${DOCS}/users/${auth.uid}/r/${n}`;
async function getDoc(n) {
  const r = await http(FS + path(n), { headers: { Authorization: 'Bearer ' + await token() } });
  if (r.st == 404 && /NOT_FOUND/.test(r.err)) return null;
  if (!r.ok) throw new Stop(r.st == 401 ? (tok = null, 'server') : r.st == 429 ? 'busy' : r.st == 403 ? 'rules' : 'server');
  return r.j;
}
async function getHead() {
  const d = await getDoc('head');
  if (!d) return { r: {}, at: null };
  const f = d.fields || {}, m = (f.r && f.r.mapValue && f.r.mapValue.fields) || {};
  if (f.moved) throw Object.assign(new Stop('moved'), { why: f.moved.stringValue, at: d.updateTime });
  if (+(f.s && f.s.integerValue) > SCHEMA) throw new Stop('old');
  return { r: Object.fromEntries(Object.entries(m).map(([k, v]) => { const [rev, n] = v.stringValue.split('/'); return [k, { rev, n: +n }] })), at: d.updateTime };
}
// 讀的途中被另一台改掉就丟 'again'，整輪重來
async function getRec(n, h) {
  const ds = await Promise.all(Array.from({ length: h.n }, (_, i) => getDoc(i ? n + '~' + i : n)));
  if (ds.some(d => !d || d.fields.rev.stringValue != h.rev)) throw new Stop('again');
  const ps = ds.map(d => unb64(d.fields.d.bytesValue)), u = new Uint8Array(ps.reduce((a, p) => a + p.length, 0)); let o = 0;
  for (const p of ps) { u.set(p, o); o += p.length }
  try { return await unseal(auth.key, n, h.rev, u) } catch (e) { throw new Stop('key') }
}
// 把目錄和內容一次寫進去；目錄被別台改過就丟 'again'
async function commit(head, puts, dels, extra = {}) {
  const r = { ...head.r }, writes = [];
  for (const [n, rev, u] of puts) {
    const k = Math.ceil(u.length / CHUNK), was = head.r[n] ? head.r[n].n : 0; r[n] = { rev, n: k };
    for (let i = 0; i < k; i++) writes.push({ update: { name: path(i ? n + '~' + i : n), fields: { rev: { stringValue: rev }, d: { bytesValue: b64(u.subarray(i * CHUNK, (i + 1) * CHUNK)) } } } });
    for (let i = k; i < was; i++) writes.push({ delete: path(n + '~' + i) });
  }
  for (const n of dels) { for (let i = 0; i < head.r[n].n; i++) writes.push({ delete: path(i ? n + '~' + i : n) }); delete r[n] }
  writes.unshift({ update: { name: path('head'), fields: { s: { integerValue: String(SCHEMA) }, r: { mapValue: { fields: Object.fromEntries(Object.entries(r).map(([k, v]) => [k, { stringValue: v.rev + '/' + v.n }])) } }, ...extra } }, currentDocument: head.at ? { updateTime: head.at } : { exists: false } });
  const x = await post(FS + DOCS + ':commit', { writes }, { Authorization: 'Bearer ' + await token() });
  if (!x.ok) throw new Stop(/FAILED_PRECONDITION|ABORTED|ALREADY_EXISTS|NOT_FOUND/.test(x.err) ? 'again' : x.st == 429 ? 'busy' : x.st == 403 ? 'rules' : 'server');
  return { r, at: x.j.writeResults[0].updateTime };
}

/* ---------- 同步一輪 ---------- */
const big = new Map(); // 太大傳不了的，內容沒變就不再試
async function round() {
  let head = await getHead();
  // 目錄不見了（例如在 Firebase 後台刪掉）就當第一次同步，不會把這台的東西當成被刪除
  const old = head.at ? base : new Map();
  // 正在輸入時先不換畫面上的資料，也不上傳，等存好再一起
  if (app.busy() && Object.keys(head.r).some(n => !old.has(n) || old.get(n).rev != head.r[n].rev)) throw new Stop('wait');
  const loc = await app.read(), names = new Set([...Object.keys(loc), ...Object.keys(head.r), ...old.keys()]);
  const plan = [], notes = [], note = m => notes.push(m);
  for (const n of names) {
    const b = old.get(n), h = head.r[n], card = n.startsWith('card-');
    const r = !h ? undefined : b && b.rev == h.rev ? b.v : await getRec(n, h), l = loc[n];
    let m;
    if (card) {
      // 名片：一邊刪、另一邊沒動才算刪；兩邊都改過就把雲端那張另存一張
      if (l === undefined || r === undefined) { const v = l === undefined ? r : l; m = b && (v === undefined || same(v, b.v)) ? undefined : v }
      else if (same(l, r) || (b && same(r, b.v))) m = l;
      else if (b && same(l, b.v)) m = r;
      else { m = l; const id = Date.now() + plan.length; plan.push({ n: 'card-' + id, l: undefined, r: undefined, m: { ...r, id, name: ((r.name || '名片') + '（另一台）').slice(0, 40) } }); note('名片：同一張在兩台都改過，兩個版本都留著。') }
    } else m = mergeRec(n, b && b.v, l, r, note);
    plan.push({ n, l, r, m, h });
  }
  const mine = plan.filter(p => !same(p.m, p.l)), up = plan.filter(p => !same(p.m, p.r));
  if (mine.length && app.busy()) throw new Stop('wait');
  const base1 = plan.filter(p => !up.includes(p) && p.h && (!old.has(p.n) || old.get(p.n).rev != p.h.rev)).map(p => [p.n, { rev: p.h.rev, v: p.r }]);
  for (const n of base.keys()) if (!head.r[n] && !up.some(p => p.n == n)) base1.push([n, null]);
  let puts = [], size = 0;
  const flush = async (dels = []) => { if (puts.length || dels.length) { head = await commit(head, puts.map(p => [p[0].n, p[1], p[2]]), dels); puts = []; size = 0 } };
  const news = await addLog(notes); notes.length = 0;
  for (const p of up.filter(p => p.m !== undefined && !(big.has(p.n) && big.get(p.n) == str(p.m)))) {
    const rev = rid(), u = await seal(auth.key, p.n, rev, p.m);
    if (u.length > MAX) { big.set(p.n, str(p.m)); notes.push(`${label(p.n)}：檔案太大，沒有同步，只留在原本的裝置。`); continue }
    if (size + u.length > MAX) await flush();
    puts.push([p, rev, u]); size += u.length; base1.push([p.n, { rev, v: p.m }]);
  }
  const dels = up.filter(p => p.m === undefined && head.r[p.n]).map(p => p.n);
  await flush(dels); dels.forEach(n => base1.push([n, null]));
  // 先寫這台的資料，成功了才記成「上次同步的內容」；順序反過來的話，中途關掉會被當成刪除
  if (mine.length) {
    const st = await app.write(mine.map(p => [p.n, p.m, p.l]));
    if (st == 'changed') throw new Stop('again');
    if (st == 'full') throw new Stop('full');
  }
  await saveBase(base1);
  return { news: news + await addLog(notes) };
}
let running = false, again = false, timer = 0, state = { st: 'off' }, fails = 0;
const lock = fn => navigator.locks ? navigator.locks.request('allen-sync', fn) : fn();
const setState = (st, more = {}) => { state = { ...state, st, ...more }; draw() };
async function run() {
  if (running) { again = true; return }
  running = true; clearTimeout(timer);
  try {
    await lock(async () => {
      await loadState();
      if (!auth) { setState('off'); return }
      if (['off', 'login', 'moved'].includes(state.st) || state.st == 'net') setState('run');
      for (let i = 0; ; i++) {
        try { const r = await round(); fails = 0; setState('ok', { at: Date.now(), ...(r.news ? { news: true } : {}) }); break }
        catch (e) { if (e.code == 'again' && i < 6) { await new Promise(r => setTimeout(r, 200 + Math.random() * 600 * (i + 1))); continue } throw e }
      }
    });
  } catch (e) { if (!e.code) console.error(e); fails++; setState(e.code == 'again' ? 'busy' : e.code || 'server') }
  running = false;
  if (again) { again = false; soon(300); return }
  if (auth && !document.hidden && !['moved', 'login', 'old'].includes(state.st)) soon(state.st == 'wait' ? 3000 : state.st == 'ok' ? EVERY : Math.min(300000, EVERY * 2 ** Math.min(fails, 5)));
}
function soon(ms) { clearTimeout(timer); timer = setTimeout(run, ms) }

/* ---------- 登入、停止、換密碼 ---------- */
async function start(d, email, s, revive) {
  await lock(async () => {
    const old = await kGet('auth'); let fresh = !old || old.uid != s.uid;
    auth = { uid: s.uid, refresh: s.refresh, key: d.key, email }; tok = s.tok;
    try { await getHead() } catch (e) {
      // 清除過的帳號可以重新開始；換過密碼的舊帳號不行，不然兩台會各同步各的
      if (e.code == 'moved' && (revive || e.why == 'wipe')) try { await commit({ r: {}, at: e.at }, [], []); fresh = true; e = null } catch (x) { e = x }
      if (e) { tok = null; auth = old || null; throw e.code == 'moved' ? new Stop('oldpw') : e }
    }
    if (!old && !await kGet('before')) await kPut('before', { t: Date.now(), text: await app.backup() });
    // 換了帳號就沒有共同的起點，用聯集合併，不會刪東西
    await kv('readwrite', t => { if (fresh) t.delete(IDBKeyRange.bound('b:', 'b:\uffff')); t.put({ uid: s.uid, refresh: s.refresh, key: d.key, email }, 'auth'); t.put(rid(), 'stamp') });
    await loadState(); tok = s.tok;
  });
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  setState('run'); await run();
}
async function join(email, pw, isNew) {
  const d = await derive(email, pw); let s;
  try { s = await sign(isNew ? 'signUp' : 'signInWithPassword', d) } catch (e) { if (e.code != 'exists') throw e; s = await sign('signInWithPassword', d) }
  await start(d, email, s);
}
// 清掉目前帳號在雲端的內容，並留下記號，另一台看到就會請你重新登入
async function wipe(why) {
  for (let i = 0; i < 6; i++) try { const h = await getHead(); await commit(h, [], Object.keys(h.r), { moved: { stringValue: why } }); return } catch (e) { if (e.code == 'moved') return; if (e.code != 'again') throw e }
  throw new Stop('busy');
}
async function forget() { await lock(async () => { await kv('readwrite', s => { s.delete(IDBKeyRange.bound('b:', 'b:\uffff')); s.delete('auth'); s.put(rid(), 'stamp') }); await loadState() }); clearTimeout(timer); setState('off') }
// 新密碼等於新的雲端帳號：先開好新的，再清舊的，資料從這台重新上傳
async function repass(pw) {
  await run(); if (state.st != 'ok') throw new Stop(state.st);
  const email = auth.email, d = await derive(email, pw), s = await sign('signUp', d).catch(e => { if (e.code == 'exists') return sign('signInWithPassword', d); throw e });
  if (s.uid == auth.uid) throw new Stop('samepw');
  await lock(() => wipe('pw')); await start(d, email, s, true);
}

/* ---------- 畫面 ---------- */
const hm = t => new Date(t).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
const MSG = {
  run: ['info', '同步中…'], wait: ['info', '等你輸入完就會同步'], net: ['warn', '目前連不上網路，連上後會自動同步'], server: ['warn', '雲端暫時沒有回應，會自動再試'], busy: ['warn', '雲端忙線中，會自動再試'],
  rules: ['bad', '雲端不讓這個帳號讀寫，請檢查 Firebase 的規則設定'], login: ['bad', '登入過期了，請重新登入'], moved: ['bad', '密碼換過或雲端資料已清除，這台請重新登入'], old: ['bad', '另一台的 app 版本比較新，請關掉這個 app 再重開一次'],
  key: ['bad', '雲端的資料解不開，這台先停止同步。你的資料沒有被改動'], full: ['bad', '這台裝置的空間不夠，有些資料存不下，所以先停止同步']
};
const ERR = { wrong: 'Email 或密碼不對。請確認和第一台裝置輸入的一模一樣。', net: '連不上網路，等一下再試。', busy: '試太多次了，等幾分鐘再試。', server: '雲端沒有回應，等一下再試。', samepw: '新密碼和現在的一樣。', oldpw: '這是換過之前的舊密碼，請用新密碼登入。', rules: MSG.rules[1] };
const stat = () => state.st == 'ok' ? ['ok', '已同步 · ' + hm(state.at)] : MSG[state.st] || ['info', '還沒開啟'];
const on = () => !!auth;
let mode = '', working = false;
const field = (id, l, type, ac, ph = '') => `<label for="${id}">${l}</label><input class="in" id="${id}" type="${type}" autocomplete="${ac}" autocapitalize="none" spellcheck="false" placeholder="${ph}">`;
const form = isNew => `<form id="syf" data-m="${isNew ? 'new' : 'in'}">${field('sye', 'Email（只當帳號名稱，不會寄信給你）', 'email', 'username', 'name@example.com')}
  ${field('syp', isNew ? '設一組同步密碼（至少 10 個字）' : '同步密碼', 'password', isNew ? 'new-password' : 'current-password')}${isNew ? field('syp2', '再輸入一次密碼', 'password', 'new-password') : ''}
  <label class="syshow"><input type="checkbox" id="sys"> 顯示密碼</label>
  ${isNew ? '<div class="chk v-warn"><b>密碼請記好</b><p>資料用這組密碼加密，忘記的話，雲端那份誰都打不開。手機跳出「儲存密碼」時請按儲存。裝置裡原本的資料不會受影響，可以從還在同步的那台重設密碼。</p></div>' : ''}
  <p class="msg" id="sym" role="alert"></p><button class="pri" id="syok">${isNew ? '開始同步' : '登入並同步'}</button><button type="button" class="sbtn wide" data-sy="" style="margin-top:8px">返回</button></form>`;
async function page() {
  const el = $('sybody'), log = on() ? await kGet('log').catch(() => null) || [] : [], before = await kGet('before').catch(() => null);
  if (!KEY) { el.innerHTML = '<h2>手機和電腦同步</h2><p class="wait">雲端還沒設定好，目前不能開啟。</p><button class="pri" data-close="1">知道了</button>'; return }
  const [c, t] = stat();
  if (mode == 'new' || mode == 'in') el.innerHTML = `<h2>${mode == 'new' ? '第一台裝置：開啟同步' : '另一台已經開好：登入'}</h2><p class="wait">${mode == 'new' ? '建議從有資料的那台（通常是手機）開始。' : '輸入和第一台一樣的 Email 和密碼。這台原本的資料會和雲端合在一起，不會被清掉。'}</p>${form(mode == 'new')}`;
  else if (mode == 'pw') el.innerHTML = `<h2>換同步密碼</h2><p class="wait">換好之後，另一台要用新密碼重新登入。換之前，請先確認另一台也是「已同步」。</p><form id="syf" data-m="pw"><input type="hidden" autocomplete="username" value="${esc(auth.email)}">${field('syp', '新密碼（至少 10 個字）', 'password', 'new-password')}${field('syp2', '再輸入一次', 'password', 'new-password')}<label class="syshow"><input type="checkbox" id="sys"> 顯示密碼</label><p class="msg" id="sym" role="alert"></p><button class="pri" id="syok">換密碼</button><button type="button" class="sbtn wide" data-sy="" style="margin-top:8px">返回</button></form>`;
  else if (!on()) el.innerHTML = `<h2>手機和電腦同步</h2><p class="wait">開啟後，手機和電腦的資產、記帳、職涯、名片、倒數日、演練紀錄和設定會自動保持一樣。資料會先在裝置上加密才上傳，只有你的密碼打得開。</p>
    <button class="pri" data-sy="new">這是第一台，開始設定</button><button class="sbtn wide" data-sy="in" style="margin-top:8px">另一台已經開好，登入</button>${before ? '<button class="sbtn wide" data-sy="before" style="margin-top:8px">下載第一次同步前的備份</button>' : ''}<button class="sbtn wide" data-close="1" style="margin-top:8px">關閉</button>`;
  else el.innerHTML = `<h2>手機和電腦同步</h2><div class="verdict v-${c}" id="syst" role="status">${t}</div><p class="wait">帳號 ${esc(auth.email)}。app 打開時會自動同步，另一台大約 15 秒內會更新。</p>
    ${['login', 'moved'].includes(state.st) ? '<button class="pri" data-sy="in">重新登入</button>' : '<button class="pri" data-sy="now">立刻同步</button>'}
    ${log.length ? `<label>需要你看一下的地方</label><div class="card sylog">${log.map(x => `<p><small>${new Date(x.t).toLocaleDateString('zh-TW')} ${hm(x.t)}</small>${esc(x.m)}</p>`).join('')}</div><button class="sbtn wide" data-sy="clr">看過了，清除</button>` : ''}
    <label>其他</label><div class="bk"><button class="sbtn" data-sy="pw">換密碼</button><button class="sbtn" data-sy="off">這台停止同步</button>${before ? '<button class="sbtn" data-sy="before">同步前的備份</button>' : ''}<button class="sbtn" data-sy="wipe">刪除雲端資料</button></div>
    <p class="msg" id="sym" role="alert"></p><button class="sbtn wide" data-close="1" style="margin-top:12px">關閉</button>`;
}
const text = () => !on() ? '手機和電腦同步' : state.news ? '同步：有地方需要你看一下' : stat()[0] == 'ok' ? stat()[1] : '同步：' + stat()[1];
const alarm = () => on() && (stat()[0] == 'bad' || !!state.news);
let wasOn = null;
function draw() {
  document.querySelectorAll('[data-sync]').forEach(b => { b.textContent = text(); b.classList.toggle('sybad', alarm()); if (b.dataset.sync == 'home') b.hidden = !alarm() });
  if (wasOn !== on()) { const first = wasOn === null; wasOn = on(); if (!first || wasOn) app.refresh() }
  if (!$('sysheet').hidden && !mode && !working) page();
}
const dl = (text, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = name; document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove() }, 1000) };
document.addEventListener('click', e => { if (e.target.closest('[data-sync]')) { mode = ''; state.news = false; document.querySelectorAll('.sheet').forEach(s => s.hidden = true); page(); $('sysheet').hidden = false; $('sybody').scrollTop = 0; draw() } });
$('sybody').addEventListener('change', e => { if (e.target.id == 'sys') ['syp', 'syp2'].forEach(i => { if ($(i)) $(i).type = e.target.checked ? 'text' : 'password' }) });
$('sybody').addEventListener('click', async e => {
  const b = e.target.closest('[data-sy]'); if (!b || working) return; const k = b.dataset.sy;
  if (['', 'new', 'in', 'pw'].includes(k)) { mode = k; await page(); $('sybody').scrollTop = 0 }
  else if (k == 'now') { state.st = 'run'; draw(); run() }
  else if (k == 'clr') { await kPut('log', []); page() }
  else if (k == 'before') { const x = await kGet('before'); dl(x.text, 'finance-backup-before-sync.json') }
  else if (k == 'off') { if (confirm('這台停止同步？這台的資料會留著，雲端和另一台也不受影響。')) { await forget(); page() } }
  else if (k == 'wipe') { if (!confirm('刪除雲端上的資料，並停止同步？每台裝置裡自己的資料都會留著。')) return; working = true; b.disabled = true; try { await lock(async () => { await loadState(); await wipe('wipe') }); await forget(); working = false; page() } catch (x) { working = false; b.disabled = false; $('sym').textContent = ERR[x.code] || ERR.server } }
});
$('sybody').addEventListener('submit', async e => {
  e.preventDefault(); if (working) return;
  const m = e.target.dataset.m, pw = $('syp').value, say = t => { $('sym').textContent = t }, email = $('sye') ? $('sye').value.trim() : '';
  if ($('sye') && !/^\S+@\S+\.\S+$/.test(email)) return say('請輸入 Email。');
  if (m != 'in' && pw.length < 10) return say('密碼至少要 10 個字，可以用一句只有你知道的話。');
  if (m != 'in' && pw != $('syp2').value) return say('兩次輸入的密碼不一樣。');
  if (!pw) return say('請輸入密碼。');
  const ok = $('syok'), txt = ok.textContent; working = true; ok.disabled = true; ok.textContent = '處理中…'; say('');
  try { if (m == 'pw') await repass(pw); else await join(email, pw, m == 'new'); mode = ''; working = false; await page() }
  catch (x) { if (!x.code) console.error(x); working = false; ok.disabled = false; ok.textContent = txt; say(ERR[x.code] || (MSG[x.code] || [])[1] || ERR.server) }
});

window.allenSync = { on, text, alarm, where: (a, b) => on() ? b : a };
if (KEY) {
  addEventListener('allen-save', () => { if (auth) soon(1200) });
  document.addEventListener('visibilitychange', () => { if (auth) { if (document.hidden) { clearTimeout(timer); if (state.st == 'ok') run() } else run() } });
  addEventListener('online', () => { if (auth) run() });
  run();
}
draw();
})();
