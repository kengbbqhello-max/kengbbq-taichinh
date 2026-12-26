// TỰ SINH từ server.js bằng cong-cu-chuyen-cloud/convert-tc.mjs rồi chỉnh tay; sửa nghiệp vụ ở đây, không sửa server.js (bản chạy trên máy).
// TÀI CHÍNH v1 (Kẻng BBQ): web admin phụ của chuỗi, theo dõi thu chi và báo cáo tài chính từng chi nhánh.
//   - Tài khoản do KẺNG BBQ TỔNG tạo và đẩy sang /internal/sync. Vai trò: quanly (không gắn chi nhánh = TỔNG, chỉ xem + nạp TK chi tiêu), quanly chi nhánh (nhập doanh thu, chi tiêu), leader (chỉ nhập chi tiêu bằng TK chi tiêu).
//   - Doanh thu nhập theo ngày, tách tiền mặt / chuyển khoản. Chi tiêu tách tiền mặt / chuyển khoản / TK chi tiêu (tài khoản ngân hàng dùng chung, quán nạp tiền vào, leader tiêu ra).
//   - Giá vốn và trị giá tồn kho tự lấy từ KIỂM KHO CN (report.js), nên lãi gộp và lãi ròng không cần nhập tay.
//   node server.js           → dữ liệu thật ở data/taichinh.db
//   node server.js --demo    → dữ liệu mẫu trong bộ nhớ
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { buildReport, loadReportData, financeSummary, fetchKho, fetchKhoDirect, fetchTongCached, fundBalance, fundBalancesByBranch, mainBalancesByBranch, readTongDirect, SINCE, periodRange, addDays, CATS, KHOTONG, MUA_CATS, CHITIEU_CATS, OP_CATS, METHODS, NAP, KHO } from './report.js';
import { verifySsoWeb, ssoFail } from './sso.js';
import { edgeCacheJson } from './pg.js';
import { signSession, verifySession, persistRevoke, syncRevocations, cookieStr } from './session-cookie.js';


class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = (m, s = 400) => new HttpError(s, m);
const amap = (arr, f) => Promise.all(arr.map(f)); // map có await bên trong callback
const str = (v, name, max = 100, req = true) => { const s = String(v ?? '').trim(); if (req && !s) throw bad(`Thiếu ${name}`); if (s.length > max) throw bad(`${name} quá dài`); return s; };
const int = (v, name, { min = 0, max = 1e12 } = {}) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name} không hợp lệ`); return n; };
const money = (v, name, min = 0) => { const n = Number(v ?? 0); if (!Number.isFinite(n) || n < min || n > 1e11) throw bad(`${name} không hợp lệ`); return Math.round(n); };
const signedMoney = (v, name) => { const n = Number(v ?? 0); if (!Number.isFinite(n) || Math.abs(n) > 1e11) throw bad(`${name} không hợp lệ`); return Math.round(n); };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const date = (v, name = 'ngày') => { if (!DATE.test(String(v)) || Number.isNaN(Date.parse(v))) throw bad(`${name} không hợp lệ`); return String(v); };
const dateStr = d => new Date(d.getTime() + 7 * 3600e3).toISOString().slice(0, 10);
const sameSecret = (got, want) => { const a = Buffer.from(String(got || '')), b = Buffer.from(String(want || '')); return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b); };
const USERNAME = /^[a-z0-9._-]{3,30}$/;
export const ROLES = ['quanly', 'leader', 'ketoan']; // ketoan = Kế Toán: không gắn chi nhánh, TỔNG phân chi nhánh được xem và nhập (bảng grants)
const BACK_DAYS = 62; // chỉ cho nhập lùi tối đa ~2 tháng, tránh sửa số của kỳ đã chốt từ lâu

export function createApp({ demo = false, syncSecret = '', sessionSecret = '', khoUrl = 'https://kengbbq-kiemkho.pages.dev', khoTongUrl = 'https://kengbbq-tongkho.pages.dev', fetchFn, directPg = false } = {}) {
  const scSecret = sessionSecret || syncSecret;
  const SC_SCOPE = 'tc';
  const als = new AsyncLocalStorage(), cur = () => als.getStore().db;
  const q = (sql, ...a) => cur().all(sql, ...a), q1 = (sql, ...a) => cur().get(sql, ...a);
  const ID_TABLES = new Set(['tc_users', 'tc_revenue', 'tc_expenses', 'tc_fund', 'tc_opening_log', 'tc_cashbank', 'tc_cashbank_log']);
  const run = async (sql, ...a) => { // giống SQLite: trả { lastInsertRowid, changes }
    const m = /^\s*insert\s+into\s+(\w+)/i.exec(sql);
    if (m && ID_TABLES.has(m[1]) && !/on conflict/i.test(sql)) return { lastInsertRowid: await cur().insert(sql, ...a), changes: 1 };
    return cur().run(sql, ...a);
  };
  const tx = fn => { const st = als.getStore(); return st.inTx ? fn() : st.db.tx(t => als.run({ db: t, inTx: true }, fn)); };
  // Mật khẩu băm bcrypt ngay trong Postgres (Worker gói Free chỉ có 10ms CPU).
  const hashPw = async pw => (await q1("select extensions.crypt(?, extensions.gen_salt('bf', 10)) h", pw)).h;
  const checkPw = async (pw, h) => /^\$2[aby]\$/.test(String(h)) ? (await q1('select extensions.crypt(?, ?) = ? ok', pw, h, h)).ok : false;
  const now = () => new Date(), todayStr = () => dateStr(now());
  const tools = { run, q, q1, hashPw, addDays, get today() { return todayStr(); } };

  // ---------- phiên đăng nhập, quyền ----------
  const parseCookie = h => Object.fromEntries(String(h || '').split(';').map(s => s.trim().split('=')).filter(x => x[0]).map(([k, ...v]) => [k, v.join('=')]));
  const slimUser = u => ({ id: u.id, username: u.username, name: u.name, role: u.role, branch_id: u.branch_id ?? null });
  const userFrom = async (req, { forceDb = false, hdr = null } = {}) => {
    const ck = parseCookie(req.headers.cookie), t = ck.sid_tc, sc = ck.sc_tc;
    if (!t) return null;
    if (!forceDb && scSecret && sc) {
      const st = als.getStore();
      await syncRevocations(cur(), SC_SCOPE, { request: st?.request, waitUntil: st?.waitUntil });
      const cached = await verifySession(scSecret, SC_SCOPE, t, sc);
      if (cached) return cached;
    }
    const u = await q1('select u.* from tc_sessions s join tc_users u on u.id = s.user_id where s.token = ? and u.active = 1', t);
    if (u && scSecret && hdr) {
      const sv = await signSession(scSecret, SC_SCOPE, t, slimUser(u), 180);
      if (sv) {
        hdr.append('Set-Cookie', `sid_tc=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 86400}`);
        hdr.append('Set-Cookie', cookieStr('sc_tc', sv, { maxAge: 180 }));
      }
    } else if (!u && sc && hdr) {
      hdr.append('Set-Cookie', cookieStr('sc_tc', '', { maxAge: 0 }));
    }
    return u;
  };
  const pub = u => ({ id: u.id, username: u.username, name: u.name, role: u.role, branch_id: isAcc(u) ? null : (u.branch_id ?? null) });
  const activeBranches = async () => await q('select id, name, address from tc_branches where active = 1 order by id');
  const isChain = u => !u.branch_id && u.role === 'quanly';
  const isAcc = u => u.role === 'ketoan';
  const grantedIds = async u => (await q('select g.branch_id id from tc_grants g join tc_branches b on b.id = g.branch_id where g.user_id = ? and b.active = 1', u.id)).map(r => r.id);
  const myBranches = async u => { if (isAcc(u)) { const [all, g] = await Promise.all([activeBranches(), grantedIds(u)]); return all.filter(b => g.includes(b.id)); } const all = await activeBranches(); if (u.branch_id) return all.filter(b => b.id === u.branch_id); return all; }; // Kế Toán luôn theo tc_grants (bỏ qua branch_id cũ nếu có)
  const needMgr = u => { if (u.role === 'leader') throw bad('Leader chỉ nhập chi tiêu bằng tài khoản chi tiêu', 403); }; // doanh thu, lãi lỗ: quản lý và tổng
  const scopeFrom = (mine, user, req, query) => {
    const all = mine.map(b => b.id); if (user.branch_id && !isAcc(user)) return all;
    const pick = String(req.headers['x-branch'] || query.branch || 'all'); if (pick === 'all') return all;
    const id = Number(pick); if (!all.includes(id)) throw bad('Chi nhánh không hợp lệ'); return [id];
  };
  const scopeIds = async (user, req, query) => scopeFrom(await myBranches(user), user, req, query);
  const writeBranch = async user => { if (!user.branch_id || !await q1('select 1 from tc_branches where id = ? and active = 1', user.branch_id)) throw bad('Tài khoản tổng chỉ xem, hãy đăng nhập tài khoản của chi nhánh để nhập', 403); return user.branch_id; };
  // chi nhánh được ghi sổ: quản lý/leader theo tài khoản; Kế Toán chọn trong các chi nhánh được cấp; TỔNG chỉ khi chainOk (chi phí, nạp quỹ)
  const pickBranch = async (user, body, chainOk) => {
    if (isAcc(user)) { const b = int(body.branch_id, 'chi nhánh', { min: 1 }); if (!(await grantedIds(user)).includes(b)) throw bad('Bạn chưa được phân quyền chi nhánh này', 403); return b; }
    return chainOk && isChain(user) ? int(body.branch_id, 'chi nhánh', { min: 1 }) : await writeBranch(user);
  };
  const inList = ids => ids.length ? ids.join(',') : '0';
  const okDate = async (v, branch = 0) => { const d = date(v), t = todayStr();
    const st = branch && (await q1('select start_date s from tc_opening where branch_id = ?', branch))?.s; if (st && d < st) throw bad(`Chi nhánh bắt đầu ghi sổ từ ${st}, không nhập ngày trước đó (đã nằm trong số dư đầu kỳ)`); if (d > t) throw bad('Không nhập được ngày trong tương lai'); if (d < addDays(t, -BACK_DAYS)) throw bad(`Chỉ nhập lùi tối đa ${BACK_DAYS} ngày`); return d; };
  const kho = async (days, opts = {}) => {
    const st = als.getStore();
    if (directPg && !fetchFn) {
      try {
        return await fetchKhoDirect({ q, days, branch: opts.branch || 0, today: opts.today || todayStr(), wantTong: !!khoTongUrl, dailyDays: opts.dailyDays || days });
      } catch (e) {
        if (e?.code !== '42P01') throw e;
      }
    }
    return fetchKho(khoUrl, syncSecret, days, fetchFn, khoTongUrl, { request: st?.request, waitUntil: st?.waitUntil, ...opts });
  };
  const nameOf = async id => (await q1('select name from tc_branches where id = ?', id))?.name || '';

  // ---------- API ----------
  const exactRoutes = new Map(), paramRoutes = [];
  const R = (method, pattern, fn, open = false) => {
    const item = { method, fn, open };
    if (pattern.includes(':')) paramRoutes.push({ ...item, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$') });
    else exactRoutes.set(method + ' ' + pattern, item);
  };
  const tcHint = () => (demo ? 'Tài khoản demo: admin (TỔNG, xem tất cả + nạp TK chi tiêu), ql1 (quản lý Q1), lead1 (leader Q1), ql2 (quản lý Q3) · Mật khẩu: demo1234' : '');
  const tcMe = async user => ({ user: pub(user), chain: isChain(user), acc: isAcc(user), kho_id: KHOTONG.id, leader: user.role === 'leader', demo, cats: CATS, chitieu: CHITIEU_CATS, nap: NAP, mua: MUA_CATS, op: OP_CATS, methods: METHODS, branches: await myBranches(user) });
  R('GET', '/api/auth/hint', () => ({ hint: tcHint() }), true);
  R('GET', '/api/auth/session', async ({ user }) => (user ? { authenticated: true, ...(await tcMe(user)) } : { authenticated: false, user: null, hint: tcHint() }), true);
  R('POST', '/api/auth/login', async ({ body }, res) => {
    const u = await q1('select * from tc_users where username = ?', String(body.username ?? '').trim().toLowerCase());
    if (!u || !u.active || !await checkPw(String(body.password ?? ''), u.pass)) throw bad('Sai tên đăng nhập hoặc mật khẩu', 401);
    const token = crypto.randomBytes(24).toString('hex'); await run('insert into tc_sessions values (?, ?, ?)', token, u.id, now().toISOString());
    res.setHeader('Set-Cookie', `sid_tc=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 86400}`);
    if (scSecret) {
      const sv = await signSession(scSecret, SC_SCOPE, token, slimUser(u), 180);
      if (sv) res.setHeader('Set-Cookie', cookieStr('sc_tc', sv, { maxAge: 180 }));
    }
    return { ok: true };
  }, true);
  R('POST', '/api/auth/logout', async ({ req }, res) => {
    const t = parseCookie(req.headers.cookie).sid_tc;
    if (t) {
      const row = await q1('delete from tc_sessions where token = ? returning user_id', t);
      if (row?.user_id) await persistRevoke(cur(), SC_SCOPE, row.user_id);
    }
    res.setHeader('Set-Cookie', 'sid_tc=; HttpOnly; Path=/; Max-Age=0');
    res.setHeader('Set-Cookie', cookieStr('sc_tc', '', { maxAge: 0 }));
    return { ok: true };
  }, true);
  R('GET', '/api/auth/me', async ({ user }) => tcMe(user));
  R('POST', '/api/auth/password', async ({ req, user, body }, res) => {
    if (!await checkPw(String(body.old_password ?? ''), user.pass)) throw bad('Mật khẩu hiện tại không đúng', 403); const n = String(body.new_password ?? ''); if (n.length < 6) throw bad('Mật khẩu mới tối thiểu 6 ký tự');
    const curTok = parseCookie(req.headers.cookie).sid_tc;
    await run('update tc_users set pass = ? where id = ?', await hashPw(n), user.id);
    if (curTok) await run('delete from tc_sessions where user_id = ? and token <> ?', user.id, curTok);
    await persistRevoke(cur(), SC_SCOPE, user.id);
    if (scSecret && curTok) {
      const sv = await signSession(scSecret, SC_SCOPE, curTok, slimUser(user), 180);
      if (sv) res.setHeader('Set-Cookie', cookieStr('sc_tc', sv, { maxAge: 180 }));
    }
    return { ok: true };
  });

  // báo cáo (tổng quan, kết quả kinh doanh, dòng tiền, tài sản): quản lý và tổng
  R('GET', '/api/report', async ({ user, req, query }) => {
    needMgr(user);
    const t = todayStr(), p = periodRange(['7', '30', '90', 'thang'].includes(query.period) ? query.period : '7', t);
    const [mine, branches, ksRow] = await Promise.all([
      myBranches(user),
      activeBranches(),
      q1('select start_date s from tc_opening where branch_id = ?', KHOTONG.id),
    ]);
    const ids = scopeFrom(mine, user, req, query);
    const ks = ksRow?.s, cumDays = ks ? Math.min(90, Math.max(1, Math.round((Date.parse(t) - Date.parse(ks)) / 86400e3) + 1)) : 90;
    const branch = ids.length === 1 ? ids[0] : 0;
    const needCum = ids.includes(KHOTONG.id) && cumDays !== p.days;
    const st = als.getStore();
    const loadKho = async () => {
      let khoNow, khoCum = null;
      if (directPg && !fetchFn) {
        try {
          khoNow = await fetchKhoDirect({ q, days: p.days, branch, today: t, wantTong: !!khoTongUrl, dailyDays: needCum ? cumDays : p.days });
          const tongRow = khoNow.rows.get(KHOTONG.name);
          khoCum = ids.includes(KHOTONG.id) ? (tongRow?.dailyFull || tongRow?.daily || null) : null;
        } catch (e) {
          if (e?.code !== '42P01') throw e;
        }
      }
      if (!khoNow) {
        let tongCum;
        [khoNow, tongCum] = await Promise.all([
          fetchKho(khoUrl, syncSecret, p.days, fetchFn, khoTongUrl, { request: st?.request, waitUntil: st?.waitUntil, branch }),
          needCum && khoTongUrl ? fetchTongCached(khoTongUrl, syncSecret, cumDays, fetchFn, { request: st?.request, waitUntil: st?.waitUntil }).catch(() => null) : null,
        ]);
        khoCum = ids.includes(KHOTONG.id) ? (needCum ? tongCum?.daily : khoNow.rows.get(KHOTONG.name)?.daily) || null : null;
      }
      return { khoNow, khoCum };
    };
    const [{ khoNow, khoCum }, preloaded] = await Promise.all([
      loadKho(),
      loadReportData({ q, ids, from: p.from, to: p.to, today: t }),
    ]);
    return { ...await buildReport({ q, branches, ids, from: p.from, to: p.to, today: t, kho: khoNow, khoCum, preloaded }), period: query.period || '7', today: t };
  });

  // doanh thu: mỗi chi nhánh một dòng mỗi ngày, nhập lại cùng ngày thì ghi đè
  R('GET', '/api/revenue', async ({ user, req, query }) => {
    needMgr(user); const ids = await scopeIds(user, req, query), t = todayStr(), from = query.from ? date(query.from) : addDays(t, -29), to = query.to ? date(query.to) : t;
    const [br, rows] = await Promise.all([
      activeBranches(),
      q(`select r.*, u.name by_name from tc_revenue r left join tc_users u on u.id = r.user_id where r.branch_id in (${inList(ids)}) and r.date between ? and ? order by r.date desc, r.branch_id limit 400`, from, to),
    ]);
    const brMap = new Map(br.map(b => [b.id, b.name]));
    return rows.map(r => ({ ...r, branch: brMap.get(r.branch_id) || '', total: r.cash + r.transfer }));
  });
  R('POST', '/api/revenue', async ({ user, body }) => {
    needMgr(user); const b = await pickBranch(user, body, false), d = await okDate(body.date, b), cash = money(body.cash, 'tiền mặt'), transfer = money(body.transfer, 'chuyển khoản'), note = str(body.note, 'ghi chú', 300, b === KHOTONG.id); // Kho: bán hàng tự lấy từ Kho Tổng, nhập tay chỉ là dịch vụ khác nên bắt buộc ghi chú
    await run(`insert into tc_revenue (branch_id, date, cash, transfer, note, user_id, created_at) values (?,?,?,?,?,?,?) on conflict(branch_id, date) do update set cash = excluded.cash, transfer = excluded.transfer, note = excluded.note, user_id = excluded.user_id, created_at = excluded.created_at`,
      b, d, cash, transfer, note, user.id, now().toISOString()); return { ok: true };
  });
  R('POST', '/api/revenue/:id/delete', async ({ user, params }) => { needMgr(user); const rv = await q1('select branch_id from tc_revenue where id = ?', int(params.id, 'dòng', { min: 1 })); if (!rv || (isAcc(user) ? !(await grantedIds(user)).includes(rv.branch_id) : rv.branch_id !== await writeBranch(user))) throw bad('Không tìm thấy', 404); await run('delete from tc_revenue where id = ?', Number(params.id)); return { ok: true }; });

  // chi tiêu
  R('GET', '/api/expenses', async ({ user, req, query }) => {
    const ids = await scopeIds(user, req, query), t = todayStr(), from = query.from ? date(query.from) : addDays(t, -29), to = query.to ? date(query.to) : t, own = (user.role === 'leader' ? ' and e.user_id = ' + Number(user.id) : '') + (query.type === 'chitieu' ? " and e.method = 'tkchitieu'" : query.type === 'chiphi' ? " and e.method <> 'tkchitieu'" : ''); // leader chỉ thấy khoản của mình
    const [br, rows] = await Promise.all([
      activeBranches(),
      q(`select e.*, u.name by_name from tc_expenses e left join tc_users u on u.id = e.user_id where e.branch_id in (${inList(ids)}) and e.date between ? and ?${own} order by e.date desc, e.id desc limit 500`, from, to),
    ]);
    const brMap = new Map(br.map(b => [b.id, b.name]));
    return rows.map(e => ({ ...e, branch: brMap.get(e.branch_id) || '', method_label: METHODS[e.method] }));
  });
  // Chi tiêu (quản lý chi nhánh, leader): luôn là chi phí mua hàng, luôn trừ vào TK chi tiêu dùng chung.
  R('POST', '/api/expenses', async ({ user, body }) => {
    const b = await pickBranch(user, body, false), d = await okDate(body.date, b), cat = body.cat ? str(body.cat, 'phân loại') : KHO, amount = money(body.amount, 'số tiền', 1);
    return await tx(async () => {
      await q1('select 1 from tc_branches where id = ? for update', b);
      const bal = await fundBalance(q, [b]); if (amount > bal) throw bad(`Tài khoản chi tiêu của chi nhánh chỉ còn ${bal.toLocaleString('vi-VN')} ₫, không đủ để chi`, 409);
      if (!CHITIEU_CATS.includes(cat)) throw bad('Phân loại chi tiêu không hợp lệ');
      return { id: Number((await run('insert into tc_expenses (branch_id, date, cat, amount, method, note, user_id, created_at) values (?,?,?,?,?,?,?,?)', b, d, cat, amount, 'tkchitieu', str(body.note, 'ghi chú', 300, false), user.id, now().toISOString())).lastInsertRowid) }; });
  });
  // Chi phí (chỉ quản lý chi nhánh và quản lý chuỗi): trừ thẳng vào tổng tiền quán (tiền mặt hoặc ngân hàng), gồm chi phí mua hàng (biến đổi) và chi phí vận hành.
  R('POST', '/api/costs', async ({ user, body }) => {
    needMgr(user); const b = await pickBranch(user, body, true); if (!await q1('select 1 from tc_branches where id = ? and active = 1', b)) throw bad('Chi nhánh không hợp lệ');
    const d = await okDate(body.date, b), cat = str(body.cat, 'khoản chi'), method = str(body.method, 'hình thức'), amount = money(body.amount, 'số tiền', 1);
    if (!CATS.includes(cat) || cat === NAP) throw bad('Khoản chi không hợp lệ (Nạp tiền chi tiêu nhập ở mục Chi tiêu)'); if (method !== 'tienmat' && method !== 'chuyenkhoan') throw bad('Chi phí trả bằng tiền mặt hoặc chuyển khoản');
    return { id: Number((await run('insert into tc_expenses (branch_id, date, cat, amount, method, note, user_id, created_at) values (?,?,?,?,?,?,?,?)', b, d, cat, amount, method, str(body.note, 'ghi chú', 300, false), user.id, now().toISOString())).lastInsertRowid) };
  });
  R('POST', '/api/expenses/:id/delete', async ({ user, params }) => { // quản lý chi nhánh xóa khoản của chi nhánh mình, tổng xóa được mọi khoản chi phí; leader chỉ xóa khoản chi tiêu mình vừa nhập hôm nay
    const e = await q1('select * from tc_expenses where id = ?', int(params.id, 'dòng', { min: 1 })); if (!e) throw bad('Không tìm thấy', 404);
    if (e.cat === NAP) throw bad('Lần nạp tiền chi tiêu xóa ở mục Chi tiêu', 409);
    if (isChain(user)) { if (e.method === 'tkchitieu') throw bad('Tài khoản tổng không xóa khoản chi tiêu của chi nhánh', 403); }
    else { if (isAcc(user) ? !(await grantedIds(user)).includes(e.branch_id) : e.branch_id !== await writeBranch(user)) throw bad('Không tìm thấy', 404);
      if (user.role === 'leader' && (e.user_id !== user.id || e.method !== 'tkchitieu' || dateStr(new Date(e.created_at)) !== todayStr())) throw bad('Leader chỉ xóa được khoản chi tiêu mình vừa nhập hôm nay', 403); }
    await run('delete from tc_expenses where id = ?', e.id); return { ok: true };
  });

  // tài khoản chi tiêu (riêng từng chi nhánh): quán nạp tiền từ tài khoản ngân hàng (ghi là chi phí mua hàng "Nạp tiền chi tiêu"), leader và quản lý chi bằng chi tiêu
  R('GET', '/api/fund', async ({ user, req, query }) => {
    const mine = await myBranches(user), ids = scopeFrom(mine, user, req, query), list = inList(ids);
    const t = todayStr(), from = query.from ? date(query.from) : addDays(t, -29), to = query.to ? date(query.to) : t, who = Number(query.user) || 0, uf = who ? ` and e.user_id = ${who}` : '', ff = who ? ` and f.user_id = ${who}` : '';
    const [meta, lists] = await Promise.all([
      q1(`with
        br as (select id, name from tc_branches where active = 1 order by id),
        bal as (
          select branch_id, coalesce(sum(delta), 0) v from (
            select branch_id, fund::bigint as delta from tc_opening where branch_id in (${list})
            union all
            select e.branch_id, f.amount::bigint as delta from tc_fund f join tc_expenses e on e.id = f.exp_id where e.branch_id in (${list}) and f.date >= coalesce((select start_date from tc_opening o where o.branch_id = e.branch_id), '')
            union all
            select branch_id, (-amount)::bigint as delta from tc_expenses where branch_id in (${list}) and method = 'tkchitieu' ${SINCE('tc_expenses')}
          ) t group by branch_id
        ),
        ppl as (select distinct u.id, u.name from tc_users u where u.id in (select user_id from tc_expenses where branch_id in (${list}) and (method = 'tkchitieu' or cat = ?)) order by u.name)
        select
          coalesce((select json_agg(row_to_json(br)) from br), '[]'::json) as br,
          coalesce((select json_agg(row_to_json(bal)) from bal), '[]'::json) as bal,
          coalesce((select sum(f.amount) from tc_fund f join tc_expenses e on e.id = f.exp_id where e.branch_id in (${list})), 0) as nap_tot,
          coalesce((select sum(amount) from tc_expenses where method = 'tkchitieu' and branch_id in (${list})), 0) as spent_tot,
          coalesce((select json_agg(row_to_json(ppl)) from ppl), '[]'::json) as people`, NAP),
      q1(`with
        sp as (select e.date, e.created_at, e.branch_id, e.cat, e.amount, e.note, e.user_id, u.name by_name, e.id from tc_expenses e left join tc_users u on u.id = e.user_id where e.method = 'tkchitieu' and e.branch_id in (${list}) and e.date between ? and ?${uf}),
        np as (select f.id, f.date, f.created_at, f.amount, f.note, f.user_id, e.branch_id, u.name by_name from tc_fund f left join tc_users u on u.id = f.user_id join tc_expenses e on e.id = f.exp_id where e.branch_id in (${list}) and f.date between ? and ?${ff})
        select
          coalesce((select json_agg(row_to_json(sp)) from sp), '[]'::json) as spent_rows,
          coalesce((select json_agg(row_to_json(np)) from np), '[]'::json) as nap_rows`, from, to, from, to),
    ]);
    const brMap = new Map((meta?.br || []).map(b => [Number(b.id), b.name]));
    const balMap = new Map((meta?.bal || []).map(r => [Number(r.branch_id), Number(r.v) || 0]));
    const by_branch = ids.length > 1 ? ids.map(id => ({ name: brMap.get(id) || '', balance: balMap.get(id) || 0 })) : [];
    const balance = ids.reduce((s, id) => s + (balMap.get(id) || 0), 0);
    const spent = (lists?.spent_rows || []).map(e => ({ kind: 'chi', ...e, amount: -(Number(e.amount) || 0), branch: brMap.get(Number(e.branch_id)) || '' }));
    const naps = (lists?.nap_rows || []).map(f => ({ kind: 'nap', ...f, amount: Number(f.amount) || 0, branch: brMap.get(Number(f.branch_id)) || '' }));
    const rows = [...spent, ...naps].sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at));
    return { by_branch, balance, nap_total: Number(meta?.nap_tot) || 0, spent_total: Number(meta?.spent_tot) || 0, can_nap: user.role !== 'leader', rows, sum_chi: -spent.reduce((s, x) => s + x.amount, 0), sum_nap: naps.reduce((s, x) => s + x.amount, 0), people: meta?.people || [] };
  });
  R('POST', '/api/fund/nap', async ({ user, body }) => { // nạp: trừ ngân hàng của quán (ghi chi phí chuyển khoản cho một chi nhánh) và cộng vào quỹ chi tiêu
    needMgr(user); const b = await pickBranch(user, body, true); if (!await q1('select 1 from tc_branches where id = ? and active = 1', b)) throw bad('Chi nhánh không hợp lệ');
    const d = await okDate(body.date, b), amount = money(body.amount, 'số tiền', 1), note = str(body.note, 'ghi chú', 300, false), at = now().toISOString();
    return await tx(async () => { const e = Number((await run('insert into tc_expenses (branch_id, date, cat, amount, method, note, user_id, created_at) values (?,?,?,?,?,?,?,?)', b, d, NAP, amount, 'chuyenkhoan', note, user.id, at)).lastInsertRowid);
      return { id: Number((await run('insert into tc_fund (date, amount, note, user_id, created_at, exp_id) values (?,?,?,?,?,?)', d, amount, note, user.id, at, e)).lastInsertRowid) }; });
  });
  R('POST', '/api/fund/:id/delete', async ({ user, params }) => { needMgr(user);
    const fid = int(params.id, 'dòng', { min: 1 });
    await tx(async () => {
      const f = await q1('select * from tc_fund where id = ? for update', fid);
      if (!f) throw bad('Không tìm thấy', 404);
      if (!isChain(user) && f.user_id !== user.id) throw bad('Chỉ xóa được lần nạp do mình nhập', 403);
      const nb = (await q1('select branch_id b from tc_expenses where id = ?', f.exp_id))?.b;
      if (nb) {
        await q1('select 1 from tc_branches where id = ? for update', nb);
        if (await fundBalance(q, [nb]) - f.amount < 0) throw bad('Xóa lần nạp này thì tài khoản chi tiêu bị âm vì đã chi hết, hãy xóa các khoản chi trước', 409);
      }
      await run('delete from tc_fund where id = ?', f.id);
      if (f.exp_id) await run('delete from tc_expenses where id = ?', f.exp_id);
    });
    return { ok: true };
  });

  // số dư đầu kỳ: mọi quản lý xem được (chi nhánh mình), chỉ quản lý chuỗi (TỔNG) nhập và sửa; mỗi lần sửa ghi lại số cũ, số mới, người sửa, lý do
  R('GET', '/api/opening', async ({ user }) => { needMgr(user);
    const mine = await myBranches(user), vis = mine.map(b => b.id);
    const [opens, logs, br] = await Promise.all([
      q(`select branch_id, start_date, cash, bank, fund from tc_opening where branch_id in (${inList(vis)})`),
      q(`select l.*, u.name by_name from tc_opening_log l left join tc_users u on u.id = l.user_id where l.branch_id in (${inList(vis)}) order by l.id desc limit 50`),
      activeBranches(),
    ]);
    const opMap = new Map(opens.map(o => [o.branch_id, o])), brMap = new Map(br.map(b => [b.id, b.name]));
    const rows = mine.map(b => { const o = opMap.get(b.id); return { id: b.id, name: b.name, start_date: o?.start_date || '', cash: o?.cash || 0, bank: o?.bank || 0, fund: o?.fund || 0 }; });
    return { can_edit: isChain(user), rows, log: logs.map(l => ({ ...l, branch: l.branch_id ? (brMap.get(l.branch_id) || '') : 'Quỹ TK chi tiêu' })) };
  });
  R('POST', '/api/opening', async ({ user, body }) => {
    if (!isChain(user)) throw bad('Chỉ quản lý chuỗi được nhập và sửa số dư đầu kỳ', 403);
    const b = int(body.branch_id, 'chi nhánh', { min: 1 }); if (!await q1('select 1 from tc_branches where id = ? and active = 1', b)) throw bad('Chi nhánh không hợp lệ');
    const start = date(body.start_date, 'ngày bắt đầu'); if (start > todayStr()) throw bad('Ngày bắt đầu không được ở tương lai');
    const cash = money(body.cash, 'tiền mặt'), bank = money(body.bank, 'tiền ngân hàng'), fund = money(body.fund, 'số dư quỹ chi tiêu'), old = await q1('select * from tc_opening where branch_id = ?', b), reason = str(body.reason, 'lý do', 300, !!old);
    return await tx(async () => { const at = now().toISOString();
      await run('insert into tc_opening (branch_id, start_date, cash, bank, fund, user_id, created_at) values (?,?,?,?,?,?,?) on conflict(branch_id) do update set start_date = excluded.start_date, cash = excluded.cash, bank = excluded.bank, fund = excluded.fund, user_id = excluded.user_id, created_at = excluded.created_at', b, start, cash, bank, fund, user.id, at);
      await run('insert into tc_opening_log (branch_id, at, user_id, old_start, old_cash, old_bank, new_start, new_cash, new_bank, reason, old_fund, new_fund) values (?,?,?,?,?,?,?,?,?,?,?,?)', b, at, user.id, old?.start_date ?? null, old?.cash ?? null, old?.bank ?? null, start, cash, bank, reason, old?.fund ?? null, fund); return { ok: true }; });
  });

  // TỔNG quyết định mỗi Kế Toán được xem và nhập tài chính của những chi nhánh nào (kể cả Kho Tổng)
  const tongOnly = u => { if (!isChain(u)) throw bad('Chỉ quản lý chuỗi (TỔNG) phân quyền cho Kế Toán', 403); };
  R('GET', '/api/grants', async ({ user }) => { tongOnly(user);
    const [branches, accs, grants] = await Promise.all([
      activeBranches(),
      q("select id, username, name, active from tc_users where role = 'ketoan' order by name"),
      q('select user_id, branch_id from tc_grants'),
    ]);
    const gMap = new Map();
    for (const g of grants) (gMap.get(g.user_id) || gMap.set(g.user_id, []).get(g.user_id)).push(g.branch_id);
    return { branches, accountants: accs.map(a => ({ ...a, branch_ids: gMap.get(a.id) || [] })) };
  });
  R('POST', '/api/grants', async ({ user, body }) => { tongOnly(user);
    const uid = int(body.user_id, 'tài khoản', { min: 1 }); if (!await q1("select 1 from tc_users where id = ? and role = 'ketoan'", uid)) throw bad('Không phải tài khoản Kế Toán', 404);
    const ids = [...new Set((Array.isArray(body.branch_ids) ? body.branch_ids : []).map(Number))], ok = (await activeBranches()).map(b => b.id); if (ids.some(i => !ok.includes(i))) throw bad('Chi nhánh không hợp lệ');
    await tx(async () => {
      await run('update tc_users set branch_id = null where id = ? and branch_id is not null', uid);
      await run('delete from tc_grants where user_id = ?', uid);
      if (ids.length) await run('insert into tc_grants (user_id, branch_id) select ?, u.b from unnest(?::int[]) as u(b)', uid, ids);
    });
    await persistRevoke(cur(), SC_SCOPE, uid);
    return { ok: true };
  });

  // ---------- Sổ riêng Tiền mặt & Chuyển khoản (Cách 1: kế thừa 1 chiều từ Bảng chính; TỔNG, Kế Toán & Quản lý chi nhánh) ----------
  const CB_CHANNELS = new Set(['tienmat', 'chuyenkhoan']);
  const CB_KINDS = new Set(['nap', 'rut', 'dieuchinh']);
  const CB_RECS = new Set(['chua', 'khop', 'lech']);
  const cbDeltaOf = (kind, amt) => (kind === 'nap' ? amt : kind === 'rut' ? -amt : amt);
  const canCashBank = u => isChain(u) || isAcc(u) || (u.role === 'quanly' && !!u.branch_id);
  const needCashBank = u => { if (!canCashBank(u)) throw bad('Leader không có quyền truy cập sổ Tiền mặt & Chuyển khoản', 403); };
  const pickCbBranch = async (user, body) => {
    if (!isChain(user) && !isAcc(user)) {
      const own = await writeBranch(user);
      if (body.branch_id != null && body.branch_id !== '' && Number(body.branch_id) !== own) {
        throw bad('Bạn chỉ được thao tác trên chi nhánh của mình', 403);
      }
      return own;
    }
    const b = int(body.branch_id, 'chi nhánh', { min: 1 });
    if (isAcc(user)) { if (!(await grantedIds(user)).includes(b)) throw bad('Bạn chưa được phân quyền chi nhánh này', 403); return b; }
    if (!await q1('select 1 from tc_branches where id = ? and active = 1', b)) throw bad('Chi nhánh không hợp lệ');
    return b;
  };
  const cbGuard = fn => async ctx => {
    try { return await fn(ctx); }
    catch (e) { if (e?.code === '42P01') throw bad('Chưa khởi tạo bảng Tiền mặt & CK trên Supabase (hãy chạy file supabase/05-tien-mat-chuyen-khoan.sql trên SQL Editor).', 503); throw e; }
  };
  const loadKhoCum = async (ids, t) => {
    if (!ids.includes(KHOTONG.id) || !khoTongUrl) return { daily: null, warn: '' };
    const ksRow = await q1('select start_date s from tc_opening where branch_id = ?', KHOTONG.id);
    const ks = ksRow?.s, cumDays = ks ? Math.min(90, Math.max(1, Math.round((Date.parse(t) - Date.parse(ks)) / 86400e3) + 1)) : 90;
    const st = als.getStore();
    if (directPg && !fetchFn) {
      try { return { daily: (await readTongDirect(q, cumDays, t)).daily, warn: '' }; }
      catch (e) { if (e?.code !== '42P01') return { daily: null, warn: 'Chưa đọc được doanh thu tự động từ Kho Tổng (' + (e.message || e) + ')' }; }
    }
    try { return { daily: (await fetchTongCached(khoTongUrl, syncSecret, cumDays, fetchFn, { request: st?.request, waitUntil: st?.waitUntil }))?.daily || null, warn: '' }; }
    catch (e) { return { daily: null, warn: 'Chưa đọc được doanh thu tự động từ Kho Tổng (' + (e.message || e) + ')' }; }
  };

  R('GET', '/api/cashbank', cbGuard(async ({ user, req, query }) => {
    needCashBank(user);
    const t = todayStr(), isAll = query.mode === 'all';
    let from = isAll ? '' : (query.from ? date(query.from) : addDays(t, -29));
    let to = isAll ? t : (query.to ? date(query.to) : t);
    if (!isAll && from > to) [from, to] = [to, from];
    const ch = CB_CHANNELS.has(query.channel) ? query.channel : '';
    const kd = query.kind === 'chuyen' ? 'chuyen' : (CB_KINDS.has(query.kind) ? query.kind : '');
    const rc = CB_RECS.has(query.reconciled) ? query.reconciled : '';
    const mine = await myBranches(user), ids = scopeFrom(mine, user, req, query), allIds = mine.map(b => b.id);
    const list = inList(ids), allList = inList(allIds);
    const conds = [`c.branch_id in (${list})`, isAll ? 'c.date <= ?' : 'c.date between ? and ?'];
    const args = isAll ? [to] : [from, to];
    if (ch) { conds.push('c.channel = ?'); args.push(ch); }
    if (kd === 'chuyen') conds.push("c.kind in ('nap', 'rut')");
    else if (kd) { conds.push('c.kind = ?'); args.push(kd); }
    if (rc) { conds.push('c.reconciled = ?'); args.push(rc); }
    const dCond = isAll ? 'date <= ?' : 'date between ? and ?';
    const dArgs = isAll ? [to, to, to, to, to] : [from, to, from, to, from, to, from, to, from, to];
    const aggArgs = isAll ? [to] : [from, to];
    // Gom 7 query song song thành 2 câu CTE + loadKhoCum song song -> giảm mở kết nối pg, kéo CPU Worker < 8 ms.
    const [khoC, agg, lists] = await Promise.all([
      loadKhoCum([...new Set([...ids, ...allIds])], t),
      q1(`with
        op as (select branch_id, start_date, cash, bank from tc_opening where branch_id in (${allList})),
        main_rows as (
          select branch_id, coalesce(sum(dc), 0) cash, coalesce(sum(db), 0) bank from (
            select branch_id, cash::bigint as dc, bank::bigint as db from op
            union all
            select branch_id, cash::bigint as dc, transfer::bigint as db from tc_revenue where branch_id in (${allList}) and date <= ? ${SINCE('tc_revenue')}
            union all
            select branch_id,
              case when method = 'tienmat' then (-amount)::bigint else 0 end as dc,
              case when method = 'chuyenkhoan' then (-amount)::bigint else 0 end as db
            from tc_expenses where branch_id in (${allList}) and method in ('tienmat', 'chuyenkhoan') and date <= ? ${SINCE('tc_expenses')}
          ) t group by branch_id
        ),
        cb_all as (
          select branch_id, channel, coalesce(sum(case when kind = 'nap' then amount when kind = 'rut' then -amount else amount end), 0) v
          from tc_cashbank where branch_id in (${allList}) and date <= ? ${SINCE('tc_cashbank')} group by branch_id, channel
        ),
        per_agg as (
          select channel, kind, reconciled, coalesce(sum(amount), 0) amt, count(*)::int cnt
          from tc_cashbank where branch_id in (${list}) and ${dCond} ${SINCE('tc_cashbank')} group by channel, kind, reconciled
        )
        select
          coalesce((select json_agg(row_to_json(op)) from op), '[]'::json) as opens,
          coalesce((select json_agg(row_to_json(main_rows)) from main_rows), '[]'::json) as main_rows,
          coalesce((select json_agg(row_to_json(cb_all)) from cb_all), '[]'::json) as cb_all,
          coalesce((select json_agg(row_to_json(per_agg)) from per_agg), '[]'::json) as period_agg,
          coalesce((select sum(cash) from tc_revenue where branch_id in (${list}) and ${dCond} ${SINCE('tc_revenue')}), 0) as rc,
          coalesce((select sum(transfer) from tc_revenue where branch_id in (${list}) and ${dCond} ${SINCE('tc_revenue')}), 0) as rb,
          coalesce((select sum(amount) from tc_expenses where branch_id in (${list}) and method = 'tienmat' and ${dCond} ${SINCE('tc_expenses')}), 0) as ec,
          coalesce((select sum(amount) from tc_expenses where branch_id in (${list}) and method = 'chuyenkhoan' and ${dCond} ${SINCE('tc_expenses')}), 0) as eb,
          coalesce((select sum(amount) from tc_expenses where branch_id in (${list}) and method = 'tkchitieu' and ${dCond} ${SINCE('tc_expenses')}), 0) as ef`,
        t, t, t, ...aggArgs, ...dArgs),
      q1(`with
        rws as (
          select c.*, b.name branch, u.name by_name, ru.name rec_by_name, uu.name upd_by_name
          from tc_cashbank c left join tc_branches b on b.id = c.branch_id
          left join tc_users u on u.id = c.user_id left join tc_users ru on ru.id = c.reconciled_by left join tc_users uu on uu.id = c.updated_by
          where ${conds.join(' and ')} order by c.date desc, c.id desc limit 400
        ),
        lgs as (
          select l.*, b.name branch, u.name by_name
          from tc_cashbank_log l left join tc_branches b on b.id = l.branch_id left join tc_users u on u.id = l.user_id
          where l.branch_id in (${list}) order by l.id desc limit 40
        )
        select
          coalesce((select json_agg(row_to_json(rws)) from rws), '[]'::json) as rows,
          coalesce((select json_agg(row_to_json(lgs)) from lgs), '[]'::json) as logs`,
        ...args),
    ]);
    const stMap = new Map((agg?.opens || []).map(o => [Number(o.branch_id), o.start_date || '']));
    const mainAll = new Map(allIds.map(id => [id, { cash: 0, bank: 0, start_date: stMap.get(id) || '' }]));
    for (const r of (agg?.main_rows || [])) {
      const cur = mainAll.get(Number(r.branch_id));
      if (cur) { cur.cash = Math.round(Number(r.cash) || 0); cur.bank = Math.round(Number(r.bank) || 0); }
    }
    if (khoC.daily && mainAll.has(KHOTONG.id)) {
      const cur = mainAll.get(KHOTONG.id), st = cur.start_date || '';
      let auto = 0;
      for (const [d, x] of khoC.daily) if (d <= t && d >= st) auto += Math.round(x || 0);
      cur.bank += auto;
    }
    const mp = agg || {}, cbAllRows = agg?.cb_all || [], periodAgg = agg?.period_agg || [], rows = lists?.rows || [], logs = lists?.logs || [];
    let khoPerAuto = 0;
    if (khoC.daily && ids.includes(KHOTONG.id)) {
      const kst = mainAll.get(KHOTONG.id)?.start_date || '';
      for (const [d, x] of khoC.daily) if ((isAll || d >= from) && d <= to && d >= kst) khoPerAuto += Math.round(x || 0);
    }
    const cbMap = new Map(allIds.map(id => [id, { cash: 0, bank: 0 }]));
    for (const r of cbAllRows) {
      const m = cbMap.get(r.branch_id);
      if (m) { if (r.channel === 'tienmat') m.cash = Number(r.v) || 0; else m.bank = Number(r.v) || 0; }
    }
    const by_branch = {};
    for (const id of allIds) {
      const mb = mainAll.get(id) || { cash: 0, bank: 0 }, cb = cbMap.get(id) || { cash: 0, bank: 0 };
      by_branch[id] = { main_cash: mb.cash, main_bank: mb.bank, cb_cash: cb.cash, cb_bank: cb.bank, adj_cash: mb.cash + cb.cash, adj_bank: mb.bank + cb.bank };
    }
    let main_cash = 0, main_bank = 0, cb_delta_cash = 0, cb_delta_bank = 0;
    for (const id of ids) {
      const x = by_branch[id]; if (!x) continue;
      main_cash += x.main_cash; main_bank += x.main_bank; cb_delta_cash += x.cb_cash; cb_delta_bank += x.cb_bank;
    }
    const summary = {
      main_cash, main_bank, main_total: main_cash + main_bank,
      main_rev_cash: Number(mp.rc) || 0, main_rev_bank: (Number(mp.rb) || 0) + khoPerAuto,
      main_out_cash: Number(mp.ec) || 0, main_out_bank: Number(mp.eb) || 0, main_out_fund: Number(mp.ef) || 0,
      cb_delta_cash, cb_delta_bank, cb_delta_total: cb_delta_cash + cb_delta_bank,
      adj_cash: main_cash + cb_delta_cash, adj_bank: main_bank + cb_delta_bank, adj_total: main_cash + main_bank + cb_delta_cash + cb_delta_bank,
      period_nap_cash: 0, period_rut_cash: 0, period_adj_cash: 0,
      period_nap_bank: 0, period_rut_bank: 0, period_adj_bank: 0,
      period_swap_total: 0,
      period_main_cash: 0, period_main_bank: 0, period_main_total: 0,
      period_cb_cash: 0, period_cb_bank: 0, period_cb_total: 0,
      period_adj_cash_bal: 0, period_adj_bank_bal: 0, period_adj_total: 0,
      cnt_chua: 0, cnt_khop: 0, cnt_lech: 0,
    };
    for (const r of periodAgg) {
      const a = Number(r.amt) || 0, c = Number(r.cnt) || 0, isCash = r.channel === 'tienmat';
      if (r.kind === 'nap') { if (isCash) summary.period_nap_cash += a; else summary.period_nap_bank += a; }
      else if (r.kind === 'rut') { if (isCash) summary.period_rut_cash += a; else summary.period_rut_bank += a; }
      else { if (isCash) summary.period_adj_cash += a; else summary.period_adj_bank += a; }
      if (r.reconciled === 'khop') summary.cnt_khop += c;
      else if (r.reconciled === 'lech') summary.cnt_lech += c;
      else summary.cnt_chua += c;
    }
    summary.period_swap_total = summary.period_nap_cash + summary.period_nap_bank;
    summary.period_main_cash = summary.main_rev_cash - summary.main_out_cash;
    summary.period_main_bank = summary.main_rev_bank - summary.main_out_bank;
    summary.period_main_total = summary.period_main_cash + summary.period_main_bank;
    summary.period_cb_cash = summary.period_nap_cash - summary.period_rut_cash + summary.period_adj_cash;
    summary.period_cb_bank = summary.period_nap_bank - summary.period_rut_bank + summary.period_adj_bank;
    summary.period_cb_total = summary.period_cb_cash + summary.period_cb_bank;
    summary.period_adj_cash_bal = summary.period_main_cash + summary.period_cb_cash;
    summary.period_adj_bank_bal = summary.period_main_bank + summary.period_cb_bank;
    summary.period_adj_total = summary.period_adj_cash_bal + summary.period_adj_bank_bal;
    return {
      mode: isAll ? 'all' : 'range', from, to, kho_warn: khoC.warn, summary, by_branch,
      rows: rows.map(r => ({ ...r, amount: Number(r.amount) || 0, delta: cbDeltaOf(r.kind, Number(r.amount) || 0) })),
      log: logs.map(l => ({ ...l, old_amount: l.old_amount == null ? null : Number(l.old_amount), new_amount: l.new_amount == null ? null : Number(l.new_amount), diff: l.diff == null ? null : Number(l.diff) })),
    };
  }));

  R('GET', '/api/cashbank/report', cbGuard(async ({ user, req, query }) => {
    needCashBank(user);
    const t = todayStr(), isAll = query.mode === 'all';
    let from = '', to = t;
    if (!isAll) {
      if (query.from || query.to) {
        from = query.from ? date(query.from) : addDays(t, -6);
        to = query.to ? date(query.to) : t;
        if (from > to) [from, to] = [to, from];
      } else {
        const p = periodRange(['7', '30', '90', 'thang'].includes(query.period) ? query.period : '7', t);
        from = p.from; to = p.to;
      }
    }
    const mine = await myBranches(user), ids = scopeFrom(mine, user, req, query);
    const br = mine.filter(b => ids.includes(b.id));
    const list = inList(ids);
    let khoC, mainMap, cbPerRows;
    if (isAll) {
      let agg;
      [khoC, agg] = await Promise.all([
        loadKhoCum(ids, t),
        q1(`with
          op as (select branch_id, start_date, cash, bank from tc_opening where branch_id in (${list})),
          main_rows as (
            select branch_id, coalesce(sum(dc), 0) cash, coalesce(sum(db), 0) bank from (
              select branch_id, cash::bigint as dc, bank::bigint as db from op
              union all
              select branch_id, cash::bigint as dc, transfer::bigint as db from tc_revenue where branch_id in (${list}) and date <= ? ${SINCE('tc_revenue')}
              union all
              select branch_id,
                case when method = 'tienmat' then (-amount)::bigint else 0 end as dc,
                case when method = 'chuyenkhoan' then (-amount)::bigint else 0 end as db
              from tc_expenses where branch_id in (${list}) and method in ('tienmat', 'chuyenkhoan') and date <= ? ${SINCE('tc_expenses')}
            ) t group by branch_id
          ),
          cb as (
            select branch_id, channel, kind, reconciled, coalesce(sum(amount), 0) amt, count(*)::int cnt
            from tc_cashbank where branch_id in (${list}) and date <= ? ${SINCE('tc_cashbank')} group by branch_id, channel, kind, reconciled
          )
          select
            coalesce((select json_agg(row_to_json(op)) from op), '[]'::json) as opens,
            coalesce((select json_agg(row_to_json(main_rows)) from main_rows), '[]'::json) as main_rows,
            coalesce((select json_agg(row_to_json(cb)) from cb), '[]'::json) as cb_rows`,
          t, t, to),
      ]);
      const stMap = new Map((agg?.opens || []).map(o => [Number(o.branch_id), o.start_date || '']));
      mainMap = new Map(ids.map(id => [id, { cash: 0, bank: 0, start_date: stMap.get(id) || '' }]));
      for (const r of (agg?.main_rows || [])) {
        const cur = mainMap.get(Number(r.branch_id));
        if (cur) { cur.cash = Math.round(Number(r.cash) || 0); cur.bank = Math.round(Number(r.bank) || 0); }
      }
      if (khoC.daily && mainMap.has(KHOTONG.id)) {
        const cur = mainMap.get(KHOTONG.id), st = cur.start_date || '';
        let auto = 0;
        for (const [d, x] of khoC.daily) if (d <= t && d >= st) auto += Math.round(x || 0);
        cur.bank += auto;
      }
      cbPerRows = agg?.cb_rows || [];
    } else {
      let agg;
      [khoC, agg] = await Promise.all([
        loadKhoCum(ids, t),
        q1(`with
          rv as (select branch_id, coalesce(sum(cash), 0) rc, coalesce(sum(transfer), 0) rb from tc_revenue where branch_id in (${list}) and date between ? and ? ${SINCE('tc_revenue')} group by branch_id),
          ex as (select branch_id, method, coalesce(sum(amount), 0) v from tc_expenses where branch_id in (${list}) and method in ('tienmat', 'chuyenkhoan') and date between ? and ? ${SINCE('tc_expenses')} group by branch_id, method),
          op as (select branch_id, start_date from tc_opening where branch_id in (${list})),
          cb as (select branch_id, channel, kind, reconciled, coalesce(sum(amount), 0) amt, count(*)::int cnt from tc_cashbank where branch_id in (${list}) and date between ? and ? ${SINCE('tc_cashbank')} group by branch_id, channel, kind, reconciled)
          select
            coalesce((select json_agg(row_to_json(rv)) from rv), '[]'::json) as rev_rows,
            coalesce((select json_agg(row_to_json(ex)) from ex), '[]'::json) as exp_rows,
            coalesce((select json_agg(row_to_json(op)) from op), '[]'::json) as open_rows,
            coalesce((select json_agg(row_to_json(cb)) from cb), '[]'::json) as cb_rows`,
          from, to, from, to, from, to),
      ]);
      cbPerRows = agg?.cb_rows || [];
      mainMap = new Map(ids.map(id => [id, { cash: 0, bank: 0 }]));
      const stMap = new Map((agg?.open_rows || []).map(o => [Number(o.branch_id), o.start_date || '']));
      for (const r of (agg?.rev_rows || [])) { const m = mainMap.get(Number(r.branch_id)); if (m) { m.cash += Number(r.rc) || 0; m.bank += Number(r.rb) || 0; } }
      for (const r of (agg?.exp_rows || [])) { const m = mainMap.get(Number(r.branch_id)); if (m) { if (r.method === 'tienmat') m.cash -= Number(r.v) || 0; else m.bank -= Number(r.v) || 0; } }
      if (khoC.daily && mainMap.has(KHOTONG.id)) {
        const kst = stMap.get(KHOTONG.id) || '';
        let auto = 0;
        for (const [d, x] of khoC.daily) if (d >= from && d <= to && d >= kst) auto += Math.round(x || 0);
        mainMap.get(KHOTONG.id).bank += auto;
      }
    }
    const cols = br.map(b => {
      const mb = mainMap.get(b.id) || { cash: 0, bank: 0 };
      const c = {
        id: b.id, name: b.name,
        main_cash: mb.cash, main_bank: mb.bank, main_total: mb.cash + mb.bank,
        nap_cash: 0, rut_cash: 0, adj_cash_p: 0, cb_cash: 0, adj_cash: mb.cash,
        nap_bank: 0, rut_bank: 0, adj_bank_p: 0, cb_bank: 0, adj_bank: mb.bank,
        cb_total: 0, adj_total: mb.cash + mb.bank,
        cnt_chua: 0, cnt_khop: 0, cnt_lech: 0,
      };
      for (const r of cbPerRows) {
        if (r.branch_id !== b.id) continue;
        const a = Number(r.amt) || 0, cnt = Number(r.cnt) || 0, isCash = r.channel === 'tienmat';
        if (r.kind === 'nap') { if (isCash) c.nap_cash += a; else c.nap_bank += a; }
        else if (r.kind === 'rut') { if (isCash) c.rut_cash += a; else c.rut_bank += a; }
        else { if (isCash) c.adj_cash_p += a; else c.adj_bank_p += a; }
        if (r.reconciled === 'khop') c.cnt_khop += cnt;
        else if (r.reconciled === 'lech') c.cnt_lech += cnt;
        else c.cnt_chua += cnt;
      }
      c.cb_cash = c.nap_cash - c.rut_cash + c.adj_cash_p;
      c.cb_bank = c.nap_bank - c.rut_bank + c.adj_bank_p;
      c.cb_total = c.cb_cash + c.cb_bank;
      c.adj_cash = c.main_cash + c.cb_cash;
      c.adj_bank = c.main_bank + c.cb_bank;
      c.adj_total = c.adj_cash + c.adj_bank;
      return c;
    });
    const sum = k => cols.reduce((s, x) => s + (x[k] || 0), 0);
    const total = {
      id: 0, name: 'Tổng',
      main_cash: sum('main_cash'), main_bank: sum('main_bank'), main_total: sum('main_total'),
      nap_cash: sum('nap_cash'), rut_cash: sum('rut_cash'), adj_cash_p: sum('adj_cash_p'), cb_cash: sum('cb_cash'), adj_cash: sum('adj_cash'),
      nap_bank: sum('nap_bank'), rut_bank: sum('rut_bank'), adj_bank_p: sum('adj_bank_p'), cb_bank: sum('cb_bank'), adj_bank: sum('adj_bank'),
      cb_total: sum('cb_total'), adj_total: sum('adj_total'),
      cnt_chua: sum('cnt_chua'), cnt_khop: sum('cnt_khop'), cnt_lech: sum('cnt_lech'),
    };
    return { mode: isAll ? 'all' : 'range', from, to, kho_warn: khoC.warn, cols, total };
  }));

  R('POST', '/api/cashbank', cbGuard(async ({ user, body }) => {
    needCashBank(user);
    const b = await pickCbBranch(user, body), d = await okDate(body.date, b), kind = String(body.kind || '');
    if (!['tm_sang_ck', 'ck_sang_tm'].includes(kind)) throw bad('Chỉ hỗ trợ Chuyển TM → CK hoặc Chuyển CK → TM');
    const amount = money(body.amount, 'số tiền', 1), note = str(body.note, 'ghi chú', 300, false), at = now().toISOString();
    const fromCh = kind === 'tm_sang_ck' ? 'tienmat' : 'chuyenkhoan', toCh = kind === 'tm_sang_ck' ? 'chuyenkhoan' : 'tienmat';
    const tag = kind === 'tm_sang_ck' ? '[Chuyển TM → CK]' : '[Chuyển CK → TM]';
    const fullNote = (note ? `${tag} ${note}` : tag).slice(0, 300);
    return await tx(async () => {
      const id1 = Number((await run("insert into tc_cashbank (branch_id, date, channel, kind, amount, note, reconciled, user_id, created_at) values (?,?,?,?,?,?,'chua',?,?)", b, d, fromCh, 'rut', amount, fullNote, user.id, at)).lastInsertRowid);
      const id2 = Number((await run("insert into tc_cashbank (branch_id, date, channel, kind, amount, note, reconciled, user_id, created_at, pair_id) values (?,?,?,?,?,?,'chua',?,?,?)", b, d, toCh, 'nap', amount, fullNote, user.id, at, id1)).lastInsertRowid);
      await run('update tc_cashbank set pair_id = ? where id = ?', id2, id1);
      return { id: id1, pair_id: id2 };
    });
  }));

  R('POST', '/api/cashbank/:id/adjust', cbGuard(async ({ user, params, body }) => {
    needCashBank(user);
    const id = int(params.id, 'mã phiếu', { min: 1 }), reason = str(body.reason, 'lý do điều chỉnh', 300, true);
    const allowed = (await myBranches(user)).map(b => b.id);
    return await tx(async () => {
      const peek = await q1('select id, pair_id from tc_cashbank where id = ?', id);
      if (!peek) throw bad('Không tìm thấy phiếu', 404);
      const lockIds = peek.pair_id ? [peek.id, peek.pair_id].sort((a, b) => a - b) : [peek.id];
      const locked = await q('select * from tc_cashbank where id = any(?::int[]) order by id for update', lockIds);
      const old = locked.find(r => r.id === id);
      if (!old) throw bad('Không tìm thấy phiếu', 404);
      if (!allowed.includes(old.branch_id)) throw bad('Bạn không có quyền điều chỉnh phiếu chi nhánh này', 403);
      let partner = old.pair_id ? locked.find(r => r.id === old.pair_id) : null;
      if (old.pair_id && !partner && !lockIds.includes(old.pair_id)) {
        partner = await q1('select * from tc_cashbank where id = ? for update', old.pair_id);
      }
      const newDate = await okDate(body.date ?? old.date, old.branch_id);
      const newCh = String(body.channel ?? old.channel); if (!CB_CHANNELS.has(newCh)) throw bad('Hình thức không hợp lệ');
      const newKind = String(body.kind ?? old.kind); if (!CB_KINDS.has(newKind)) throw bad('Loại giao dịch không hợp lệ');
      if (partner && newKind === 'dieuchinh') throw bad('Không thể đổi phiếu chuyển quỹ sang Điều chỉnh');
      const rawAmt = body.amount ?? old.amount;
      const newAmt = newKind === 'dieuchinh' ? signedMoney(rawAmt, 'số tiền điều chỉnh') : money(rawAmt, 'số tiền', 1);
      if (newKind === 'dieuchinh' && newAmt === 0) throw bad('Số tiền điều chỉnh phải khác 0');
      const newNote = str(body.note ?? old.note, 'ghi chú', 300, false), at = now().toISOString();
      await run('update tc_cashbank set date = ?, channel = ?, kind = ?, amount = ?, note = ?, updated_at = ?, updated_by = ? where id = ?', newDate, newCh, newKind, newAmt, newNote, at, user.id, id);
      const diff = cbDeltaOf(newKind, newAmt) - cbDeltaOf(old.kind, Number(old.amount) || 0);
      await run(`insert into tc_cashbank_log (branch_id, entry_id, action, channel, at, user_id, old_date, new_date, old_kind, new_kind, old_amount, new_amount, diff, old_reconciled, new_reconciled, old_note, new_note, reason)
        values (?, ?, 'edit', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        old.branch_id, id, newCh, at, user.id, old.date, newDate, old.kind, newKind, Number(old.amount) || 0, newAmt, diff, old.reconciled, old.reconciled, old.note, newNote, reason);
      if (partner) {
        const pCh = newCh === 'tienmat' ? 'chuyenkhoan' : 'tienmat';
        const pKind = newKind === 'rut' ? 'nap' : 'rut';
        await run('update tc_cashbank set date = ?, channel = ?, kind = ?, amount = ?, note = ?, updated_at = ?, updated_by = ? where id = ?', newDate, pCh, pKind, newAmt, newNote, at, user.id, partner.id);
        const pDiff = cbDeltaOf(pKind, newAmt) - cbDeltaOf(partner.kind, Number(partner.amount) || 0);
        await run(`insert into tc_cashbank_log (branch_id, entry_id, action, channel, at, user_id, old_date, new_date, old_kind, new_kind, old_amount, new_amount, diff, old_reconciled, new_reconciled, old_note, new_note, reason)
          values (?, ?, 'edit', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          partner.branch_id, partner.id, pCh, at, user.id, partner.date, newDate, partner.kind, pKind, Number(partner.amount) || 0, newAmt, pDiff, partner.reconciled, partner.reconciled, partner.note, newNote, reason);
      }
      return { ok: true, pair_id: partner?.id ?? null };
    });
  }));

  R('POST', '/api/cashbank/:id/reconcile', cbGuard(async ({ user, params, body }) => {
    needCashBank(user);
    const id = int(params.id, 'mã phiếu', { min: 1 }), status = String(body.status || '');
    if (!CB_RECS.has(status)) throw bad('Trạng thái đối chiếu không hợp lệ');
    const note = str(body.note, 'ghi chú đối chiếu', 300, false);
    const allowed = (await myBranches(user)).map(b => b.id);
    return await tx(async () => {
      const old = await q1('select * from tc_cashbank where id = ? for update', id);
      if (!old) throw bad('Không tìm thấy phiếu', 404);
      if (!allowed.includes(old.branch_id)) throw bad('Bạn không có quyền đối chiếu phiếu chi nhánh này', 403);
      const at = now().toISOString();
      await run('update tc_cashbank set reconciled = ?, reconciled_by = ?, reconciled_at = ?, reconciled_note = ? where id = ?',
        status, status === 'chua' ? null : user.id, status === 'chua' ? null : at, note, id);
      await run(`insert into tc_cashbank_log (branch_id, entry_id, action, channel, at, user_id, old_date, new_date, old_kind, new_kind, old_amount, new_amount, diff, old_reconciled, new_reconciled, old_note, new_note, reason)
        values (?, ?, 'reconcile_row', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
        old.branch_id, id, old.channel, at, user.id, old.date, old.date, old.kind, old.kind, Number(old.amount) || 0, Number(old.amount) || 0, old.reconciled, status, old.reconciled_note, note, note || (status === 'khop' ? 'Xác nhận khớp' : status === 'lech' ? 'Đánh dấu lệch' : 'Chuyển về chưa đối chiếu'));
      return { ok: true };
    });
  }));

  R('POST', '/api/cashbank/:id/delete', cbGuard(async ({ user, params, body }) => {
    needCashBank(user);
    const id = int(params.id, 'mã phiếu', { min: 1 }), reason = str(body.reason, 'lý do xóa', 300, false);
    const allowed = (await myBranches(user)).map(b => b.id);
    return await tx(async () => {
      const peek = await q1('select id, pair_id from tc_cashbank where id = ?', id);
      if (!peek) throw bad('Không tìm thấy phiếu', 404);
      const lockIds = peek.pair_id ? [peek.id, peek.pair_id].sort((a, b) => a - b) : [peek.id];
      const locked = await q('select * from tc_cashbank where id = any(?::int[]) order by id for update', lockIds);
      const old = locked.find(r => r.id === id);
      if (!old) throw bad('Không tìm thấy phiếu', 404);
      if (!allowed.includes(old.branch_id)) throw bad('Bạn không có quyền xóa phiếu chi nhánh này', 403);
      let partner = old.pair_id ? locked.find(r => r.id === old.pair_id) : null;
      if (old.pair_id && !partner && !lockIds.includes(old.pair_id)) {
        partner = await q1('select * from tc_cashbank where id = ? for update', old.pair_id);
      }
      const at = now().toISOString();
      const targets = partner ? [old, partner] : [old];
      for (const row of targets) {
        const amt = Number(row.amount) || 0;
        await run(`insert into tc_cashbank_log (branch_id, entry_id, action, channel, at, user_id, old_date, old_kind, old_amount, diff, old_reconciled, old_note, reason)
          values (?, ?, 'delete', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          row.branch_id, row.id, row.channel, at, user.id, row.date, row.kind, amt, -cbDeltaOf(row.kind, amt), row.reconciled, row.note, reason || 'Xóa phiếu');
      }
      await run('delete from tc_cashbank where id = any(?::int[])', targets.map(r => r.id));
      return { ok: true, deleted_ids: targets.map(r => r.id) };
    });
  }));

  R('POST', '/api/cashbank/reconcile-balance', cbGuard(async ({ user, body }) => {
    needCashBank(user);
    const b = await pickCbBranch(user, body), t = todayStr(), d = await okDate(body.date || t, b);
    const ch = String(body.channel || ''); if (!CB_CHANNELS.has(ch)) throw bad('Hình thức phải là Tiền mặt hoặc Chuyển khoản');
    const actual = signedMoney(body.actual_balance, 'số tiền thực tế'), reason = str(body.reason, 'lý do điều chỉnh', 300, false);
    const khoC = b === KHOTONG.id && ch === 'chuyenkhoan' ? await loadKhoCum([b], t) : { daily: null, warn: '' };
    if (b === KHOTONG.id && ch === 'chuyenkhoan' && khoC.warn) {
      throw bad(`${khoC.warn}. Không thể đối chiếu số dư chuyển khoản Kho Tổng lúc này.`, 502);
    }
    return await tx(async () => {
      await q1('select 1 from tc_branches where id = ? for update', b);
      const mainMap = await mainBalancesByBranch(q, [b], d, khoC.daily);
      const mainBal = ch === 'tienmat' ? mainMap.get(b).cash : mainMap.get(b).bank;
      const cbRow = await q1(`select coalesce(sum(case when kind = 'nap' then amount when kind = 'rut' then -amount else amount end), 0) v
        from tc_cashbank where branch_id = ? and channel = ? and date <= ? ${SINCE('tc_cashbank')}`, b, ch, d);
      const cbDelta = Number(cbRow?.v || 0), book = mainBal + cbDelta, diff = actual - book;
      if (diff !== 0 && !reason) throw bad('Thiếu lý do điều chỉnh');
      const at = now().toISOString();
      let entryId = null;
      if (diff !== 0) {
        const entryNote = ('Đối chiếu số dư: ' + reason).slice(0, 300);
        entryId = Number((await run(`insert into tc_cashbank (branch_id, date, channel, kind, amount, note, reconciled, reconciled_by, reconciled_at, reconciled_note, user_id, created_at)
          values (?,?,?,?,?,?,'khop',?,?,'Tự động khớp khi kiểm quỹ',?,?)`, b, d, ch, 'dieuchinh', diff, entryNote, user.id, at, user.id, at)).lastInsertRowid);
      }
      await run(`insert into tc_cashbank_log (branch_id, entry_id, action, channel, at, user_id, new_date, new_kind, old_amount, new_amount, diff, new_reconciled, reason)
        values (?, ?, 'reconcile_bal', ?, ?, ?, ?, ?, ?, ?, ?, 'khop', ?)`,
        b, entryId, ch, at, user.id, d, diff === 0 ? null : 'dieuchinh', book, actual, diff, reason || 'Đối chiếu khớp số dư');
      return { ok: true, main: mainBal, cb_delta: cbDelta, book, actual, diff, entry_id: entryId };
    });
  }));

  // ---------- nhận chi nhánh + tài khoản từ KẺNG BBQ TỔNG ----------
  async function sync(body) {
    const branches = (Array.isArray(body.branches) ? body.branches : []).map(b => ({ id: int(b.id, 'chi nhánh', { min: 1 }), name: str(b.name, 'tên chi nhánh', 80), address: str(b.address, 'địa chỉ', 200, false), active: b.active !== false ? 1 : 0 })), a = body.account;
    let pwHash = null, username = '';
    if (a) {
      username = str(a.username, 'tên đăng nhập', 30).toLowerCase(); if (!USERNAME.test(username)) throw bad('Tên đăng nhập 3 đến 30 ký tự, chỉ gồm chữ không dấu, số, . _ -');
      if (a.password) { if (String(a.password).length < 6) throw bad('Mật khẩu tối thiểu 6 ký tự'); pwHash = await hashPw(String(a.password)); }
    }
    let revokedId = null;
    await tx(async () => {
      if (branches.length) {
        await run(`insert into tc_branches (id, name, address, active)
          select u.id, u.name, u.addr, u.act from unnest(?::int[], ?::text[], ?::text[], ?::int[]) as u(id, name, addr, act)
          on conflict(id) do update set name = excluded.name, address = excluded.address, active = excluded.active
          where tc_branches.name is distinct from excluded.name or tc_branches.address is distinct from excluded.address or tc_branches.active is distinct from excluded.active`,
          branches.map(b => b.id), branches.map(b => b.name), branches.map(b => b.address), branches.map(b => b.active));
      }
      if (a) {
        const role = ROLES.includes(a.role) ? a.role : 'quanly';
        const bid = role === 'ketoan' ? null : (a.branch_id ? int(a.branch_id, 'chi nhánh', { min: 1 }) : null);
        if (bid && !await q1('select 1 from tc_branches where id = ?', bid)) throw bad('Chi nhánh chưa có ở TÀI CHÍNH');
        if (!bid && role === 'leader') throw bad('Leader phải thuộc một chi nhánh');
        const name = str(a.name, 'họ tên', 80), old = await q1('select * from tc_users where username = ?', username), active = a.active === false ? 0 : 1;
        if (old) {
          await run('update tc_users set name = ?, branch_id = ?, role = ?, active = ? where id = ?', name, bid, role, active, old.id);
          if (pwHash) await run('update tc_users set pass = ? where id = ?', pwHash, old.id);
          if (!active || pwHash) await run('delete from tc_sessions where user_id = ?', old.id);
          revokedId = old.id;
        } else { if (!pwHash) throw bad('Mật khẩu tối thiểu 6 ký tự'); await run('insert into tc_users (username, name, role, pass, branch_id, active) values (?,?,?,?,?,?)', username, name, role, pwHash, bid, active); }
      }
    });
    if (revokedId) await persistRevoke(cur(), SC_SCOPE, revokedId);
    return { ok: true };
  }

  // ---------- Cloudflare: mỗi yêu cầu gọi handle(request, { db, assets, waitUntil }) ----------
  const json = (status, data, headers = {}) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
  const secretOk = request => { if (!syncSecret) throw bad('Chưa cài khóa bí mật SYNC_SECRET cho TÀI CHÍNH', 503); if (!sameSecret(request.headers.get('x-sync-secret'), syncSecret)) throw bad('Khóa bí mật không đúng', 403); };
  const readBody = async (request, max = 100e3) => {
    const text = await request.text(); if (text.length > max) throw bad('Dữ liệu quá lớn', 413);
    try { return text ? JSON.parse(text) : {}; } catch { throw bad('Dữ liệu gửi lên không đúng dạng'); }
  };
  async function handle(request, { db, assets, waitUntil }) {
    return als.run({ db, request, waitUntil }, async () => {
      const url = new URL(request.url), P = url.pathname, M = request.method, secure = url.protocol === 'https:' ? '; Secure' : '';
      try {
        if (P === '/sso' && M === 'GET') { // đăng nhập một lần từ KẺNG BBQ TỔNG; không có tên tài khoản trong mã thì vào bằng tài khoản quản lý chuỗi
          try {
            const p = await verifySsoWeb(url.searchParams.get('code'), syncSecret, 'taichinh');
            const token = crypto.randomBytes(24).toString('hex'), createdAt = now().toISOString();
            const wantsHtml = (request.headers.get('accept') || '').includes('text/html') && typeof assets === 'function';
            const uSql = p.a
              ? "with u as (select * from tc_users where username = ? and active = 1 limit 1), ins as (insert into tc_sessions (token, user_id, created_at) select ?, u.id, ? from u returning user_id) select u.* from u join ins on ins.user_id = u.id"
              : "with u as (select * from tc_users where branch_id is null and role = 'quanly' and active = 1 order by (username = 'admin') desc, id limit 1), ins as (insert into tc_sessions (token, user_id, created_at) select ?, u.id, ? from u returning user_id) select u.* from u join ins on ins.user_id = u.id";
            const uArgs = p.a ? [p.a, token, createdAt] : [token, createdAt];
            const [u, assetRes, allBr] = wantsHtml
              ? await Promise.all([
                  q1(uSql, ...uArgs),
                  Promise.resolve().then(() => assets(new Request(new URL('/', request.url)))).catch(() => null),
                  activeBranches(),
                ])
              : [await q1(uSql, ...uArgs), null, null];
            if (!u) throw Object.assign(new Error('Trang này chưa có tài khoản quản lý chuỗi'), { status: 403 });
            const cookie = `sid_tc=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`;
            const scVal = scSecret ? await signSession(scSecret, SC_SCOPE, token, slimUser(u), 180) : '';
            const ssoCookies = [cookie, ...(scVal ? [cookieStr('sc_tc', scVal, { maxAge: 180, secure: url.protocol === 'https:' })] : [])];
            if (wantsHtml && assetRes?.ok && (assetRes.headers.get('content-type') || '').includes('text/html')) {
              const html = await assetRes.text();
              if (html.includes('</head>')) {
                let branches;
                if (isAcc(u)) { const g = await grantedIds(u); branches = allBr.filter(b => g.includes(b.id)); }
                else if (u.branch_id) branches = allBr.filter(b => b.id === u.branch_id);
                else branches = allBr;
                const mePayload = { user: pub(u), chain: isChain(u), acc: isAcc(u), kho_id: KHOTONG.id, leader: u.role === 'leader', demo, cats: CATS, chitieu: CHITIEU_CATS, nap: NAP, mua: MUA_CATS, op: OP_CATS, methods: METHODS, branches };
                const safeJson = v => JSON.stringify(v).replace(/[<>&\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
                const boot = `<script>history.replaceState(null,"","/");try{sessionStorage.setItem("me:v1",JSON.stringify(Object.assign(${safeJson(mePayload)},{_ssoAt:Date.now()})));}catch{}</script>`;
                const h = new Headers({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
                for (const c of ssoCookies) h.append('Set-Cookie', c);
                return new Response(html.replace('</head>', boot + '</head>'), { status: 200, headers: h });
              }
            }
            const rh = new Headers({ Location: '/', 'Cache-Control': 'no-store' });
            for (const c of ssoCookies) rh.append('Set-Cookie', c);
            return new Response(null, { status: 302, headers: rh });
          } catch (e) { return new Response(ssoFail(e.status ? e.message : 'Lỗi máy chủ'), { status: e.status || 500, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }); }
        }
        if (P === '/internal/sync' && M === 'POST') { secretOk(request); return json(200, await sync(await readBody(request))); }
        if (P === '/internal/summary' && M === 'GET') { // Dashboard Tổng đọc số liệu tổng hợp (chỉ đọc)
          secretOk(request);
          const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 7, 1), 90), branch = Number(url.searchParams.get('branch')) || 0, fresh = url.searchParams.get('fresh') === '1';
          const out = await edgeCacheJson(request, waitUntil, `tc:sum:${days}:${branch}`, 300, async () => {
            const [branches, khoData] = await Promise.all([activeBranches(), kho(days, { fresh, branch })]);
            return await financeSummary({ q, branches, today: todayStr(), days, branch, kho: khoData });
          }, { bypass: fresh, swrSec: 30 });
          return json(200, out);
        }
        if (!P.startsWith('/api/')) return assets ? assets(request) : new Response('Không tìm thấy', { status: 404 });
        const exact = exactRoutes.get(M + ' ' + P);
        const route = exact ? { r: exact, m: { groups: {} } } : paramRoutes.map(r => r.method === M && { r, m: r.re.exec(P) }).find(x => x && x.m);
        if (!route) throw bad('Không tìm thấy', 404);
        let body = {};
        if (M === 'POST') { body = await readBody(request); const origin = request.headers.get('origin'); if (origin && new URL(origin).host !== url.host) throw bad('Nguồn gửi không hợp lệ', 403); }
        const hdr = new Headers(), res = { setHeader: (k, v) => hdr.append(k, v) };
        const isSession = P === '/api/auth/session' && M === 'GET';
        const forceDb = (M !== 'GET' && M !== 'HEAD') || P === '/api/auth/me' || isSession || P === '/api/auth/password';
        const req = { headers: Object.fromEntries(request.headers) }, user = (route.r.open && !isSession) ? null : await userFrom(req, { forceDb, hdr });
        if (!route.r.open && !user) {
          const eh = new Headers({ 'Cache-Control': 'no-store' });
          for (const c of hdr.getSetCookie()) eh.append('Set-Cookie', c + secure);
          return Response.json({ error: 'Vui lòng đăng nhập' }, { status: 401, headers: eh });
        }
        const out = await route.r.fn({ req, user, body, query: Object.fromEntries(url.searchParams), params: route.m.groups || {} }, res);
        const h = new Headers({ 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' }); for (const c of hdr.getSetCookie()) h.append('Set-Cookie', c + secure);
        return new Response(JSON.stringify(out ?? { ok: true }), { status: 200, headers: h });
      } catch (e) {
        if (e instanceof HttpError) return json(e.status, { error: e.message });
        console.error(e); return json(500, { error: 'Lỗi máy chủ', code: String(e?.code ?? e?.name ?? '').slice(0, 40) });
      }
    });
  }
  return { handle, tools, withDb: (db, fn) => als.run({ db }, fn) };
}

