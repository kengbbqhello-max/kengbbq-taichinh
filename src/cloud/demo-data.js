// TỰ SINH từ demo-data.js (async). Chỉ dùng cho demo trên máy.
// Dữ liệu mẫu cho `npm run demo`: 2 chi nhánh (giống hub demo), 5 ngày doanh thu + chi tiêu khớp 5 ngày kiểm kho mẫu của KIỂM KHO CN (cần KIỂM KHO CN demo chạy ở cổng 3501 để có giá vốn và tồn kho).
export async function seedDemo({ run, q1, hashPw, addDays, today }) {
  await run("insert into tc_branches (id, name, address) values (1, 'Kẻng BBQ Quận 1', '12 Lê Lợi, Quận 1'), (2, 'Kẻng BBQ Quận 3', '88 Võ Văn Tần, Quận 3')");
  const pw = await hashPw('demo1234');
  await run("update tc_users set name = 'Quản lý chuỗi (TỔNG)' where username = 'admin'");
  for (const [u, n, r, b] of [['ql1', 'Phạm Quản Lý Q1', 'quanly', 1], ['lead1', 'Lê Leader Q1', 'leader', 1], ['ql2', 'Hoàng Quản Lý Q3', 'quanly', 2], ['lead2', 'Trần Leader Q3', 'leader', 2], ['ketoan1', 'Nguyễn Kế Toán', 'ketoan', null]]) await run('insert into tc_users (username, name, role, pass, branch_id) values (?,?,?,?,?)', u, n, r, pw, b);
  const at = d => d + 'T12:00:00.000Z', REV = { 1: 11.5e6, 2: 10.2e6 }; // doanh thu mỗi ngày ~ 3 lần giá vốn xuất dùng mẫu của KIỂM KHO CN
  for (const b of [1, 2]) for (let d = -5; d <= -1; d++) {
    const day = addDays(today, d), total = Math.round(REV[b] * (1 + ((d + b) % 3) * 0.08) / 1000) * 1000, cash = Math.round(total * (0.38 + ((d + 9) % 4) * 0.03) / 1000) * 1000;
    await run('insert into tc_revenue (branch_id, date, cash, transfer, note, user_id, created_at) values (?,?,?,?,?,?,?)', b, day, cash, total - cash, d === -3 ? 'Cuối tuần đông khách' : '', b === 1 ? 2 : 4, at(day));
    await run("insert into tc_expenses (branch_id, date, cat, amount, method, note, user_id, created_at) values (?,?,'Lương & phụ cấp',?,?,?,?,?)", b, day, b === 1 ? 2.4e6 : 2.1e6, 'tienmat', 'Lương ca trong ngày', b === 1 ? 2 : 4, at(day));
    if (d % 2) await run("insert into tc_expenses (branch_id, date, cat, amount, method, note, user_id, created_at) values (?,?,'Gas, than',?,'tienmat','Than hoa',?,?)", b, day, 420000, b === 1 ? 2 : 4, at(day));
  }
  for (const [b, d, cat, amt, m, note, uid] of [[1, -5, 'Mặt bằng', 8e6, 'chuyenkhoan', 'Tiền thuê tháng 12 (chia theo ngày)', 2], [2, -5, 'Mặt bằng', 6e6, 'chuyenkhoan', 'Tiền thuê tháng 12 (chia theo ngày)', 4], [1, -4, 'Điện nước', 1.35e6, 'chuyenkhoan', 'Tiền điện', 2],
    [1, -3, 'Marketing', 900000, 'chuyenkhoan', 'Chạy quảng cáo Facebook', 2], [2, -2, 'Sửa chữa, bảo trì', 650000, 'tienmat', 'Sửa quạt hút', 4], [1, -2, 'Phí ngân hàng, POS', 180000, 'chuyenkhoan', 'Phí POS', 2], [1, -3, 'Nguyên Phụ Liệu', 2.6e6, 'chuyenkhoan', 'Nhập thịt từ nhà cung cấp', 2], [2, -2, 'Thực Phẩm Khác', 1.9e6, 'tienmat', 'Bia, nước ngọt', 4]])
    await run('insert into tc_expenses (branch_id, date, cat, amount, method, note, user_id, created_at) values (?,?,?,?,?,?,?,?)', b, addDays(today, d), cat, amt, m, note, uid, at(addDays(today, d)));
  for (const [dd, amt, note, br] of [[-6, 10e6, 'Nạp từ tài khoản quán', 1], [-2, 7e6, 'Nạp thêm tiền chi tiêu', 2]]) { // nạp = chi phí mua hàng chuyển khoản (trừ ngân hàng quán) + cộng vào quỹ chi tiêu
    const day = addDays(today, dd), e = Number((await run("insert into tc_expenses (branch_id, date, cat, amount, method, note, user_id, created_at) values (?,?,'Nạp tiền chi tiêu',?,'chuyenkhoan',?,1,?)", br, day, amt, note, at(day))).lastInsertRowid);
    await run('insert into tc_fund (date, amount, note, user_id, created_at, exp_id) values (?,?,?,1,?,?)', day, amt, note, at(day), e); }
  for (const [b, d, amt, cat, note, uid] of [[1, -5, 3.2e6, 'Rau Củ Quả', 'Rau củ mua chợ', 3], [2, -4, 2.4e6, 'Gia Vị', 'Gia vị, nước sốt', 5], [1, -3, 4.1e6, 'Mua hàng nhập kho', 'Hải sản mua gấp cuối tuần', 3], [2, -1, 1.7e6, 'Khác', 'Túi, khăn giấy', 5]])
    await run("insert into tc_expenses (branch_id, date, cat, amount, method, note, user_id, created_at) values (?,?,?,?,'tkchitieu',?,?,?)", b, addDays(today, d), cat, amt, note, uid, at(addDays(today, d)));
  // Kho Tổng là chi nhánh có sẵn (id 9001): doanh thu và chi phí mẫu, Kế Toán được cấp Kho Tổng + Quận 1
  const ketoan = (await q1("select id from tc_users where username = 'ketoan1'")).id; for (const b of [9001, 1]) await run('insert into tc_grants (user_id, branch_id) values (?, ?)', ketoan, b);
  for (let d = -5; d <= -1; d++) { const day = addDays(today, d); await run("insert into tc_expenses (branch_id, date, cat, amount, method, note, user_id, created_at) values (9001, ?, 'Lương & phụ cấp', 1.2e6, 'tienmat', 'Lương nhân viên kho', ?, ?)", day, ketoan, at(day)); }
  await run("insert into tc_expenses (branch_id, date, cat, amount, method, note, user_id, created_at) values (9001, ?, 'Mặt bằng', 5e6, 'chuyenkhoan', 'Tiền thuê kho', ?, ?)", addDays(today, -5), ketoan, at(addDays(today, -5)));
  await run('insert into tc_revenue (branch_id, date, source, cash, transfer, note, user_id, created_at) values (9001, ?, \'Cho thuê\', 800000, 0, \'Cho thuê kho lạnh\', ?, ?)', addDays(today, -2), ketoan, at(addDays(today, -2)));
  const op0 = at(addDays(today, -7)); // số dư đầu kỳ: bắt đầu ghi sổ trước ngày giao dịch mẫu đầu tiên
  for (const [b, c, bk, fu] of [[1, 5e6, 40e6, 1e6], [2, 3e6, 25e6, 1e6], [9001, 3e6, 20e6, 0]]) { await run('insert into tc_opening (branch_id, start_date, cash, bank, fund, user_id, created_at) values (?,?,?,?,?,1,?)', b, addDays(today, -7), c, bk, fu, op0);
    await run('insert into tc_opening_log (branch_id, at, user_id, new_start, new_cash, new_bank, reason, new_fund) values (?,?,1,?,?,?,?,?)', b, op0, addDays(today, -7), c, bk, '', fu); }
}
