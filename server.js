// TÀI CHÍNH v1 (Kẻng BBQ): web admin phụ của chuỗi, theo dõi thu chi và báo cáo tài chính từng chi nhánh.
//   - Tài khoản do KẺNG BBQ TỔNG tạo và đẩy sang /internal/sync. Vai trò: quanly (không gắn chi nhánh = TỔNG, chỉ xem + nạp TK chi tiêu), quanly chi nhánh (nhập doanh thu, chi tiêu), leader (chỉ nhập chi tiêu bằng TK chi tiêu).
//   - Doanh thu nhập theo ngày, tách tiền mặt / chuyển khoản. Chi tiêu tách tiền mặt / chuyển khoản / TK chi tiêu (tài khoản ngân hàng dùng chung, quán nạp tiền vào, leader tiêu ra).
//   - Giá vốn và trị giá tồn kho tự lấy từ KIỂM KHO CN (report.js), nên lãi gộp và lãi ròng không cần nhập tay.
//   node server.js           → dữ liệu thật ở data/taichinh.db
//   node server.js --demo    → dữ liệu mẫu trong bộ nhớ
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { buildReport, financeSummary, fetchKho, fundBalance, periodRange, addDays, CATS, KHOTONG, MUA_CATS, CHITIEU_CATS, OP_CATS, METHODS, NAP, KHO } from './report.js';
import { verifySso, ssoFail } from './sso.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url)), PUBLIC = path.join(ROOT, 'public');

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = (m, s = 400) => new HttpError(s, m);
const str = (v, name, max = 100, req = true) => { const s = String(v ?? '').trim(); if (req && !s) throw bad(`Thiếu ${name}`); if (s.length > max) throw bad(`${name} quá dài`); return s; };
const int = (v, name, { min = 0, max = 1e12 } = {}) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name} không hợp lệ`); return n; };
const money = (v, name, min = 0) => { const n = Number(v ?? 0); if (!Number.isFinite(n) || n < min || n > 1e11) throw bad(`${name} không hợp lệ`); return Math.round(n); };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const date = (v, name = 'ngày') => { if (!DATE.test(String(v)) || Number.isNaN(Date.parse(v))) throw bad(`${name} không hợp lệ`); return String(v); };
const dateStr = d => new Date(d.getTime() + 7 * 3600e3).toISOString().slice(0, 10);
const hashPw = pw => { const salt = crypto.randomBytes(16).toString('hex'); return salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex'); };
const checkPw = (pw, h) => { const [salt, key] = String(h).split(':'); if (!salt || !key) return false; const a = crypto.scryptSync(pw, salt, 32), b = Buffer.from(key, 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const sameSecret = (got, want) => { const a = Buffer.from(String(got || '')), b = Buffer.from(String(want || '')); return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b); };
const USERNAME = /^[a-z0-9._-]{3,30}$/;
export const ROLES = ['quanly', 'leader', 'ketoan']; // ketoan = Kế Toán: không gắn chi nhánh, TỔNG phân chi nhánh được xem và nhập (bảng grants)
const BACK_DAYS = 62; // chỉ cho nhập lùi tối đa ~2 tháng, tránh sửa số của kỳ đã chốt từ lâu

export function createApp({ dbPath = ':memory:', demo = false, seed, syncSecret = '', khoUrl = 'http://localhost:3501', khoTongUrl = 'http://localhost:3100', fetchFn } = {}) {
  const db = new DatabaseSync(dbPath);
  db.exec(`create table if not exists users (id integer primary key autoincrement, username text unique not null, name text not null, role text not null default 'quanly', pass text not null, branch_id integer, active integer not null default 1);
    create table if not exists sessions (token text primary key, user_id integer not null, created_at text not null);
    create table if not exists branches (id integer primary key, name text not null, address text not null default '', active integer not null default 1);
    create table if not exists revenue (id integer primary key autoincrement, branch_id integer not null, date text not null, cash integer not null default 0, transfer integer not null default 0, note text not null default '', user_id integer, created_at text not null, unique (branch_id, date));
    create table if not exists expenses (id integer primary key autoincrement, branch_id integer not null, date text not null, cat text not null, amount integer not null, method text not null, note text not null default '', user_id integer, created_at text not null);
    create index if not exists ix_exp on expenses (branch_id, date);
    create table if not exists opening (branch_id integer primary key, start_date text not null, cash integer not null default 0, bank integer not null default 0, user_id integer, created_at text not null, fund integer not null default 0);
    create table if not exists opening_log (id integer primary key autoincrement, branch_id integer not null, at text not null, user_id integer, old_start text, old_cash integer, old_bank integer, new_start text not null, new_cash integer not null, new_bank integer not null, reason text not null default '', old_fund integer, new_fund integer not null default 0);
    create table if not exists grants (user_id integer not null, branch_id integer not null, primary key (user_id, branch_id));
    create table if not exists fund (exp_id integer, id integer primary key autoincrement, date text not null, amount integer not null, note text not null default '', user_id integer, created_at text not null);`);
  for (const c of ['opening add column fund integer not null default 0', 'opening_log add column old_fund integer', 'opening_log add column new_fund integer not null default 0']) try { db.exec('alter table ' + c); } catch {} // file dữ liệu cũ (quỹ chung) chưa có cột quỹ theo chi nhánh
  const q = (sql, ...a) => db.prepare(sql).all(...a), q1 = (sql, ...a) => db.prepare(sql).get(...a), run = (sql, ...a) => db.prepare(sql).run(...a);
  const tx = fn => { db.exec('begin'); try { const r = fn(); db.exec('commit'); return r; } catch (e) { db.exec('rollback'); throw e; } };
  const now = () => new Date(), todayStr = () => dateStr(now());
  run('insert or ignore into branches (id, name, address) values (?, ?, ?)', KHOTONG.id, KHOTONG.name, 'Kho trung tâm của chuỗi');
  let firstAdminNote = '';
  if (!q1('select 1 from users')) {
    const pw = demo ? 'demo1234' : crypto.randomBytes(5).toString('hex');
    run("insert into users (username, name, role, pass) values ('admin', 'Quản lý chuỗi', 'quanly', ?)", hashPw(pw)); if (!demo) firstAdminNote = pw;
  }
  if (seed) seed({ run, q, q1, hashPw, addDays, today: todayStr() });

  // ---------- phiên đăng nhập, quyền ----------
  const parseCookie = h => Object.fromEntries(String(h || '').split(';').map(s => s.trim().split('=')).filter(x => x[0]).map(([k, ...v]) => [k, v.join('=')]));
  const userFrom = req => { const t = parseCookie(req.headers.cookie).sid_tc; return t ? q1('select u.* from sessions s join users u on u.id = s.user_id where s.token = ? and u.active = 1', t) : null; };
  const pub = u => ({ id: u.id, username: u.username, name: u.name, role: u.role, branch_id: u.branch_id ?? null });
  const activeBranches = () => q('select id, name, address from branches where active = 1 order by id');
  const isChain = u => !u.branch_id && u.role === 'quanly';
  const isAcc = u => u.role === 'ketoan';
  const grantedIds = u => q('select g.branch_id id from grants g join branches b on b.id = g.branch_id where g.user_id = ? and b.active = 1', u.id).map(r => r.id);
  const myBranches = u => u.branch_id ? activeBranches().filter(b => b.id === u.branch_id) : isAcc(u) ? activeBranches().filter(b => grantedIds(u).includes(b.id)) : activeBranches(); // Kế Toán chỉ thấy chi nhánh TỔNG đã cấp
  const needMgr = u => { if (u.role === 'leader') throw bad('Leader chỉ nhập chi tiêu bằng tài khoản chi tiêu', 403); }; // doanh thu, lãi lỗ: quản lý và tổng
  const scopeIds = (user, req, query) => {
    const all = myBranches(user).map(b => b.id); if (user.branch_id) return all;
    const pick = String(req.headers['x-branch'] || query.branch || 'all'); if (pick === 'all') return all;
    const id = Number(pick); if (!all.includes(id)) throw bad('Chi nhánh không hợp lệ'); return [id];
  };
  const writeBranch = user => { if (!user.branch_id || !q1('select 1 from branches where id = ? and active = 1', user.branch_id)) throw bad('Tài khoản tổng chỉ xem, hãy đăng nhập tài khoản của chi nhánh để nhập', 403); return user.branch_id; };
  // chi nhánh được ghi sổ: quản lý/leader theo tài khoản; Kế Toán chọn trong các chi nhánh được cấp; TỔNG chỉ khi chainOk (chi phí, nạp quỹ)
  const pickBranch = (user, body, chainOk) => {
    if (isAcc(user)) { const b = int(body.branch_id, 'chi nhánh', { min: 1 }); if (!grantedIds(user).includes(b)) throw bad('Bạn chưa được phân quyền chi nhánh này', 403); return b; }
    return chainOk && isChain(user) ? int(body.branch_id, 'chi nhánh', { min: 1 }) : writeBranch(user);
  };
  const inList = ids => ids.length ? ids.join(',') : '0';
  const okDate = (v, branch = 0) => { const d = date(v), t = todayStr();
    const st = branch && q1('select start_date s from opening where branch_id = ?', branch)?.s; if (st && d < st) throw bad(`Chi nhánh bắt đầu ghi sổ từ ${st}, không nhập ngày trước đó (đã nằm trong số dư đầu kỳ)`); if (d > t) throw bad('Không nhập được ngày trong tương lai'); if (d < addDays(t, -BACK_DAYS)) throw bad(`Chỉ nhập lùi tối đa ${BACK_DAYS} ngày`); return d; };
  const kho = days => fetchKho(khoUrl, syncSecret, days, fetchFn, khoTongUrl);
  const nameOf = id => q1('select name from branches where id = ?', id)?.name || '';

  // ---------- API ----------
  const routes = [];
  const R = (method, pattern, fn, open = false) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn, open });
  const tcHint = () => (demo ? 'Tài khoản demo: admin (TỔNG, xem tất cả + nạp TK chi tiêu), ql1 (quản lý Q1), lead1 (leader Q1), ql2 (quản lý Q3) · Mật khẩu: demo1234' : '');
  const tcMe = user => ({ user: pub(user), chain: isChain(user), acc: isAcc(user), kho_id: KHOTONG.id, leader: user.role === 'leader', demo, cats: CATS, chitieu: CHITIEU_CATS, nap: NAP, mua: MUA_CATS, op: OP_CATS, methods: METHODS, branches: myBranches(user) });
  R('GET', '/api/auth/hint', () => ({ hint: tcHint() }), true);
  R('GET', '/api/auth/session', ({ user }) => (user ? { authenticated: true, ...tcMe(user) } : { authenticated: false, user: null, hint: tcHint() }), true);
  R('POST', '/api/auth/login', ({ body }, res) => {
    const u = q1('select * from users where username = ?', String(body.username ?? '').trim().toLowerCase());
    if (!u || !u.active || !checkPw(String(body.password ?? ''), u.pass)) throw bad('Sai tên đăng nhập hoặc mật khẩu', 401);
    const token = crypto.randomBytes(24).toString('hex'); run('insert into sessions values (?, ?, ?)', token, u.id, now().toISOString());
    res.setHeader('Set-Cookie', `sid_tc=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 86400}`); return { ok: true };
  }, true);
  R('POST', '/api/auth/logout', ({ req }, res) => { const t = parseCookie(req.headers.cookie).sid_tc; if (t) run('delete from sessions where token = ?', t); res.setHeader('Set-Cookie', 'sid_tc=; HttpOnly; Path=/; Max-Age=0'); return { ok: true }; }, true);
  R('GET', '/api/auth/me', ({ user }) => tcMe(user));
  R('POST', '/api/auth/password', ({ user, body }) => {
    if (!checkPw(String(body.old_password ?? ''), user.pass)) throw bad('Mật khẩu hiện tại không đúng', 403); const n = String(body.new_password ?? ''); if (n.length < 6) throw bad('Mật khẩu mới tối thiểu 6 ký tự');
    run('update users set pass = ? where id = ?', hashPw(n), user.id); return { ok: true };
  });

  // báo cáo (tổng quan, kết quả kinh doanh, dòng tiền, tài sản): quản lý và tổng
  R('GET', '/api/report', async ({ user, req, query }) => {
    needMgr(user); const ids = scopeIds(user, req, query), t = todayStr(), p = periodRange(['7', '30', '90', 'thang'].includes(query.period) ? query.period : '7', t);
    const ks = q1('select start_date s from opening where branch_id = ?', KHOTONG.id)?.s, cumDays = ks ? Math.min(90, Math.max(1, Math.round((Date.parse(t) - Date.parse(ks)) / 86400e3) + 1)) : 90;
    const [khoNow, khoAll] = await Promise.all([kho(p.days), ids.includes(KHOTONG.id) ? kho(cumDays) : null]);
    const khoCum = khoAll ? khoAll.rows.get(KHOTONG.name)?.daily : null; // doanh thu Kho từ ngày bắt đầu ghi sổ đến nay, để cộng vào tiền ngân hàng
    return { ...buildReport({ q, branches: activeBranches(), ids, from: p.from, to: p.to, today: t, kho: khoNow, khoCum }), period: query.period || '7', today: t };
  });

  // doanh thu: mỗi chi nhánh một dòng mỗi ngày, nhập lại cùng ngày thì ghi đè
  R('GET', '/api/revenue', ({ user, req, query }) => {
    needMgr(user); const ids = scopeIds(user, req, query), t = todayStr(), from = query.from ? date(query.from) : addDays(t, -29), to = query.to ? date(query.to) : t;
    return q(`select r.*, u.name by_name from revenue r left join users u on u.id = r.user_id where r.branch_id in (${inList(ids)}) and r.date between ? and ? order by r.date desc, r.branch_id limit 400`, from, to).map(r => ({ ...r, branch: nameOf(r.branch_id), total: r.cash + r.transfer }));
  });
  R('POST', '/api/revenue', ({ user, body }) => {
    needMgr(user); const b = pickBranch(user, body, false), d = okDate(body.date, b), cash = money(body.cash, 'tiền mặt'), transfer = money(body.transfer, 'chuyển khoản'), note = str(body.note, 'ghi chú', 300, b === KHOTONG.id); // Kho: bán hàng tự lấy từ Kho Tổng, nhập tay chỉ là dịch vụ khác nên bắt buộc ghi chú
    run(`insert into revenue (branch_id, date, cash, transfer, note, user_id, created_at) values (?,?,?,?,?,?,?) on conflict(branch_id, date) do update set cash = excluded.cash, transfer = excluded.transfer, note = excluded.note, user_id = excluded.user_id, created_at = excluded.created_at`,
      b, d, cash, transfer, note, user.id, now().toISOString()); return { ok: true };
  });
  R('POST', '/api/revenue/:id/delete', ({ user, params }) => { needMgr(user); const rv = q1('select branch_id from revenue where id = ?', int(params.id, 'dòng', { min: 1 })); if (!rv || (isAcc(user) ? !grantedIds(user).includes(rv.branch_id) : rv.branch_id !== writeBranch(user))) throw bad('Không tìm thấy', 404); run('delete from revenue where id = ?', Number(params.id)); return { ok: true }; });

  // chi tiêu
  const expOut = e => ({ ...e, branch: nameOf(e.branch_id), method_label: METHODS[e.method] });
  R('GET', '/api/expenses', ({ user, req, query }) => {
    const ids = scopeIds(user, req, query), t = todayStr(), from = query.from ? date(query.from) : addDays(t, -29), to = query.to ? date(query.to) : t, own = (user.role === 'leader' ? ' and e.user_id = ' + Number(user.id) : '') + (query.type === 'chitieu' ? " and e.method = 'tkchitieu'" : query.type === 'chiphi' ? " and e.method <> 'tkchitieu'" : ''); // leader chỉ thấy khoản của mình
    return q(`select e.*, u.name by_name from expenses e left join users u on u.id = e.user_id where e.branch_id in (${inList(ids)}) and e.date between ? and ?${own} order by e.date desc, e.id desc limit 500`, from, to).map(expOut);
  });
  // Chi tiêu (quản lý chi nhánh, leader): luôn là chi phí mua hàng, luôn trừ vào TK chi tiêu dùng chung.
  R('POST', '/api/expenses', ({ user, body }) => {
    const b = pickBranch(user, body, false), d = okDate(body.date, b), cat = body.cat ? str(body.cat, 'phân loại') : KHO, amount = money(body.amount, 'số tiền', 1);
    return tx(() => { const bal = fundBalance(q, [b]); if (amount > bal) throw bad(`Tài khoản chi tiêu của chi nhánh chỉ còn ${bal.toLocaleString('vi-VN')} ₫, không đủ để chi`, 409);
      if (!CHITIEU_CATS.includes(cat)) throw bad('Phân loại chi tiêu không hợp lệ');
      return { id: Number(run('insert into expenses (branch_id, date, cat, amount, method, note, user_id, created_at) values (?,?,?,?,?,?,?,?)', b, d, cat, amount, 'tkchitieu', str(body.note, 'ghi chú', 300, false), user.id, now().toISOString()).lastInsertRowid) }; });
  });
  // Chi phí (chỉ quản lý chi nhánh và quản lý chuỗi): trừ thẳng vào tổng tiền quán (tiền mặt hoặc ngân hàng), gồm chi phí mua hàng (biến đổi) và chi phí vận hành.
  R('POST', '/api/costs', ({ user, body }) => {
    needMgr(user); const b = pickBranch(user, body, true); if (!q1('select 1 from branches where id = ? and active = 1', b)) throw bad('Chi nhánh không hợp lệ');
    const d = okDate(body.date, b), cat = str(body.cat, 'khoản chi'), method = str(body.method, 'hình thức'), amount = money(body.amount, 'số tiền', 1);
    if (!CATS.includes(cat) || cat === NAP) throw bad('Khoản chi không hợp lệ (Nạp tiền chi tiêu nhập ở mục Chi tiêu)'); if (method !== 'tienmat' && method !== 'chuyenkhoan') throw bad('Chi phí trả bằng tiền mặt hoặc chuyển khoản');
    return { id: Number(run('insert into expenses (branch_id, date, cat, amount, method, note, user_id, created_at) values (?,?,?,?,?,?,?,?)', b, d, cat, amount, method, str(body.note, 'ghi chú', 300, false), user.id, now().toISOString()).lastInsertRowid) };
  });
  R('POST', '/api/expenses/:id/delete', ({ user, params }) => { // quản lý chi nhánh xóa khoản của chi nhánh mình, tổng xóa được mọi khoản chi phí; leader chỉ xóa khoản chi tiêu mình vừa nhập hôm nay
    const e = q1('select * from expenses where id = ?', int(params.id, 'dòng', { min: 1 })); if (!e) throw bad('Không tìm thấy', 404);
    if (e.cat === NAP) throw bad('Lần nạp tiền chi tiêu xóa ở mục Chi tiêu', 409);
    if (isChain(user)) { if (e.method === 'tkchitieu') throw bad('Tài khoản tổng không xóa khoản chi tiêu của chi nhánh', 403); }
    else { if (isAcc(user) ? !grantedIds(user).includes(e.branch_id) : e.branch_id !== writeBranch(user)) throw bad('Không tìm thấy', 404);
      if (user.role === 'leader' && (e.user_id !== user.id || e.method !== 'tkchitieu' || e.created_at.slice(0, 10) !== now().toISOString().slice(0, 10))) throw bad('Leader chỉ xóa được khoản chi tiêu mình vừa nhập hôm nay', 403); }
    run('delete from expenses where id = ?', e.id); return { ok: true };
  });

  // tài khoản chi tiêu (riêng từng chi nhánh): quán nạp tiền từ tài khoản ngân hàng (ghi là chi phí mua hàng "Nạp tiền chi tiêu"), leader và quản lý chi bằng chi tiêu
  R('GET', '/api/fund', ({ user, req, query }) => {
    const ids = scopeIds(user, req, query), list = inList(ids), by_branch = []; if (ids.length > 1) for (const id of ids) by_branch.push({ name: nameOf(id), balance: fundBalance(q, [id]) });
    const t = todayStr(), from = query.from ? date(query.from) : addDays(t, -29), to = query.to ? date(query.to) : t, who = Number(query.user) || 0, uf = who ? ` and e.user_id = ${who}` : '', ff = who ? ` and f.user_id = ${who}` : '';
    const spent = q(`select e.date, e.created_at, e.branch_id, e.cat, e.amount, e.note, e.user_id, u.name by_name, e.id from expenses e left join users u on u.id = e.user_id where e.method = 'tkchitieu' and e.branch_id in (${list}) and e.date between ? and ?${uf}`, from, to).map(e => ({ kind: 'chi', ...e, branch: nameOf(e.branch_id), amount: -e.amount }));
    const naps = q(`select f.id, f.date, f.created_at, f.amount, f.note, f.user_id, e.branch_id, u.name by_name from fund f left join users u on u.id = f.user_id join expenses e on e.id = f.exp_id where e.branch_id in (${list}) and f.date between ? and ?${ff}`, from, to).map(f => ({ kind: 'nap', ...f, branch: nameOf(f.branch_id) }));
    const rows = [...spent, ...naps].sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at));
    return { by_branch, balance: fundBalance(q, ids), nap_total: q1(`select ifnull(sum(f.amount), 0) v from fund f join expenses e on e.id = f.exp_id where e.branch_id in (${list})`).v, spent_total: q1(`select ifnull(sum(amount), 0) v from expenses where method = 'tkchitieu' and branch_id in (${list})`).v, can_nap: user.role !== 'leader', rows, sum_chi: -spent.reduce((s, x) => s + x.amount, 0), sum_nap: naps.reduce((s, x) => s + x.amount, 0),
      people: q(`select distinct u.id, u.name from users u where u.id in (select user_id from expenses where branch_id in (${list}) and (method = 'tkchitieu' or cat = ?)) order by u.name`, NAP) };
  });
  R('POST', '/api/fund/nap', ({ user, body }) => { // nạp: trừ ngân hàng của quán (ghi chi phí chuyển khoản cho một chi nhánh) và cộng vào quỹ chi tiêu
    needMgr(user); const b = pickBranch(user, body, true); if (!q1('select 1 from branches where id = ? and active = 1', b)) throw bad('Chi nhánh không hợp lệ');
    const d = okDate(body.date, b), amount = money(body.amount, 'số tiền', 1), note = str(body.note, 'ghi chú', 300, false), at = now().toISOString();
    return tx(() => { const e = Number(run('insert into expenses (branch_id, date, cat, amount, method, note, user_id, created_at) values (?,?,?,?,?,?,?,?)', b, d, NAP, amount, 'chuyenkhoan', note, user.id, at).lastInsertRowid);
      return { id: Number(run('insert into fund (date, amount, note, user_id, created_at, exp_id) values (?,?,?,?,?,?)', d, amount, note, user.id, at, e).lastInsertRowid) }; });
  });
  R('POST', '/api/fund/:id/delete', ({ user, params }) => { needMgr(user);
    const f = q1('select * from fund where id = ?', int(params.id, 'dòng', { min: 1 })); if (!f) throw bad('Không tìm thấy', 404); if (!isChain(user) && f.user_id !== user.id) throw bad('Chỉ xóa được lần nạp do mình nhập', 403);
    const nb = q1('select branch_id b from expenses where id = ?', f.exp_id)?.b;
    if (nb && fundBalance(q, [nb]) - f.amount < 0) throw bad('Xóa lần nạp này thì tài khoản chi tiêu bị âm vì đã chi hết, hãy xóa các khoản chi trước', 409);
    tx(() => { run('delete from fund where id = ?', f.id); if (f.exp_id) run('delete from expenses where id = ?', f.exp_id); }); return { ok: true }; });

  // số dư đầu kỳ: mọi quản lý xem được (chi nhánh mình), chỉ quản lý chuỗi (TỔNG) nhập và sửa; mỗi lần sửa ghi lại số cũ, số mới, người sửa, lý do
  R('GET', '/api/opening', ({ user }) => { needMgr(user);
    const vis = myBranches(user).map(b => b.id), rows = myBranches(user).map(b => ({ id: b.id, name: b.name, ...(q1('select start_date, cash, bank, fund from opening where branch_id = ?', b.id) || { start_date: '', cash: 0, bank: 0, fund: 0 }) }));
    return { can_edit: isChain(user), rows, log: q(`select l.*, u.name by_name from opening_log l left join users u on u.id = l.user_id where l.branch_id in (${inList(vis)}) order by l.id desc limit 50`).map(l => ({ ...l, branch: l.branch_id ? nameOf(l.branch_id) : 'Quỹ TK chi tiêu' })) };
  });
  R('POST', '/api/opening', ({ user, body }) => {
    if (!isChain(user)) throw bad('Chỉ quản lý chuỗi được nhập và sửa số dư đầu kỳ', 403);
    const b = int(body.branch_id, 'chi nhánh', { min: 1 }); if (!q1('select 1 from branches where id = ? and active = 1', b)) throw bad('Chi nhánh không hợp lệ');
    const start = date(body.start_date, 'ngày bắt đầu'); if (start > todayStr()) throw bad('Ngày bắt đầu không được ở tương lai');
    const cash = money(body.cash, 'tiền mặt'), bank = money(body.bank, 'tiền ngân hàng'), fund = money(body.fund, 'số dư quỹ chi tiêu'), old = q1('select * from opening where branch_id = ?', b), reason = str(body.reason, 'lý do', 300, !!old);
    return tx(() => { const at = now().toISOString();
      run('insert into opening (branch_id, start_date, cash, bank, fund, user_id, created_at) values (?,?,?,?,?,?,?) on conflict(branch_id) do update set start_date = excluded.start_date, cash = excluded.cash, bank = excluded.bank, fund = excluded.fund, user_id = excluded.user_id, created_at = excluded.created_at', b, start, cash, bank, fund, user.id, at);
      run('insert into opening_log (branch_id, at, user_id, old_start, old_cash, old_bank, new_start, new_cash, new_bank, reason, old_fund, new_fund) values (?,?,?,?,?,?,?,?,?,?,?,?)', b, at, user.id, old?.start_date ?? null, old?.cash ?? null, old?.bank ?? null, start, cash, bank, reason, old?.fund ?? null, fund); return { ok: true }; });
  });

  // TỔNG quyết định mỗi Kế Toán được xem và nhập tài chính của những chi nhánh nào (kể cả Kho Tổng)
  const tongOnly = u => { if (!isChain(u)) throw bad('Chỉ quản lý chuỗi (TỔNG) phân quyền cho Kế Toán', 403); };
  R('GET', '/api/grants', ({ user }) => { tongOnly(user);
    return { branches: activeBranches(), accountants: q("select id, username, name, active from users where role = 'ketoan' order by name").map(a => ({ ...a, branch_ids: q('select branch_id from grants where user_id = ?', a.id).map(r => r.branch_id) })) };
  });
  R('POST', '/api/grants', ({ user, body }) => { tongOnly(user);
    const uid = int(body.user_id, 'tài khoản', { min: 1 }); if (!q1("select 1 from users where id = ? and role = 'ketoan'", uid)) throw bad('Không phải tài khoản Kế Toán', 404);
    const ids = [...new Set((Array.isArray(body.branch_ids) ? body.branch_ids : []).map(Number))], ok = activeBranches().map(b => b.id); if (ids.some(i => !ok.includes(i))) throw bad('Chi nhánh không hợp lệ');
    tx(() => { run('delete from grants where user_id = ?', uid); for (const i of ids) run('insert into grants (user_id, branch_id) values (?, ?)', uid, i); }); return { ok: true };
  });

  // ---------- nhận chi nhánh + tài khoản từ KẺNG BBQ TỔNG ----------
  function sync(body) {
    const branches = (Array.isArray(body.branches) ? body.branches : []).map(b => ({ id: int(b.id, 'chi nhánh', { min: 1 }), name: str(b.name, 'tên chi nhánh', 80), address: str(b.address, 'địa chỉ', 200, false), active: b.active !== false ? 1 : 0 })), a = body.account;
    tx(() => {
      for (const b of branches) run('insert into branches (id, name, address, active) values (?,?,?,?) on conflict(id) do update set name = excluded.name, address = excluded.address, active = excluded.active', b.id, b.name, b.address, b.active);
      if (a) {
        const username = str(a.username, 'tên đăng nhập', 30).toLowerCase(); if (!USERNAME.test(username)) throw bad('Tên đăng nhập 3 đến 30 ký tự, chỉ gồm chữ không dấu, số, . _ -');
        const bid = a.branch_id ? int(a.branch_id, 'chi nhánh', { min: 1 }) : null; if (bid && !q1('select 1 from branches where id = ?', bid)) throw bad('Chi nhánh chưa có ở TÀI CHÍNH');
        const role = ROLES.includes(a.role) ? a.role : 'quanly'; if (!bid && role === 'leader') throw bad('Leader phải thuộc một chi nhánh');
        const name = str(a.name, 'họ tên', 80), old = q1('select * from users where username = ?', username), active = a.active === false ? 0 : 1;
        if (old) {
          run('update users set name = ?, branch_id = ?, role = ?, active = ? where id = ?', name, bid, role, active, old.id);
          if (a.password) { if (String(a.password).length < 6) throw bad('Mật khẩu tối thiểu 6 ký tự'); run('update users set pass = ? where id = ?', hashPw(String(a.password)), old.id); }
          if (!active || a.password) run('delete from sessions where user_id = ?', old.id);
        } else { if (String(a.password ?? '').length < 6) throw bad('Mật khẩu tối thiểu 6 ký tự'); run('insert into users (username, name, role, pass, branch_id, active) values (?,?,?,?,?,?)', username, name, role, hashPw(String(a.password)), bid, active); }
      }
    });
    return { ok: true };
  }

  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
    const readBody = async (max = 100e3) => { const chunks = []; let size = 0; for await (const c of req) { size += c.length; if (size > max) throw bad('Dữ liệu quá lớn', 413); chunks.push(c); } try { return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}; } catch { throw bad('Dữ liệu gửi lên không đúng dạng'); } };
    try {
      if (url.pathname === '/sso' && req.method === 'GET') { // đăng nhập một lần từ KẺNG BBQ TỔNG (xem sso.js); không có tên tài khoản trong mã thì vào bằng tài khoản quản lý chuỗi
        try {
          const p = verifySso(url.searchParams.get('code'), syncSecret, 'taichinh');
          const u = p.a ? q1('select * from users where username = ? and active = 1', p.a) : q1("select * from users where branch_id is null and role = 'quanly' and active = 1 order by (username = 'admin') desc, id limit 1");
          if (!u) throw Object.assign(new Error('Trang này chưa có tài khoản quản lý chuỗi'), { status: 403 });
          const token = crypto.randomBytes(24).toString('hex'); run('insert into sessions values (?, ?, ?)', token, u.id, now().toISOString());
          res.writeHead(302, { Location: '/', 'Set-Cookie': `sid_tc=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`, 'Cache-Control': 'no-store' }); return res.end();
        } catch (e) { res.writeHead(e.status || 500, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(ssoFail(e.status ? e.message : 'Lỗi máy chủ')); }
      }
      if ((url.pathname === '/internal/sync' && req.method === 'POST') || (url.pathname === '/internal/summary' && req.method === 'GET')) {
        if (!syncSecret) throw bad('Chưa cài khóa bí mật SYNC_SECRET cho TÀI CHÍNH', 503);
        if (!sameSecret(req.headers['x-sync-secret'], syncSecret)) throw bad('Khóa bí mật không đúng', 403);
        if (url.pathname === '/internal/sync') return send(200, sync(await readBody()));
        const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 7, 1), 90);
        return send(200, financeSummary({ q, branches: activeBranches(), today: todayStr(), days, branch: Number(url.searchParams.get('branch')) || 0, kho: await kho(days) }));
      }
      if (!url.pathname.startsWith('/api/')) {
        const p = decodeURIComponent(url.pathname) === '/' ? '/index.html' : decodeURIComponent(url.pathname), file = path.join(PUBLIC, path.normalize(p));
        if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Không tìm thấy'); }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' }); return fs.createReadStream(file).pipe(res);
      }
      const route = routes.map(r => r.method === req.method && { r, m: r.re.exec(url.pathname) }).find(x => x && x.m);
      if (!route) throw bad('Không tìm thấy', 404);
      let body = {};
      if (req.method === 'POST') { body = await readBody(); const origin = req.headers.origin; if (origin && new URL(origin).host !== req.headers.host) throw bad('Nguồn gửi không hợp lệ', 403); }
      const user = userFrom(req); if (!route.r.open && !user) throw bad('Vui lòng đăng nhập', 401);
      send(200, (await route.r.fn({ req, user, body, query: Object.fromEntries(url.searchParams), params: route.m.groups || {} }, res)) ?? { ok: true });
    } catch (e) { if (e instanceof HttpError) return send(e.status, { error: e.message }); console.error(e); send(500, { error: 'Lỗi máy chủ' }); }
  });
  return { server, db, firstAdminNote };
}

// ---------- chạy ----------
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const demo = process.argv.includes('--demo'), port = Number(process.env.PORT) || (demo ? 3601 : 3611);
  let dbPath = ':memory:'; if (!demo) { fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true }); dbPath = path.join(ROOT, 'data', 'taichinh.db'); }
  const { seedDemo } = demo ? await import('./demo-data.js') : {};
  const { server, firstAdminNote } = createApp({ dbPath, demo, seed: demo ? seedDemo : undefined, syncSecret: process.env.SYNC_SECRET || (demo ? 'demo-sync-secret' : ''), khoUrl: process.env.KIEMKHO_URL || (demo ? 'http://localhost:3501' : 'http://localhost:3511'), khoTongUrl: process.env.KHOTONG_URL || 'http://localhost:3100' });
  if (firstAdminNote) { fs.writeFileSync(path.join(ROOT, 'data', 'MAT-KHAU-QUAN-LY.txt'), `Tài khoản: admin (TỔNG, xem tất cả chi nhánh)\nMật khẩu: ${firstAdminNote}\nĐăng nhập xong hãy đổi mật khẩu rồi xóa file này.\n`); console.log('Lần chạy đầu: mật khẩu admin nằm trong data/MAT-KHAU-QUAN-LY.txt'); }
  server.listen(port, () => console.log(`TÀI CHÍNH${demo ? ' (DEMO)' : ''}: http://localhost:${port}`));
}
