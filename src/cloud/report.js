// TỰ SINH từ report.js (SQLite → Postgres, async).
import { edgeCacheJson } from './pg.js';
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
export const SINCE = t => `and ${t}.date >= coalesce((select start_date from tc_opening o where o.branch_id = ${t}.branch_id), '')`;
const cell = c => (c && typeof c === 'object' ? c.v : c);

// Kỳ báo cáo luôn kết thúc hôm nay (KIỂM KHO CN chỉ trả số theo "N ngày gần nhất"). period: '7' | '30' | '90' | 'thang'.
export function periodRange(period, today) {
  const from = period === 'thang' ? today.slice(0, 8) + '01' : addDays(today, -(Math.min(Math.max(Number(period) || 7, 1), 90) - 1));
  return { from, to: today, days: Math.round((Date.parse(today) - Date.parse(from)) / 86400e3) + 1 };
}

const cache = new Map(), tongCache = new Map(); // shortcut: nhớ 60 giây trong RAM mỗi kỳ; chạy nhiều bản sao thì mỗi bản gọi riêng, vẫn đúng
// Kho Tổng: giá vốn xuất dùng = doanh thu − lợi nhuận gộp, hàng hủy và giá trị tồn đọc từ các chỉ số của GET /internal/summary bên Kho Tổng.
async function fetchTong(base, secret, days, fetchFn, fresh = false) {
  const res = await fetchFn(base.replace(/\/$/, '') + '/internal/summary?days=' + days + (fresh ? '&fresh=1' : ''), { headers: { 'X-Sync-Secret': secret }, signal: AbortSignal.timeout(6000) });
  const j = await res.json().catch(() => ({})); if (!res.ok) throw new Error(j.error || res.status);
  const k = l => (j.kpis || []).find(x => String(x.label).startsWith(l))?.value, rev = k('Doanh thu ('), profit = k('Lợi nhuận gộp'), stock = k('Giá trị tồn kho'), waste = k('Giá trị hủy');
  if ([rev, profit, stock, waste].some(x => typeof x !== 'number')) throw new Error('Kho Tổng trả dữ liệu không đúng định dạng');
  const recv = k('Khách còn nợ'), pay = k('Nợ nhà cung cấp'), ch = (j.charts || []).find(c => c.title === 'Doanh thu theo ngày');
  if (typeof recv !== 'number' || typeof pay !== 'number' || !Array.isArray(ch?.labels)) throw new Error('Kho Tổng trả dữ liệu không đúng định dạng');
  const daily = new Map(ch.labels.map((d, i) => [d, (ch.series || []).reduce((t, x) => t + (Number(x.data?.[i]) || 0), 0)])); // doanh thu từng ngày (tại quầy + online); Kho Tổng không ghi tiền mặt hay chuyển khoản
  return { used: r0(rev - profit), waste: r0(waste), stock: r0(stock), daily, receivable: r0(recv), payable: r0(pay) };
}
const serTong = x => x ? { ...x, daily: [...x.daily.entries()] } : null;
const deserTong = raw => raw ? { ...raw, daily: new Map(raw.daily || []) } : null;
export async function fetchTongCached(tongUrl, secret, days, fetchFn = fetch, { request = null, waitUntil = null, fresh = false } = {}) {
  if (!tongUrl) return null;
  const key = tongUrl + '|' + days;
  const hit = fetchFn === fetch && !fresh ? tongCache.get(key) : null;
  if (hit && Date.now() - hit.t < 60e3) return hit.v;
  let v;
  if (fetchFn === fetch && request) {
    const raw = await edgeCacheJson(request, waitUntil, 'tc:tong:' + key, 300, async () => {
      try { return { ok: true, d: serTong(await fetchTong(tongUrl, secret, days, fetchFn, fresh)) }; }
      catch (e) { return { ok: false, error: e.message || String(e) }; }
    }, { bypass: fresh, swrSec: 30, shouldCache: x => !!x?.ok });
    if (!raw?.ok) throw new Error(raw?.error || 'Lỗi đọc Kho Tổng');
    v = deserTong(raw.d);
  } else {
    v = await fetchTong(tongUrl, secret, days, fetchFn, fresh);
  }
  if (fetchFn === fetch) tongCache.set(key, { t: Date.now(), v });
  return v;
}
const serKho = v => ({
  ok: v.ok, error: v.error, warn: v.warn,
  rows: [...v.rows.entries()].map(([k, val]) => [k, val?.daily instanceof Map ? { ...val, daily: [...val.daily.entries()] } : val]),
});
const deserKho = raw => ({
  ok: !!raw?.ok, ...(raw?.error ? { error: raw.error } : {}), ...(raw?.warn ? { warn: raw.warn } : {}),
  rows: new Map((raw?.rows || []).map(([k, val]) => [k, Array.isArray(val?.daily) ? { ...val, daily: new Map(val.daily) } : val])),
});
export async function fetchKho(base, secret, days, fetchFn = fetch, tongUrl = '', { request = null, waitUntil = null, fresh = false, branch = 0 } = {}) {
  const b = Number(branch) || 0;
  const key = base + '|' + tongUrl + '|' + days + '|' + b;
  const hit = fetchFn === fetch && !fresh ? cache.get(key) : null;
  if (hit && Date.now() - hit.t < 60e3) return hit.v;
  const compute = async () => {
    const wantKk = b !== KHOTONG.id;
    const wantTong = !!tongUrl && (b === 0 || b === KHOTONG.id);
    const tong = wantTong ? Promise.resolve().then(async () => await fetchTongCached(tongUrl, secret, days, fetchFn, { request, waitUntil, fresh })) : null;
    tong?.catch(() => {}); // gọi Kho Tổng song song với Kiểm kho
    let v;
    if (wantKk) {
      try {
        const res = await fetchFn(base.replace(/\/$/, '') + `/internal/summary?days=${days}&branch=${b}` + (fresh ? '&fresh=1' : ''), { headers: { 'X-Sync-Secret': secret }, signal: AbortSignal.timeout(6000) });
        const j = await res.json().catch(() => ({})); if (!res.ok) throw new Error(j.error || res.status);
        const t = (j.tables || []).find(x => x.title === 'Theo chi nhánh'); if (!t) throw new Error('KIỂM KHO CN trả dữ liệu không đúng định dạng');
        v = { ok: true, rows: new Map(t.rows.map(r => [r[0], { waste: r0(cell(r[2])), used: r0(cell(r[3])), stock: r0(cell(r[4])) }])) };
      } catch (e) { v = { ok: false, error: 'Chưa đọc được dữ liệu từ KIỂM KHO CN (' + (e.message || e) + ')', rows: new Map() }; }
    } else {
      v = { ok: true, rows: new Map() };
    }
    if (v.ok && wantTong) { try { v.rows.set(KHOTONG.name, await tong); } catch (e) { v.warn = 'Chưa đọc được dữ liệu từ Kho Tổng (' + (e.message || e) + ')'; } }
    return v;
  };
  let v;
  if (fetchFn === fetch && request) {
    const raw = await edgeCacheJson(request, waitUntil, 'tc:kho:' + key, 300, async () => serKho(await compute()), { bypass: fresh, swrSec: 30, shouldCache: x => x?.ok && !x?.warn });
    v = deserKho(raw);
  } else {
    v = await compute();
  }
  if (fetchFn === fetch && v.ok && !v.warn) cache.set(key, { t: Date.now(), v });
  return v;
}

// Đọc trực tiếp Shared Postgres (chỉ-đọc, 1-1 với kkSummary và khoSummary), bỏ gọi HTTP chéo Worker.
export async function readKkDirect(q, days, branch, today) {
  const d = Math.min(Math.max(Number(days) || 7, 1), 90), from = addDays(today, -(d - 1)), b = Number(branch) || 0;
  const fromStart = `${from}T00:00:00+07:00`, toEnd = `${addDays(today, 1)}T00:00:00+07:00`;
  const rows = await q(`with
    br as (select id, name from kk_branches where active = 1 and (?::int = 0 or id = ?::int)),
    w  as (select branch_id, coalesce(sum(qty * price), 0) v from kk_waste where status = 'duyet' and decided_at is not null and decided_at <> '' and decided_at::timestamptz >= ?::timestamptz and decided_at::timestamptz < ?::timestamptz and (?::int = 0 or branch_id = ?::int) group by branch_id),
    u  as (select branch_id, coalesce(sum(used_qty * price), 0) v from kk_closes where date between ? and ? and (?::int = 0 or branch_id = ?::int) group by branch_id),
    s  as (select branch_id, coalesce(sum((open_qty + in_qty - huy_qty) * price), 0) v from kk_stock where (?::int = 0 or branch_id = ?::int) group by branch_id)
    select br.name, coalesce(w.v, 0) waste, coalesce(u.v, 0) used, coalesce(s.v, 0) stock
    from br left join w on w.branch_id = br.id left join u on u.branch_id = br.id left join s on s.branch_id = br.id
    order by br.id`,
    b, b, fromStart, toEnd, b, b, from, today, b, b, b, b);
  return new Map(rows.map(r => [r.name, { waste: r0(r.waste), used: r0(r.used), stock: r0(r.stock) }]));
}

export async function readTongDirect(q, days, today, { dailyDays = days } = {}) {
  const d = Math.min(Math.max(Number(days) || 7, 1), 3660);
  const dd = Math.max(d, Math.min(Math.max(Number(dailyDays) || d, 1), 3660));
  const dates = Array.from({ length: d }, (_, i) => addDays(today, -(d - 1 - i)));
  const allDates = dd === d ? dates : Array.from({ length: dd }, (_, i) => addDays(today, -(dd - 1 - i)));
  const rangeStart = `${dates[0]}T00:00:00+07:00`, dailyStart = `${allDates[0]}T00:00:00+07:00`;
  const [kpiRows, dailyRows, scRows] = await Promise.all([
    q(`select coalesce(sum(i.price * i.qty), 0) r_revenue, coalesce(sum((i.price - i.cost) * i.qty), 0) r_profit
      from orders o join order_items i on i.order_id = o.id
      where o.status in ('hoan_thanh','da_giao')
        and ((o.channel <> 'online' and o.created_at >= ?::timestamptz) or (o.channel = 'online' and o.updated_at >= ?::timestamptz))`,
      rangeStart, rangeStart),
    q(`select to_char((case o.channel when 'online' then o.updated_at else o.created_at end) at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD') as day,
        sum(case when o.channel = 'quay' then o.total else 0 end) quay,
        sum(case when o.channel = 'online' then o.total else 0 end) online
      from orders o
      where o.status in ('hoan_thanh','da_giao')
        and ((o.channel <> 'online' and o.created_at >= ?::timestamptz) or (o.channel = 'online' and o.updated_at >= ?::timestamptz))
      group by 1`,
      dailyStart, dailyStart),
    q(`select
        coalesce((select sum(-m.delta * m.unit_cost) from stock_moves m where m.reason = 'huy_hang' and m.created_at >= ?::timestamptz), 0) as wo,
        coalesce((select sum(stock * cost) from products where active = 1), 0) as stock_v,
        coalesce((select sum(greatest(total - paid, 0)) from orders where status not in ('cho_xac_nhan', 'da_huy')), 0) as recv_v,
        coalesce((select sum(greatest(total - paid, 0)) from stock_ins), 0) as pay_v`,
      rangeStart),
  ]);
  const kpi = kpiRows[0] || {}, sc = scRows[0] || {};
  const byDay = Object.fromEntries(dailyRows.map(r => [r.day, r]));
  const daily = new Map(dates.map(x => [x, r0(byDay[x]?.quay) + r0(byDay[x]?.online)]));
  const dailyFull = dd === d ? daily : new Map(allDates.map(x => [x, r0(byDay[x]?.quay) + r0(byDay[x]?.online)]));
  return {
    used: r0(r0(kpi.r_revenue) - r0(kpi.r_profit)),
    waste: r0(sc.wo),
    stock: r0(sc.stock_v),
    daily,
    dailyFull,
    receivable: r0(sc.recv_v),
    payable: r0(sc.pay_v),
  };
}

export async function fetchKhoDirect({ q, days, branch = 0, today, wantTong = true, dailyDays = days }) {
  const b = Number(branch) || 0;
  const wantKk = b !== KHOTONG.id;
  const needTong = wantTong && (b === 0 || b === KHOTONG.id);
  const kkP = wantKk ? readKkDirect(q, days, b, today) : Promise.resolve(new Map());
  const tongP = needTong ? readTongDirect(q, days, today, { dailyDays }) : Promise.resolve(null);
  const [kkRes, tongRes] = await Promise.allSettled([kkP, tongP]);
  if (kkRes.status === 'rejected' && kkRes.reason?.code === '42P01') throw kkRes.reason;
  if (tongRes.status === 'rejected' && tongRes.reason?.code === '42P01') throw tongRes.reason;
  let v;
  if (kkRes.status === 'rejected') {
    v = { ok: false, error: 'Chưa đọc được dữ liệu từ KIỂM KHO CN (' + (kkRes.reason?.message || kkRes.reason) + ')', rows: new Map() };
  } else {
    v = { ok: true, rows: kkRes.value };
  }
  if (v.ok && needTong) {
    if (tongRes.status === 'rejected') {
      v.warn = 'Chưa đọc được dữ liệu từ Kho Tổng (' + (tongRes.reason?.message || tongRes.reason) + ')';
    } else if (tongRes.value) {
      v.rows.set(KHOTONG.name, tongRes.value);
    }
  }
  return v;
}

export async function loadReportData({ q, ids, from, to, today }) {
  const list = (ids.length ? ids : [0]).join(',');
  const [aggRows, metaRows] = await Promise.all([
    q(`with
      rv as (select branch_id b, date, sum(cash) c, sum(transfer) t from tc_revenue where branch_id in (${list}) and date between ? and ? ${SINCE('tc_revenue')} group by branch_id, date order by date),
      ex as (select branch_id b, cat, method, sum(amount) a from tc_expenses where branch_id in (${list}) and date between ? and ? ${SINCE('tc_expenses')} group by branch_id, cat, method),
      op as (select branch_id, start_date, cash, bank, fund from tc_opening where branch_id in (${list}))
      select
        coalesce((select json_agg(row_to_json(rv)) from rv), '[]'::json) as rev_rows,
        coalesce((select json_agg(row_to_json(ex)) from ex), '[]'::json) as exp_rows,
        coalesce((select json_agg(row_to_json(op)) from op), '[]'::json) as open_rows`,
      from, to, from, to),
    q(`with
      adj as (select l.*, u.name by_name from tc_opening_log l left join tc_users u on u.id = l.user_id where l.branch_id in (${list}) order by l.id desc limit 30)
      select
        coalesce((select sum(f.amount) from tc_fund f join tc_expenses e on e.id = f.exp_id where e.branch_id in (${list})), 0) as nap,
        coalesce((select sum(f.amount) from tc_fund f join tc_expenses e on e.id = f.exp_id where e.branch_id in (${list}) and f.date between ? and ?), 0) as nap_per,
        coalesce((select sum(cash) from tc_revenue where branch_id in (${list}) and date <= ? ${SINCE('tc_revenue')}), 0) as rc,
        coalesce((select sum(transfer) from tc_revenue where branch_id in (${list}) and date <= ? ${SINCE('tc_revenue')}), 0) as rt,
        coalesce((select sum(amount) from tc_expenses where branch_id in (${list}) and method = 'tienmat' and date <= ? ${SINCE('tc_expenses')}), 0) as ec,
        coalesce((select sum(amount) from tc_expenses where branch_id in (${list}) and method = 'chuyenkhoan' and date <= ? ${SINCE('tc_expenses')}), 0) as eb,
        (coalesce((select sum(fund) from tc_opening where branch_id in (${list})), 0)
         + coalesce((select sum(f.amount) from tc_fund f join tc_expenses e on e.id = f.exp_id where e.branch_id in (${list}) and f.date >= coalesce((select start_date from tc_opening o where o.branch_id = e.branch_id), '')), 0)
         - coalesce((select sum(amount) from tc_expenses where branch_id in (${list}) and method = 'tkchitieu' ${SINCE('tc_expenses')}), 0)) as fund_bal,
        coalesce((select json_agg(row_to_json(adj)) from adj), '[]'::json) as adj_rows`,
      from, to, today, today, today, today),
  ]);
  const a = aggRows[0] || {}, m = metaRows[0] || {};
  return {
    revRows: (a.rev_rows || []).map(r => ({ b: Number(r.b), date: r.date, c: Number(r.c) || 0, t: Number(r.t) || 0 })),
    exp: (a.exp_rows || []).map(r => ({ b: Number(r.b), cat: r.cat, method: r.method, a: Number(r.a) || 0 })),
    openRows: (a.open_rows || []).map(o => ({ branch_id: Number(o.branch_id), start_date: o.start_date || '', cash: Number(o.cash) || 0, bank: Number(o.bank) || 0, fund: Number(o.fund) || 0 })),
    nap: Number(m.nap) || 0,
    napPer: Number(m.nap_per) || 0,
    cum: { rc: Number(m.rc) || 0, rt: Number(m.rt) || 0, ec: Number(m.ec) || 0, eb: Number(m.eb) || 0 },
    fundBal: Number(m.fund_bal) || 0,
    adjRows: m.adj_rows || [],
  };
}

export async function buildReport({ q, branches, ids, from, to, today, kho, khoCum, preloaded = null }) {
  const br = branches.filter(b => ids.includes(b.id));
  const { revRows, exp, openRows, nap, napPer, cum, fundBal, adjRows } = preloaded || await loadReportData({ q, ids, from, to, today });
  const rev = new Map(), dayMap = new Map();
  for (const r of revRows) {
    const brv = rev.get(r.b) || { c: 0, t: 0 }; brv.c += r.c; brv.t += r.t; rev.set(r.b, brv);
    const dv = dayMap.get(r.date) || { date: r.date, cash: 0, transfer: 0 }; dv.cash += r.c; dv.transfer += r.t; dayMap.set(r.date, dv);
  }
  const opens = new Map(openRows.map(o => [o.branch_id, o])), cols = br.map(b => {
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
  const days = [...dayMap.values()];
  const kd = ids.includes(KHOTONG.id) ? kho.rows.get(KHOTONG.name) : null;
  if (kd) { const st = opens.get(KHOTONG.id)?.start_date || ''; for (const [d, x] of kd.daily) if (x && d >= from && d <= to && d >= st) { const row = days.find(r => r.date === d); if (row) row.transfer += x; else days.push({ date: d, cash: 0, transfer: x }); } days.sort((a, b) => a.date.localeCompare(b.date)); }
  const all = branches.length === br.length, nameOf = new Map(branches.map(b => [b.id, b.name]));
  // Các lần nhập/sửa số dư đầu kỳ hiện ngay trong báo cáo (chi nhánh đang xem).
  const adjustments = adjRows.map(l => ({ ...l, branch: nameOf.get(l.branch_id) || '' }));
  return { from, to, debts: kd ? { receivable: kd.receivable, payable: kd.payable } : null, adjustments, kho_ok: kho.ok && !(kho.warn && ids.includes(KHOTONG.id)), kho_error: kho.ok ? (ids.includes(KHOTONG.id) ? kho.warn || '' : '') : kho.error, cols, total, days, chain: all,
    fund: { balance: fundBal, nap_period: napPer, nap_total: nap },
    // shortcut: doanh thu bán hàng của Kho cộng vào ngân hàng từ ngày bắt đầu ghi sổ, nhưng Kho Tổng chỉ trả tối đa 90 ngày gần nhất; sổ dài hơn thì cần số liệu thêm
    assets: { cash: total.open_cash + cum.rc - cum.ec, bank: total.open_bank + cum.rt - cum.eb + (kd && khoCum ? [...khoCum].filter(([d, x]) => d <= today && d >= (opens.get(KHOTONG.id)?.start_date || '')).reduce((t, [, x]) => t + x, 0) : 0), fund: fundBal, stock: okAll ? sum('stock') : null } };
}
// TK chi tiêu tách riêng từng chi nhánh: số dư = số dư đầu kỳ + nạp − chi của chi nhánh đó, tính từ ngày bắt đầu ghi sổ. Lần nạp thuộc chi nhánh của khoản chi phí đi kèm (fund.exp_id).
export const fundBalance = async (q, ids) => { const list = (ids.length ? ids : [0]).join(',');
  return (await q(`select coalesce((select sum(fund) from tc_opening where branch_id in (${list})), 0)
    + coalesce((select sum(f.amount) from tc_fund f join tc_expenses e on e.id = f.exp_id where e.branch_id in (${list}) and f.date >= coalesce((select start_date from tc_opening o where o.branch_id = e.branch_id), '')), 0)
    - coalesce((select sum(amount) from tc_expenses where branch_id in (${list}) and method = 'tkchitieu' ${SINCE('tc_expenses')}), 0) v`))[0].v; };
export const fundBalancesByBranch = async (q, ids) => {
  const list = (ids.length ? ids : [0]).join(',');
  const rows = await q(`select branch_id, coalesce(sum(delta), 0) v from (
    select branch_id, fund::bigint as delta from tc_opening where branch_id in (${list})
    union all
    select e.branch_id, f.amount::bigint as delta from tc_fund f join tc_expenses e on e.id = f.exp_id where e.branch_id in (${list}) and f.date >= coalesce((select start_date from tc_opening o where o.branch_id = e.branch_id), '')
    union all
    select branch_id, (-amount)::bigint as delta from tc_expenses where branch_id in (${list}) and method = 'tkchitieu' ${SINCE('tc_expenses')}
  ) t group by branch_id`);
  return new Map(rows.map(r => [r.branch_id, r.v]));
};

// Số dư Tiền mặt & Ngân hàng của Bảng chính theo từng chi nhánh (1-1 với assets.cash / assets.bank của buildReport).
// Chỉ đọc; dùng làm nền 1 chiều cho sổ phụ Tiền mặt & Chuyển khoản.
export async function mainBalancesByBranch(q, ids, today, khoCum = null) {
  const list = (ids.length ? ids : [0]).join(',');
  const [rows, opens] = await Promise.all([
    q(`select branch_id, coalesce(sum(dc), 0) cash, coalesce(sum(db), 0) bank from (
      select branch_id, cash::bigint as dc, bank::bigint as db from tc_opening where branch_id in (${list})
      union all
      select branch_id, cash::bigint as dc, transfer::bigint as db from tc_revenue where branch_id in (${list}) and date <= ? ${SINCE('tc_revenue')}
      union all
      select branch_id,
        case when method = 'tienmat' then (-amount)::bigint else 0 end as dc,
        case when method = 'chuyenkhoan' then (-amount)::bigint else 0 end as db
      from tc_expenses where branch_id in (${list}) and method in ('tienmat', 'chuyenkhoan') and date <= ? ${SINCE('tc_expenses')}
    ) t group by branch_id`, today, today),
    q(`select branch_id, start_date from tc_opening where branch_id in (${list})`),
  ]);
  const stMap = new Map(opens.map(o => [o.branch_id, o.start_date || '']));
  const out = new Map(ids.map(id => [id, { cash: 0, bank: 0, start_date: stMap.get(id) || '' }]));
  for (const r of rows) {
    const cur = out.get(r.branch_id);
    if (cur) { cur.cash = r0(r.cash); cur.bank = r0(r.bank); }
  }
  if (khoCum && out.has(KHOTONG.id)) {
    const cur = out.get(KHOTONG.id);
    const st = cur.start_date || '';
    let auto = 0;
    for (const [d, x] of khoCum) if (d <= today && d >= st) auto += r0(x);
    cur.bank += auto;
  }
  return out;
}

function finish(c) {
  c.cogs = c.cogs_ok ? c.cogs_used + c.cogs_waste : null; // giá vốn = xuất dùng (kiểm kho) + hàng hủy đã duyệt
  c.gross = c.cogs_ok ? c.revenue - c.cogs : null; c.gross_pct = c.cogs_ok ? pct(c.gross, c.revenue) : null;
  c.net = c.cogs_ok ? c.gross - c.op_total : null; c.net_pct = c.cogs_ok ? pct(c.net, c.revenue) : null;
  return c;
}

// Dashboard Tổng của KẺNG BBQ TỔNG: cùng định dạng { site, kpis, charts, tables, alerts }.
export async function financeSummary({ q, branches, today, days, branch, kho }) {
  const { from } = periodRange(String(days), today), ids = branches.filter(b => !branch || b.id === branch).map(b => b.id);
  const list = (ids.length ? ids : [0]).join(',');
  const [r, revYest, balMap] = await Promise.all([
    buildReport({ q, branches, ids, from, to: today, today, kho }),
    q(`select distinct branch_id from tc_revenue where branch_id in (${list}) and date = ?`, addDays(today, -1)),
    fundBalancesByBranch(q, ids),
  ]);
  const t = r.total, v = x => (x == null ? 'Chưa có' : { v: r0(x), fmt: 'vnd' });
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i)), byDay = new Map(r.days.map(d => [d.date, d])), alerts = [];
  const hasYest = new Set(revYest.map(x => x.branch_id));
  const miss = r.cols.filter(c => c.id !== KHOTONG.id && !hasYest.has(c.id));
  if (miss.length) alerts.push({ level: 'warn', text: `${miss.length} chi nhánh chưa nhập doanh thu hôm qua: ${miss.map(c => c.name).join(', ')}` });
  for (const c of r.cols) { const bal = balMap.get(c.id) || 0; if (bal < 5e6 && (c.id !== KHOTONG.id || bal < 0)) alerts.push({ level: bal < 0 ? 'bad' : 'warn', text: `TK chi tiêu ${c.name} còn ${r0(bal).toLocaleString('vi-VN')} ₫, cần nạp thêm` }); }
  if (t.net != null && t.net < 0) alerts.push({ level: 'bad', text: `Lãi ròng ${days} ngày đang âm (${r0(t.net).toLocaleString('vi-VN')} ₫)` });
  if (!r.kho_ok) alerts.push({ level: 'warn', text: r.kho_error });
  const k = (label, value, fmt) => ({ label, value: typeof value === 'number' ? r0(value) : value, ...(fmt ? { fmt } : {}) });
  // Số thô cho mục Nhận định của Dashboard Tổng: kỳ này và kỳ liền trước cùng độ dài (kỳ trước chưa có giá vốn vì KIỂM KHO CN chỉ trả N ngày gần nhất; Kho Tổng không có doanh thu kỳ trước).
  // Kỳ trước chỉ cần doanh thu, chi phí và lương: 2 truy vấn gọn thay vì chạy lại cả buildReport (8 truy vấn).
  const plist = (ids.length ? ids : [0]).join(','), pfrom = addDays(from, -days), pto = addDays(from, -1), inCats = [...VAR_CATS, ...OP_CATS].map(c => "'" + c + "'").join(',');
  const [prevRev, prevExp] = await Promise.all([q(`select branch_id b, sum(cash + transfer) v from tc_revenue where branch_id in (${plist}) and date between ? and ? ${SINCE('tc_revenue')} group by branch_id`, pfrom, pto),
    q(`select branch_id b, sum(amount) a, sum(case when cat = 'Lương & phụ cấp' then amount else 0 end) l from tc_expenses where branch_id in (${plist}) and date between ? and ? ${SINCE('tc_expenses')} and cat in (${inCats}) group by branch_id`, pfrom, pto)]);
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
