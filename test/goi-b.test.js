import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudApp } from './cloud-env.js';
import { fetchKho, KHOTONG } from '../src/cloud/report.js';

const vnDay = n => new Date(Date.now() + 7 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
const today = () => vnDay(0);

const TONG_RESP = {
  kpis: [
    { label: 'Doanh thu (7 ngày)', value: 4200000 },
    { label: 'Lợi nhuận gộp (7 ngày)', value: 1200000 },
    { label: 'Giá trị tồn kho', value: 5000000 },
    { label: 'Giá trị hủy (7 ngày)', value: 100000 },
    { label: 'Khách còn nợ', value: 800000 },
    { label: 'Nợ nhà cung cấp', value: 300000 },
  ],
  charts: [{
    title: 'Doanh thu theo ngày',
    labels: [-6, -5, -4, -3, -2, -1, 0].map(vnDay),
    series: [{ name: 'Tại quầy', data: Array(7).fill(500000) }, { name: 'Online', data: Array(7).fill(100000) }],
  }],
};
const KHO_ROWS = [['Q1', 'Đã chốt', { v: 50000 }, { v: 3000000 }, { v: 8000000 }], ['Q3', 'Đã chốt', { v: 0 }, { v: 1000000 }, { v: 2000000 }]];

async function boot(fetchFn) {
  const { server, db, pg, app, rawDb } = await createCloudApp({
    syncSecret: 's', fetchFn, khoUrl: 'http://kk', khoTongUrl: 'http://kt',
    seed: async ({ run, hashPw }) => {
      await run("insert into tc_branches (id, name) values (1, 'Q1'), (2, 'Q3')");
      const pw = await hashPw('demo1234');
      for (const [u, r, b] of [['ql1', 'quanly', 1], ['lead1', 'leader', 1], ['ql2', 'quanly', 2]]) {
        await run('insert into tc_users (username, name, role, pass, branch_id) values (?,?,?,?,?)', u, u, r, pw, b);
      }
    },
  });
  await new Promise(r => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  const as = async (u, branch) => {
    const r0 = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: 'demo1234' }) });
    const cookie = r0.headers.get('set-cookie').split(';')[0];
    return async (m, p, body) => {
      const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', cookie, ...(branch ? { 'x-branch': String(branch) } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, data: await r.json().catch(() => ({})) };
    };
  };
  return { as, base, app, rawDb, close: () => { server.closeAllConnections(); server.close(); db.close(); } };
}

test('P1-6: ?fresh=1 truyền &fresh=1 sang cả kiemkho & tongkho và vẫn cập nhật Edge Cache', async () => {
  const calls = [];
  const origFetch = globalThis.fetch;
  const origCaches = globalThis.caches;
  const store = new Map();
  globalThis.caches = {
    default: {
      match: async k => store.get(typeof k === 'string' ? k : k.url)?.clone(),
      put: async (k, v) => { store.set(typeof k === 'string' ? k : k.url, v.clone()); },
    },
  };
  globalThis.fetch = async url => {
    calls.push(String(url));
    if (String(url).startsWith('http://kt')) return { ok: true, json: async () => TONG_RESP };
    return { ok: true, json: async () => ({ tables: [{ title: 'Theo chi nhánh', rows: KHO_ROWS }] }) };
  };
  try {
    const req = new Request('https://tc.test/internal/summary?days=7&fresh=1');
    const bg = [];
    const res = await fetchKho('http://kk', 's', 7, globalThis.fetch, 'http://kt', { request: req, waitUntil: p => bg.push(p), fresh: true, branch: 0 });
    await Promise.allSettled(bg);
    assert.equal(res.ok, true);
    assert.ok(calls.some(u => u === 'http://kk/internal/summary?days=7&branch=0&fresh=1'), `Thiếu &fresh=1 sang kiemkho: ${calls}`);
    assert.ok(calls.some(u => u === 'http://kt/internal/summary?days=7&fresh=1'), `Thiếu &fresh=1 sang tongkho: ${calls}`);
    assert.ok([...store.keys()].some(k => k.includes('tc%3Akho%3A') || k.includes('tc:kho:')), 'Edge Cache phải được ghi lại khi fresh=1');
  } finally {
    globalThis.fetch = origFetch;
    globalThis.caches = origCaches;
  }
});

test('Đợt 1 GET /api/report: không gọi kiemkho?days=90, truyền &branch=, nhánh Kho Tổng không gọi kiemkho', async () => {
  const calls = [];
  const fetchFn = async url => {
    calls.push(String(url));
    if (String(url).startsWith('http://kt')) return { ok: true, json: async () => TONG_RESP };
    return { ok: true, json: async () => ({ tables: [{ title: 'Theo chi nhánh', rows: KHO_ROWS }] }) };
  };
  const s = await boot(fetchFn);
  try {
    // 1. Admin xem cả chuỗi (period=7): kiemkho chỉ gọi days=7&branch=0, KHÔNG gọi kiemkho days=90
    const admin = await s.as('admin');
    calls.length = 0;
    const rAll = await admin('GET', '/api/report?period=7');
    assert.equal(rAll.status, 200);
    assert.ok(calls.some(u => u === 'http://kk/internal/summary?days=7&branch=0'), `Kỳ vọng gọi kk days=7&branch=0, thực tế: ${calls}`);
    assert.ok(!calls.some(u => u.startsWith('http://kk') && u.includes('days=90')), `Không được gọi kiemkho days=90: ${calls}`);
    assert.ok(!calls.some(u => u.startsWith('http://kt') && u.includes('days=90')), `Không cần gọi tongkho days=90: ${calls}`);

    // 2. Quản lý CN1: chỉ gọi kiemkho branch=1, KHÔNG gọi tongkho
    const ql1 = await s.as('ql1');
    calls.length = 0;
    const rQ1 = await ql1('GET', '/api/report?period=7');
    assert.equal(rQ1.status, 200);
    assert.deepEqual(calls, ['http://kk/internal/summary?days=7&branch=1']);

    // 3. Admin lọc riêng Kho Tổng (9001): KHÔNG gọi kiemkho, chỉ gọi tongkho và kho_ok = true
    const adminKho = await s.as('admin', KHOTONG.id);
    calls.length = 0;
    const rKho = await adminKho('GET', '/api/report?period=7');
    assert.equal(rKho.status, 200);
    assert.equal(rKho.data.kho_ok, true);
    assert.ok(!calls.some(u => u.startsWith('http://kk')), `Xem Kho Tổng không được gọi kiemkho: ${calls}`);
    assert.equal(rKho.data.cols[0].stock, 5000000);
    assert.equal(rKho.data.assets.bank, 0);
  } finally { s.close(); }
});

test('P1-9: POST /api/expenses và POST /api/fund/:id/delete đều khóa FOR UPDATE trong tx()', async () => {
  const fetchFn = async url => String(url).startsWith('http://kt')
    ? { ok: true, json: async () => TONG_RESP }
    : { ok: true, json: async () => ({ tables: [{ title: 'Theo chi nhánh', rows: KHO_ROWS }] }) };
  const s = await boot(fetchFn);
  const txSqls = [];
  const origTx = s.rawDb.tx.bind(s.rawDb);
  s.rawDb.tx = fn => origTx(async t => {
    const spy = {
      ...t,
      get: (sql, ...a) => { txSqls.push(sql); return t.get(sql, ...a); },
      all: (sql, ...a) => { txSqls.push(sql); return t.all(sql, ...a); },
      run: (sql, ...a) => { txSqls.push(sql); return t.run(sql, ...a); },
      insert: (sql, ...a) => { txSqls.push(sql); return t.insert(sql, ...a); },
    };
    return fn(spy);
  });
  try {
    const admin = await s.as('admin'), lead1 = await s.as('lead1');
    const nap = await admin('POST', '/api/fund/nap', { branch_id: 1, date: today(), amount: 500000 });
    assert.equal(nap.status, 200);

    txSqls.length = 0;
    const exp = await lead1('POST', '/api/expenses', { date: today(), cat: 'Rau Củ Quả', amount: 200000 });
    assert.equal(exp.status, 200);
    assert.ok(txSqls.some(sql => /select 1 from tc_branches where id = \? for update/i.test(sql)), 'POST /api/expenses phải khóa tc_branches FOR UPDATE trong tx()');

    txSqls.length = 0;
    const delFail = await admin('POST', `/api/fund/${nap.data.id}/delete`);
    assert.equal(delFail.status, 409);
    assert.ok(txSqls.some(sql => /select \* from tc_fund where id = \? for update/i.test(sql)), 'POST /api/fund/:id/delete phải khóa tc_fund FOR UPDATE trong tx()');
    assert.ok(txSqls.some(sql => /select 1 from tc_branches where id = \? for update/i.test(sql)), 'POST /api/fund/:id/delete phải khóa tc_branches FOR UPDATE trong tx()');
  } finally { s.close(); }
});

test('P1-10: leader xóa khoản chi tiêu trong ngày tính đúng theo UTC+7 (00:30 VN = 17:30 UTC hôm trước)', async () => {
  const fetchFn = async url => String(url).startsWith('http://kt')
    ? { ok: true, json: async () => TONG_RESP }
    : { ok: true, json: async () => ({ tables: [{ title: 'Theo chi nhánh', rows: KHO_ROWS }] }) };
  const s = await boot(fetchFn);
  try {
    const admin = await s.as('admin'), lead1 = await s.as('lead1');
    await admin('POST', '/api/fund/nap', { branch_id: 1, date: today(), amount: 1000000 });
    const eToday = await lead1('POST', '/api/expenses', { date: today(), cat: 'Rau Củ Quả', amount: 100000 });
    const eYest = await lead1('POST', '/api/expenses', { date: today(), cat: 'Rau Củ Quả', amount: 100000 });
    const tsTodayVn0030 = new Date(Date.parse(today() + 'T00:30:00+07:00')).toISOString(); // 17:30Z ngày hôm trước
    const tsYestVn2330 = new Date(Date.parse(today() + 'T00:00:00+07:00') - 30 * 60e3).toISOString(); // 16:30Z ngày hôm trước
    await s.app.withDb(s.rawDb, async () => {
      await s.app.tools.run('update tc_expenses set created_at = ? where id = ?', tsTodayVn0030, eToday.data.id);
      await s.app.tools.run('update tc_expenses set created_at = ? where id = ?', tsYestVn2330, eYest.data.id);
    });
    assert.equal((await lead1('POST', `/api/expenses/${eToday.data.id}/delete`)).status, 200, '00:30 VN hôm nay phải xóa được');
    assert.equal((await lead1('POST', `/api/expenses/${eYest.data.id}/delete`)).status, 403, '23:30 VN hôm qua phải bị chặn');
  } finally { s.close(); }
});

test('Đợt 2B: /sso trả 200 HTML trực tiếp khi Accept: text/html (bỏ 302, chèn replaceState + me:v1, Referrer-Policy)', async () => {
  const { signSso } = await import('../sso.js');
  const { db, app, rawDb } = await createCloudApp({ syncSecret: 's' });
  try {
    const htmlAssets = async () => new Response('<!DOCTYPE html><html><head><title>TC</title></head><body>ok</body></html>', {
      status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
    const code = signSso('s', 'taichinh');
    const r = await app.handle(new Request('https://tc.test/sso?code=' + encodeURIComponent(code), {
      headers: { Accept: 'text/html,application/xhtml+xml' },
    }), { db: rawDb, assets: htmlAssets });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const sc = r.headers.get('set-cookie') || '';
    assert.match(sc, /^sid_tc=[0-9a-f]{48}; HttpOnly; SameSite=Lax; Path=\//);
    const token = sc.split(';')[0].split('=')[1];
    const html = await r.text();
    assert.ok(html.includes('history.replaceState(null,"","/")'));
    assert.ok(html.includes('sessionStorage.setItem("me:v1"'));
    assert.ok(!html.includes(token));
    const me = await app.handle(new Request('https://tc.test/api/auth/me', { headers: { Cookie: 'sid_tc=' + token } }), { db: rawDb });
    assert.equal(me.status, 200);
    assert.equal((await me.json()).user.role, 'quanly');
  } finally { db.close(); }
});

test('Đợt 2B: Direct PG đọc Kiểm Kho & Kho Tổng khớp 1-1 (0 gọi HTTP, quét 1 lần cumDays) và fallback HTTP khi 42P01', async () => {
  const { createApp } = await import('../src/cloud/app.js');
  const { db, pg, rawDb } = await createCloudApp({
    syncSecret: 's',
    seed: async ({ run }) => {
      await run("insert into tc_branches (id, name) values (1, 'Q1'), (2, 'Q3')");
    },
  });
  const prevFetch = globalThis.fetch;
  try {
    const appDirect = createApp({ syncSecret: 's', khoUrl: 'http://kk.test', khoTongUrl: 'http://kt.test', directPg: true });
    // 1. Khi chưa có bảng kk_* / orders (42P01) -> fallback HTTP
    let httpCalls = 0;
    globalThis.fetch = async url => {
      httpCalls++;
      if (String(url).startsWith('http://kt.test')) return Response.json(TONG_RESP);
      return Response.json({ tables: [{ title: 'Theo chi nhánh', rows: KHO_ROWS }] });
    };
    const rFallback = await appDirect.handle(new Request('https://tc.test/internal/summary?days=7', { headers: { 'X-Sync-Secret': 's' } }), { db: rawDb });
    assert.equal(rFallback.status, 200);
    assert.equal(httpCalls, 2, 'khi thiếu bảng 42P01 phải fallback HTTP sang kiemkho + tongkho');

    // 2. Tạo bảng thật của Kiểm Kho & Kho Tổng trong cùng PGlite và seed dữ liệu thập phân + biên UTC+7 + đơn >7 ngày
    const t0 = today(), d2 = vnDay(-2), d20 = vnDay(-20);
    const tsTodayVn0015 = new Date(Date.parse(t0 + 'T00:15:00+07:00')).toISOString();
    const tsDay2Vn1400 = new Date(Date.parse(d2 + 'T14:00:00+07:00')).toISOString();
    const tsDay20Vn1000 = new Date(Date.parse(d20 + 'T10:00:00+07:00')).toISOString();
    await pg.exec(`
      create table kk_branches (id integer primary key, name text not null, active integer not null default 1);
      create table kk_waste (id integer generated by default as identity primary key, branch_id integer not null, qty double precision not null, price bigint not null default 0, status text not null, decided_at text);
      create table kk_closes (id integer generated by default as identity primary key, branch_id integer not null, date text not null, used_qty double precision not null, price bigint not null default 0);
      create table kk_stock (branch_id integer not null, product_id integer not null, open_qty double precision not null default 0, in_qty double precision not null default 0, huy_qty double precision not null default 0, price bigint not null default 0, primary key (branch_id, product_id));
      insert into kk_branches values (1, 'Q1', 1), (2, 'Q3', 1), (3, 'Closed', 0);
      insert into kk_waste (branch_id, qty, price, status, decided_at) values
        (1, 1.5, 100000, 'duyet', '${t0}T09:00:00'),
        (1, 2, 100000, 'cho', '${t0}T09:00:00'),
        (2, 0.5, 80000, 'duyet', '${d20}T09:00:00');
      insert into kk_closes (branch_id, date, used_qty, price) values
        (1, '${t0}', 10.5, 200000),
        (2, '${d2}', 5, 100000);
      insert into kk_stock values (1, 1, 20, 5, 1.5, 100000), (2, 1, 10, 0, 0, 50000);

      create table products (id integer generated by default as identity primary key, name text not null, cost bigint not null default 0, stock numeric(14,3) not null default 0, active integer not null default 1);
      create table orders (id integer generated by default as identity primary key, channel text not null, status text not null, total bigint not null default 0, paid bigint not null default 0, created_at timestamptz not null, updated_at timestamptz not null);
      create table order_items (id integer generated by default as identity primary key, order_id integer not null, qty numeric(14,3) not null, price bigint not null, cost bigint not null);
      create table stock_moves (id integer generated by default as identity primary key, reason text not null, delta numeric(14,3) not null, unit_cost bigint not null, created_at timestamptz not null);
      create table stock_ins (id integer generated by default as identity primary key, total bigint not null, paid bigint not null);
      insert into products (id, name, cost, stock, active) values (1, 'Bò Mỹ', 200000, 12.5, 1), (2, 'Ngừng bán', 999999, 10, 0);
      insert into orders (id, channel, status, total, paid, created_at, updated_at) values
        (1, 'quay', 'hoan_thanh', 1000000, 600000, '${tsTodayVn0015}', '${tsTodayVn0015}'),
        (2, 'online', 'da_giao', 500000, 500000, '${tsDay20Vn1000}', '${tsDay2Vn1400}'),
        (3, 'quay', 'hoan_thanh', 2000000, 2000000, '${tsDay20Vn1000}', '${tsDay20Vn1000}'),
        (4, 'quay', 'da_huy', 999000, 0, '${tsTodayVn0015}', '${tsTodayVn0015}');
      insert into order_items (order_id, qty, price, cost) values
        (1, 2.5, 400000, 300000),
        (2, 1, 500000, 350000),
        (3, 4, 500000, 300000),
        (4, 1, 999000, 500000);
      insert into stock_moves (reason, delta, unit_cost, created_at) values
        ('huy_hang', -0.5, 200000, '${tsTodayVn0015}'),
        ('huy_hang', -2, 200000, '${tsDay20Vn1000}');
      insert into stock_ins (total, paid) values (900000, 300000);
    `);

    httpCalls = 0;
    globalThis.fetch = async () => { httpCalls++; throw new Error('không được gọi HTTP khi directPg có đủ bảng'); };

    const login = await appDirect.handle(new Request('https://tc.test/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'demo1234' }),
    }), { db: rawDb });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const repRes = await appDirect.handle(new Request('https://tc.test/api/report?period=7', { headers: { Cookie: cookie } }), { db: rawDb });
    assert.equal(repRes.status, 200);
    assert.equal(httpCalls, 0, 'directPg phải trả /api/report với 0 gọi HTTP');
    const rep = await repRes.json();
    assert.equal(rep.kho_ok, true);
    const cQ1 = rep.cols.find(c => c.name === 'Q1');
    const cQ3 = rep.cols.find(c => c.name === 'Q3');
    const cKho = rep.cols.find(c => c.id === KHOTONG.id);
    assert.equal(cQ1.cogs_waste, 150000);
    assert.equal(cQ1.cogs_used, 2100000);
    assert.equal(cQ1.stock, 2350000);
    assert.equal(cQ3.cogs_waste, 0); // đơn hủy d20 ngoài 7 ngày
    assert.equal(cQ3.cogs_used, 500000);
    assert.equal(cQ3.stock, 500000);
    // Kho Tổng 7 ngày: rev = 1,000,000 (quay hôm nay 00:15 VN) + 500,000 (online giao ngày -2) = 1,500,000
    // profit = (100k*2.5) + (150k*1) = 400,000 -> used = 1,500,000 - 400,000 = 1,100,000; waste = 0.5*200k = 100,000; stock = 12.5*200k = 2,500,000
    assert.equal(cKho.cogs_used, 1100000);
    assert.equal(cKho.cogs_waste, 100000);
    assert.equal(cKho.stock, 2500000);
    // Công nợ & tích lũy ngân hàng (gồm cả đơn ngày -20 = 2,000,000 từ quét 1 lần cumDays=90!)
    assert.equal(rep.debts.receivable, 400000);
    assert.equal(rep.debts.payable, 600000);
    assert.equal(rep.assets.bank, 0, 'tiền ngân hàng không gồm bill Kho Tổng');

    // /internal/summary với directPg cũng phải 0 gọi HTTP
    const sumRes = await appDirect.handle(new Request('https://tc.test/internal/summary?days=7', { headers: { 'X-Sync-Secret': 's' } }), { db: rawDb });
    assert.equal(sumRes.status, 200);
    assert.equal(httpCalls, 0);
  } finally {
    globalThis.fetch = prevFetch;
    await db.close();
  }
});

test('mobile topbar có .top-act gồm nút Đổi mật khẩu khi noMore + Đăng xuất và sửa hover', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const style = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(app, /<div class="top-act">\$\{noMore \? `<button class="icon-btn" data-pw[^>]*>\$\{ic\('key'\)\}<\/button>` : ''\}<button class="icon-btn" data-logout/);
  assert.match(style, /\.topbar \.top-act\s*\{/);
  assert.match(style, /\.topbar \.icon-btn:hover\s*\{/);
  assert.match(style, /\.tabbar button:not\(\.on\):hover\s*\{/);
});

test('Kế Toán (ketoan) vẫn thấy & nhập được đủ 3 chi nhánh + Kho Tổng theo tc_grants kể cả khi có branch_id cũ', async () => {
  const { server, db, rawDb, app } = await createCloudApp({
    syncSecret: 'sec',
    seed: async ({ run, hashPw }) => {
      const pw = await hashPw('demo1234');
      await run("insert into tc_branches (id, name) values (1, 'Kẻng Hoà Hưng'), (2, 'Kẻng Xô Viết')");
      // Giả lập đúng dữ liệu live: tài khoản ketoan bị dính branch_id = 1 từ Hub cũ, nhưng tc_grants đã cấp [1, 2, 9001]
      const uid = Number((await run("insert into tc_users (username, name, role, pass, branch_id) values ('kt_legacy', 'Quốc Huy', 'ketoan', ?, 1)", pw)).lastInsertRowid);
      for (const b of [1, 2, KHOTONG.id]) await run('insert into tc_grants (user_id, branch_id) values (?, ?)', uid, b);
    },
  });
  await new Promise(r => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  try {
    const loginRes = await fetch(base + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'kt_legacy', password: 'demo1234' }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];
    const req = (m, p, body) => fetch(base + p, {
      method: m, headers: { 'Content-Type': 'application/json', cookie },
      body: body ? JSON.stringify(body) : undefined,
    }).then(async r => ({ status: r.status, data: await r.json().catch(() => ({})) }));

    // 1. /api/auth/me phải trả đủ 3 chi nhánh [1, 2, 9001] và user.branch_id = null
    const me = await req('GET', '/api/auth/me');
    assert.equal(me.status, 200);
    assert.equal(me.data.acc, true);
    assert.equal(me.data.user.branch_id, null);
    assert.deepEqual(me.data.branches.map(b => b.id).sort((a, b) => a - b), [1, 2, KHOTONG.id]);

    // 2. Đọc & nhập thu chi cho Kho Tổng (9001) và chi nhánh 2 đều phải 200 OK
    const rKho = await req('POST', '/api/revenue', { branch_id: KHOTONG.id, date: today(), cash: 500000, transfer: 0, note: 'Thu dịch vụ kho' });
    assert.equal(rKho.status, 200);
    const cKho = await req('POST', '/api/costs', { branch_id: KHOTONG.id, date: today(), cat: 'Mặt bằng', method: 'chuyenkhoan', amount: 1000000, note: 'Thuê kho' });
    assert.equal(cKho.status, 200);
    const cBr2 = await req('POST', '/api/costs', { branch_id: 2, date: today(), cat: 'Điện nước', method: 'tienmat', amount: 300000, note: 'Điện Xô Viết' });
    assert.equal(cBr2.status, 200);

    // 3. Lọc theo từng chi nhánh (branch=9001, branch=2) hoạt động đúng, không bị khóa vào branch 1
    const revKho = await req('GET', `/api/revenue?branch=${KHOTONG.id}`);
    assert.equal(revKho.status, 200);
    assert.equal(revKho.data.length, 1);
    assert.equal(revKho.data[0].branch_id, KHOTONG.id);
    const exp2 = await req('GET', '/api/expenses?branch=2');
    assert.equal(exp2.status, 200);
    assert.equal(exp2.data.length, 1);
    assert.equal(exp2.data[0].branch_id, 2);

    // 4. Sync ketoan từ Hub kể cả gửi branch_id=1 phải tự chuẩn hóa branch_id = null
    const syncRes = await fetch(base + '/internal/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sync-Secret': 'sec' },
      body: JSON.stringify({ branches: [], account: { username: 'kt_legacy', name: 'Quốc Huy', role: 'ketoan', branch_id: 1, active: true } }),
    });
    assert.equal(syncRes.status, 200);
    const row = await rawDb.get("select branch_id from tc_users where username = 'kt_legacy'");
    assert.equal(row.branch_id, null);
  } finally {
    server.closeAllConnections(); server.close(); await db.close();
  }
});

test('Nhiều nguồn thu một ngày: cùng nguồn ghi đè, khác nguồn thêm dòng; lãi gộp chỉ tính bán hàng', async () => {
  const s = await boot(async url => ({ ok: true, json: async () => String(url).startsWith('http://kt') ? TONG_RESP : { tables: [{ title: 'Theo chi nhánh', rows: KHO_ROWS }] } }));
  try {
    const ql = await s.as('ql1'), post = b => ql('POST', '/api/revenue', { date: today(), cash: 0, transfer: 0, ...b });
    assert.equal((await post({ cash: 1000000 })).status, 200);                       // mặc định Bán hàng
    assert.equal((await post({ cash: 2000000 })).status, 200);                       // ghi đè
    assert.equal((await post({ source: 'Cho thuê', transfer: 500000 })).status, 200);
    assert.equal((await post({ source: 'Khác', transfer: 1 })).status, 400);         // Khác bắt buộc ghi chú
    assert.equal((await post({ source: 'Linh tinh', transfer: 1 })).status, 400);
    assert.equal((await ql('GET', '/api/revenue')).data.length, 2);
    const c = (await ql('GET', '/api/report?period=7')).data.total;
    assert.equal(c.revenue, 2500000);
    assert.equal(c.rev_other, 500000);
    assert.equal(c.rev_src['Cho thuê'], 500000);
    assert.equal(c.gross, 2000000 - c.cogs);
    assert.equal(c.net, c.gross + 500000 - c.op_total);
  } finally { s.close(); }
});
