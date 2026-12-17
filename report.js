// Tính báo cáo tài chính (kết quả kinh doanh, dòng tiền, tài sản) và số liệu cho Dashboard Tổng. Chỉ đọc.
// Giá vốn và trị giá tồn kho lấy tự động từ KIỂM KHO CN (GET /internal/summary), không nhập tay.
export const KHO = 'Mua hàng nhập kho'; // hàng mua về kho: không phải chi phí, giá vốn tính theo xuất dùng khi kiểm kho
export const OP_CATS = ['Lương & phụ cấp', 'Mặt bằng', 'Điện nước', 'Gas, than', 'Marketing', 'Sửa chữa, bảo trì', 'Dụng cụ, vật dụng', 'Phí ngân hàng, POS', 'Chi phí khác'];
export const NAP = 'Nạp tiền chi tiêu'; // nạp vào TK chi tiêu: trừ ngân hàng của quán, ghi là chi phí mua hàng
export const CHITIEU_CATS = [KHO, 'Thực Phẩm Khác', 'Nguyên Phụ Liệu', 'Rau Củ Quả', 'Gia Vị', 'Khác']; // phân loại chi tiêu mua hàng
export const MUA_CATS = [...CHITIEU_CATS, NAP]; // chi phí mua hàng (biến đổi)
export const VAR_CATS = CHITIEU_CATS.slice(1); // mua hàng tính vào lãi; không trừ: KHO (giá vốn đã lấy từ kiểm kho) và NAP (chỉ là chuyển tiền vào quỹ, tiêu ra mới tính)
const ALL_EXP = [...VAR_CATS, ...OP_CATS];
export const CATS = [...MUA_CATS, ...OP_CATS];
export const KHOTONG = { id: 9001, name: 'Kho Tổng' }; // Kho Tổng là một chi nhánh có sẵn trong TÀI CHÍNH; giá vốn và tồn kho lấy từ trang quản trị Kho Tổng
export const METHODS = { tienmat: 'Tiền mặt', chuyenkhoan: 'Chuyển khoản', tkchitieu: 'TK chi tiêu' };
export const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const r0 = n => Math.round(n || 0), pct = (a, b) => (b > 0 ? Math.round(a / b * 1000) / 10 : 0);
// Số dư đầu kỳ: mỗi chi nhánh một ngày bắt đầu ghi sổ (bảng opening); chỉ tính giao dịch từ ngày đó trở đi. branch_id 0 = quỹ TK chi tiêu (số dư nằm ở cột bank).
const SINCE = t => `and ${t}.date >= ifnull((select start_date from opening o where o.branch_id = ${t}.branch_id), '')`;
const cell = c => (c && typeof c === 'object' ? c.v : c);

// Kỳ báo cáo luôn kết thúc hôm nay (KIỂM KHO CN chỉ trả số theo "N ngày gần nhất"). period: '7' | '30' | '90' | 'thang'.
export function periodRange(period, today) {
  const from = period === 'thang' ? today.slice(0, 8) + '01' : addDays(today, -(Math.min(Math.max(Number(period) || 7, 1), 90) - 1));
  return { from, to: today, days: Math.round((Date.parse(today) - Date.parse(from)) / 86400e3) + 1 };
}

const cache = new Map(); // shortcut: nhớ 30 giây trong RAM mỗi kỳ; chạy nhiều bản sao thì mỗi bản gọi riêng, vẫn đúng
// Kho Tổng: giá vốn xuất dùng = doanh thu − lợi nhuận gộp, hàng hủy và giá trị tồn đọc từ các chỉ số của GET /internal/summary bên Kho Tổng.
async function fetchTong(base, secret, days, fetchFn) {
  const res = await fetchFn(base.replace(/\/$/, '') + '/internal/summary?days=' + days, { headers: { 'X-Sync-Secret': secret }, signal: AbortSignal.timeout(6000) });
  const j = await res.json().catch(() => ({})); if (!res.ok) throw new Error(j.error || res.status);
  const k = l => (j.kpis || []).find(x => String(x.label).startsWith(l))?.value, rev = k('Doanh thu ('), profit = k('Lợi nhuận gộp'), stock = k('Giá trị tồn kho'), waste = k('Giá trị hủy');
  if ([rev, profit, stock, waste].some(x => typeof x !== 'number')) throw new Error('Kho Tổng trả dữ liệu không đúng định dạng');
  const recv = k('Khách còn nợ'), pay = k('Nợ nhà cung cấp'), ch = (j.charts || []).find(c => c.title === 'Doanh thu theo ngày');
  if (typeof recv !== 'number' || typeof pay !== 'number' || !Array.isArray(ch?.labels)) throw new Error('Kho Tổng trả dữ liệu không đúng định dạng');
  const daily = new Map(ch.labels.map((d, i) => [d, (ch.series || []).reduce((t, x) => t + (Number(x.data?.[i]) || 0), 0)])); // doanh thu từng ngày (tại quầy + online); Kho Tổng không ghi tiền mặt hay chuyển khoản
  return { used: r0(rev - profit), waste: r0(waste), stock: r0(stock), daily, receivable: r0(recv), payable: r0(pay) };
}
export async function fetchKho(base, secret, days, fetchFn = fetch, tongUrl = '') {
  const key = base + '|' + tongUrl + '|' + days, hit = fetchFn === fetch ? cache.get(key) : null; if (hit && Date.now() - hit.t < 60e3) return hit.v;
  const tong = tongUrl ? Promise.resolve().then(() => fetchTong(tongUrl, secret, days, fetchFn)) : null; tong?.catch(() => {}); // gọi Kho Tổng song song với Kiểm kho
  let v;
  try {
    const res = await fetchFn(base.replace(/\/$/, '') + '/internal/summary?days=' + days, { headers: { 'X-Sync-Secret': secret }, signal: AbortSignal.timeout(6000) });
    const j = await res.json().catch(() => ({})); if (!res.ok) throw new Error(j.error || res.status);
    const t = (j.tables || []).find(x => x.title === 'Theo chi nhánh'); if (!t) throw new Error('KIỂM KHO CN trả dữ liệu không đúng định dạng');
    v = { ok: true, rows: new Map(t.rows.map(r => [r[0], { waste: r0(cell(r[2])), used: r0(cell(r[3])), stock: r0(cell(r[4])) }])) };
  } catch (e) { v = { ok: false, error: 'Chưa đọc được dữ liệu từ KIỂM KHO CN (' + (e.message || e) + ')', rows: new Map() }; }
  if (v.ok && tongUrl) { try { v.rows.set(KHOTONG.name, await tong); } catch (e) { v.warn = 'Chưa đọc được dữ liệu từ Kho Tổng (' + (e.message || e) + ')'; } }
  cache.set(key, { t: Date.now(), v }); return v;
}

export function buildReport({ q, branches, ids, from, to, today, kho, khoCum }) {
  const list = (ids.length ? ids : [0]).join(','), br = branches.filter(b => ids.includes(b.id));
  const rev = new Map(q(`select branch_id b, sum(cash) c, sum(transfer) t from revenue where branch_id in (${list}) and date between ? and ? ${SINCE('revenue')} group by branch_id`, from, to).map(r => [r.b, r]));
  const exp = q(`select branch_id b, cat, method, sum(amount) a from expenses where branch_id in (${list}) and date between ? and ? ${SINCE('expenses')} group by branch_id, cat, method`, from, to);
  const opens = new Map(q(`select * from opening where branch_id in (${list})`).map(o => [o.branch_id, o])), cols = br.map(b => {
    const op = opens.get(b.id), rv = rev.get(b.id) || { c: 0, t: 0 }, kd = b.id === KHOTONG.id ? kho.rows.get(KHOTONG.name) : null,
      auto = kd ? [...kd.daily].filter(([d]) => d >= from && d <= to && d >= (op?.start_date || '')).reduce((t, [, x]) => t + x, 0) : 0, // doanh thu Kho tự lấy từ Kho Tổng, không nhập tay
      mine = exp.filter(e => e.b === b.id), ops = Object.fromEntries(ALL_EXP.map(c => [c, mine.filter(e => e.cat === c).reduce((s, e) => s + e.a, 0)])), sm = l => l.reduce((s, c) => s + ops[c], 0);
    const m = x => mine.filter(e => e.method === x).reduce((s, e) => s + e.a, 0), k = kho.ok ? kho.rows.get(b.name) : null;
    const c = { id: b.id, name: b.name, start_date: op?.start_date || '', open_cash: op?.cash || 0, open_bank: op?.bank || 0, rev_cash: rv.c, rev_transfer: rv.t + auto, rev_auto: auto, revenue: rv.c + rv.t + auto, ops, mua_total: sm(VAR_CATS), van_total: sm(OP_CATS), op_total: sm(ALL_EXP), purchases: mine.filter(e => e.cat === KHO).reduce((s, e) => s + e.a, 0),
      out_cash: m('tienmat'), out_bank: m('chuyenkhoan'), out_fund: m('tkchitieu'), cogs_ok: !!k, cogs_used: k?.used ?? null, cogs_waste: k?.waste ?? null, stock: k?.stock ?? null };
    return finish(c);
  });
  const sum = f => cols.reduce((s, c) => s + (c[f] || 0), 0), okAll = cols.length > 0 && cols.every(c => c.cogs_ok);
  const total = finish({ id: 0, name: 'Tổng', open_cash: sum('open_cash'), open_bank: sum('open_bank'), rev_cash: sum('rev_cash'), rev_transfer: sum('rev_transfer'), rev_auto: sum('rev_auto'), revenue: sum('revenue'), ops: Object.fromEntries(ALL_EXP.map(c => [c, cols.reduce((s, x) => s + x.ops[c], 0)])), mua_total: sum('mua_total'), van_total: sum('van_total'), op_total: sum('op_total'),
    purchases: sum('purchases'), out_cash: sum('out_cash'), out_bank: sum('out_bank'), out_fund: sum('out_fund'), cogs_ok: okAll, cogs_used: okAll ? sum('cogs_used') : null, cogs_waste: okAll ? sum('cogs_waste') : null, stock: okAll ? sum('stock') : null });
  const days = q(`select date, sum(cash) cash, sum(transfer) transfer from revenue where branch_id in (${list}) and date between ? and ? ${SINCE('revenue')} group by date order by date`, from, to);
  const kd = ids.includes(KHOTONG.id) ? kho.rows.get(KHOTONG.name) : null;
  if (kd) { const st = opens.get(KHOTONG.id)?.start_date || ''; for (const [d, x] of kd.daily) if (x && d >= from && d <= to && d >= st) { const row = days.find(r => r.date === d); if (row) row.transfer += x; else days.push({ date: d, cash: 0, transfer: x }); } days.sort((a, b) => a.date.localeCompare(b.date)); }
  const all = q('select count(*) n from branches where active = 1')[0].n === br.length, nap = q(`select ifnull(sum(f.amount), 0) v from fund f join expenses e on e.id = f.exp_id where e.branch_id in (${list})`)[0].v;
  const cum = q(`select ifnull((select sum(cash) from revenue where branch_id in (${list}) and date <= ? ${SINCE('revenue')}), 0) rc, ifnull((select sum(transfer) from revenue where branch_id in (${list}) and date <= ? ${SINCE('revenue')}), 0) rt,
    ifnull((select sum(amount) from expenses where branch_id in (${list}) and method = 'tienmat' and date <= ? ${SINCE('expenses')}), 0) ec, ifnull((select sum(amount) from expenses where branch_id in (${list}) and method = 'chuyenkhoan' and date <= ? ${SINCE('expenses')}), 0) eb`, today, today, today, today)[0];
  const fundBal = fundBalance(q, ids), nameOf = new Map(branches.map(b => [b.id, b.name]));
  // Các lần nhập/sửa số dư đầu kỳ hiện ngay trong báo cáo (chi nhánh đang xem).
  const adjustments = q(`select l.*, u.name by_name from opening_log l left join users u on u.id = l.user_id where l.branch_id in (${list}) order by l.id desc limit 30`).map(l => ({ ...l, branch: nameOf.get(l.branch_id) || '' }));
  return { from, to, debts: kd ? { receivable: kd.receivable, payable: kd.payable } : null, adjustments, kho_ok: kho.ok && !(kho.warn && ids.includes(KHOTONG.id)), kho_error: kho.ok ? (ids.includes(KHOTONG.id) ? kho.warn || '' : '') : kho.error, cols, total, days, chain: all,
    fund: { balance: fundBal, nap_period: q(`select ifnull(sum(f.amount), 0) v from fund f join expenses e on e.id = f.exp_id where e.branch_id in (${list}) and f.date between ? and ?`, from, to)[0].v, nap_total: nap },
    // shortcut: doanh thu bán hàng của Kho cộng vào ngân hàng từ ngày bắt đầu ghi sổ, nhưng Kho Tổng chỉ trả tối đa 90 ngày gần nhất; sổ dài hơn thì cần số liệu thêm
    assets: { cash: total.open_cash + cum.rc - cum.ec, bank: total.open_bank + cum.rt - cum.eb + (kd && khoCum ? [...khoCum].filter(([d, x]) => d <= today && d >= (opens.get(KHOTONG.id)?.start_date || '')).reduce((t, [, x]) => t + x, 0) : 0), fund: fundBal, stock: okAll ? sum('stock') : null } };
}
// TK chi tiêu tách riêng từng chi nhánh: số dư = số dư đầu kỳ + nạp − chi của chi nhánh đó, tính từ ngày bắt đầu ghi sổ. Lần nạp thuộc chi nhánh của khoản chi phí đi kèm (fund.exp_id).
export const fundBalance = (q, ids) => { const list = (ids.length ? ids : [0]).join(',');
  return q(`select ifnull((select sum(fund) from opening where branch_id in (${list})), 0)
    + ifnull((select sum(f.amount) from fund f join expenses e on e.id = f.exp_id where e.branch_id in (${list}) and f.date >= ifnull((select start_date from opening o where o.branch_id = e.branch_id), '')), 0)
    - ifnull((select sum(amount) from expenses where branch_id in (${list}) and method = 'tkchitieu' ${SINCE('expenses')}), 0) v`)[0].v; };

function finish(c) {
  c.cogs = c.cogs_ok ? c.cogs_used + c.cogs_waste : null; // giá vốn = xuất dùng (kiểm kho) + hàng hủy đã duyệt
  c.gross = c.cogs_ok ? c.revenue - c.cogs : null; c.gross_pct = c.cogs_ok ? pct(c.gross, c.revenue) : null;
  c.net = c.cogs_ok ? c.gross - c.op_total : null; c.net_pct = c.cogs_ok ? pct(c.net, c.revenue) : null;
  return c;
}

// Dashboard Tổng của KẺNG BBQ TỔNG: cùng định dạng { site, kpis, charts, tables, alerts }.
export function financeSummary({ q, branches, today, days, branch, kho }) {
  const { from } = periodRange(String(days), today), ids = branches.filter(b => !branch || b.id === branch).map(b => b.id);
  const r = buildReport({ q, branches, ids, from, to: today, today, kho }), t = r.total, v = x => (x == null ? 'Chưa có' : { v: r0(x), fmt: 'vnd' });
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i)), byDay = new Map(r.days.map(d => [d.date, d])), alerts = [];
  const miss = r.cols.filter(c => c.id !== KHOTONG.id && !q('select 1 from revenue where branch_id = ? and date = ?', c.id, addDays(today, -1)).length);
  if (miss.length) alerts.push({ level: 'warn', text: `${miss.length} chi nhánh chưa nhập doanh thu hôm qua: ${miss.map(c => c.name).join(', ')}` });
  for (const c of r.cols) { const bal = fundBalance(q, [c.id]); if (bal < 5e6 && (c.id !== KHOTONG.id || bal < 0)) alerts.push({ level: bal < 0 ? 'bad' : 'warn', text: `TK chi tiêu ${c.name} còn ${r0(bal).toLocaleString('vi-VN')} ₫, cần nạp thêm` }); }
  if (t.net != null && t.net < 0) alerts.push({ level: 'bad', text: `Lãi ròng ${days} ngày đang âm (${r0(t.net).toLocaleString('vi-VN')} ₫)` });
  if (!r.kho_ok) alerts.push({ level: 'warn', text: r.kho_error });
  const k = (label, value, fmt) => ({ label, value: typeof value === 'number' ? r0(value) : value, ...(fmt ? { fmt } : {}) });
  // Số thô cho mục Nhận định của Dashboard Tổng: kỳ này và kỳ liền trước cùng độ dài (kỳ trước chưa có giá vốn vì KIỂM KHO CN chỉ trả N ngày gần nhất; Kho Tổng không có doanh thu kỳ trước).
  // Kỳ trước chỉ cần doanh thu, chi phí và lương: 2 truy vấn gọn thay vì chạy lại cả buildReport (8 truy vấn).
  const plist = (ids.length ? ids : [0]).join(','), pfrom = addDays(from, -days), pto = addDays(from, -1), inCats = [...VAR_CATS, ...OP_CATS].map(c => "'" + c + "'").join(',');
  const [prevRev, prevExp] = [q(`select branch_id b, sum(cash + transfer) v from revenue where branch_id in (${plist}) and date between ? and ? ${SINCE('revenue')} group by branch_id`, pfrom, pto),
    q(`select branch_id b, sum(amount) a, sum(case when cat = 'Lương & phụ cấp' then amount else 0 end) l from expenses where branch_id in (${plist}) and date between ? and ? ${SINCE('expenses')} and cat in (${inCats}) group by branch_id`, pfrom, pto)];
  const pr = new Map(prevRev.map(r => [r.b, r.v])), pe = new Map(prevExp.map(r => [r.b, r]));
  const insights = { days, cur: r.cols.map(c => ({ id: c.id, name: c.name, revenue: r0(c.revenue), cogs_ok: !!c.cogs_ok, used: r0(c.cogs_used), waste: r0(c.cogs_waste), labor: r0(c.ops['Lương & phụ cấp']), opex: r0(c.op_total), net: c.net == null ? null : r0(c.net) })),
    prev: r.cols.map(c => ({ id: c.id, revenue: c.id === KHOTONG.id ? null : r0(pr.get(c.id)), opex: r0(pe.get(c.id)?.a), labor: r0(pe.get(c.id)?.l) })) };
  return { site: 'taichinh', alerts, insights,
    kpis: [k(`Doanh thu (${days} ngày)`, t.revenue, 'vnd'), k('Tiền mặt', t.rev_cash, 'vnd'), k('Chuyển khoản', t.rev_transfer, 'vnd'), k('Chi phí (tính vào lãi)', t.op_total, 'vnd'),
      t.gross == null ? { label: 'Lãi gộp', value: 'Chưa có' } : k('Lãi gộp', t.gross, 'vnd'), t.net == null ? { label: 'Lãi ròng', value: 'Chưa có' } : k('Lãi ròng', t.net, 'vnd'),
      t.stock == null ? { label: 'Trị giá tồn kho', value: 'Chưa có' } : k('Trị giá tồn kho', t.stock, 'vnd'), k('Số dư TK chi tiêu', r.fund.balance, 'vnd')],
    charts: [{ title: 'Doanh thu theo ngày', type: 'bar', labels: dates, series: [{ name: 'Tiền mặt', data: dates.map(d => r0(byDay.get(d)?.cash)) }, { name: 'Chuyển khoản', data: dates.map(d => r0(byDay.get(d)?.transfer)) }] },
      { title: 'Lãi ròng theo chi nhánh', type: 'bar', labels: r.cols.map(c => c.name), series: [{ name: 'Lãi ròng', data: r.cols.map(c => r0(c.net)) }] },
      { title: 'Chi tiêu theo chi nhánh', type: 'bar', labels: r.cols.map(c => c.name), series: [{ name: 'Mua hàng', data: r.cols.map(c => r0(c.mua_total)) }, { name: 'Vận hành', data: r.cols.map(c => r0(c.van_total)) }] }],
    tables: [{ title: 'Theo chi nhánh', wide: true, cols: ['Chi nhánh', 'Doanh thu', 'Tiền mặt', 'Chuyển khoản', 'Lãi gộp', 'Lãi ròng', 'Trị giá tồn'], rows: [...r.cols, t].map(c => [c.name, v(c.revenue), v(c.rev_cash), v(c.rev_transfer), v(c.gross), v(c.net), v(c.stock)]) },
      // Chi tiêu từng chi nhánh (phiếu chi nhập ở TÀI CHÍNH): tóm tắt rồi chi tiết theo phân loại. Tổng chi tiêu = nhập kho + mua hàng khác + vận hành (không tính lệnh nạp quỹ để khỏi tính hai lần). Nhập kho không trừ vào lãi vì giá vốn lấy từ kiểm kho.
      { title: 'Chi tiêu các chi nhánh', wide: true, cols: ['Chi nhánh', 'Mua hàng nhập kho', 'Mua hàng khác', 'Chi phí vận hành', 'Tổng chi tiêu'], rows: [...r.cols, t].map(c => [c.name, v(c.purchases), v(c.mua_total), v(c.van_total), v(c.purchases + c.mua_total + c.van_total)]) },
      { title: 'Chi tiêu theo phân loại', wide: true, limit: 8, cols: ['Phân loại', ...r.cols.map(c => c.name), 'Tổng'], rows: [...VAR_CATS, ...OP_CATS].map(k => [k, ...r.cols.map(c => v(c.ops[k])), v(t.ops[k])]).filter(row => row.slice(1).some(x => x.v)) }] };
}
