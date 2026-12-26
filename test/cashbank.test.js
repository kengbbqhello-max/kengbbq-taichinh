import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudApp } from './cloud-env.js';
import { KHOTONG, readKkDirect, readTongDirect } from '../src/cloud/report.js';

const vnDay = n => new Date(Date.now() + 7 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
const today = () => vnDay(0);
const yesterday = () => vnDay(-1);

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
const fakeFetch = async url => String(url).startsWith('http://kt')
  ? { ok: true, json: async () => TONG_RESP }
  : { ok: true, json: async () => ({ tables: [{ title: 'Theo chi nhánh', rows: KHO_ROWS }] }) };

async function boot() {
  const { server, db, pg } = await createCloudApp({
    syncSecret: 's', fetchFn: fakeFetch, khoUrl: 'http://kk', khoTongUrl: 'http://kt',
    seed: async ({ run, q1, hashPw }) => {
      await run("insert into tc_branches (id, name) values (1, 'Q1'), (2, 'Q3')");
      const pw = await hashPw('demo1234');
      for (const [u, r, b] of [['ql1', 'quanly', 1], ['lead1', 'leader', 1], ['ql2', 'quanly', 2], ['kt1', 'ketoan', null]]) {
        await run('insert into tc_users (username, name, role, pass, branch_id) values (?,?,?,?,?)', u, u, r, pw, b);
      }
      const kt = await q1("select id from tc_users where username = 'kt1'");
      await run('insert into tc_grants (user_id, branch_id) values (?, 1), (?, 9001)', kt.id, kt.id);
    },
  });
  await new Promise(r => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  const as = async (u, branch) => {
    const r0 = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: 'demo1234' }) });
    const cookie = r0.headers.get('set-cookie').split(';')[0];
    return async (m, p, body) => {
      const r = await fetch(base + p, { method: m, headers: { 'Content-Type': 'application/json', cookie, ...(branch ? { 'x-branch': String(branch) } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
      return { status: r.status, data: await r.json().catch(() => ({})) };
    };
  };
  return { as, base, pg, close: () => { server.closeAllConnections(); server.close(); db.close(); } };
}

test('Cách 1 (ví dụ Ngày 1 -> Ngày 2): kế thừa 1 chiều Bảng chính -> Bảng phụ và KHÔNG làm thay đổi Bảng chính', async () => {
  const s = await boot();
  try {
    const ql1 = await s.as('ql1');
    const adminQ1 = await s.as('admin', 1);
    const adminAll = await s.as('admin');

    // Ngày 1 (hôm qua): Bảng chính Q1 có CK 1.000.000, TM 1.000.000
    assert.equal((await ql1('POST', '/api/revenue', { date: yesterday(), cash: 1000000, transfer: 1000000 })).status, 200);
    const snapDay1Main = (await adminAll('GET', '/api/report?period=7')).data;
    const snapDay1Sum = await (await fetch(s.base + '/internal/summary?days=7', { headers: { 'x-sync-secret': 's' } })).json();

    // Trước khi chỉnh: Bảng phụ hiển thị đúng bằng Bảng chính (CK 1tr, TM 1tr)
    let cb = (await adminQ1('GET', '/api/cashbank')).data;
    assert.equal(cb.summary.main_cash, 1000000);
    assert.equal(cb.summary.main_bank, 1000000);
    assert.equal(cb.summary.adj_cash, 1000000);
    assert.equal(cb.summary.adj_bank, 1000000);

    // Chỉnh bảng phụ bằng Đối chiếu số dư: CK -> 1.500.000 (+500k), TM -> 500.000 (-500k)
    const rCk = await adminQ1('POST', '/api/cashbank/reconcile-balance', { branch_id: 1, date: yesterday(), channel: 'chuyenkhoan', actual_balance: 1500000, reason: 'Nộp 500k vào NH' });
    assert.equal(rCk.status, 200);
    assert.equal(rCk.data.diff, 500000);
    const rTm = await adminQ1('POST', '/api/cashbank/reconcile-balance', { branch_id: 1, date: yesterday(), channel: 'tienmat', actual_balance: 500000, reason: 'Nộp 500k ra NH' });
    assert.equal(rTm.status, 200);
    assert.equal(rTm.data.diff, -500000);

    // Sau khi chỉnh Ngày 1: Bảng phụ = CK 1.5tr, TM 500k; Bảng chính VẪN GIỮ NGUYÊN 1tr / 1tr!
    cb = (await adminQ1('GET', '/api/cashbank')).data;
    assert.equal(cb.summary.main_cash, 1000000);
    assert.equal(cb.summary.main_bank, 1000000);
    assert.equal(cb.summary.adj_cash, 500000);
    assert.equal(cb.summary.adj_bank, 1500000);
    assert.deepStrictEqual((await adminAll('GET', '/api/report?period=7')).data, snapDay1Main);
    assert.deepStrictEqual(await (await fetch(s.base + '/internal/summary?days=7', { headers: { 'x-sync-secret': 's' } })).json(), snapDay1Sum);

    // Ngày 2 (hôm nay): Bảng chính tiếp tục thu CK 500k, TM 3.000k -> Bảng chính thành CK 1.5tr, TM 4.0tr
    assert.equal((await ql1('POST', '/api/revenue', { date: today(), cash: 3000000, transfer: 500000 })).status, 200);

    // Kiểm tra Bảng phụ ngày 2: TỰ ĐỘNG thành CK 2.000.000 và TM 3.500.000!
    cb = (await adminQ1('GET', '/api/cashbank')).data;
    assert.equal(cb.summary.main_cash, 4000000);
    assert.equal(cb.summary.main_bank, 1500000);
    assert.equal(cb.summary.adj_cash, 3500000);
    assert.equal(cb.summary.adj_bank, 2000000);

    // Kiểm tra Tab 4 Báo cáo (/api/cashbank/report) cũng khớp từng đồng
    const rep = (await adminQ1('GET', '/api/cashbank/report?period=7')).data;
    assert.equal(rep.cols.length, 1);
    assert.equal(rep.cols[0].main_cash, 4000000);
    assert.equal(rep.cols[0].main_bank, 1500000);
    assert.equal(rep.cols[0].adj_cash, 3500000);
    assert.equal(rep.cols[0].adj_bank, 2000000);
    assert.equal(rep.cols[0].adj_total, 5500000);

    // Kiểm tra Bảng chính (Báo cáo Tài sản Q1) vẫn giữ nguyên 4tr TM / 1.5tr NH
    const rMainQ1 = (await adminQ1('GET', '/api/report?period=7')).data;
    assert.equal(rMainQ1.assets.cash, 4000000);
    assert.equal(rMainQ1.assets.bank, 1500000);
  } finally { s.close(); }
});

test('Phân quyền chặt (RBAC): Leader bị chặn 403; Quản lý chi nhánh thao tác đúng chi nhánh mình; Kế Toán theo chi nhánh được cấp', async () => {
  const s = await boot();
  try {
    const admin = await s.as('admin');
    const kt1 = await s.as('kt1'); // được cấp [1, 9001], KHÔNG được cấp 2
    const ql1 = await s.as('ql1'); // Quản lý chi nhánh Q1 (branch 1)
    const ql1TryQ3 = await s.as('ql1', 2); // thử gửi header x-branch: 2
    const lead1 = await s.as('lead1');

    // Leader bị chặn 403 toàn bộ route /api/cashbank*
    assert.equal((await lead1('GET', '/api/cashbank')).status, 403);
    assert.equal((await lead1('GET', '/api/cashbank/report?period=7')).status, 403);
    assert.equal((await lead1('POST', '/api/cashbank', { branch_id: 1, date: today(), kind: 'tm_sang_ck', amount: 100000 })).status, 403);
    assert.equal((await lead1('POST', '/api/cashbank/reconcile-balance', { branch_id: 1, date: today(), channel: 'tienmat', actual_balance: 0, reason: 'x' })).status, 403);

    // Admin tạo 1 phiếu chuyển quỹ ở Q3 (branch 2) — ngoài phạm vi ql1 và kt1
    const q3Entry = await admin('POST', '/api/cashbank', { branch_id: 2, date: today(), kind: 'tm_sang_ck', amount: 500000, note: 'Quỹ Q3' });
    assert.equal(q3Entry.status, 200);

    // Quản lý chi nhánh ql1 (branch 1) KHÔNG được xem/ghi/sửa/đối chiếu/xóa ở Q3 (branch 2)
    const qlGetTryQ3 = await ql1TryQ3('GET', '/api/cashbank?branch=2');
    assert.equal(qlGetTryQ3.status, 200);
    assert.deepStrictEqual(Object.keys(qlGetTryQ3.data.by_branch), ['1']);
    assert.equal(qlGetTryQ3.data.rows.length, 0);
    const qlRepTryQ3 = await ql1TryQ3('GET', '/api/cashbank/report?period=7&branch=2');
    assert.equal(qlRepTryQ3.status, 200);
    assert.deepStrictEqual(qlRepTryQ3.data.cols.map(c => c.id), [1]);

    assert.equal((await ql1('POST', '/api/cashbank', { branch_id: 2, date: today(), kind: 'tm_sang_ck', amount: 100000 })).status, 403);
    assert.equal((await ql1('POST', '/api/cashbank/reconcile-balance', { branch_id: 2, date: today(), channel: 'tienmat', actual_balance: 100000, reason: 'lậu' })).status, 403);
    assert.equal((await ql1('POST', `/api/cashbank/${q3Entry.data.id}/reconcile`, { status: 'khop', note: '' })).status, 403);
    assert.equal((await ql1('POST', `/api/cashbank/${q3Entry.data.id}/adjust`, { amount: 200000, reason: 'sửa lậu' })).status, 403);
    assert.equal((await ql1('POST', `/api/cashbank/${q3Entry.data.id}/delete`, {})).status, 403);

    // Quản lý chi nhánh ql1 thao tác đầy đủ trên Q1 (branch 1): Chuyển TM↔CK, Điều chỉnh số dư, Sửa phiếu, Xóa phiếu
    assert.equal((await ql1('POST', '/api/revenue', { date: today(), cash: 2000000, transfer: 1000000 })).status, 200);
    const qlSw = await ql1('POST', '/api/cashbank', { date: today(), kind: 'tm_sang_ck', amount: 400000, note: 'Nộp NH cuối ca' });
    assert.equal(qlSw.status, 200);
    assert.ok(qlSw.data.id && qlSw.data.pair_id);
    let qlCb = (await ql1('GET', '/api/cashbank')).data;
    assert.equal(qlCb.summary.main_cash, 2000000);
    assert.equal(qlCb.summary.main_bank, 1000000);
    assert.equal(qlCb.summary.adj_cash, 1600000);
    assert.equal(qlCb.summary.adj_bank, 1400000);

    const qlBal = await ql1('POST', '/api/cashbank/reconcile-balance', { branch_id: 1, date: today(), channel: 'tienmat', actual_balance: 1550000, reason: 'Kiểm két cuối ngày' });
    assert.equal(qlBal.status, 200);
    assert.equal(qlBal.data.diff, -50000);
    assert.equal((await ql1('POST', `/api/cashbank/${qlSw.data.id}/adjust`, { amount: 450000, reason: 'Đếm lại tiền nộp' })).status, 200);
    assert.equal((await ql1('POST', `/api/cashbank/${qlBal.data.entry_id}/delete`, { reason: 'Tìm thấy 50k' })).status, 200);
    qlCb = (await ql1('GET', '/api/cashbank')).data;
    assert.equal(qlCb.summary.adj_cash, 1550000); // 2.000k - 450k
    assert.equal(qlCb.summary.adj_bank, 1450000); // 1.000k + 450k (vế đối ứng tự đồng bộ theo pair_id)

    // Kế Toán kt1 KHÔNG được tạo/sửa/đối chiếu/xóa ở Q3 (branch 2)
    assert.equal((await kt1('POST', '/api/cashbank', { branch_id: 2, date: today(), kind: 'tm_sang_ck', amount: 100000 })).status, 403);
    assert.equal((await kt1('POST', `/api/cashbank/${q3Entry.data.id}/reconcile`, { status: 'khop', note: '' })).status, 403);
    assert.equal((await kt1('POST', `/api/cashbank/${q3Entry.data.id}/adjust`, { amount: 200000, reason: 'sửa lậu' })).status, 403);
    assert.equal((await kt1('POST', `/api/cashbank/${q3Entry.data.id}/delete`, {})).status, 403);

    // Kế Toán kt1 thao tác bình thường trên Q1 (1) và Kho Tổng (9001), và main_bank của Kho Tổng tự lấy 4.200.000 từ Kho Tổng!
    const ktKho = await s.as('kt1', KHOTONG.id);
    const cbKho0 = (await ktKho('GET', '/api/cashbank')).data;
    assert.equal(cbKho0.summary.main_bank, 4200000);
    assert.equal(cbKho0.summary.adj_bank, 4200000);

    const ktSw = await ktKho('POST', '/api/cashbank', { branch_id: KHOTONG.id, date: today(), kind: 'ck_sang_tm', amount: 1200000, note: 'Rút tiền mặt chi lương kho' });
    assert.equal(ktSw.status, 200);
    assert.ok(ktSw.data.id && ktSw.data.pair_id);
    const cbKho1 = (await ktKho('GET', '/api/cashbank')).data;
    assert.equal(cbKho1.summary.main_bank, 4200000); // bảng chính không đổi
    assert.equal(cbKho1.summary.adj_bank, 3000000);  // 4.2tr - 1.2tr
    assert.equal(cbKho1.summary.adj_cash, 1200000);  // 0 + 1.2tr
    assert.equal(cbKho1.summary.period_swap_total, 1200000);
  } finally { s.close(); }
});

test('Chặn Nạp/Rút đơn lẻ (400), chỉ nhận Chuyển TM↔CK & Điều chỉnh số dư + lọc kind=chuyen + main_out_fund', async () => {
  const s = await boot();
  try {
    const admin = await s.as('admin', 1);
    const ql1 = await s.as('ql1');
    const lead1 = await s.as('lead1');

    // Nạp quỹ TK chi tiêu và chi 1 khoản để kiểm tra main_out_fund trong kỳ
    assert.equal((await admin('POST', '/api/fund/nap', { branch_id: 1, date: today(), amount: 1000000 })).status, 200);
    assert.equal((await lead1('POST', '/api/expenses', { date: today(), cat: 'Rau Củ Quả', amount: 250000 })).status, 200);
    assert.equal((await ql1('POST', '/api/revenue', { date: today(), cash: 2000000, transfer: 0 })).status, 200);

    // 1. Chặn Nạp / Rút đơn lẻ (trả 400)
    assert.equal((await admin('POST', '/api/cashbank', { branch_id: 1, date: today(), kind: 'nap', channel: 'tienmat', amount: 500000 })).status, 400);
    assert.equal((await admin('POST', '/api/cashbank', { branch_id: 1, date: today(), kind: 'rut', channel: 'chuyenkhoan', amount: 500000 })).status, 400);

    // 2. Chuyển TM -> CK 500.000
    const rSw = await admin('POST', '/api/cashbank', { branch_id: 1, date: today(), kind: 'tm_sang_ck', amount: 500000, note: 'Nộp NH' });
    assert.equal(rSw.status, 200);

    let d = (await admin('GET', '/api/cashbank')).data;
    assert.equal(d.summary.main_cash, 2000000);
    assert.equal(d.summary.main_out_fund, 250000);
    assert.equal(d.summary.adj_cash, 1500000);
    assert.equal(d.summary.period_swap_total, 500000);
    assert.equal(d.rows.length, 2);

    // Lọc kind=chuyen trả đúng 2 dòng chuyển quỹ; kind=dieuchinh trả 0 dòng
    assert.equal((await admin('GET', '/api/cashbank?kind=chuyen')).data.rows.length, 2);
    assert.equal((await admin('GET', '/api/cashbank?kind=dieuchinh')).data.rows.length, 0);

    // 3. Sửa phiếu thiếu lý do -> 400; có lý do -> 200 & lưu log trước/sau
    assert.equal((await admin('POST', `/api/cashbank/${rSw.data.id}/adjust`, { amount: 600000, reason: '' })).status, 400);
    assert.equal((await admin('POST', `/api/cashbank/${rSw.data.id}/adjust`, { amount: 600000, note: 'Nộp NH (đã sửa)', reason: 'Gõ thiếu 100k' })).status, 200);
    d = (await admin('GET', '/api/cashbank')).data;
    assert.equal(d.summary.adj_cash, 1400000); // 2tr - 600k
    const editLog = d.log.find(x => x.action === 'edit' && x.entry_id === rSw.data.id);
    assert.ok(editLog);
    assert.equal(editLog.old_amount, 500000);
    assert.equal(editLog.new_amount, 600000);
    assert.equal(editLog.reason, 'Gõ thiếu 100k');

    // 4. Điều chỉnh số dư thực tế: thiếu lý do -> 400; khớp (diff = 0) -> 200; lệch có lý do -> tạo phiếu dieuchinh
    assert.equal((await admin('POST', '/api/cashbank/reconcile-balance', { branch_id: 1, date: today(), channel: 'tienmat', actual_balance: 1300000, reason: '' })).status, 400);
    const rMatch = await admin('POST', '/api/cashbank/reconcile-balance', { branch_id: 1, date: today(), channel: 'tienmat', actual_balance: 1400000, reason: '' });
    assert.equal(rMatch.status, 200);
    assert.equal(rMatch.data.diff, 0);
    assert.equal(rMatch.data.entry_id, null);

    const rDiff = await admin('POST', '/api/cashbank/reconcile-balance', { branch_id: 1, date: today(), channel: 'tienmat', actual_balance: 1250000, reason: 'Kiểm két thiếu 150k' });
    assert.equal(rDiff.status, 200);
    assert.equal(rDiff.data.diff, -150000);
    assert.ok(rDiff.data.entry_id);
    assert.equal((await admin('GET', '/api/cashbank?kind=dieuchinh')).data.rows.length, 1);

    // 5. Xóa phiếu điều chỉnh: cập nhật lại số dư & lưu snapshot delete trong log
    assert.equal((await admin('POST', `/api/cashbank/${rDiff.data.entry_id}/delete`, { reason: 'Tìm thấy 150k' })).status, 200);
    d = (await admin('GET', '/api/cashbank')).data;
    assert.equal(d.summary.adj_cash, 1400000);
    const delLog = d.log.find(x => x.action === 'delete' && x.entry_id === rDiff.data.entry_id);
    assert.ok(delLog);
    assert.equal(delLog.old_amount, -150000);
    assert.equal(delLog.reason, 'Tìm thấy 150k');
  } finally { s.close(); }
});

test('Bộ lọc ngày: tính ròng đúng theo from..to trên cả /api/cashbank và /api/cashbank/report, tự đảo khi from > to', async () => {
  const s = await boot();
  try {
    const admin = await s.as('admin', 1);
    const ql1 = await s.as('ql1');
    const d10 = vnDay(-10), d1 = yesterday(), d0 = today();

    // 10 ngày trước (ngoài kỳ 7 ngày, trong kỳ 30 ngày): Thu TM 5tr, Chi TM 1tr -> ròng TM 4tr; chuyển TM->CK 1tr
    assert.equal((await ql1('POST', '/api/revenue', { date: d10, cash: 5000000, transfer: 0 })).status, 200);
    assert.equal((await ql1('POST', '/api/costs', { date: d10, cat: 'Điện nước', method: 'tienmat', amount: 1000000 })).status, 200);
    assert.equal((await admin('POST', '/api/cashbank', { branch_id: 1, date: d10, kind: 'tm_sang_ck', amount: 1000000 })).status, 200);

    // Hôm nay (trong cả 7 ngày và 30 ngày): Thu TM 2tr, Thu CK 3tr, Chi CK 500k -> ròng TM 2tr, CK 2.5tr; chuyển CK->TM 200k
    assert.equal((await ql1('POST', '/api/revenue', { date: d0, cash: 2000000, transfer: 3000000 })).status, 200);
    assert.equal((await ql1('POST', '/api/costs', { date: d0, cat: 'Marketing', method: 'chuyenkhoan', amount: 500000 })).status, 200);
    assert.equal((await admin('POST', '/api/cashbank', { branch_id: 1, date: d0, kind: 'ck_sang_tm', amount: 200000 })).status, 200);

    // Lọc đúng 1 ngày hôm nay (d0..d0)
    const rToday = (await admin('GET', `/api/cashbank?from=${d0}&to=${d0}`)).data;
    assert.equal(rToday.summary.period_main_cash, 2000000);
    assert.equal(rToday.summary.period_main_bank, 2500000);
    assert.equal(rToday.summary.period_main_total, 4500000);
    assert.equal(rToday.summary.period_cb_cash, 200000);
    assert.equal(rToday.summary.period_cb_bank, -200000);
    assert.equal(rToday.summary.period_adj_cash_bal, 2200000);
    assert.equal(rToday.summary.period_adj_bank_bal, 2300000);
    assert.equal(rToday.summary.period_adj_total, 4500000);
    // Số dư lũy kế trong by_branch vẫn đầy đủ cả d10 + d0 để Điều chỉnh số dư chính xác
    assert.equal(rToday.by_branch[1].main_cash, 6000000);
    assert.equal(rToday.by_branch[1].adj_cash, 5200000);

    // Lọc đúng ngày d10..d10
    const rD10 = (await admin('GET', `/api/cashbank?from=${d10}&to=${d10}`)).data;
    assert.equal(rD10.summary.period_main_cash, 4000000);
    assert.equal(rD10.summary.period_main_bank, 0);
    assert.equal(rD10.summary.period_adj_cash_bal, 3000000);
    assert.equal(rD10.summary.period_adj_bank_bal, 1000000);

    // Lọc ngược ngày (from = d0 > to = d1) -> tự chuẩn hóa thành from = d1, to = d0
    const rInv = (await admin('GET', `/api/cashbank?from=${d0}&to=${d1}`)).data;
    assert.equal(rInv.from, d1);
    assert.equal(rInv.to, d0);
    assert.equal(rInv.summary.period_main_cash, 2000000);

    // Chế độ Lũy kế (mode=all): bao gồm toàn bộ d10 + d0, trả mode='all', from='', và đủ cả 4 phiếu
    const rAll = (await admin('GET', '/api/cashbank?mode=all')).data;
    assert.equal(rAll.mode, 'all');
    assert.equal(rAll.from, '');
    assert.equal(rAll.to, d0);
    assert.equal(rAll.summary.main_cash, 6000000);
    assert.equal(rAll.summary.main_bank, 2500000);
    assert.equal(rAll.summary.adj_cash, 5200000);
    assert.equal(rAll.summary.adj_bank, 3300000);
    assert.equal(rAll.summary.main_rev_cash, 7000000);
    assert.equal(rAll.summary.main_out_cash, 1000000);
    assert.equal(rAll.summary.period_swap_total, 1200000);
    assert.equal(rAll.rows.length, 4);

    // Tab 4 Báo cáo (/api/cashbank/report): period=7 chỉ gồm d0, period=30 gồm cả d10 + d0
    const rep7 = (await admin('GET', '/api/cashbank/report?period=7')).data;
    assert.equal(rep7.cols[0].main_cash, 2000000);
    assert.equal(rep7.cols[0].adj_cash, 2200000);
    assert.equal(rep7.cols[0].main_bank, 2500000);
    assert.equal(rep7.cols[0].adj_bank, 2300000);

    const rep30 = (await admin('GET', '/api/cashbank/report?period=30')).data;
    assert.equal(rep30.cols[0].main_cash, 6000000);
    assert.equal(rep30.cols[0].adj_cash, 5200000);
    assert.equal(rep30.cols[0].main_bank, 2500000);
    assert.equal(rep30.cols[0].adj_bank, 3300000);

    // Tab 4 Báo cáo hỗ trợ mode=all (Lũy kế) và from..to (Hôm nay / Tùy chọn ngày)
    const repAll = (await admin('GET', '/api/cashbank/report?mode=all')).data;
    assert.equal(repAll.mode, 'all');
    assert.equal(repAll.from, '');
    assert.equal(repAll.cols[0].main_cash, 6000000);
    assert.equal(repAll.cols[0].adj_cash, 5200000);
    assert.equal(repAll.cols[0].adj_bank, 3300000);

    const repToday = (await admin('GET', `/api/cashbank/report?from=${d0}&to=${d0}`)).data;
    assert.equal(repToday.mode, 'range');
    assert.equal(repToday.from, d0);
    assert.equal(repToday.to, d0);
    assert.equal(repToday.cols[0].main_cash, 2000000);
    assert.equal(repToday.cols[0].adj_cash, 2200000);
    assert.equal(repToday.cols[0].adj_bank, 2300000);
  } finally { s.close(); }
});

test('Chịu lỗi 42P01: nếu chưa chạy SQL 05 thì /api/cashbank trả 503 rõ ràng, /api/report vẫn 200 OK', async () => {
  const s = await boot();
  try {
    await s.pg.exec('drop table tc_cashbank_log; drop table tc_cashbank;');
    const admin = await s.as('admin');
    const rCb = await admin('GET', '/api/cashbank');
    assert.equal(rCb.status, 503);
    assert.match(rCb.data.error, /05-tien-mat-chuyen-khoan\.sql/);
    const rRep = await admin('GET', '/api/report?period=7');
    assert.equal(rRep.status, 200);
  } finally { s.close(); }
});

test('Chuyển quỹ ghép cặp (pair_id): sửa/đổi chiều/xóa tự đồng bộ cả 2 vế và bảo toàn tổng tiền', async () => {
  const s = await boot();
  try {
    const admin = await s.as('admin', 1), ql1 = await s.as('ql1');
    assert.equal((await ql1('POST', '/api/revenue', { date: today(), cash: 3000000, transfer: 1000000 })).status, 200);
    const sw = await admin('POST', '/api/cashbank', { branch_id: 1, date: today(), kind: 'tm_sang_ck', amount: 500000, note: 'Nộp NH' });
    assert.equal(sw.status, 200);
    // Không cho đổi vế chuyển quỹ sang Điều chỉnh
    assert.equal((await admin('POST', `/api/cashbank/${sw.data.id}/adjust`, { kind: 'dieuchinh', amount: 500000, reason: 'thử' })).status, 400);
    // Sửa số tiền & đảo chiều từ TM->CK sang CK->TM
    const adj = await admin('POST', `/api/cashbank/${sw.data.id}/adjust`, { channel: 'chuyenkhoan', kind: 'rut', amount: 300000, note: 'Rút NH', reason: 'Nhập nhầm chiều' });
    assert.equal(adj.status, 200);
    assert.equal(adj.data.pair_id, sw.data.pair_id);
    let cb = (await admin('GET', '/api/cashbank')).data;
    assert.equal(cb.summary.adj_cash, 3300000); // 3.0tr + 300k
    assert.equal(cb.summary.adj_bank, 700000);  // 1.0tr - 300k
    assert.equal(cb.summary.adj_total, 4000000); // tổng không thay đổi
    assert.equal(cb.log.filter(l => l.action === 'edit').length, 2);

    // Xóa 1 vế -> tự xóa cả 2 vế và ghi log cả 2
    const del = await admin('POST', `/api/cashbank/${sw.data.pair_id}/delete`, { reason: 'Hủy chuyển quỹ' });
    assert.equal(del.status, 200);
    assert.equal(del.data.deleted_ids.length, 2);
    cb = (await admin('GET', '/api/cashbank')).data;
    assert.equal(cb.rows.length, 0);
    assert.equal(cb.summary.adj_cash, 3000000);
    assert.equal(cb.summary.adj_bank, 1000000);
    assert.equal(cb.log.filter(l => l.action === 'delete').length, 2);
  } finally { s.close(); }
});

test('Đối chiếu số dư ngày cũ tính book theo đúng ngày d (không lấy doanh thu sau d), và báo 502 khi mất Kho Tổng', async () => {
  const s = await boot();
  try {
    const admin = await s.as('admin', 1), ql1 = await s.as('ql1');
    const d1 = yesterday(), d0 = today();
    assert.equal((await ql1('POST', '/api/revenue', { date: d1, cash: 1000000, transfer: 0 })).status, 200);
    assert.equal((await ql1('POST', '/api/revenue', { date: d0, cash: 2000000, transfer: 0 })).status, 200);
    // Đối chiếu cuối ngày hôm qua (d1): book tại d1 là 1.000.000 (không tính 2.000.000 của d0) -> thực tế 900.000 => diff = -100.000
    const rec = await admin('POST', '/api/cashbank/reconcile-balance', { branch_id: 1, date: d1, channel: 'tienmat', actual_balance: 900000, reason: 'Kiểm quỹ cuối ngày hôm qua' });
    assert.equal(rec.status, 200);
    assert.equal(rec.data.book, 1000000);
    assert.equal(rec.data.diff, -100000);
    // Số dư hiện tại (sau d0) = 1tr - 100k + 2tr = 2.900.000
    const cb = (await admin('GET', '/api/cashbank')).data;
    assert.equal(cb.summary.adj_cash, 2900000);
  } finally { s.close(); }

  // Khi Kho Tổng lỗi mạng -> reconcile-balance chuyển khoản của Kho Tổng phải trả 502, không ghi diff sai
  const failFetch = async url => {
    if (String(url).startsWith('http://kt')) throw new Error('ECONNREFUSED');
    return { ok: true, json: async () => ({ tables: [{ title: 'Theo chi nhánh', rows: KHO_ROWS }] }) };
  };
  const { server, db } = await createCloudApp({
    syncSecret: 's', fetchFn: failFetch, khoUrl: 'http://kk', khoTongUrl: 'http://kt',
    seed: async ({ run }) => { await run("insert into tc_branches (id, name) values (1, 'Q1')"); },
  });
  await new Promise(r => server.listen(0, r));
  try {
    const base = `http://localhost:${server.address().port}`;
    const r0 = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'demo1234' }) });
    const cookie = r0.headers.get('set-cookie').split(';')[0];
    const r = await fetch(base + '/api/cashbank/reconcile-balance', {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ branch_id: KHOTONG.id, date: today(), channel: 'chuyenkhoan', actual_balance: 5000000, reason: 'Kiểm NH kho' }),
    });
    assert.equal(r.status, 502);
  } finally { server.closeAllConnections(); server.close(); db.close(); }
});

test('readTongDirect loại trừ đơn cho_xac_nhan khỏi công nợ phải thu; readKkDirect lọc kk_waste theo múi giờ VN', async () => {
  const s = await boot();
  try {
    await s.pg.exec(`
      create table orders (id serial primary key, channel text, status text, total bigint, paid bigint, created_at timestamptz, updated_at timestamptz);
      create table order_items (order_id int, price bigint, cost bigint, qty numeric);
      create table stock_moves (reason text, delta numeric, unit_cost bigint, created_at timestamptz);
      create table products (active int, stock numeric, cost bigint);
      create table stock_ins (total bigint, paid bigint);
      create table kk_branches (id int primary key, name text, active int);
      create table kk_waste (branch_id int, status text, qty numeric, price bigint, decided_at text);
      create table kk_closes (branch_id int, date text, used_qty numeric, price bigint);
      create table kk_stock (branch_id int, open_qty numeric, in_qty numeric, huy_qty numeric, price bigint);
    `);
    await s.pg.exec(`
      insert into orders (channel, status, total, paid, created_at, updated_at) values
        ('online', 'cho_xac_nhan', 900000, 0, now(), now()),
        ('online', 'da_huy', 800000, 0, now(), now()),
        ('online', 'dang_giao', 500000, 100000, now(), now()),
        ('quay', 'hoan_thanh', 300000, 50000, now(), now());
      insert into kk_branches (id, name, active) values (1, 'Q1', 1);
      -- 2026-12-25T18:00:00.000Z = 2026-12-26 01:00:00 giờ VN (+07) -> phải tính vào ngày 2026-12-26, KHÔNG phải 2026-12-25
      insert into kk_waste (branch_id, status, qty, price, decided_at) values
        (1, 'duyet', 2, 50000, '2026-12-25T18:00:00.000Z'),
        (1, 'duyet', 1, 30000, '2026-12-25T16:30:00.000Z');
    `);
    const q = (sql, ...args) => s.pg.query(sql.replace(/\?/g, (_, i) => '$' + (++i)), args).then(r => r.rows);
    const qParam = (sql, ...args) => { let idx = 0; return s.pg.query(sql.replace(/\?/g, () => '$' + (++idx)), args).then(r => r.rows); };
    const tong = await readTongDirect(qParam, 7, '2026-12-26');
    assert.equal(tong.receivable, 650000, 'chỉ tính dang_giao (400k) + hoan_thanh (250k), loại cho_xac_nhan & da_huy');
    const kk26 = await readKkDirect(qParam, 1, 1, '2026-12-26');
    assert.equal(kk26.get('Q1').waste, 100000, '01:00 sáng VN ngày 26/12 phải nằm trong ngày 26/12');
    const kk25 = await readKkDirect(qParam, 1, 1, '2026-12-25');
    assert.equal(kk25.get('Q1').waste, 30000, '23:30 tối VN ngày 25/12 phải nằm trong ngày 25/12');
  } finally { s.close(); }
});
