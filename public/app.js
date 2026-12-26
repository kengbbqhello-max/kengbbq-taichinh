// TÀI CHÍNH (Kẻng BBQ): thu chi tiền mặt/chuyển khoản, tài khoản chi tiêu, báo cáo lãi gộp, lãi ròng, tồn kho. Dùng chung bộ style của Kẻng.
import { $, $$, api, post, esc, vnd, today, addDays, dmy, dmyFull, dow, toast, safe, modal, confirmBox, ic, gi, initials, download, XLSX_T, swrGet, clearSwrCache, clearAllClientCache, setSwrUser, onMutate, bindNavPrefetch } from '/core.js';

const xlsx = async (file, sheets) => { const { buildXlsx } = await import('/xlsx-lite.js'); download(new Blob([buildXlsx(sheets)], { type: XLSX_T }), file); };

const me = { user: null, chain: false, acc: false, leader: false, demo: false, cats: [], chitieu: [], nap: '', mua: [], op: [], methods: {}, branches: [] };
const multi = () => me.branches.length > 1 && (me.acc || !me.user.branch_id);
const canWrite = () => !!me.user.branch_id || me.acc;
const canCb = () => !me.leader;
const pickSel = (id = 'b', label = 'Chi nhánh', skip = 0) => {
  if (!me.chain && !me.acc) return '';
  const cur = localStorage.getItem('nv-branch') || '';
  return `<p><label for="${id}">${label}</label><select id="${id}">${me.branches.filter(b => b.id !== skip).map(b => `<option value="${b.id}" ${String(b.id) === cur ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></p>`;
};
const viewOnly = () => canWrite() ? '' : `<div class="notice">${ic('alert')} Tài khoản tổng chỉ xem. Muốn nhập số liệu, hãy đăng nhập tài khoản của chi nhánh.</div>`;
const PERIODS = { 7: '7 ngày gần nhất', 30: '30 ngày gần nhất', 90: '90 ngày gần nhất', thang: 'Tháng này' };
let per = localStorage.getItem('tc-period') || '7'; if (!PERIODS[per]) per = '7';
const perSelect = () => `<select id="per" aria-label="Kỳ báo cáo">${Object.entries(PERIODS).map(([k, l]) => `<option value="${k}" ${k === per ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
const bindPer = (el, redraw) => $('#per', el).onchange = e => { per = e.target.value; localStorage.setItem('tc-period', per); redraw(); };
const v = x => x == null ? '<span class="muted">Chưa có</span>' : `<span class="${x < 0 ? 'neg' : ''}">${vnd(x)}</span>`;
const svnd = n => (n > 0 ? '+' : n < 0 ? '−' : '') + vnd(Math.abs(n || 0));
const pc = x => x == null ? '<span class="muted">Chưa có</span>' : `<span class="${x < 0 ? 'neg' : ''}">${x.toLocaleString('vi-VN')}%</span>`;
const hm = ts => new Date(ts).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const sheet = (name, cols, rows) => ({ name, columns: cols.map(([label, type]) => ({ label, type })), header: cols.map(c => c[0]), rows });
// ô nhập tiền: gõ số, tự chèn dấu chấm ngăn cách hàng nghìn
const mny = (id, label, ph = '0') => `<p><label for="${id}">${label}</label><input id="${id}" class="mny" inputmode="numeric" autocomplete="off" placeholder="${ph}"></p>`;
const bindMoney = root => $$('.mny', root).forEach(i => i.oninput = () => { const d = i.value.replace(/\D/g, ''); i.value = d ? Number(d).toLocaleString('vi-VN') : ''; });
const mv = el => Number(String(el.value).replace(/\D/g, '')) || 0;
const setMny = (el, n) => (el.value = n ? Number(n).toLocaleString('vi-VN') : '');
const smny = (id, label, ph = '0') => `<p><label for="${id}">${label}</label><input id="${id}" class="smny" inputmode="text" autocomplete="off" placeholder="${ph}"></p>`;
const bindSignedMoney = root => $$('.smny', root).forEach(i => i.oninput = () => { const neg = /^\s*-/.test(i.value), d = i.value.replace(/\D/g, ''); i.value = d ? (neg ? '-' : '') + Number(d).toLocaleString('vi-VN') : (neg ? '-' : ''); });
const smv = el => { const neg = /^\s*-/.test(el.value), d = el.value.replace(/\D/g, ''); return d ? (neg ? -1 : 1) * Number(d) : 0; };
const setSmny = (el, n) => { el.value = n ? (n < 0 ? '-' : '') + Math.abs(Number(n)).toLocaleString('vi-VN') : '0'; };
const dateInput = (id, val = today()) => `<p><label for="${id}">Ngày</label><input id="${id}" type="date" value="${val}" max="${today()}" min="${addDays(today(), -62)}" required></p>`;
const accNone = '<div class="card empty">Bạn chưa được phân quyền chi nhánh nào. Hãy liên hệ quản lý chuỗi (TỔNG).</div>';
const noBranch = '<div class="card empty">Chưa có chi nhánh nào. Hãy tạo chi nhánh ở KẺNG BBQ TỔNG.</div>';

// biểu đồ cột chồng: doanh thu theo ngày, tách tiền mặt / chuyển khoản
function revChart(r) {
  const dates = []; for (let d = r.from; d <= r.to; d = addDays(d, 1)) dates.push(d);
  const m = new Map(r.days.map(x => [x.date, x])), data = dates.map(d => ({ d, c: m.get(d)?.cash || 0, t: m.get(d)?.transfer || 0 })), max = Math.max(1, ...data.map(x => x.c + x.t));
  const W = 640, H = 190, pad = 28, bw = (W - pad) / data.length, gap = Math.min(6, bw * .25);
  const bars = data.map((x, i) => { const hc = (H - 30) * x.c / max, ht = (H - 30) * x.t / max, X = pad + i * bw + gap / 2, w = bw - gap;
    return `<g><title>${dmy(x.d)}: tiền mặt ${vnd(x.c)}, chuyển khoản ${vnd(x.t)}</title><rect x="${X}" y="${H - 20 - hc - ht}" width="${w}" height="${ht}" rx="3" fill="#12315f"/><rect x="${X}" y="${H - 20 - hc}" width="${w}" height="${hc}" rx="3" fill="#6fa8e0"/>${data.length <= 14 || i % Math.ceil(data.length / 10) === 0 ? `<text x="${X + w / 2}" y="${H - 5}" font-size="10" text-anchor="middle" fill="#5d7899">${dmy(x.d)}</text>` : ''}</g>`; }).join('');
  return `<div class="chart-wrap"><svg class="bars" viewBox="0 0 ${W} ${H}" role="img" aria-label="Doanh thu theo ngày"><line x1="${pad}" x2="${W}" y1="${H - 20}" y2="${H - 20}" stroke="#d3e2f3"/><text x="0" y="12" font-size="10" fill="#5d7899">${(max / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}tr</text>${bars}</svg></div>
    <div class="legend"><span><i style="background:#6fa8e0"></i>Tiền mặt</span><span><i style="background:#12315f"></i>Chuyển khoản</span></div>`;
}

// ================= TỔNG QUAN =================
// Hiện ngay số lần trước, rồi vẽ lại bằng số mới. painting đổi khi người dùng chuyển trang để số cũ không đè trang khác.
let painting = 0;
const reportMem = new Map(), reportInflight = new Map(), cbReportMem = new Map(); // nhớ 30s trong RAM khi chuyển qua lại Tổng quan <-> Báo cáo
const clearReportMem = () => { reportMem.clear(); reportInflight.clear(); cbReportMem.clear(); };
onMutate(clearReportMem);
async function withReport(el, paint, signal) {
  const url = '/api/report?period=' + per, br = localStorage.getItem('nv-branch') || '', memKey = `${me.user.id}:${br}:${per}`, n = ++painting;
  const hit = reportMem.get(memKey);
  if (hit && Date.now() - hit.at < 30_000) { paint(hit.data); return; }
  const r = await swrGet(url, {
    freshMs: 10_000, signal,
    onData: (data, stale) => {
      if (n !== painting) return;
      if (!stale) reportMem.set(memKey, { at: Date.now(), data });
      paint(data);
      if (stale) el.insertAdjacentHTML('afterbegin', '<div class="notice">Đang cập nhật số liệu…</div>');
    },
  });
  if (n !== painting) return;
  reportMem.set(memKey, { at: Date.now(), data: r });
}
const tongQuan = (el, signal) => withReport(el, r => paintTongQuan(el, r), signal);
function paintTongQuan(el, r) {
  const t = r.total, tile = (icon, label, val, sub, cls = '') => `<div class="tile ${cls}"><div class="kh">${gi(icon)}<span>${label}</span></div><div class="big">${val}</div><div class="muted">${sub || '&nbsp;'}</div></div>`;
  const share = t.rev_cash + t.rev_transfer ? Math.round(t.rev_cash / (t.rev_cash + t.rev_transfer) * 100) : 0;
  el.innerHTML = `<div class="page-head"><div><h1>Tổng quan tài chính</h1><div class="upd">${dmyFull(r.from)} đến ${dmyFull(r.to)}</div></div><div class="row" style="flex:0 0 auto">${perSelect()}</div></div>${viewOnlyTong()}
    <div class="quick">${canWrite() ? `<button class="primary" data-q="rev">${ic('cash')} Nhập doanh thu</button>` : ''}<button class="primary" data-q="cost">${ic('receipt')} Nhập Chi Phí</button>${canWrite() ? `<button class="primary" data-q="spend">${ic('cart')} Nhập chi tiêu</button>` : ''}</div>
    ${!r.kho_ok ? `<div class="notice bad">${ic('alert')} ${esc(r.kho_error)}. Lãi gộp, lãi ròng và trị giá tồn kho chưa tính được cho đến khi kết nối lại.</div>` : ''}
    ${canWrite() && !r.days.some(d => d.date === r.today) ? `<div class="notice">${ic('alert')} Hôm nay chưa nhập doanh thu. <a href="#/doanh-thu">Nhập doanh thu</a></div>` : ''}
    <div class="kpis">${tile('cash', 'Doanh thu', vnd(t.revenue), `Tiền mặt ${share}% · chuyển khoản ${100 - share}%`, 'accent')}
      ${tile('table', 'Lãi gộp', v(t.gross), t.gross == null ? 'Cần dữ liệu kiểm kho' : `Biên ${pc(t.gross_pct)} · giá vốn ${vnd(t.cogs)}`)}
      ${tile('chart', 'Lãi ròng', v(t.net), t.net == null ? 'Cần dữ liệu kiểm kho' : `Biên ${pc(t.net_pct)} · chi phí ${vnd(t.op_total)}`, t.net != null && t.net < 0 ? 'warn' : '')}
      ${tile('box', 'Trị giá tồn kho', v(t.stock), 'Tự động theo kiểm kho')}
      ${tile('wallet', 'Tổng tiền quán', vnd(r.assets.cash + r.assets.bank), `Tiền mặt ${vnd(r.assets.cash)} · ngân hàng ${vnd(r.assets.bank)}`, r.assets.cash + r.assets.bank < 0 ? 'warn' : 'accent')}
      ${tile('wallet', 'TK chi tiêu', vnd(r.fund.balance), `Đã nạp ${vnd(r.fund.nap_total)}`, r.fund.balance < 5e6 ? 'warn' : '')}</div>
    <div class="grid2"><div class="card"><h2>${gi('cash')} Doanh thu theo ngày</h2>${revChart(r)}</div>
    <div class="card"><h2>${gi('cash')} Tiền mặt và chuyển khoản</h2><div class="split"><i style="width:${share}%;background:#6fa8e0"></i><i style="width:${100 - share}%;background:#12315f"></i></div>
      <ul class="list"><li><div><b>Tiền mặt</b></div><b>${vnd(t.rev_cash)}</b></li><li><div><b>Chuyển khoản</b></div><b>${vnd(t.rev_transfer)}</b></li><li><div><b>Chi tiền mặt</b></div><b>${vnd(t.out_cash)}</b></li><li><div><b>Chi chuyển khoản</b></div><b>${vnd(t.out_bank)}</b></li><li><div><b>Chi từ TK chi tiêu</b></div><b>${vnd(t.out_fund)}</b></li></ul></div></div>
    <div class="card"><h2>${gi('store')} Theo chi nhánh</h2><div class="table-wrap"><table><thead><tr><th>Chi nhánh</th><th class="num">Doanh thu</th><th class="num">Tiền mặt</th><th class="num">Chuyển khoản</th><th class="num">Lãi gộp</th><th class="num">Lãi ròng</th><th class="num">Trị giá tồn</th></tr></thead>
      <tbody>${[...r.cols, ...(r.cols.length > 1 ? [t] : [])].map(c => `<tr class="${c.id ? '' : 'sum'}"><td><b>${esc(c.name)}</b></td><td class="num">${vnd(c.revenue)}</td><td class="num">${vnd(c.rev_cash)}</td><td class="num">${vnd(c.rev_transfer)}</td><td class="num">${v(c.gross)}</td><td class="num">${v(c.net)}</td><td class="num">${v(c.stock)}</td></tr>`).join('') || `<tr><td colspan="7" class="empty">Chưa có chi nhánh.</td></tr>`}</tbody></table></div></div>`;
  bindPer(el, () => tongQuan(el)); $$('[data-q]', el).forEach(b => b.onclick = () => quick(b.dataset.q, () => tongQuan(el)));
}
const viewOnlyTong = () => me.chain ? '<div class="notice">Tài khoản tổng chỉ xem (và nạp tiền vào TK chi tiêu). Dùng ô "Chi nhánh" phía trên để xem từng chi nhánh hoặc cả chuỗi.</div>' : '';

// ================= BA FORM NHẬP (dùng cho trang riêng và 3 nút nhập nhanh ở Tổng quan) =================
// Mỗi hàm vẽ form vào host, gọi done() sau khi lưu.
async function revenueForm(host, done, preloaded = null) {
  const list = preloaded ?? await api(`/api/revenue?from=${addDays(today(), -29)}&to=${today()}`);
  host.innerHTML = `<form id="f"><div class="form-grid">${pickSel()}${dateInput('d')}${mny('c', 'Tiền mặt (₫)')}${mny('t', 'Chuyển khoản (₫)')}<p><label for="n">Ghi chú</label><input id="n" maxlength="300" placeholder="Ví dụ: cuối tuần đông khách"></p><p><button class="primary" style="width:100%">Lưu doanh thu</button></p></div><p class="muted" id="tot" style="margin:10px 0 0"></p><p class="muted" id="kn" hidden style="margin:6px 0 0">Kho Tổng: doanh thu bán hàng tự lấy từ trang Kho Tổng (chuyển khoản). Ở đây chỉ nhập doanh thu dịch vụ khác và bắt buộc ghi chú.</p></form>`;
  const f = $('#f', host); bindMoney(f);
  const upd = () => { $('#tot', f).textContent = `Tổng doanh thu ngày: ${vnd(mv($('#c', f)) + mv($('#t', f)))}`; }, fill = () => { const x = list.find(r => r.date === $('#d', f).value && (!$('#b', f) || String(r.branch_id) === $('#b', f).value)); setMny($('#c', f), x?.cash); setMny($('#t', f), x?.transfer); $('#n', f).value = x?.note || ''; upd(); };
  const isKho = () => $('#b', f)?.value === String(me.kho_id), kn = () => { $('#kn', f).hidden = !isKho(); $('#n', f).required = isKho(); };
  $('#d', f).onchange = fill; if ($('#b', f)) $('#b', f).onchange = () => { fill(); kn(); }; kn(); f.oninput = upd; fill();
  f.onsubmit = safe(async e => { e.preventDefault(); await post('/api/revenue', { branch_id: $('#b', f)?.value, date: $('#d', f).value, cash: mv($('#c', f)), transfer: mv($('#t', f)), note: $('#n', f).value }); clearReportMem(); toast('Đã lưu doanh thu'); done(); });
  return list;
}
function spendForm(host, done) { // chi tiêu = chi phí mua hàng, trừ vào TK chi tiêu
  host.innerHTML = `<form id="f"><div class="form-grid">${pickSel()}${dateInput('d')}<p><label for="k">Phân loại</label><select id="k">${me.chitieu.map(c => `<option>${esc(c)}</option>`).join('')}</select></p>${mny('a', 'Số tiền (₫)')}<p><label for="n">Mua gì</label><input id="n" maxlength="300" placeholder="Mua gì, ở đâu"></p><p><button class="primary" style="width:100%">Lưu chi tiêu</button></p></div>
    <p class="muted" style="margin:10px 0 0">Trừ vào tài khoản chi tiêu của chi nhánh. Chọn "Mua hàng nhập kho" thì không trừ vào lãi (giá vốn đã tính theo kiểm kho); các phân loại khác được trừ vào lãi.</p></form>`;
  const f = $('#f', host); bindMoney(f);
  f.onsubmit = safe(async e => { e.preventDefault(); await post('/api/expenses', { branch_id: $('#b', f)?.value, date: $('#d', f).value, cat: $('#k', f).value, amount: mv($('#a', f)), note: $('#n', f).value }); clearReportMem(); toast('Đã lưu chi tiêu'); done(); });
}
function costForm(host, done) { // chi phí: quản lý chi nhánh và tổng, trừ thẳng vào tổng tiền quán
  const optg = (label, list) => `<optgroup label="${label}">${list.map(c => `<option>${esc(c)}</option>`).join('')}</optgroup>`;
  host.innerHTML = `<form id="f"><div class="form-grid">${pickSel()}${dateInput('d')}
    <p><label for="k">Khoản chi phí</label><select id="k">${optg('Chi phí vận hành', me.op)}${optg('Chi phí mua hàng (biến đổi)', me.mua.filter(c => c !== me.nap))}</select></p>${mny('a', 'Số tiền (₫)')}
    <p><label for="m">Trả bằng</label><select id="m"><option value="tienmat">Tiền mặt</option><option value="chuyenkhoan">Chuyển khoản</option></select></p><p><label for="n">Ghi chú</label><input id="n" maxlength="300" placeholder="Nội dung khoản chi"></p><p><button class="primary" style="width:100%">Lưu chi phí</button></p></div>
    <p class="muted" style="margin:10px 0 0">Trừ thẳng vào tổng tiền quán (tiền mặt hoặc ngân hàng), không đi qua tài khoản chi tiêu.</p></form>`;
  const f = $('#f', host); bindMoney(f);
  f.onsubmit = safe(async e => { e.preventDefault(); await post('/api/costs', { branch_id: $('#b', f)?.value, date: $('#d', f).value, cat: $('#k', f).value, amount: mv($('#a', f)), method: $('#m', f).value, note: $('#n', f).value }); clearReportMem(); toast('Đã lưu chi phí'); done(); });
}
const quick = (kind, done) => { const t = { rev: ['Nhập doanh thu', revenueForm], spend: ['Nhập chi tiêu (trừ TK chi tiêu)', spendForm], cost: ['Nhập Chi Phí (trừ tiền quán)', costForm], nap: ['Nạp tiền chi tiêu (trừ ngân hàng quán)', napForm] }[kind], d = modal(`<h2>${t[0]}</h2><div id="h"></div><p style="margin:12px 0 0"><button type="button" data-close style="width:100%">Đóng</button></p>`);
  t[1]($('#h', d), () => { d.close(); done(); }); };

// ================= DOANH THU =================
async function doanhThu(el, signal) {
  const list = await api(`/api/revenue?from=${addDays(today(), -29)}&to=${today()}`, { signal }), sum = f => list.reduce((s, x) => s + x[f], 0);
  el.innerHTML = `<div class="page-head"><div><h1>Doanh thu</h1><div class="upd">Mỗi ngày nhập một lần, tách tiền mặt và chuyển khoản. Nhập lại cùng ngày sẽ ghi đè. Riêng Kho Tổng: doanh thu bán hàng tự lấy từ trang Kho Tổng (chuyển khoản); ở đây chỉ nhập doanh thu dịch vụ khác kèm ghi chú.</div></div></div>${viewOnly()}
    ${canWrite() ? '<div class="card" id="fh"></div>' : ''}
    <div class="card"><h2>${gi('cash')} 30 ngày gần nhất</h2>${list.length ? `<div class="table-wrap"><table><thead><tr><th>Ngày</th>${multi() ? '<th>Chi nhánh</th>' : ''}<th class="num">Tiền mặt</th><th class="num">Chuyển khoản</th><th class="num">Tổng</th><th>Ghi chú</th><th>Người nhập</th>${canWrite() ? '<th></th>' : ''}</tr></thead>
      <tbody>${list.map(x => `<tr><td>${dow(x.date)} ${dmyFull(x.date)}</td>${multi() ? `<td>${esc(x.branch)}</td>` : ''}<td class="num">${vnd(x.cash)}</td><td class="num">${vnd(x.transfer)}</td><td class="num"><b>${vnd(x.total)}</b></td><td>${esc(x.note)}</td><td>${esc(x.by_name || '')}</td>${canWrite() ? `<td><button class="icon-btn" data-x="${x.id}" aria-label="Xóa">${ic('trash')}</button></td>` : ''}</tr>`).join('')}
      <tr class="sum"><td>Cộng</td>${multi() ? '<td></td>' : ''}<td class="num">${vnd(sum('cash'))}</td><td class="num">${vnd(sum('transfer'))}</td><td class="num">${vnd(sum('total'))}</td><td colspan="${canWrite() ? 3 : 2}"></td></tr></tbody></table></div>` : '<p class="empty">Chưa có doanh thu nào.</p>'}</div>`;
  if (canWrite()) {
    revenueForm($('#fh', el), () => doanhThu(el), list);
    $$('[data-x]', el).forEach(b => b.onclick = safe(async () => { if (await confirmBox('Xóa doanh thu của ngày này?')) { await post(`/api/revenue/${b.dataset.x}/delete`); clearReportMem(); doanhThu(el); } }));
  }
}

// ================= CHI TIÊU (tài khoản chi tiêu: số dư, lịch sử, nạp tiền) =================
const fl = { from: '', to: '', user: '' };
function napForm(host, done) { // nạp tiền chi tiêu: trừ ngân hàng của quán, ghi là chi phí mua hàng "Nạp tiền chi tiêu"
  host.innerHTML = `<form id="f"><div class="form-grid">${pickSel('b', 'Ghi chi phí cho chi nhánh')}${dateInput('d')}${mny('a', 'Số tiền nạp (₫)')}<p><label for="n">Ghi chú</label><input id="n" maxlength="300" placeholder="Ví dụ: nạp đầu tuần"></p><p><button class="primary" style="width:100%">Nạp tiền</button></p></div>
    <p class="muted" style="margin:10px 0 0">Tiền trừ vào tài khoản ngân hàng của quán, đồng thời ghi vào Chi phí mua hàng với tên "${esc(me.nap)}".</p></form>`;
  const f = $('#f', host); bindMoney(f);
  f.onsubmit = safe(async e => { e.preventDefault(); await post('/api/fund/nap', { branch_id: $('#b', f)?.value, date: $('#d', f).value, amount: mv($('#a', f)), note: $('#n', f).value }); clearReportMem(); toast('Đã nạp tiền chi tiêu'); done(); });
}
async function chiTieu(el, signal) {
  if (!fl.from) { fl.from = addDays(today(), -29); fl.to = today(); }
  const d = await api(`/api/fund?from=${fl.from}&to=${fl.to}${fl.user ? '&user=' + fl.user : ''}`, { signal });
  el.innerHTML = `<div class="page-head"><div><h1>Chi tiêu</h1><div class="upd">Mỗi chi nhánh một tài khoản chi tiêu riêng: quán nạp tiền vào, leader và quản lý chi nhánh đó chi ra để mua hàng.</div></div>
      <div class="row" style="flex:0 0 auto">${canWrite() ? `<button class="primary" id="bs">${ic('cart')} Nhập chi tiêu</button>` : ''}${me.leader ? '' : `<button class="primary" id="bn">${ic('plus')} Nạp tiền chi tiêu</button>`}</div></div>${viewOnly()}
    <div class="kpis"><div class="tile ${d.balance < 5e6 ? 'warn' : 'accent'}"><div class="kh">${gi('wallet')}<span>Số dư hiện tại</span></div><div class="big">${vnd(d.balance)}</div><div class="muted">${d.by_branch.map(b => `${esc(b.name)}: ${vnd(b.balance)}`).join('<br>')}</div></div>
      ${me.leader ? '' : `<div class="tile"><div class="kh">${gi('up')}<span>Tổng đã nạp</span></div><div class="big">${vnd(d.nap_total)}</div></div><div class="tile"><div class="kh">${gi('down')}<span>Tổng đã chi</span></div><div class="big">${vnd(d.spent_total)}</div></div>`}</div>
    <div class="card"><h2>${gi('table')} Lịch sử chi tiêu</h2>
      <div class="toolbar"><label>Từ <input type="date" id="ff" value="${fl.from}" max="${today()}"></label><label>đến <input type="date" id="ft" value="${fl.to}" max="${today()}"></label>
        ${`<label>Người chi <select id="fu"><option value="">Tất cả</option>${d.people.map(p => `<option value="${p.id}" ${String(p.id) === fl.user ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>`}
        <span class="muted">Đã chi ${vnd(d.sum_chi)}${me.leader ? '' : ` · đã nạp ${vnd(d.sum_nap)}`}</span></div>
      ${d.rows.length ? `<div class="table-wrap"><table><thead><tr><th>Ngày</th><th>Loại</th><th>Chi nhánh</th><th>Nội dung</th><th class="num">Số tiền</th><th>Người nhập</th><th></th></tr></thead><tbody>${d.rows.map(x => {
        const del = x.kind === 'nap' ? !me.leader && (me.chain || x.user_id === me.user.id) : canWrite() && (!me.leader || x.user_id === me.user.id);
        return `<tr><td>${dmyFull(x.date)} <span class="muted">${hm(x.created_at)}</span></td><td><span class="badge ${x.kind === 'nap' ? 'ok' : 'warn'}">${x.kind === 'nap' ? 'Nạp' : 'Chi'}</span></td><td>${esc(x.branch)}</td><td>${x.kind === 'nap' ? esc(x.note || 'Nạp tiền chi tiêu') : esc(x.cat)}${x.note ? ' · ' + esc(x.note) : ''}</td>
          <td class="num ${x.amount < 0 ? 'neg' : 'pos'}"><b>${x.amount < 0 ? '−' : '+'} ${vnd(Math.abs(x.amount))}</b></td><td>${esc(x.by_name || '')}</td><td>${del ? `<button class="icon-btn" data-x="${x.id}" data-k="${x.kind}" aria-label="Xóa">${ic('trash')}</button>` : ''}</td></tr>`; }).join('')}</tbody></table></div>` : '<p class="empty">Không có giao dịch nào trong bộ lọc này.</p>'}</div>`;
  const again = () => chiTieu(el);
  $('#ff', el).onchange = e => { fl.from = e.target.value || fl.from; again(); }; $('#ft', el).onchange = e => { fl.to = e.target.value || fl.to; again(); }; if ($('#fu', el)) $('#fu', el).onchange = e => { fl.user = e.target.value; again(); };
  $('#bs', el)?.addEventListener('click', () => quick('spend', again)); $('#bn', el)?.addEventListener('click', () => quick('nap', again));
  $$('[data-x]', el).forEach(b => b.onclick = safe(async () => { if (await confirmBox(b.dataset.k === 'nap' ? 'Xóa lần nạp này? Khoản chi phí "Nạp tiền chi tiêu" tương ứng cũng bị xóa.' : 'Xóa khoản chi tiêu này? Tiền trả lại tài khoản chi tiêu.')) { await post(`/api/${b.dataset.k === 'nap' ? 'fund' : 'expenses'}/${b.dataset.x}/delete`); clearReportMem(); again(); } }));
}

// ================= CHI PHÍ (trừ thẳng vào tổng tiền quán) =================
async function chiPhi(el, signal) {
  const list = await api(`/api/expenses?type=chiphi&from=${addDays(today(), -29)}&to=${today()}`, { signal }), isMua = c => me.mua.includes(c), tot = f => list.filter(x => f(x.cat)).reduce((s, x) => s + x.amount, 0), canEdit = canWrite() || me.chain;
  el.innerHTML = `<div class="page-head"><div><h1>Chi phí</h1><div class="upd">Chỉ quản lý chi nhánh và quản lý chuỗi nhập, sửa. Tiền trừ thẳng vào tổng tiền quán.</div></div></div>
    <div class="kpis"><div class="tile"><div class="kh">${gi('cart')}<span>Chi phí mua hàng (biến đổi)</span></div><div class="big">${vnd(tot(isMua))}</div><div class="muted">30 ngày gần nhất</div></div>
      <div class="tile"><div class="kh">${gi('home')}<span>Chi phí vận hành</span></div><div class="big">${vnd(tot(c => !isMua(c)))}</div><div class="muted">mặt bằng, điện nước, lương…</div></div></div>
    <div class="card" id="fh"></div>
    <div class="card"><h2>${gi('receipt')} 30 ngày gần nhất</h2>${list.length ? `<div class="table-wrap"><table><thead><tr><th>Ngày</th>${multi() ? '<th>Chi nhánh</th>' : ''}<th>Nhóm</th><th>Khoản</th><th>Trả bằng</th><th class="num">Số tiền</th><th>Ghi chú</th><th>Người nhập</th><th></th></tr></thead>
      <tbody>${list.map(x => `<tr><td>${dmyFull(x.date)}</td>${multi() ? `<td>${esc(x.branch)}</td>` : ''}<td><span class="badge ${isMua(x.cat) ? 'warn' : ''}">${isMua(x.cat) ? 'Mua hàng' : 'Vận hành'}</span></td><td>${esc(x.cat)}</td><td>${esc(x.method_label)}</td><td class="num"><b>${vnd(x.amount)}</b></td><td>${esc(x.note)}</td><td>${esc(x.by_name || '')}</td><td>${x.cat === me.nap ? '' : `<button class="icon-btn" data-x="${x.id}" aria-label="Xóa">${ic('trash')}</button>`}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">Chưa có khoản chi phí nào.</p>'}</div>`;
  if (canEdit) costForm($('#fh', el), () => chiPhi(el));
  $$('[data-x]', el).forEach(b => b.onclick = safe(async () => { if (await confirmBox('Xóa khoản chi phí này?')) { await post(`/api/expenses/${b.dataset.x}/delete`); clearReportMem(); chiPhi(el); } }));
}

// ================= TIỀN MẶT & CHUYỂN KHOẢN (TỔNG, Kế Toán & Quản lý chi nhánh) =================
const CB_PERIODS = [['all', 'Lũy kế'], ['today', 'Hôm nay'], ['7', '7 ngày gần nhất'], ['thang', 'Tháng này'], ['custom', 'Tùy chọn ngày']];
const CB_PERIOD_SET = new Set(CB_PERIODS.map(x => x[0]));
const cbFl = { period: localStorage.getItem('tc-cb-period') || 'all', from: '', to: '', channel: '', kind: '', sub: 'tx' };
if (!CB_PERIOD_SET.has(cbFl.period)) cbFl.period = 'all';
const CB_CH = { tienmat: 'TM', chuyenkhoan: 'CK' };
const CB_CH_FULL = { tienmat: 'Tiền mặt', chuyenkhoan: 'Chuyển khoản' };
const CB_KIND = { nap: 'Chuyển vào', rut: 'Chuyển ra', dieuchinh: 'Điều chỉnh' };
const CB_ACT = { edit: 'Sửa phiếu', delete: 'Xóa phiếu', reconcile_bal: 'Điều chỉnh số dư' };
const splitPct = (a, b) => { const pA = Math.max(0, a || 0), pB = Math.max(0, b || 0), t = pA + pB; return t ? Math.round(pA / t * 100) : 50; };
const diffTag = n => n ? ` <small class="${n > 0 ? 'plus' : 'minus'}">(${svnd(n)})</small>` : '';
function cbRange() {
  const t = today();
  if (cbFl.period === 'all') return { mode: 'all' };
  if (cbFl.period === 'today') return { from: t, to: t };
  if (cbFl.period === 'custom') {
    if (!cbFl.from) cbFl.from = addDays(t, -6);
    if (!cbFl.to) cbFl.to = t;
    return { from: cbFl.from, to: cbFl.to };
  }
  const from = cbFl.period === 'thang' ? t.slice(0, 8) + '01' : addDays(t, -((Number(cbFl.period) || 7) - 1));
  return { from, to: t };
}

function cbLogHtml(log) {
  const list = log.filter(l => l.action !== 'reconcile_row');
  if (!list.length) return '<p class="empty">Chưa có lịch sử.</p>';
  const detail = l => {
    if (l.action === 'reconcile_bal') return `${CB_CH_FULL[l.channel] || l.channel}: ${vnd(l.old_amount)} → <b>${vnd(l.new_amount)}</b>${l.diff ? ` <span class="${l.diff > 0 ? 'plus' : 'minus'}">(${svnd(l.diff)})</span>` : ''}`;
    if (l.action === 'delete') return `${CB_KIND[l.old_kind] || l.old_kind} · ${CB_CH[l.old_channel || l.channel] || ''} (${dmyFull(l.old_date || '')}): ${vnd(Math.abs(l.old_amount || 0))}`;
    return `${CB_KIND[l.old_kind] || ''} ${vnd(l.old_amount)} → <b>${CB_KIND[l.new_kind] || ''} ${vnd(l.new_amount)}</b>`;
  };
  return `<div class="table-wrap"><table><thead><tr><th>Lúc</th>${multi() ? '<th>Cơ sở</th>' : ''}<th>Thao tác</th><th>Chi tiết</th><th>Lý do</th></tr></thead>
    <tbody>${list.map(l => `<tr><td>${dmyFull(l.at.slice(0, 10))} ${hm(l.at)}</td>${multi() ? `<td>${esc(l.branch || '')}</td>` : ''}<td><b>${esc(CB_ACT[l.action] || l.action)}</b></td><td>${detail(l)}</td><td>${esc(l.reason || '')}${l.by_name ? `<div class="muted" style="font-size:.78rem">${esc(l.by_name)}</div>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
}

function openCbSwap(done) {
  const d = modal(`<h2>Chuyển TM ↔ CK</h2><form id="f"><div class="form-grid">
    ${pickSel()}${dateInput('d')}
    <p><label for="k">Chiều chuyển</label><select id="k"><option value="tm_sang_ck">Chuyển TM → CK</option><option value="ck_sang_tm">Chuyển CK → TM</option></select></p>
    ${mny('a', 'Số tiền (₫)')}
    <p><label for="n">Ghi chú</label><input id="n" maxlength="300"></p>
    </div><div class="row" style="margin-top:16px"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
  const f = $('#f', d); bindMoney(f);
  f.onsubmit = safe(async e => {
    e.preventDefault();
    await post('/api/cashbank', { branch_id: Number($('#b', f)?.value || me.branches[0]?.id), date: $('#d', f).value, kind: $('#k', f).value, amount: mv($('#a', f)), note: $('#n', f).value });
    clearReportMem(); d.close(); toast('Đã lưu'); done();
  });
}

function openCbAdjustBal(data, done) {
  const d = modal(`<h2>Điều chỉnh số dư</h2><form id="f"><div class="form-grid">
    ${pickSel()}
    <p><label for="ch">Hình thức</label><select id="ch"><option value="tienmat">Tiền mặt</option><option value="chuyenkhoan">Chuyển khoản</option></select></p>
    ${dateInput('d')}</div>
    <div id="pv" class="cb-preview"></div>
    <div class="form-grid" style="margin-top:12px">${smny('act', 'Số dư thực tế (₫)')}
    <p><label for="r" id="rl">Lý do</label><input id="r" maxlength="300"></p></div>
    <div class="row" style="margin-top:16px"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
  const f = $('#f', d); bindSignedMoney(f);
  const brId = () => Number($('#b', f)?.value || me.branches[0]?.id);
  const infoOf = () => {
    const x = data.by_branch[brId()] || { main_cash: 0, main_bank: 0, cb_cash: 0, cb_bank: 0, adj_cash: 0, adj_bank: 0 };
    return $('#ch', f).value === 'tienmat'
      ? { main: x.main_cash, adj: x.adj_cash }
      : { main: x.main_bank, adj: x.adj_bank };
  };
  const renderPv = () => {
    const inf = infoOf(), act = smv($('#act', f)), diff = act - inf.adj;
    $('#pv', f).innerHTML = `<div><span class="muted">Doanh thu</span><b>${vnd(inf.main)}</b></div>
      <div><span class="muted">Số dư lũy kế hiện tại</span><b>${vnd(inf.adj)}</b></div>
      <div class="cb-diff"><span>Chênh lệch</span><b class="${diff > 0 ? 'plus' : diff < 0 ? 'minus' : 'pos'}">${svnd(diff)}</b></div>`;
    $('#r', f).required = diff !== 0;
  };
  const syncActual = () => { setSmny($('#act', f), infoOf().adj); renderPv(); };
  if ($('#b', f)) $('#b', f).onchange = syncActual; $('#ch', f).onchange = syncActual; $('#act', f).addEventListener('input', renderPv); syncActual();
  f.onsubmit = safe(async e => {
    e.preventDefault();
    await post('/api/cashbank/reconcile-balance', { branch_id: brId(), date: $('#d', f).value, channel: $('#ch', f).value, actual_balance: smv($('#act', f)), reason: $('#r', f).value });
    clearReportMem(); d.close(); toast('Đã cập nhật'); done();
  });
}

function openCbAdjustRow(row, done) {
  const isAdj = row.kind === 'dieuchinh';
  const d = modal(`<h2>Sửa phiếu #${row.id}</h2>${row.pair_id ? '<p class="muted" style="margin:0 0 10px">Phiếu chuyển quỹ gồm 2 vế ghép cặp — sửa phiếu này sẽ tự đồng bộ vế đối ứng.</p>' : ''}<form id="f"><div class="form-grid">
    ${dateInput('d', row.date)}
    <p><label for="ch">Hình thức</label><select id="ch"><option value="tienmat" ${row.channel === 'tienmat' ? 'selected' : ''}>Tiền mặt</option><option value="chuyenkhoan" ${row.channel === 'chuyenkhoan' ? 'selected' : ''}>Chuyển khoản</option></select></p>
    <p><label for="k">Loại</label><select id="k">${isAdj ? '<option value="dieuchinh" selected>Điều chỉnh</option>' : `<option value="nap" ${row.kind === 'nap' ? 'selected' : ''}>Chuyển vào (+)</option><option value="rut" ${row.kind === 'rut' ? 'selected' : ''}>Chuyển ra (−)</option>`}</select></p>
    ${isAdj ? smny('a', 'Số tiền (₫)') : mny('a', 'Số tiền (₫)')}
    <p><label for="n">Ghi chú</label><input id="n" maxlength="300" value="${esc(row.note || '')}"></p>
    <p><label for="r">Lý do sửa</label><input id="r" maxlength="300" required></p>
    </div><div class="row" style="margin-top:16px"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
  const f = $('#f', d);
  if (isAdj) { bindSignedMoney(f); setSmny($('#a', f), row.amount); } else { bindMoney(f); setMny($('#a', f), row.amount); }
  f.onsubmit = safe(async e => {
    e.preventDefault();
    await post(`/api/cashbank/${row.id}/adjust`, { date: $('#d', f).value, channel: $('#ch', f).value, kind: $('#k', f).value, amount: isAdj ? smv($('#a', f)) : mv($('#a', f)), note: $('#n', f).value, reason: $('#r', f).value });
    clearReportMem(); d.close(); toast('Đã cập nhật'); done();
  });
}

async function tienMatCk(el, signal) {
  const rng = cbRange();
  const qs = new URLSearchParams(rng.mode === 'all' ? { mode: 'all' } : { from: rng.from, to: rng.to });
  if (cbFl.channel) qs.set('channel', cbFl.channel);
  if (cbFl.kind) qs.set('kind', cbFl.kind);
  const d = await api('/api/cashbank?' + qs.toString(), { signal }), s = d.summary;
  const isAll = d.mode === 'all';
  const mCash = isAll ? s.main_cash : s.period_main_cash;
  const mBank = isAll ? s.main_bank : s.period_main_bank;
  const mTot = isAll ? s.main_total : s.period_main_total;
  const aCash = isAll ? s.adj_cash : s.period_adj_cash_bal;
  const aBank = isAll ? s.adj_bank : s.period_adj_bank_bal;
  const aTot = isAll ? s.adj_total : s.period_adj_total;
  const dCash = isAll ? s.cb_delta_cash : s.period_cb_cash;
  const dBank = isAll ? s.cb_delta_bank : s.period_cb_bank;
  const dTot = isAll ? s.cb_delta_total : s.period_cb_total;
  const pM = splitPct(mCash, mBank), pS = splitPct(aCash, aBank);
  const swapTot = s.period_swap_total ?? ((s.period_nap_cash || 0) + (s.period_nap_bank || 0)), adjTot = (s.period_adj_cash || 0) + (s.period_adj_bank || 0);
  const logList = d.log.filter(l => l.action !== 'reconcile_row');
  const kindCls = k => k === 'nap' ? 'ok' : k === 'rut' ? 'bad' : 'warn';
  const cbPerSel = `<select id="cbPer" aria-label="Kỳ lọc">${CB_PERIODS.map(([k, l]) => `<option value="${k}" ${k === cbFl.period ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const rangeLabel = isAll ? `Lũy kế đến ${dmyFull(d.to)}` : (d.from === d.to ? dmyFull(d.to) : `${dmyFull(d.from)} đến ${dmyFull(d.to)}`);
  el.innerHTML = `<div class="page-head"><div><h1>Tiền mặt & Chuyển khoản</h1><div class="upd">${rangeLabel}</div></div><div class="row cb-actions" style="flex:0 0 auto">${cbPerSel}<button id="btnAdjBal">Điều chỉnh số dư</button><button class="primary" id="btnSwapCb">${ic('arrow')} Chuyển TM ↔ CK</button></div></div>
    ${cbFl.period === 'custom' ? `<div class="cb-dates"><label>Từ <input id="ff" type="date" value="${d.from}" max="${today()}"></label><label>Đến <input id="ft" type="date" value="${d.to}" max="${today()}"></label></div>` : ''}
    ${d.kho_warn ? `<div class="notice bad">${ic('alert')} ${esc(d.kho_warn)}</div>` : ''}
    <div class="cb-pair">
      <div class="card">
        <div class="cb-head"><h2>${gi('cash')} Doanh thu</h2><span class="muted">TM ${pM}% · CK ${100 - pM}%</span></div>
        <div class="split"><i style="width:${pM}%;background:#6fa8e0"></i><i style="width:${100 - pM}%;background:#12315f"></i></div>
        <ul class="list">
          <li><div><b>Tiền mặt</b></div><b>${v(mCash)}</b></li>
          <li><div><b>Chuyển khoản</b></div><b>${v(mBank)}</b></li>
          <li><div class="muted">Thu (TM / CK)</div><span>${vnd(s.main_rev_cash)} / ${vnd(s.main_rev_bank)}</span></li>
          <li><div class="muted">Chi (TM / CK)</div><span>${vnd(s.main_out_cash)} / ${vnd(s.main_out_bank)}</span></li>
          <li><div class="muted">Chi từ TK chi tiêu</div><span>${vnd(s.main_out_fund)}</span></li>
          <li class="sum"><div><b>Tổng cộng</b></div><b>${v(mTot)}</b></li>
        </ul>
      </div>
      <div class="card cb-actual">
        <div class="cb-head"><h2>${gi('wallet')} Thực tế</h2><span class="muted">TM ${pS}% · CK ${100 - pS}%</span></div>
        <div class="split"><i style="width:${pS}%;background:#6fa8e0"></i><i style="width:${100 - pS}%;background:#12315f"></i></div>
        <ul class="list">
          <li><div><b>Tiền mặt</b></div><b>${v(aCash)}${diffTag(dCash)}</b></li>
          <li><div><b>Chuyển khoản</b></div><b>${v(aBank)}${diffTag(dBank)}</b></li>
          <li><div class="muted">Chuyển TM ↔ CK</div><span>${vnd(swapTot)}</span></li>
          <li><div class="muted">Điều chỉnh</div><span>${svnd(adjTot)}</span></li>
          <li class="sum"><div><b>Tổng cộng</b></div><b>${v(aTot)}${diffTag(dTot)}</b></li>
        </ul>
      </div>
    </div>
    <div class="card">
      <div class="cb-bar">
        <div class="tabs" style="margin:0"><button data-sub="tx" class="${cbFl.sub === 'tx' ? 'on' : ''}">Phiếu (${d.rows.length})</button><button data-sub="log" class="${cbFl.sub === 'log' ? 'on' : ''}">Lịch sử (${logList.length})</button></div>
        ${cbFl.sub === 'tx' ? `<div class="toolbar" style="margin:0">
          <select id="fch" aria-label="Kênh"><option value="">Tất cả kênh</option><option value="tienmat" ${cbFl.channel === 'tienmat' ? 'selected' : ''}>Tiền mặt</option><option value="chuyenkhoan" ${cbFl.channel === 'chuyenkhoan' ? 'selected' : ''}>Chuyển khoản</option></select>
          <select id="fk" aria-label="Loại"><option value="">Tất cả loại</option><option value="chuyen" ${cbFl.kind === 'chuyen' ? 'selected' : ''}>Chuyển quỹ</option><option value="dieuchinh" ${cbFl.kind === 'dieuchinh' ? 'selected' : ''}>Điều chỉnh</option></select></div>` : ''}
      </div>
      ${cbFl.sub === 'tx' ? (d.rows.length ? `<div class="table-wrap"><table><thead><tr><th>Ngày</th>${multi() ? '<th>Cơ sở</th>' : ''}<th>Loại</th><th class="num">Số tiền</th><th>Ghi chú</th><th></th></tr></thead>
        <tbody>${d.rows.map(x => `<tr><td>${dmyFull(x.date)}</td>${multi() ? `<td>${esc(x.branch || '')}</td>` : ''}<td><span class="badge ${kindCls(x.kind)}">${esc(CB_KIND[x.kind] || x.kind)} · ${esc(CB_CH[x.channel] || x.channel)}</span></td>
          <td class="num"><span class="${x.delta >= 0 ? 'plus' : 'minus'}">${svnd(x.delta)}</span></td>
          <td>${esc(x.note || '')}${x.by_name ? `<div class="muted" style="font-size:.78rem">${esc(x.by_name)}${x.updated_at ? ' · Đã sửa' : ''}</div>` : ''}</td>
          <td class="num"><div class="row-act"><button class="icon-btn act-edit" data-adj="${x.id}" title="Sửa" aria-label="Sửa">${ic('pencil')}</button><button class="icon-btn" data-del="${x.id}" title="Xóa" aria-label="Xóa">${ic('trash')}</button></div></td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">Chưa có phiếu.</p>') : cbLogHtml(d.log)}
    </div>`;
  const again = () => tienMatCk(el);
  $('#cbPer', el).onchange = e => {
    cbFl.period = e.target.value;
    localStorage.setItem('tc-cb-period', cbFl.period);
    if (cbFl.period === 'custom' && (!cbFl.from || !cbFl.to)) { cbFl.from = d.from || addDays(today(), -6); cbFl.to = d.to || today(); }
    again();
  };
  if ($('#ff', el)) {
    $('#ff', el).onchange = e => { if (!e.target.value) return; cbFl.from = e.target.value; if (cbFl.from > cbFl.to) cbFl.to = cbFl.from; again(); };
    $('#ft', el).onchange = e => { if (!e.target.value) return; cbFl.to = e.target.value; if (cbFl.to < cbFl.from) cbFl.from = cbFl.to; again(); };
  }
  $('#btnSwapCb', el).onclick = () => openCbSwap(again);
  $('#btnAdjBal', el).onclick = () => openCbAdjustBal(d, again);
  $$('[data-sub]', el).forEach(b => b.onclick = () => { cbFl.sub = b.dataset.sub; again(); });
  if (cbFl.sub === 'tx') {
    $('#fch', el).onchange = e => { cbFl.channel = e.target.value; again(); };
    $('#fk', el).onchange = e => { cbFl.kind = e.target.value; again(); };
    $$('[data-adj]', el).forEach(b => b.onclick = () => { const row = d.rows.find(x => String(x.id) === b.dataset.adj); if (row) openCbAdjustRow(row, again); });
    $$('[data-del]', el).forEach(b => b.onclick = safe(async () => { const row = d.rows.find(x => String(x.id) === b.dataset.del); if (await confirmBox(row?.pair_id ? 'Xóa cả cặp phiếu chuyển quỹ này?' : 'Xóa phiếu này?')) { await post(`/api/cashbank/${b.dataset.del}/delete`, {}); clearReportMem(); toast('Đã xóa'); again(); } }));
  }
}

// ================= BÁO CÁO =================
let tab = 'kqkd';
const TABS = { kqkd: 'Kết quả kinh doanh', dongtien: 'Dòng tiền', taisan: 'Tài sản và tồn kho' };
const reportTabs = () => canCb() ? { ...TABS, tienmatck: 'Tiền mặt & CK' } : TABS;
// Mỗi báo cáo là một ma trận: cột là chi nhánh (+ Tổng), dòng có nhãn, kiểu (money | pct | sum | sub). Dùng chung cho màn hình và xuất Excel.
function cbReportTable(cbR) {
  const rows = [...cbR.cols, ...(cbR.cols.length > 1 ? [cbR.total] : [])];
  const subDiff = n => n ? `<div class="${n > 0 ? 'plus' : 'minus'}" style="font-size:.76rem">${svnd(n)}</div>` : '';
  return `<div class="table-wrap report-tbl cb-rep-tbl"><table><thead><tr><th>Cơ sở</th><th class="num">Tiền mặt (Doanh thu)</th><th class="num">Tiền mặt (Thực tế)</th><th class="num">CK (Doanh thu)</th><th class="num">CK (Thực tế)</th><th class="num">Tổng doanh thu</th><th class="num">Tổng thực tế</th></tr></thead>
    <tbody>${rows.map(c => `<tr class="${c.id ? '' : 'sum'}"><td><b>${esc(c.name)}</b></td>
      <td class="num muted">${v(c.main_cash)}</td>
      <td class="num"><b>${v(c.adj_cash)}</b>${subDiff(c.cb_cash)}</td>
      <td class="num muted">${v(c.main_bank)}</td>
      <td class="num"><b>${v(c.adj_bank)}</b>${subDiff(c.cb_bank)}</td>
      <td class="num muted">${v(c.main_total)}</td>
      <td class="num"><b>${v(c.adj_total)}</b>${subDiff(c.cb_total)}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">Chưa có dữ liệu.</td></tr>'}</tbody></table></div>`;
}
function cbExcelSheet(cbR) {
  const rows = [...cbR.cols, ...(cbR.cols.length > 1 ? [cbR.total] : [])];
  return sheet('Tiền mặt & CK', [
    ['Cơ sở', 'text'], ['Tiền mặt (Doanh thu)', 'money'], ['Tiền mặt (Thực tế)', 'money'],
    ['CK (Doanh thu)', 'money'], ['CK (Thực tế)', 'money'], ['Tổng doanh thu', 'money'], ['Tổng thực tế', 'money'],
  ], rows.map(c => [c.name, c.main_cash, c.adj_cash, c.main_bank, c.adj_bank, c.main_total, c.adj_total]));
}
function matrix(t, r) {
  const cols = [...r.cols, ...(r.cols.length > 1 ? [r.total] : [])], row = (label, f, kind = 'money') => ({ label, kind, vals: cols.map(f) }), subs = list => list.filter(o => cols.some(c => c.ops[o])).map(o => row(o, c => c.ops[o], 'sub'));
  if (t === 'kqkd') return { cols, rows: [row('Doanh thu bán hàng', c => c.revenue, 'sum'), row('Tiền mặt', c => c.rev_cash, 'sub'), row('Chuyển khoản', c => c.rev_transfer, 'sub'), ...(cols.some(c => c.rev_auto) ? [row('Trong đó từ Kho Tổng (tự lấy, chuyển khoản)', c => c.rev_auto, 'sub')] : []),
    row('Giá vốn hàng bán (theo kiểm kho)', c => c.cogs), row('Xuất dùng', c => c.cogs_used, 'sub'), row('Hàng hủy đã duyệt', c => c.cogs_waste, 'sub'), row('LÃI GỘP', c => c.gross, 'sum'), row('Biên lãi gộp', c => c.gross_pct, 'pct'),
    row('Chi phí mua hàng (biến đổi)', c => c.mua_total), ...subs(me.chitieu.slice(1)), row('Chi phí vận hành', c => c.van_total), ...subs(me.op), row('Tổng chi phí', c => c.op_total, 'sum'),
    row('LÃI RÒNG', c => c.net, 'sum'), row('Biên lãi ròng', c => c.net_pct, 'pct'), row('Theo dõi: Mua hàng nhập kho (không trừ vào lãi, giá vốn đã tính theo kiểm kho)', c => c.purchases, 'sub')] };
  if (t === 'dongtien') return { cols, rows: [row('Số dư đầu kỳ ghi sổ (tiền mặt + ngân hàng, nếu đã nhập)', c => c.open_cash + c.open_bank, 'sub'), row('Thu tiền mặt', c => c.rev_cash), row('Thu chuyển khoản', c => c.rev_transfer), row('TỔNG THU', c => c.revenue, 'sum'), row('Chi tiền mặt', c => c.out_cash), row('Chi chuyển khoản (gồm nạp tiền chi tiêu)', c => c.out_bank),
    row('TỔNG CHI', c => c.out_cash + c.out_bank, 'sum'), row('Trong đó: chi phí vận hành', c => c.van_total, 'sub'), row('Trong đó: chi phí mua hàng', c => c.out_cash + c.out_bank - c.van_total, 'sub'), row('Chênh lệch tiền mặt (thu − chi)', c => c.rev_cash - c.out_cash), row('Chênh lệch ngân hàng (thu − chi)', c => c.rev_transfer - c.out_bank),
    row('Theo dõi: chi từ TK chi tiêu (đã tính lúc nạp tiền)', c => c.out_fund, 'sub')] };
  return { cols, rows: [row('Trị giá tồn kho (giá nhập)', c => c.stock, 'sum'), row('Xuất dùng trong kỳ', c => c.cogs_used), row('Hàng hủy trong kỳ', c => c.cogs_waste)] };
}
const cellHtml = (x, kind) => kind === 'pct' ? pc(x) : v(x);
const table = (m, extra = '') => `<div class="table-wrap report-tbl"><table><thead><tr><th></th>${m.cols.map(c => `<th class="num">${esc(c.name)}</th>`).join('')}</tr></thead><tbody>${m.rows.map(r => `<tr class="${r.kind === 'sum' ? 'sum' : r.kind === 'sub' ? 'sub' : ''}"><td>${esc(r.label)}</td>${r.vals.map(x => `<td class="num">${cellHtml(x, r.kind)}</td>`).join('')}</tr>`).join('')}${extra}</tbody></table></div>`;

async function fetchCbReport(signal) {
  const rng = cbRange(), qs = new URLSearchParams(rng.mode === 'all' ? { mode: 'all' } : { from: rng.from, to: rng.to }).toString();
  const br = localStorage.getItem('nv-branch') || '', memKey = `${me.user.id}:${br}:${qs}`, hit = cbReportMem.get(memKey);
  if (hit && Date.now() - hit.at < 30_000) return hit.data;
  const data = await api('/api/cashbank/report?' + qs, { signal });
  cbReportMem.set(memKey, { at: Date.now(), data });
  return data;
}
const baoCao = (el, signal) => {
  if (!canCb() && tab === 'tienmatck') tab = 'kqkd';
  return withReport(el, async r => {
    if (tab === 'tienmatck' && canCb()) {
      const seq = painting;
      paintBaoCao(el, r, null, true);
      try { const cbR = await fetchCbReport(signal); if (seq === painting && tab === 'tienmatck') paintBaoCao(el, r, cbR, false); }
      catch (e) { if (seq === painting && tab === 'tienmatck' && e?.name !== 'AbortError') paintBaoCao(el, r, { error: e.message || 'Không tải được dữ liệu' }, false); }
    } else {
      paintBaoCao(el, r, null, false);
    }
  }, signal);
};
function paintBaoCao(el, r, cbR = null, cbLoading = false) {
  const tabs = reportTabs();
  if (!tabs[tab]) tab = 'kqkd';
  const isCbTab = tab === 'tienmatck', cbOk = isCbTab && cbR && !cbR.error;
  const m = isCbTab ? null : matrix(tab, r), t = r.total, a = r.assets;
  const cbRng = cbRange();
  const cbPerSel = `<select id="cbPer" aria-label="Kỳ lọc">${CB_PERIODS.map(([k, l]) => `<option value="${k}" ${k === cbFl.period ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const cbSub = cbR && !cbR.error
    ? (cbR.mode === 'all' ? `Lũy kế đến ${dmyFull(cbR.to)}` : (cbR.from === cbR.to ? dmyFull(cbR.to) : `${dmyFull(cbR.from)} đến ${dmyFull(cbR.to)}`))
    : (cbRng.mode === 'all' ? `Lũy kế đến ${dmyFull(today())}` : (cbRng.from === cbRng.to ? dmyFull(cbRng.to) : `${dmyFull(cbRng.from)} đến ${dmyFull(cbRng.to)}`));
  const body = tab === 'kqkd' ? `<div class="card"><h2>${gi('table')} Báo cáo kết quả kinh doanh</h2><p class="muted" style="margin-top:-4px">Doanh thu − giá vốn = lãi gộp; lãi gộp − chi phí vận hành = lãi ròng. Giá vốn tự lấy từ kiểm kho (xuất dùng + hàng hủy đã duyệt).</p>${table(m)}
      <p class="muted" style="margin:10px 0 0">Mua hàng nhập kho trong kỳ: <b>${vnd(t.purchases)}</b>. Khoản này không cộng vào chi phí vì đã tính vào giá vốn khi hàng được xuất dùng.</p></div>`
    : tab === 'dongtien' ? `<div class="card"><h2>${gi('cash')} Báo cáo dòng tiền</h2><p class="muted" style="margin-top:-4px">Theo ngày thực thu, thực chi. Tách tiền mặt, ngân hàng và tài khoản chi tiêu.</p>${table(m)}
      <ul class="list" style="margin-top:12px"><li><div><b>Đã nạp vào TK chi tiêu trong kỳ</b><div class="muted">trừ ngân hàng của quán, ghi là chi phí mua hàng</div></div><b>${vnd(r.fund.nap_period)}</b></li><li><div><b>Số dư TK chi tiêu hiện tại</b></div><b>${vnd(r.fund.balance)}</b></li></ul></div>`
    : isCbTab ? `<div class="card"><h2>${gi('wallet')} Tiền mặt & Chuyển khoản</h2>
      ${cbLoading ? '<p class="muted">Đang tải…</p>' : cbR?.error ? `<div class="notice bad">${ic('alert')} ${esc(cbR.error)}</div>` : `${cbR?.kho_warn ? `<div class="notice bad">${ic('alert')} ${esc(cbR.kho_warn)}</div>` : ''}${cbReportTable(cbR)}`}</div>`
    : `<div class="card"><h2>${gi('box')} Trị giá tồn kho (tự động theo kiểm kho chi nhánh)</h2>${table(m)}</div>
      ${r.debts ? `<div class="card"><h2>${gi('receipt')} Công nợ Kho Tổng (hiện tại, theo Kho Tổng)</h2><ul class="list"><li><div><b>Phải thu</b><div class="muted">khách còn nợ Kho</div></div><b>${vnd(r.debts.receivable)}</b></li><li><div><b>Phải trả</b><div class="muted">Kho còn nợ nhà cung cấp</div></div><b>${vnd(r.debts.payable)}</b></li><li class="sum"><div><b>Chênh lệch (phải thu − phải trả)</b></div><b>${v(r.debts.receivable - r.debts.payable)}</b></li></ul><p class="muted" style="margin:10px 0 0">Công nợ chưa cộng vào tổng tài sản bên dưới.</p></div>` : ''}
      <div class="card"><h2>${gi('cash')} Tài sản ghi nhận</h2><p class="muted" style="margin-top:-4px">Số dư đầu kỳ cộng các giao dịch từ ngày bắt đầu ghi sổ của từng chi nhánh${r.cols.some(c => !c.start_date) ? ' (chi nhánh chưa nhập số dư đầu kỳ thì tính từ 0)' : ''}.</p><ul class="list">
        <li class="sum"><div><b>Tổng tiền quán</b><div class="muted">tiền mặt + tiền ngân hàng, trừ dần theo chi phí</div></div><b>${v(a.cash + a.bank)}</b></li><li><div><b>Tiền mặt tại quán</b><div class="muted">thu tiền mặt − chi tiền mặt</div></div><b>${v(a.cash)}</b></li>
        <li><div><b>Tiền ngân hàng</b><div class="muted">thu chuyển khoản − chi chuyển khoản (gồm nạp tiền chi tiêu)</div></div><b>${v(a.bank)}</b></li>
        ${a.fund != null ? `<li><div><b>Tài khoản chi tiêu</b></div><b>${v(a.fund)}</b></li>` : ''}<li><div><b>Hàng tồn kho</b><div class="muted">theo giá nhập</div></div><b>${v(a.stock)}</b></li>
        <li class="sum"><div><b>Tổng tài sản ghi nhận</b></div><b>${a.stock == null ? '<span class="muted">Chưa có</span>' : vnd(a.cash + a.bank + (a.fund || 0) + a.stock)}</b></li></ul>
        ${r.debts ? '<p class="muted" style="margin:10px 0 0">Tiền bán hàng của Kho Tổng tính hoàn toàn là chuyển khoản, cộng vào tiền ngân hàng từ ngày bắt đầu ghi sổ của Kho (Kho Tổng chỉ cho xem tối đa 90 ngày gần nhất).</p>' : ''}</div>`;
  el.innerHTML = `<div class="page-head"><div><h1>Báo cáo tài chính</h1><div class="upd">${isCbTab ? cbSub : `${dmyFull(r.from)} đến ${dmyFull(r.to)}`}</div></div><div class="row" style="flex:0 0 auto">${isCbTab ? cbPerSel : perSelect()}<button id="xl" ${!(m || cbOk) ? 'disabled' : ''}>${ic('save')} Xuất Excel</button></div></div>
    ${isCbTab && cbFl.period === 'custom' ? `<div class="cb-dates"><label>Từ <input id="ff" type="date" value="${cbRng.from}" max="${today()}"></label><label>Đến <input id="ft" type="date" value="${cbRng.to}" max="${today()}"></label></div>` : ''}
    ${!isCbTab && !r.kho_ok ? `<div class="notice bad">${ic('alert')} ${esc(r.kho_error)}. Các dòng cần kiểm kho hiện "Chưa có".</div>` : ''}
    ${!isCbTab && r.adjustments.length ? `<div class="card"><h2>${gi('alert')} Điều chỉnh số dư đầu kỳ</h2>${logHtml(r.adjustments)}</div>` : ''}
    <div class="tabs">${Object.entries(tabs).map(([k, l]) => `<button data-t="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('')}</div>${body}`;
  const reloadCb = async () => {
    const seq = painting;
    paintBaoCao(el, r, null, true);
    try { const data = await fetchCbReport(); if (seq === painting && tab === 'tienmatck') paintBaoCao(el, r, data, false); }
    catch (e) { if (seq === painting && tab === 'tienmatck') paintBaoCao(el, r, { error: e.message || 'Không tải được dữ liệu' }, false); }
  };
  if (isCbTab) {
    $('#cbPer', el).onchange = e => {
      cbFl.period = e.target.value;
      localStorage.setItem('tc-cb-period', cbFl.period);
      if (cbFl.period === 'custom' && (!cbFl.from || !cbFl.to)) { cbFl.from = addDays(today(), -6); cbFl.to = today(); }
      reloadCb();
    };
    if ($('#ff', el)) {
      $('#ff', el).onchange = e => { if (!e.target.value) return; cbFl.from = e.target.value; if (cbFl.from > cbFl.to) cbFl.to = cbFl.from; reloadCb(); };
      $('#ft', el).onchange = e => { if (!e.target.value) return; cbFl.to = e.target.value; if (cbFl.to < cbFl.from) cbFl.from = cbFl.to; reloadCb(); };
    }
  } else {
    bindPer(el, () => baoCao(el));
  }
  $$('[data-t]', el).forEach(b => b.onclick = async () => {
    tab = b.dataset.t;
    if (tab === 'tienmatck' && canCb()) await reloadCb();
    else paintBaoCao(el, r, null, false);
  });
  $('#xl', el).onclick = () => {
    if (cbOk) {
      const suf = cbR.mode === 'all' ? `luy-ke-${cbR.to}` : (cbR.from === cbR.to ? cbR.to : `${cbR.from}_${cbR.to}`);
      return xlsx(`bao-cao-tienmatck-${suf}.xlsx`, [cbExcelSheet(cbR)]);
    }
    if (m) xlsx(`bao-cao-${tab}-${r.from}_${r.to}.xlsx`, [sheet(tabs[tab].slice(0, 30), [['Chỉ tiêu', 'text'], ...m.cols.map(c => [c.name, 'money'])], m.rows.map(x => [x.label, ...x.vals.map(n => n ?? '')]))]);
  };
}

// ================= SỐ DƯ ĐẦU KỲ (chỉ quản lý chuỗi nhập và sửa) =================
const logHtml = log => log.length ? `<div class="table-wrap"><table><thead><tr><th>Lúc</th><th>Mục</th><th>Trước</th><th>Sau</th><th>Lý do</th><th>Người sửa</th></tr></thead><tbody>${log.map(l => {
  const sd = (st, c, b, f) => st == null ? '<span class="muted">chưa có</span>' : `từ ${dmyFull(st)} · mặt ${vnd(c)} · NH ${vnd(b)} · quỹ ${vnd(f)}`;
  return `<tr><td>${dmyFull(l.at.slice(0, 10))} ${hm(l.at)}</td><td>${esc(l.branch)}</td><td>${sd(l.old_start, l.old_cash, l.old_bank, l.old_fund)}</td><td>${sd(l.new_start, l.new_cash, l.new_bank, l.new_fund)}</td><td>${esc(l.reason || 'Nhập lần đầu')}</td><td>${esc(l.by_name || '')}</td></tr>`; }).join('')}</tbody></table></div>` : '<p class="empty">Chưa có lần nhập hay sửa nào.</p>';
function openForm(row, done) {
  const d = modal(`<h2>Số dư đầu kỳ: ${esc(row.name)}</h2><form id="f"><div class="form-grid"><p><label for="s">Ngày bắt đầu ghi sổ</label><input id="s" type="date" value="${row.start_date || today()}" max="${today()}" required></p>
    ${mny('c', 'Tiền mặt tại quán (₫)')}${mny('b', 'Tiền ngân hàng của quán (₫)')}${mny('q', 'Quỹ TK chi tiêu của chi nhánh (₫)')}<p><label for="r">Lý do ${row.start_date ? '(bắt buộc khi sửa)' : '(không bắt buộc)'}</label><input id="r" maxlength="300" ${row.start_date ? 'required' : ''} placeholder="Ví dụ: đối chiếu sao kê ngân hàng"></p></div>
    <p class="muted">Giao dịch trước ngày bắt đầu không nhập được nữa; từ ngày này trở đi số liệu cộng thêm vào số dư. Mỗi lần sửa được ghi lại và hiện ở báo cáo.</p><div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
  const f = $('#f', d); bindMoney(f); setMny($('#c', f), row.cash); setMny($('#b', f), row.bank); setMny($('#q', f), row.fund);
  f.onsubmit = safe(async e => { e.preventDefault(); await post('/api/opening', { branch_id: row.id, start_date: $('#s', f).value, cash: mv($('#c', f)), bank: mv($('#b', f)), fund: mv($('#q', f)), reason: $('#r', f).value }); clearReportMem(); d.close(); toast('Đã lưu số dư đầu kỳ'); done(); });
}
async function soDuDauKy(el, signal) {
  const d = await api('/api/opening', { signal }), all = d.rows;
  el.innerHTML = `<div class="page-head"><div><h1>Số dư đầu kỳ</h1><div class="upd">Số tiền có sẵn khi bắt đầu ghi sổ; từ ngày bắt đầu, giao dịch được cộng trừ tiếp vào đây. ${d.can_edit ? 'Chỉ quản lý chuỗi được nhập và sửa.' : 'Chỉ quản lý chuỗi được sửa.'}</div></div></div>
    <div class="card"><div class="table-wrap"><table><thead><tr><th>Mục</th><th>Bắt đầu ghi sổ</th><th class="num">Tiền mặt</th><th class="num">Ngân hàng</th><th class="num">Quỹ chi tiêu</th><th></th></tr></thead><tbody>${all.map(x => `<tr><td>${esc(x.name)}</td><td>${x.start_date ? dmyFull(x.start_date) : '<span class="badge warn">Chưa nhập</span>'}</td><td class="num">${vnd(x.cash)}</td><td class="num">${vnd(x.bank)}</td><td class="num">${vnd(x.fund)}</td>
      <td>${d.can_edit ? `<button data-e="${x.id}">${x.start_date ? 'Sửa' : 'Nhập'}</button>` : ''}</td></tr>`).join('')}</tbody></table></div></div>
    <div class="card"><h2>${gi('table')} Lịch sử nhập và sửa</h2>${logHtml(d.log)}</div>`;
  $$('[data-e]', el).forEach(b => b.onclick = () => { const x = all.find(y => String(y.id) === b.dataset.e); openForm(x, () => soDuDauKy(el)); });
}

// ================= PHÂN QUYỀN KẾ TOÁN (chỉ TỔNG) =================
async function phanQuyen(el, signal) {
  const d = await api('/api/grants', { signal });
  el.innerHTML = `<div class="page-head"><div><h1>Phân quyền Kế Toán</h1><div class="upd">Tổng chọn mỗi Kế Toán được xem và nhập tài chính của chi nhánh nào (gồm Kho Tổng). Tài khoản Kế Toán tạo ở KẺNG BBQ TỔNG, trang TÀI CHÍNH, vai trò Kế Toán. Kế Toán không sửa được số dư đầu kỳ.</div></div></div>
    ${d.accountants.length ? d.accountants.map(a => `<div class="card"><h2>${gi('contact')} ${esc(a.name)} <span class="muted">${esc(a.username)}${a.active ? '' : ' · đã khóa'}</span></h2><div class="row" style="flex-wrap:wrap;gap:6px 18px">${d.branches.map(b => `<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" value="${b.id}" ${a.branch_ids.includes(b.id) ? 'checked' : ''}> ${esc(b.name)}</label>`).join('')}</div>
      <p style="margin-bottom:0"><button class="primary" data-s="${a.id}">Lưu phân quyền</button></p></div>`).join('') : '<div class="card empty">Chưa có tài khoản Kế Toán nào.</div>'}`;
  $$('[data-s]', el).forEach(b => b.onclick = safe(async () => { await post('/api/grants', { user_id: Number(b.dataset.s), branch_ids: $$('input:checked', b.closest('.card')).map(i => Number(i.value)) }); clearReportMem(); toast('Đã lưu phân quyền'); }));
}

// ================= KHUNG TRANG, ĐĂNG NHẬP =================
const ITEMS = [{ id: 'tong-quan', label: 'Tổng quan', icon: 'chart', fn: tongQuan, mgr: true }, { id: 'doanh-thu', label: 'Doanh thu', icon: 'cash', fn: doanhThu, mgr: true }, { id: 'chi-phi', label: 'Chi phí', icon: 'receipt', fn: chiPhi, mgr: true },
  { id: 'chi-tieu', label: 'Chi tiêu', icon: 'cart', fn: chiTieu }, { id: 'tien-mat-ck', label: 'Tiền mặt & CK', icon: 'wallet', fn: tienMatCk, cbOnly: true }, { id: 'bao-cao', label: 'Báo cáo', icon: 'table', fn: baoCao, mgr: true }, { id: 'so-du', label: 'Số dư đầu kỳ', icon: 'wallet', fn: soDuDauKy, mgr: true }, { id: 'phan-quyen', label: 'Phân quyền', icon: 'key', fn: phanQuyen, chainOnly: true }];

const clearCache = () => {
  clearAllClientCache();
};
const authSig = d => d ? JSON.stringify({ u: d.user, c: d.chain, a: d.acc, l: d.leader, d: d.demo, b: d.branches }) : '';
let navPrefetchBound = false;

async function boot() {
  let cached = null;
  try { cached = JSON.parse(sessionStorage.getItem('me:v1') || 'null'); } catch {}
  let booted = false, routeFn = null, routeAc = null;
  const mount = data => {
    Object.assign(me, { kho_id: data.kho_id, user: data.user, chain: data.chain, acc: data.acc, leader: data.leader, demo: data.demo, cats: data.cats, chitieu: data.chitieu, nap: data.nap, mua: data.mua, op: data.op, methods: data.methods, branches: data.branches });
    setSwrUser(me.user?.id);
    if (!navPrefetchBound) {
      navPrefetchBound = true;
      bindNavPrefetch(a => {
        const id = a.dataset.id, t = today(), f30 = addDays(t, -29);
        if (id === 'tong-quan' || id === 'bao-cao') return { apis: ['/api/report?period=' + per] };
        if (id === 'doanh-thu') return { apis: [`/api/revenue?from=${f30}&to=${t}`] };
        if (id === 'chi-phi') return { apis: [`/api/expenses?type=chiphi&from=${f30}&to=${t}`] };
        if (id === 'chi-tieu') return { apis: [`/api/fund?from=${f30}&to=${t}`] };
        if (id === 'tien-mat-ck') return { apis: ['/api/cashbank?mode=all'] };
        if (id === 'so-du') return { apis: ['/api/opening'] };
        if (id === 'phan-quyen') return { apis: ['/api/grants'] };
      });
    }
    const items = ITEMS.filter(i => (!i.mgr || !me.leader) && (!i.chainOnly || me.chain) && (!i.cbOnly || canCb())), ids = new Set(items.map(i => i.id)), home = items[0].id, tabs = items.slice(0, 4), noMore = items.length <= 4, roleLabel = me.chain ? 'TỔNG' : me.leader ? 'Leader' : me.acc ? 'Kế toán' : 'Quản lý';
    const link = i => `<a href="#/${i.id}" data-id="${i.id}"><span class="ic">${gi(i.icon)}</span><span class="lbl">${esc(i.short || i.label)}</span></a>`;
    const brand = `<a class="brand" href="#/"><img src="/logo.png" width="46" height="46" alt="Logo Kẻng BBQ"><span><b>Tài Chính CN</b><small>Kẻng BBQ · ${roleLabel}</small></span></a>`;
    const meHtml = `<span class="av" aria-hidden="true">${esc(initials(me.user.name.replace(/\(.*\)/, '').trim()))}</span><div><b>${esc(me.user.name)}</b><small style="display:block;opacity:.8">${roleLabel}</small></div>`;
    document.body.className = 'has-side';
    document.body.innerHTML = `<aside class="side">${brand}${items.length > 1 ? `<nav aria-label="Menu chính">${items.map(link).join('')}</nav>` : ''}<div class="me">${meHtml}<div class="btns"><button class="sm" data-pw>Đổi mật khẩu</button><button class="sm" data-logout>Đăng xuất</button></div></div></aside>
      <header class="topbar">${brand}<div class="top-act">${noMore ? `<button class="icon-btn" data-pw aria-label="Đổi mật khẩu">${ic('key')}</button>` : ''}<button class="icon-btn" data-logout aria-label="Đăng xuất">${ic('x')}</button></div></header><div id="branchBar" class="branch-bar"></div><main id="view" aria-live="polite"></main>
      ${items.length < 2 ? '' : `<nav class="tabbar" aria-label="Menu nhanh">${tabs.map(link).join('')}${noMore ? '' : `<button type="button" data-more><span class="ic">${gi('menu')}</span><span class="lbl">Thêm</span></button>`}</nav>`}
      ${noMore ? '' : `<dialog class="sheet"><div style="display:flex;gap:12px;align-items:center">${meHtml}</div><nav>${items.map(link).join('')}</nav><div class="row"><button data-pw>${ic('key')} Đổi mật khẩu</button><button data-logout class="danger">Đăng xuất</button></div><p style="margin-bottom:0"><button data-close style="width:100%">Đóng</button></p></dialog>`}`;
    const sh = $('.sheet'), bar = $('#branchBar');
    if (multi()) { const cur = localStorage.getItem('nv-branch') || 'all';
      bar.innerHTML = `<label class="bb-label" for="branchSel">${gi('store')} Chi nhánh</label><select id="branchSel" aria-label="Chọn chi nhánh"><option value="all">Cả chuỗi</option>${me.branches.map(b => `<option value="${b.id}" ${String(b.id) === cur ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select>`;
      if (!me.branches.some(b => String(b.id) === cur)) localStorage.setItem('nv-branch', 'all');
      $('#branchSel').onchange = e => { clearSwrCache(); localStorage.setItem('nv-branch', e.target.value); routeFn(); };
    } else bar.innerHTML = `<span class="bb-label">${gi('store')} <b>${esc(me.branches[0]?.name || 'Chưa có chi nhánh')}</b></span>`;
    document.body.onclick = safe(async e => {
      const t = e.target.closest('[data-pw],[data-logout],[data-more],[data-close]'); if (!t) return;
      if (t.hasAttribute('data-more')) return sh.showModal();
      if (t.hasAttribute('data-close') && t.closest('.sheet')) return sh.close();
      if (t.hasAttribute('data-logout')) { clearCache(); await post('/api/auth/logout'); location.hash = ''; location.reload(); return; }
      if (t.hasAttribute('data-pw')) { sh?.open && sh.close(); changePassword(); }
    });
    sh?.addEventListener('click', e => { if (e.target.closest('a')) sh.close(); });
    routeFn = async () => {
      let id = location.hash.replace(/^#\/?/, '').split('?')[0];
      if (!ids.has(id)) { if (id) return (location.hash = '#/' + home); id = home; }
      const seq = ++painting;
      routeAc?.abort();
      routeAc = new AbortController();
      $$('[data-id]').forEach(a => a.classList.toggle('on', a.dataset.id === id));
      const view = $('#view'); view.innerHTML = me.branches.length ? '<p class="muted">Đang tải…</p>' : me.acc ? accNone : noBranch;
      try { if (me.branches.length) await items.find(i => i.id === id).fn(view, routeAc.signal); }
      catch (e) { if (seq !== painting || e?.name === 'AbortError') return; view.innerHTML = `<div class="card empty">${esc(e.message)}</div>`; }
      if (seq === painting) scrollTo(0, 0);
    };
    if (!booted) { booted = true; addEventListener('hashchange', () => routeFn()); }
    routeFn();
  };
  const skipMe = !!(cached?._ssoAt && Date.now() - cached._ssoAt < 5000);
  if (cached?._ssoAt) {
    const { _ssoAt, ...clean } = cached;
    cached = clean;
    try { sessionStorage.setItem('me:v1', JSON.stringify(clean)); } catch {}
  }
  if (cached?.user) mount(cached);
  if (skipMe) return;
  try {
    const res = await api('/api/auth/session');
    if (!res?.authenticated) {
      clearCache();
      return renderAuth(res?.hint);
    }
    const { authenticated, ...fresh } = res;
    const changed = !cached || authSig(cached) !== authSig(fresh);
    try { sessionStorage.setItem('me:v1', JSON.stringify(fresh)); } catch {}
    if (!booted || changed) mount(fresh);
  } catch (e) {
    if (e?.status === 401 || !booted) {
      clearCache();
      return renderAuth((await api('/api/auth/hint').catch(() => ({}))).hint);
    }
    toast(e?.message || 'Mất kết nối tạm thời', true);
  }
}

function changePassword() {
  const d = modal(`<h2>Đổi mật khẩu</h2><form id="f"><p><label>Mật khẩu hiện tại</label><input id="a" type="password" autocomplete="current-password" required></p><p><label>Mật khẩu mới (tối thiểu 6 ký tự)</label><input id="b" type="password" autocomplete="new-password" minlength="6" required></p><div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu</button></div></form>`, 'dlg-sm');
  $('#f', d).onsubmit = safe(async e => { e.preventDefault(); await post('/api/auth/password', { old_password: $('#a', d).value, new_password: $('#b', d).value }); d.close(); toast('Đã đổi mật khẩu'); });
}
function renderAuth(hint) {
  clearCache();
  document.body.className = 'auth';
  document.body.innerHTML = `<section class="auth-hero"><img src="/logo.png" width="46" height="46" alt="Logo Kẻng BBQ"><div class="name">Tài Chính CN</div><div class="sub">Kẻng BBQ · thu chi và báo cáo tài chính từng chi nhánh</div>
    <ul><li>${gi('cash')} Theo dõi tiền mặt và chuyển khoản</li><li>${gi('wallet')} Tài khoản chi tiêu riêng từng chi nhánh</li><li>${gi('table')} Lãi gộp, lãi ròng, trị giá tồn kho tự động</li></ul></section>
    <section class="auth-pane"><div style="width:min(400px,100%)"><form class="card" id="f" style="padding:30px"><h1>Đăng nhập</h1><p class="muted" style="margin-top:0">Dành cho quản lý và leader chi nhánh, quản lý chuỗi.</p>
    <p><label for="u">Tên đăng nhập</label><input id="u" autocomplete="username" required autofocus></p><p><label for="p">Mật khẩu</label><input id="p" type="password" autocomplete="current-password" required></p>
    <button class="primary" style="width:100%;padding:14px;margin-top:6px">Đăng nhập</button>${hint ? `<p class="demo-hint">${ic('alert')} ${esc(hint)}</p>` : ''}</form></div></section>`;
  $('#f').onsubmit = safe(async e => { e.preventDefault(); await post('/api/auth/login', { username: $('#u').value, password: $('#p').value }); location.hash = ''; location.reload(); });
}
boot();
