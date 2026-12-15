import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudApp } from './cloud-env.js';
import { KHOTONG } from '../src/cloud/report.js';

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

test('Phân quyền chặt (RBAC): Quản lý chi nhánh & Leader bị chặn 403; Kế Toán chỉ thao tác chi nhánh được cấp (gồm Kho Tổng)', async () => {
  const s = await boot();
  try {
    const admin = await s.as('admin');
    const kt1 = await s.as('kt1'); // được cấp [1, 9001], KHÔNG được cấp 2
    const ql1 = await s.as('ql1');
    const lead1 = await s.as('lead1');

    // Quản lý chi nhánh & Leader bị chặn 403 toàn bộ route /api/cashbank*
    for (const actor of [ql1, lead1]) {
      assert.equal((await actor('GET', '/api/cashbank')).status, 403);
      assert.equal((await actor('GET', '/api/cashbank/report?period=7')).status, 403);
      assert.equal((await actor('POST', '/api/cashbank', { branch_id: 1, date: today(), kind: 'nap', channel: 'tienmat', amount: 100000 })).status, 403);
      assert.equal((await actor('POST', '/api/cashbank/reconcile-balance', { branch_id: 1, date: today(), channel: 'tienmat', actual_balance: 0, reason: 'x' })).status, 403);
    }

    // Admin tạo 1 phiếu ở Q3 (branch 2) — ngoài phạm vi kt1
    const q3Entry = await admin('POST', '/api/cashbank', { branch_id: 2, date: today(), kind: 'nap', channel: 'tienmat', amount: 500000, note: 'Quỹ Q3' });
    assert.equal(q3Entry.status, 200);

    // Kế Toán kt1 KHÔNG được tạo/sửa/đối chiếu/xóa ở Q3 (branch 2)
    assert.equal((await kt1('POST', '/api/cashbank', { branch_id: 2, date: today(), kind: 'nap', channel: 'tienmat', amount: 100000 })).status, 403);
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
  } finally { s.close(); }
});

test('Mode A & Mode B: Chuyển TM->CK, Đối chiếu số dư khớp/lệch, Đối chiếu phiếu, Điều chỉnh có lý do bắt buộc & Xóa có Audit Log', async () => {
  const s = await boot();
  try {
    const admin = await s.as('admin', 1);

    // 1. Nạp tiền mặt 2.000.000 + Chuyển TM -> CK 500.000
    const rNap = await admin('POST', '/api/cashbank', { branch_id: 1, date: today(), kind: 'nap', channel: 'tienmat', amount: 2000000, note: 'Chủ nộp quỹ' });
    assert.equal(rNap.status, 200);
    const rSw = await admin('POST', '/api/cashbank', { branch_id: 1, date: today(), kind: 'tm_sang_ck', amount: 500000, note: 'Nộp NH' });
    assert.equal(rSw.status, 200);

    let d = (await admin('GET', '/api/cashbank')).data;
    assert.equal(d.summary.adj_cash, 1500000);
    assert.equal(d.summary.adj_bank, 500000);
    assert.equal(d.summary.cnt_chua, 3);

    // 2. Mode B: Đối chiếu phiếu chua -> khop -> lech
    assert.equal((await admin('POST', `/api/cashbank/${rNap.data.id}/reconcile`, { status: 'khop', note: 'Khớp biên lai' })).status, 200);
    assert.equal((await admin('POST', `/api/cashbank/${rSw.data.id}/reconcile`, { status: 'lech', note: 'Thiếu chứng từ' })).status, 200);
    d = (await admin('GET', '/api/cashbank')).data;
    assert.equal(d.summary.cnt_khop, 1);
    assert.equal(d.summary.cnt_lech, 1);
    assert.equal(d.summary.cnt_chua, 1);

    // 3. Mode B: Điều chỉnh phiếu thiếu lý do -> 400; có lý do -> 200 & lưu log trước/sau
    assert.equal((await admin('POST', `/api/cashbank/${rNap.data.id}/adjust`, { amount: 2500000, reason: '' })).status, 400);
    assert.equal((await admin('POST', `/api/cashbank/${rNap.data.id}/adjust`, { amount: 2500000, note: 'Chủ nộp quỹ (đã sửa)', reason: 'Gõ thiếu 500k' })).status, 200);
    d = (await admin('GET', '/api/cashbank')).data;
    assert.equal(d.summary.adj_cash, 2000000); // 2.5tr - 500k
    const editLog = d.log.find(x => x.action === 'edit' && x.entry_id === rNap.data.id);
    assert.ok(editLog);
    assert.equal(editLog.old_amount, 2000000);
    assert.equal(editLog.new_amount, 2500000);
    assert.equal(editLog.diff, 500000);
    assert.equal(editLog.reason, 'Gõ thiếu 500k');

    // 4. Mode A: Đối chiếu số dư lệch thiếu lý do -> 400; khớp (diff = 0) không tạo phiếu mới nhưng ghi log; lệch có lý do -> tạo phiếu dieuchinh
    assert.equal((await admin('POST', '/api/cashbank/reconcile-balance', { branch_id: 1, date: today(), channel: 'tienmat', actual_balance: 1900000, reason: '' })).status, 400);
    const rMatch = await admin('POST', '/api/cashbank/reconcile-balance', { branch_id: 1, date: today(), channel: 'tienmat', actual_balance: 2000000, reason: '' });
    assert.equal(rMatch.status, 200);
    assert.equal(rMatch.data.diff, 0);
    assert.equal(rMatch.data.entry_id, null);

    const rDiff = await admin('POST', '/api/cashbank/reconcile-balance', { branch_id: 1, date: today(), channel: 'tienmat', actual_balance: 1850000, reason: 'Kiểm két thiếu 150k' });
    assert.equal(rDiff.status, 200);
    assert.equal(rDiff.data.diff, -150000);
    assert.ok(rDiff.data.entry_id);
    d = (await admin('GET', '/api/cashbank')).data;
    assert.equal(d.summary.adj_cash, 1850000);

    // 5. Xóa phiếu: cập nhật lại số dư & lưu snapshot delete trong log
    assert.equal((await admin('POST', `/api/cashbank/${rDiff.data.entry_id}/delete`, { reason: 'Tìm thấy 150k' })).status, 200);
    d = (await admin('GET', '/api/cashbank')).data;
    assert.equal(d.summary.adj_cash, 2000000);
    const delLog = d.log.find(x => x.action === 'delete' && x.entry_id === rDiff.data.entry_id);
    assert.ok(delLog);
    assert.equal(delLog.old_amount, -150000);
    assert.equal(delLog.reason, 'Tìm thấy 150k');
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
