import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { signSso } from '../sso.js';

// KIỂM KHO CN giả: trả bảng "Theo chi nhánh" đúng định dạng của /internal/summary.
// Kho Tổng giả (http://kt): doanh thu 4tr, lãi gộp 1tr → giá vốn 3tr; hủy 100k; tồn 5tr.
// Mỗi ngày bán 500k tại quầy + 100k online (7 ngày = 4,2tr); khách nợ 800k, nợ nhà cung cấp 300k.
const vnDay = n => new Date(Date.now() + 7 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
const TONG = { kpis: [{ label: 'Doanh thu (7 ngày)', value: 4200000 }, { label: 'Lợi nhuận gộp (7 ngày)', value: 1200000 }, { label: 'Giá trị tồn kho', value: 5000000 }, { label: 'Giá trị hủy (7 ngày)', value: 100000 }, { label: 'Khách còn nợ', value: 800000 }, { label: 'Nợ nhà cung cấp', value: 300000 }],
  charts: [{ title: 'Doanh thu theo ngày', labels: [-6, -5, -4, -3, -2, -1, 0].map(vnDay), series: [{ name: 'Tại quầy', data: Array(7).fill(500000) }, { name: 'Online', data: Array(7).fill(100000) }] }] };
const fakeKho = (rows, ok = true) => async url => String(url).startsWith('http://kt') ? { ok: true, json: async () => TONG } : ok ? { ok: true, json: async () => ({ tables: [{ title: 'Theo chi nhánh', rows }] }) } : { ok: false, status: 500, json: async () => ({ error: 'hỏng' }) };
const KHO = [['Q1', 'Đã chốt', { v: 50000 }, { v: 3000000 }, { v: 8000000 }], ['Q3', 'Đã chốt', { v: 0 }, { v: 1000000 }, { v: 2000000 }]];

async function boot(fetchFn = fakeKho(KHO)) {
  const { server, db } = createApp({ demo: true, syncSecret: 's', fetchFn, khoTongUrl: 'http://kt', seed: ({ run, hashPw }) => {
    run("insert into branches (id, name) values (1, 'Q1'), (2, 'Q3')"); const pw = hashPw('demo1234');
    for (const [u, r, b] of [['ql1', 'quanly', 1], ['lead1', 'leader', 1], ['ql2', 'quanly', 2], ['kt1', 'ketoan', null]]) run('insert into users (username, name, role, pass, branch_id) values (?,?,?,?,?)', u, u, r, pw, b);
  } });
  await new Promise(r => server.listen(0, r)); const base = `http://localhost:${server.address().port}`;
  const as = async (u, branch) => { const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: 'demo1234' }) }); const cookie = res.headers.get('set-cookie').split(';')[0];
    return async (m, p, body) => { const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', cookie, ...(branch ? { 'x-branch': branch } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, data: await r.json() }; }; };
  return { as, base, close: () => { server.closeAllConnections(); server.close(); db.close(); } };
}
const addD = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

test('báo cáo: lãi gộp = doanh thu − giá vốn kiểm kho; lãi ròng trừ chi phí vận hành, mua hàng nhập kho không tính chi phí', async () => {
  const { as, close } = await boot(); const ql1 = await as('ql1'), ql2 = await as('ql2'), admin = await as('admin');
  assert.equal((await ql1('POST', '/api/revenue', { date: today(), cash: 4000000, transfer: 6000000 })).status, 200);
  assert.equal((await ql2('POST', '/api/revenue', { date: today(), cash: 1000000, transfer: 4000000 })).status, 200);
  await ql1('POST', '/api/costs', { date: today(), cat: 'Lương & phụ cấp', amount: 2000000, method: 'tienmat' });
  await ql1('POST', '/api/costs', { date: today(), cat: 'Mua hàng nhập kho', amount: 900000, method: 'chuyenkhoan' });
  const r = (await admin('GET', '/api/report?period=7')).data, q1 = r.cols.find(c => c.name === 'Q1');
  assert.equal(q1.revenue, 10000000); assert.equal(q1.gross, 10000000 - 3050000); assert.equal(q1.op_total, 2000000); assert.equal(q1.net, 10000000 - 3050000 - 2000000); assert.equal(q1.purchases, 900000);
  assert.equal(r.total.revenue, 15000000 + 4200000); // gồm doanh thu Kho Tổng tự lấy assert.equal(r.total.cogs, 3050000 + 1000000 + 3100000); assert.equal(r.total.stock, 10000000 + 5000000);
  const kt = r.cols.find(c => c.name === 'Kho Tổng'); assert.equal(kt.cogs_used, 3000000); assert.equal(kt.cogs_waste, 100000); assert.equal(kt.stock, 5000000); // lấy từ Kho Tổng
  assert.equal(r.total.rev_cash, 5000000); assert.equal(r.assets.bank, 10000000 - 900000 + 4200000);; // ngân hàng gồm tiền bán hàng Kho
  assert.equal(r.total.out_cash, 2000000); assert.equal(r.total.out_bank, 900000);
  assert.equal((await ql1('GET', '/api/report?period=7')).data.cols.length, 1); // quản lý chỉ thấy chi nhánh mình
  close();
});

test('KIỂM KHO CN không trả lời: lãi gộp, lãi ròng, tồn kho là null chứ không tính sai', async () => {
  const { as, close } = await boot(fakeKho([], false)); const ql1 = await as('ql1');
  await ql1('POST', '/api/revenue', { date: today(), cash: 1, transfer: 0 });
  const r = (await ql1('GET', '/api/report?period=7')).data; assert.equal(r.kho_ok, false); assert.equal(r.total.gross, null); assert.equal(r.total.net, null); assert.equal(r.total.stock, null); assert.equal(r.total.revenue, 1);
  close();
});

test('tài khoản chi tiêu: chỉ tổng nạp, không chi quá số dư, leader chỉ chi bằng TK chi tiêu và không thấy doanh thu', async () => {
  const { as, close } = await boot(); const admin = await as('admin'), ql1 = await as('ql1'), lead = await as('lead1');
  assert.equal((await lead('POST', '/api/fund/nap', { date: today(), amount: 1000000 })).status, 403); // leader không nạp
  assert.equal((await admin('POST', '/api/fund/nap', { date: today(), amount: 1000000 })).status, 400); // tổng phải chọn chi nhánh ghi chi phí
  assert.equal((await admin('POST', '/api/fund/nap', { branch_id: 1, date: today(), amount: 1000000 })).status, 200);
  { const r = (await admin('GET', '/api/report?period=7')).data; assert.equal(r.total.out_bank, 1000000); assert.equal(r.total.op_total, 0); assert.equal(r.assets.bank, -1000000 + 4200000); } // nạp trừ ngân hàng (chi phí mua hàng nhưng chưa trừ lãi, tiêu ra mới tính)
  await lead('POST', '/api/expenses', { date: today(), cat: 'Rau Củ Quả', amount: 100000 }); await lead('POST', '/api/expenses', { date: today(), cat: 'Mua hàng nhập kho', amount: 50000 });
  assert.equal((await lead('POST', '/api/expenses', { date: today(), cat: 'Mặt bằng', amount: 1 })).status, 400); // phân loại ngoài danh sách chi tiêu
  { const r = (await admin('GET', '/api/report?period=7')).data; assert.equal(r.total.op_total, 100000); assert.equal(r.total.purchases, 50000); } // Rau Củ Quả trừ lãi, Mua hàng nhập kho thì không
  assert.equal((await lead('GET', '/api/fund')).data.balance, 850000);
  assert.equal((await lead('POST', '/api/expenses', { date: today(), cat: 'Mua hàng nhập kho', amount: 1500000, method: 'tkchitieu' })).status, 409); // vượt số dư
  assert.equal((await lead('POST', '/api/costs', { date: today(), cat: 'Mua hàng nhập kho', amount: 400000, method: 'tienmat' })).status, 403); // leader không nhập chi phí
    const ok = await lead('POST', '/api/expenses', { date: today(), cat: 'Mua hàng nhập kho', amount: 400000, method: 'tkchitieu' }); assert.equal(ok.status, 200);
  assert.equal((await lead('GET', '/api/fund')).data.balance, 450000);
  assert.equal((await lead('GET', '/api/report?period=7')).status, 403); assert.equal((await lead('POST', '/api/revenue', { date: today(), cash: 1, transfer: 1 })).status, 403);
  assert.equal((await admin('POST', '/api/expenses', { date: today(), cat: 'Đồ uống', amount: 1 })).status, 403); // tổng không nhập chi tiêu
  const cp = await admin('POST', '/api/costs', { branch_id: 2, date: today(), cat: 'Điện nước', amount: 700000, method: 'chuyenkhoan' }); assert.equal(cp.status, 200); // tổng nhập được chi phí cho chi nhánh
  assert.equal((await admin('POST', '/api/costs', { date: today(), cat: 'Điện nước', amount: 1, method: 'tkchitieu' })).status, 400);
  assert.equal((await (await as('ql1'))('POST', `/api/expenses/${cp.data.id}/delete`)).status, 404); // quản lý chi nhánh khác không xóa được
  assert.equal((await admin('GET', '/api/report?period=7')).data.total.out_bank, 1700000);
  assert.equal((await admin('POST', `/api/expenses/${cp.data.id}/delete`)).status, 200);
  assert.equal((await lead('POST', `/api/expenses/${ok.data.id}/delete`)).status, 200); assert.equal((await lead('GET', '/api/fund')).data.balance, 850000); // xóa khoản chi thì tiền trả lại quỹ
  const nap = (await admin('GET', '/api/fund')).data.rows.find(x => x.kind === 'nap'); await lead('POST', '/api/expenses', { date: today(), cat: 'Đồ uống', amount: 900000 });
  assert.equal((await admin('POST', `/api/fund/${nap.id}/delete`)).status, 409);
  const f = (await admin('GET', `/api/fund?user=${nap.user_id}`)).data; assert.ok(f.rows.every(x => x.user_id === nap.user_id)); assert.ok(f.people.length >= 2); assert.ok((await lead('GET', '/api/fund')).data.rows.length >= 1); // leader thấy lịch sử của mọi người // xóa lần nạp sẽ làm quỹ âm
  close();
});

test('nhập liệu: doanh thu cùng ngày ghi đè, không nhập ngày tương lai, số tiền sai bị chặn', async () => {
  const { as, base, close } = await boot(); const ql1 = await as('ql1');
  await ql1('POST', '/api/revenue', { date: today(), cash: 5, transfer: 5 }); await ql1('POST', '/api/revenue', { date: today(), cash: 7, transfer: 1 });
  const list = (await ql1('GET', '/api/revenue')).data; assert.equal(list.length, 1); assert.equal(list[0].total, 8);
  assert.equal((await ql1('POST', '/api/revenue', { date: '2099-01-01', cash: 1, transfer: 1 })).status, 400);
  assert.equal((await ql1('POST', '/api/expenses', { date: today(), cat: 'Đồ uống', amount: -5 })).status, 400);
  assert.equal((await ql1('POST', '/api/costs', { date: today(), cat: 'Không có', amount: 5, method: 'tienmat' })).status, 400);
  assert.equal((await fetch(base + '/api/report')).status, 401);
  close();
});

test('cổng nội bộ: cần SYNC_SECRET; sync tạo tài khoản; summary đúng định dạng Dashboard Tổng', async () => {
  const { base, close } = await boot(); const h = { 'Content-Type': 'application/json', 'x-sync-secret': 's' };
  assert.equal((await fetch(base + '/internal/summary')).status, 403);
  assert.equal((await fetch(base + '/internal/sync', { method: 'POST', headers: h, body: JSON.stringify({ account: { username: 'ql9', name: 'QL 9', password: 'abcdef', branch_id: 2, role: 'quanly' } }) })).status, 200);
  assert.equal((await fetch(base + '/internal/sync', { method: 'POST', headers: h, body: JSON.stringify({ account: { username: 'lead9', name: 'L', password: 'abcdef', role: 'leader' } }) })).status, 400); // leader phải có chi nhánh
  const s = await (await fetch(base + '/internal/summary?days=7', { headers: h })).json();
  assert.equal(s.site, 'taichinh'); assert.ok(s.kpis.length >= 6 && s.charts.length && s.tables[0].rows.length); assert.ok(s.alerts.some(a => /chưa nhập doanh thu/.test(a.text)));
  const sp = s.tables.find(t => t.title === 'Chi tiêu các chi nhánh'); assert.ok(sp && sp.rows.length >= 2 && sp.rows.every(r => r.length === sp.cols.length)); assert.ok(s.charts.some(c => c.title === 'Chi tiêu theo chi nhánh'));
  const sso = async code => fetch(base + '/sso?code=' + code, { redirect: 'manual' }), code = signSso('s', 'taichinh');
  const go = await sso(code); assert.equal(go.status, 302); assert.match(go.headers.get('set-cookie'), /sid_tc=/); assert.equal((await sso(code)).status, 403); // mã chỉ dùng một lần
  assert.equal((await sso(signSso('s', 'kiemkho'))).status, 403); // sai trang
  close();
});

test('số dư đầu kỳ: chỉ tổng nhập/sửa, tính từ ngày bắt đầu, chặn ngày trước, sửa có lịch sử và hiện ở báo cáo', async () => {
  const { as, close } = await boot(); const ql1 = await as('ql1'), admin = await as('admin'), lead1 = await as('lead1'), t = today();
  await ql1('POST', '/api/revenue', { date: addD(t, -3), cash: 1000000, transfer: 2000000 }); // trước ngày bắt đầu: bị bỏ khỏi sổ khi đã đặt số dư
  assert.equal((await ql1('POST', '/api/opening', { branch_id: 1, start_date: t, cash: 1, bank: 1 })).status, 403); // quản lý chi nhánh không sửa được
  assert.equal((await lead1('GET', '/api/opening')).status, 403);
  assert.equal((await admin('POST', '/api/opening', { branch_id: 1, start_date: t, cash: 5000000, bank: 20000000, fund: 3000000 })).status, 200);
  assert.equal((await admin('POST', '/api/opening', { branch_id: 0, start_date: t, bank: 1 })).status, 400); // không còn quỹ chung
  assert.equal((await ql1('POST', '/api/revenue', { date: addD(t, -1), cash: 1, transfer: 0 })).status, 400); // trước ngày bắt đầu
  await ql1('POST', '/api/revenue', { date: t, cash: 1000000, transfer: 2000000 }); await ql1('POST', '/api/costs', { date: t, cat: 'Điện nước', amount: 400000, method: 'tienmat' });
  let r = (await admin('GET', '/api/report?period=7')).data, c1 = r.cols.find(c => c.name === 'Q1');
  assert.equal(c1.revenue, 3000000); assert.equal(r.assets.cash, 5000000 + 1000000 - 400000); assert.equal(r.assets.bank, 20000000 + 2000000 + 4200000); assert.equal(r.fund.balance, 3000000);
  assert.equal((await admin('POST', '/api/opening', { branch_id: 1, start_date: t, cash: 5500000, bank: 20000000 })).status, 400); // sửa phải có lý do
  assert.equal((await admin('POST', '/api/opening', { branch_id: 1, start_date: t, cash: 5500000, bank: 20000000, fund: 3000000, reason: 'Đếm lại két' })).status, 200);
  r = (await ql1('GET', '/api/report?period=7')).data; assert.equal(r.assets.cash, 5500000 + 1000000 - 400000);
  const adj = r.adjustments.filter(a => a.branch === 'Q1'); assert.equal(adj.length, 2); assert.equal(adj[0].old_cash, 5000000); assert.equal(adj[0].new_cash, 5500000); assert.equal(adj[0].reason, 'Đếm lại két');
  assert.equal((await ql1('GET', '/api/opening')).data.can_edit, false);
  close();
});

test('Kế Toán: chỉ thấy và nhập chi nhánh TỔNG cấp (gồm Kho Tổng), không sửa số dư đầu kỳ, không phân quyền', async () => {
  const { as, close } = await boot(); const kt = await as('kt1'), admin = await as('admin'), t = today(); let g = (await admin('GET', '/api/grants')).data;
  const kho = g.branches.find(b => b.name === 'Kho Tổng'), u = g.accountants.find(a => a.username === 'kt1'); assert.ok(kho && u && !u.branch_ids.length);
  assert.equal((await kt('GET', '/api/report?period=7')).data.cols.length, 0); // chưa được cấp thì không thấy gì
  assert.equal((await kt('POST', '/api/revenue', { branch_id: kho.id, date: t, cash: 1, transfer: 0 })).status, 403);
  assert.equal((await kt('POST', '/api/grants', { user_id: u.id, branch_ids: [kho.id] })).status, 403); // kế toán không tự phân quyền
  assert.equal((await admin('POST', '/api/grants', { user_id: u.id, branch_ids: [kho.id, 1] })).status, 200);
  assert.equal((await kt('POST', '/api/revenue', { branch_id: kho.id, date: t, cash: 700000, transfer: 300000 })).status, 400); // Kho nhập tay (dịch vụ khác) bắt buộc ghi chú
  assert.equal((await kt('POST', '/api/revenue', { branch_id: kho.id, date: t, cash: 700000, transfer: 300000, note: 'Cho thuê kho lạnh' })).status, 200);
  assert.equal((await kt('POST', '/api/costs', { branch_id: 1, date: t, cat: 'Điện nước', amount: 100000, method: 'tienmat' })).status, 200);
  assert.equal((await kt('POST', '/api/revenue', { branch_id: 2, date: t, cash: 1, transfer: 0 })).status, 403); // Q3 chưa cấp
  const r = (await kt('GET', '/api/report?period=7')).data; assert.deepEqual(r.cols.map(c => c.name).sort(), ['Kho Tổng', 'Kẻng Q1'.replace('Kẻng ', '')].sort()); const k = r.cols.find(c => c.name === 'Kho Tổng'); assert.equal(k.revenue, 4200000 + 1000000); assert.equal(k.rev_auto, 4200000); assert.equal(k.rev_cash, 700000); assert.equal(k.rev_transfer, 4200000 + 300000); // bán hàng Kho là chuyển khoản assert.deepEqual(r.debts, { receivable: 800000, payable: 300000 });
  assert.equal((await kt('POST', '/api/opening', { branch_id: kho.id, start_date: t, cash: 1, bank: 1 })).status, 403); // không sửa số dư đầu kỳ
  assert.equal((await admin('POST', '/api/opening', { branch_id: kho.id, start_date: t, cash: 2000000, bank: 8000000 })).status, 200);
  const o = (await kt('GET', '/api/opening')).data; assert.equal(o.can_edit, false); assert.equal(o.rows.length, 2);
  await admin('POST', '/api/grants', { user_id: u.id, branch_ids: [1] }); assert.equal((await kt('GET', '/api/report?period=7')).data.cols.length, 1); // thu quyền thì mất ngay
  close();
});

test('TK chi tiêu tách riêng từng chi nhánh: nạp bên này không cộng sang bên kia, không chi được tiền chi nhánh khác', async () => {
  const { as, close } = await boot(); const ql1 = await as('ql1'), ql2 = await as('ql2'), lead1 = await as('lead1'), admin = await as('admin'), t = today();
  assert.equal((await ql1('POST', '/api/fund/nap', { date: t, amount: 5000000 })).status, 200);
  assert.equal((await ql1('GET', '/api/fund')).data.balance, 5000000); assert.equal((await ql2('GET', '/api/fund')).data.balance, 0); assert.equal((await ql2('GET', '/api/fund')).data.rows.length, 0);
  assert.equal((await ql2('POST', '/api/expenses', { date: t, amount: 1000 })).status, 409); // chi nhánh 2 chưa nạp thì không chi được tiền của chi nhánh 1
  assert.equal((await lead1('POST', '/api/expenses', { date: t, amount: 2000000 })).status, 200);
  assert.equal((await lead1('GET', '/api/fund')).data.balance, 3000000);
  const all = (await admin('GET', '/api/fund')).data; assert.equal(all.balance, 3000000); assert.deepEqual(all.by_branch.filter(b => b.name !== 'Kho Tổng').map(b => b.balance), [3000000, 0]);
  close();
});

test('Nhận định: insights kỳ trước = doanh thu, chi phí và lương của kỳ liền trước cùng độ dài', async () => {
  const { base, as, close } = await boot(); const ql1 = await as('ql1'), h = { 'x-sync-secret': 's' };
  const d = n => new Date(Date.now() + 7 * 3600e3 - n * 86400e3).toISOString().slice(0, 10); // 10 ngày trước nằm trong kỳ trước của 7 ngày (ngày 8 đến 14)
  assert.equal((await ql1('POST', '/api/revenue', { date: d(10), cash: 300, transfer: 200 })).status, 200);
  assert.equal((await ql1('POST', '/api/costs', { date: d(10), cat: 'Lương & phụ cấp', amount: 100000, method: 'tienmat' })).status, 200);
  assert.equal((await ql1('POST', '/api/costs', { date: d(10), cat: 'Mua hàng nhập kho', amount: 777, method: 'tienmat' })).status, 200); // nhập kho không tính vào chi phí
  assert.equal((await ql1('POST', '/api/revenue', { date: d(20), cash: 999, transfer: 0 })).status, 200); // ngoài kỳ trước
  const s = await (await fetch(base + '/internal/summary?days=7', { headers: h })).json();
  const mine = s.insights.prev.find(x => x.revenue === 500); assert.ok(mine, JSON.stringify(s.insights.prev)); assert.equal(mine.labor, 100000); assert.equal(mine.opex, 100000);
  assert.ok(s.insights.cur.every(c => 'revenue' in c && 'labor' in c && 'used' in c)); assert.equal(s.insights.days, 7);
  close();
});
