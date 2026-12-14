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
    assert.ok(calls.some(u => u === 'http://kt/internal/summary?days=90'), `Vẫn gọi tongkho days=90 để tính tích lũy NH: ${calls}`);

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
    assert.equal(rKho.data.assets.bank, 4200000);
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
