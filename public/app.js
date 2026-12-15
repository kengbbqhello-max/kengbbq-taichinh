// TÀI CHÍNH (Kẻng BBQ): thu chi tiền mặt/chuyển khoản, tài khoản chi tiêu, báo cáo lãi gộp, lãi ròng, tồn kho. Dùng chung bộ style của Kẻng.
import { $, $$, api, post, esc, vnd, today, addDays, dmy, dmyFull, dow, toast, safe, modal, confirmBox, ic, gi, initials, download, XLSX_T } from '/core.js';

const xlsx = async (file, sheets) => { const { buildXlsx } = await import('/xlsx-lite.js'); download(new Blob([buildXlsx(sheets)], { type: XLSX_T }), file); };

const me = { user: null, chain: false, acc: false, leader: false, demo: false, cats: [], chitieu: [], nap: '', mua: [], op: [], methods: {}, branches: [] };
const multi = () => me.branches.length > 1 && (me.acc || !me.user.branch_id);
const canWrite = () => !!me.user.branch_id || me.acc;
const canCb = () => me.chain || me.acc;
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
async function withReport(el, paint, signal) {
  const url = '/api/report?period=' + per, br = localStorage.getItem('nv-branch') || '', memKey = `${me.user.id}:${br}:${per}`, key = 'swr:' + me.user.id + ':' + br + ':' + url, n = ++painting;
  const hit = reportMem.get(memKey);
  if (hit && Date.now() - hit.at < 30_000) { paint(hit.data); return; }
  try { const old = localStorage.getItem(key); if (old) { paint(JSON.parse(old)); el.insertAdjacentHTML('afterbegin', '<div class="notice">Đang cập nhật số liệu…</div>'); } } catch {}
  let reqP = reportInflight.get(memKey);
  if (!reqP) {
    reqP = api(url, { signal }).then(r => {
      reportMem.set(memKey, { at: Date.now(), data: r });
      try { localStorage.setItem(key, JSON.stringify(r)); } catch {}
      return r;
    }).finally(() => reportInflight.delete(memKey));
    reportInflight.set(memKey, reqP);
  }
  const r = await reqP; if (n !== painting) return;
  paint(r);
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

// ================= TIỀN MẶT & CHUYỂN KHOẢN (Sổ riêng kế thừa 1 chiều — chỉ TỔNG & Kế Toán) =================
const cbFl = { from: '', to: '', channel: '', kind: '', reconciled: '' };
const CB_CH = { tienmat: 'Tiền mặt', chuyenkhoan: 'Chuyển khoản' };
const CB_KIND = { nap: 'Nạp tiền', rut: 'Rút tiền', dieuchinh: 'Điều chỉnh' };
const CB_REC = { chua: ['Chưa đối chiếu', 'warn'], khop: ['Đã khớp', 'ok'], lech: ['Lệch', 'bad'] };
const CB_ACT = { edit: 'Điều chỉnh phiếu', delete: 'Xóa phiếu', reconcile_row: 'Đối chiếu phiếu', reconcile_bal: 'Đối chiếu số dư' };

function cbLogHtml(log) {
  if (!log.length) return '<p class="empty">Chưa có lịch sử đối chiếu hay điều chỉnh nào.</p>';
  const fmtRec = r => CB_REC[r]?.[0] || r || '—';
  const detail = l => {
    if (l.action === 'reconcile_bal') return `Sổ ${vnd(l.old_amount)} → Thực tế <b>${vnd(l.new_amount)}</b> (${l.diff ? `<span class="${l.diff > 0 ? 'plus' : 'minus'}">${svnd(l.diff)}</span>` : '<span class="pos">Khớp 0 ₫</span>'})`;
    if (l.action === 'reconcile_row') return `Phiếu #${l.entry_id || ''}: ${fmtRec(l.old_reconciled)} → <b>${fmtRec(l.new_reconciled)}</b>`;
    if (l.action === 'delete') return `Xóa ${CB_KIND[l.old_kind] || l.old_kind} ${dmyFull(l.old_date || '')}: ${vnd(Math.abs(l.old_amount || 0))}${l.old_note ? ' · ' + esc(l.old_note) : ''}`;
    return `${CB_KIND[l.old_kind] || ''} ${vnd(l.old_amount)} → <b>${CB_KIND[l.new_kind] || ''} ${vnd(l.new_amount)}</b>${l.diff ? ` (${svnd(l.diff)})` : ''}`;
  };
  return `<div class="table-wrap"><table><thead><tr><th>Lúc</th>${multi() ? '<th>Chi nhánh</th>' : ''}<th>Hình thức</th><th>Thao tác</th><th>Chi tiết</th><th>Lý do / ghi chú</th><th>Người thực hiện</th></tr></thead>
    <tbody>${log.map(l => `<tr><td>${dmyFull(l.at.slice(0, 10))} ${hm(l.at)}</td>${multi() ? `<td>${esc(l.branch || '')}</td>` : ''}<td><span class="badge">${esc(CB_CH[l.channel] || l.channel)}</span></td><td>${esc(CB_ACT[l.action] || l.action)}</td><td>${detail(l)}</td><td>${esc(l.reason || '')}</td><td>${esc(l.by_name || '')}</td></tr>`).join('')}</tbody></table></div>`;
}

function openCbReconcileBal(data, done) {
  const cur = localStorage.getItem('nv-branch') || '';
  const defBr = me.branches.some(b => String(b.id) === cur) ? cur : String(me.branches[0]?.id || '');
  const d = modal(`<h2>Đối chiếu & điều chỉnh số dư thực tế</h2><form id="f"><div class="form-grid">
    <p><label for="b">Chi nhánh</label><select id="b">${me.branches.map(b => `<option value="${b.id}" ${String(b.id) === defBr ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></p>
    <p><label for="ch">Hình thức</label><select id="ch"><option value="tienmat">Tiền mặt</option><option value="chuyenkhoan">Chuyển khoản</option></select></p>
    ${dateInput('d')}</div>
    <div id="pv" class="cb-preview"></div>
    <div class="form-grid" style="margin-top:12px">${smny('act', 'Số tiền thực tế (kiểm đếm / sao kê) (₫)')}
    <p><label for="r" id="rl">Lý do điều chỉnh</label><input id="r" maxlength="300" placeholder="Ví dụ: đối chiếu sao kê / kiểm két cuối ngày"></p></div>
    <p class="muted" style="margin:8px 0 14px">Nếu thực tế lệch với số dư Bảng phụ hiện tại, hệ thống tự tạo 1 bút toán Điều chỉnh trên bảng phụ (KHÔNG thay đổi Bảng chính).</p>
    <div class="row"><button type="button" data-close>Hủy</button><button class="primary">Xác nhận đối chiếu</button></div></form>`, 'dlg-sm');
  const f = $('#f', d); bindSignedMoney(f);
  const infoOf = () => {
    const x = data.by_branch[$('#b', f).value] || { main_cash: 0, main_bank: 0, cb_cash: 0, cb_bank: 0, adj_cash: 0, adj_bank: 0 };
    return $('#ch', f).value === 'tienmat'
      ? { main: x.main_cash, cb: x.cb_cash, adj: x.adj_cash }
      : { main: x.main_bank, cb: x.cb_bank, adj: x.adj_bank };
  };
  const renderPv = () => {
    const inf = infoOf(), act = smv($('#act', f)), diff = act - inf.adj;
    $('#pv', f).innerHTML = `<div><span class="muted">Số dư Bảng chính</span><b>${vnd(inf.main)}</b></div>
      <div><span class="muted">Nạp / Rút / ĐC bảng phụ</span><b>${svnd(inf.cb)}</b></div>
      <div><span class="muted">Số dư Bảng phụ hiện tại</span><b>${vnd(inf.adj)}</b></div>
      <div class="cb-diff"><span>Chênh lệch (Thực tế − Bảng phụ)</span><b class="${diff > 0 ? 'plus' : diff < 0 ? 'minus' : 'pos'}">${diff === 0 ? '0 ₫ (Khớp)' : svnd(diff)}</b></div>`;
    $('#r', f).required = diff !== 0;
    $('#rl', f).textContent = diff !== 0 ? 'Lý do điều chỉnh (bắt buộc)' : 'Ghi chú đối chiếu (không bắt buộc)';
  };
  const syncActual = () => { setSmny($('#act', f), infoOf().adj); renderPv(); };
  $('#b', f).onchange = syncActual; $('#ch', f).onchange = syncActual; $('#act', f).addEventListener('input', renderPv); syncActual();
  f.onsubmit = safe(async e => {
    e.preventDefault();
    const res = await post('/api/cashbank/reconcile-balance', { branch_id: Number($('#b', f).value), date: $('#d', f).value, channel: $('#ch', f).value, actual_balance: smv($('#act', f)), reason: $('#r', f).value });
    clearReportMem(); d.close();
    toast(res.diff ? `Đã điều chỉnh ${svnd(res.diff)} về đúng ${vnd(res.actual)}` : 'Đã xác nhận khớp số dư');
    done();
  });
}

function openCbAdjustRow(row, done) {
  const isAdj = row.kind === 'dieuchinh';
  const d = modal(`<h2>Điều chỉnh phiếu #${row.id}</h2><form id="f"><div class="form-grid">
    ${dateInput('d', row.date)}
    <p><label for="ch">Hình thức</label><select id="ch"><option value="tienmat" ${row.channel === 'tienmat' ? 'selected' : ''}>Tiền mặt</option><option value="chuyenkhoan" ${row.channel === 'chuyenkhoan' ? 'selected' : ''}>Chuyển khoản</option></select></p>
    <p><label for="k">Loại</label><select id="k">${isAdj ? '<option value="dieuchinh" selected>Điều chỉnh</option>' : `<option value="nap" ${row.kind === 'nap' ? 'selected' : ''}>Nạp tiền (+)</option><option value="rut" ${row.kind === 'rut' ? 'selected' : ''}>Rút tiền (−)</option>`}</select></p>
    ${isAdj ? smny('a', 'Số tiền điều chỉnh (₫, có thể âm)') : mny('a', 'Số tiền (₫)')}
    <p><label for="n">Ghi chú phiếu</label><input id="n" maxlength="300" value="${esc(row.note || '')}"></p>
    <p><label for="r">Lý do điều chỉnh (bắt buộc)</label><input id="r" maxlength="300" required placeholder="Ví dụ: nhập nhầm số tiền / sai kênh"></p>
    </div><p class="muted" style="margin:8px 0 14px">Mọi thay đổi được lưu lại bản trước và sau trong Lịch sử đối chiếu & điều chỉnh.</p>
    <div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu điều chỉnh</button></div></form>`, 'dlg-sm');
  const f = $('#f', d);
  if (isAdj) { bindSignedMoney(f); setSmny($('#a', f), row.amount); } else { bindMoney(f); setMny($('#a', f), row.amount); }
  f.onsubmit = safe(async e => {
    e.preventDefault();
    await post(`/api/cashbank/${row.id}/adjust`, { date: $('#d', f).value, channel: $('#ch', f).value, kind: $('#k', f).value, amount: isAdj ? smv($('#a', f)) : mv($('#a', f)), note: $('#n', f).value, reason: $('#r', f).value });
    clearReportMem(); d.close(); toast('Đã điều chỉnh phiếu'); done();
  });
}

function openCbReconcileRow(row, done) {
  const defSt = row.reconciled === 'chua' ? 'khop' : row.reconciled;
  const d = modal(`<h2>Đối chiếu phiếu #${row.id}</h2>
    <p class="muted" style="margin-top:-6px">${dmyFull(row.date)} · ${esc(row.branch || '')} · ${esc(CB_CH[row.channel] || row.channel)} · <b>${esc(CB_KIND[row.kind] || row.kind)} ${svnd(row.delta)}</b></p>
    <form id="f"><p><label for="st">Trạng thái đối chiếu</label><select id="st"><option value="khop" ${defSt === 'khop' ? 'selected' : ''}>Đã khớp</option><option value="lech" ${defSt === 'lech' ? 'selected' : ''}>Lệch (cần kiểm tra / điều chỉnh)</option><option value="chua" ${defSt === 'chua' ? 'selected' : ''}>Chưa đối chiếu</option></select></p>
    <p><label for="rn">Ghi chú đối chiếu</label><input id="rn" maxlength="300" value="${esc(row.reconciled_note || '')}" placeholder="Ví dụ: khớp sao kê ngày 15/12"></p>
    <div class="row"><button type="button" data-close>Hủy</button><button class="primary">Lưu đối chiếu</button></div></form>`, 'dlg-sm');
  $('#f', d).onsubmit = safe(async e => {
    e.preventDefault();
    await post(`/api/cashbank/${row.id}/reconcile`, { status: $('#st', d).value, note: $('#rn', d).value });
    clearReportMem(); d.close(); toast('Đã cập nhật trạng thái đối chiếu'); done();
  });
}

async function tienMatCk(el, signal) {
  if (!cbFl.from) { cbFl.from = addDays(today(), -29); cbFl.to = today(); }
  const qs = new URLSearchParams({ from: cbFl.from, to: cbFl.to });
  if (cbFl.channel) qs.set('channel', cbFl.channel);
  if (cbFl.kind) qs.set('kind', cbFl.kind);
  if (cbFl.reconciled) qs.set('reconciled', cbFl.reconciled);
  const d = await api('/api/cashbank?' + qs.toString(), { signal }), s = d.summary;
  const tile = (icon, label, val, sub, cls = '') => `<div class="tile ${cls}"><div class="kh">${gi(icon)}<span>${label}</span></div><div class="big">${val}</div><div class="muted">${sub || '&nbsp;'}</div></div>`;
  const kindBadge = k => k === 'nap' ? '<span class="badge ok">Nạp</span>' : k === 'rut' ? '<span class="badge bad">Rút</span>' : '<span class="badge warn">Điều chỉnh</span>';
  el.innerHTML = `<div class="page-head"><div><h1>Tiền mặt & Chuyển khoản</h1><div class="upd">Sổ nạp / rút và đối chiếu riêng (kế thừa 1 chiều từ Bảng chính · chỉ TỔNG và Kế Toán).</div></div><div class="row" style="flex:0 0 auto"><button class="primary" id="btnRecBal">${ic('checkc')} Đối chiếu số dư</button></div></div>
    <div class="notice">${ic('alert')} Bảng phụ tự động cộng tiếp thu chi từ Bảng chính. Mọi lệnh <b>Nạp / Rút / Chuyển quỹ / Điều chỉnh</b> ở đây <b>KHÔNG làm thay đổi</b> Doanh thu, Chi phí, Lãi lỗ hay Bảng chính.</div>
    ${d.kho_warn ? `<div class="notice bad">${ic('alert')} ${esc(d.kho_warn)}</div>` : ''}
    <div class="kpis">
      ${tile('cash', 'Tiền mặt (Bảng phụ)', vnd(s.adj_cash), `Bảng chính ${vnd(s.main_cash)} · Bảng phụ ${svnd(s.cb_delta_cash)}`, s.adj_cash < 0 ? 'warn' : 'accent')}
      ${tile('wallet', 'Chuyển khoản (Bảng phụ)', vnd(s.adj_bank), `Bảng chính ${vnd(s.main_bank)} · Bảng phụ ${svnd(s.cb_delta_bank)}`, s.adj_bank < 0 ? 'warn' : 'accent')}
      ${tile('table', 'Tổng quỹ (Bảng phụ)', vnd(s.adj_total), `Bảng chính ${vnd(s.main_total)} · Chênh ${svnd(s.cb_delta_total)}`, s.adj_total < 0 ? 'warn' : '')}
      ${tile('checkc', 'Đối chiếu (trong kỳ)', `${s.cnt_khop} khớp`, `${s.cnt_chua} chưa · ${s.cnt_lech} lệch`, s.cnt_lech > 0 ? 'warn' : '')}
    </div>
    <div class="card"><h2>${gi('plus')} Ghi Nạp / Rút / Chuyển quỹ nội bộ</h2>
      <form id="cbf"><div class="form-grid">${pickSel()}${dateInput('d')}
        <p><label for="k">Thao tác</label><select id="k"><option value="nap">Nạp tiền (+)</option><option value="rut">Rút tiền (−)</option><option value="tm_sang_ck">Chuyển Tiền mặt → Chuyển khoản</option><option value="ck_sang_tm">Chuyển Chuyển khoản → Tiền mặt</option></select></p>
        <p id="chp"><label for="ch">Hình thức</label><select id="ch"><option value="tienmat">Tiền mặt</option><option value="chuyenkhoan">Chuyển khoản</option></select></p>
        ${mny('a', 'Số tiền (₫)')}
        <p><label for="n">Ghi chú</label><input id="n" maxlength="300" placeholder="Ví dụ: Nộp tiền mặt ra NH / Rút tiền mặt"></p>
        <p><button class="primary" style="width:100%">Lưu giao dịch</button></p></div>
        <p class="muted" id="cbHint" style="margin:10px 0 0">Chọn "Chuyển Tiền mặt → Chuyển khoản" để vừa trừ Tiền mặt vừa cộng Chuyển khoản trong 1 lần bấm.</p>
      </form></div>
    <div class="card"><h2>${gi('receipt')} Danh sách phiếu Nạp / Rút / Điều chỉnh</h2>
      <div class="toolbar"><label>Từ <input id="ff" type="date" value="${cbFl.from}"></label><label>Đến <input id="ft" type="date" value="${cbFl.to}"></label>
        <label>Hình thức <select id="fch"><option value="">Tất cả</option><option value="tienmat" ${cbFl.channel === 'tienmat' ? 'selected' : ''}>Tiền mặt</option><option value="chuyenkhoan" ${cbFl.channel === 'chuyenkhoan' ? 'selected' : ''}>Chuyển khoản</option></select></label>
        <label>Loại <select id="fk"><option value="">Tất cả</option><option value="nap" ${cbFl.kind === 'nap' ? 'selected' : ''}>Nạp</option><option value="rut" ${cbFl.kind === 'rut' ? 'selected' : ''}>Rút</option><option value="dieuchinh" ${cbFl.kind === 'dieuchinh' ? 'selected' : ''}>Điều chỉnh</option></select></label>
        <label>Đối chiếu <select id="frc"><option value="">Tất cả</option><option value="chua" ${cbFl.reconciled === 'chua' ? 'selected' : ''}>Chưa đối chiếu</option><option value="khop" ${cbFl.reconciled === 'khop' ? 'selected' : ''}>Đã khớp</option><option value="lech" ${cbFl.reconciled === 'lech' ? 'selected' : ''}>Lệch</option></select></label></div>
      ${d.rows.length ? `<div class="table-wrap"><table><thead><tr><th>Ngày</th>${multi() ? '<th>Chi nhánh</th>' : ''}<th>Hình thức</th><th>Loại</th><th class="num">Số tiền</th><th>Ghi chú</th><th>Đối chiếu</th><th>Người nhập</th><th></th></tr></thead>
        <tbody>${d.rows.map(x => { const [rl, rc] = CB_REC[x.reconciled] || CB_REC.chua; return `<tr><td>${dmyFull(x.date)}</td>${multi() ? `<td>${esc(x.branch || '')}</td>` : ''}<td><span class="badge">${esc(CB_CH[x.channel] || x.channel)}</span></td><td>${kindBadge(x.kind)}</td>
          <td class="num"><span class="${x.delta >= 0 ? 'plus' : 'minus'}">${svnd(x.delta)}</span></td>
          <td>${esc(x.note || '')}${x.updated_at ? ' <span class="badge">Đã sửa</span>' : ''}</td>
          <td><span class="badge ${rc}">${rl}</span>${x.rec_by_name ? `<div class="muted" style="font-size:.76rem">${esc(x.rec_by_name)}${x.reconciled_note ? ' · ' + esc(x.reconciled_note) : ''}</div>` : ''}</td>
          <td>${esc(x.by_name || '')}</td>
          <td><div class="row-act"><button class="icon-btn act-ok" data-rec="${x.id}" title="Đối chiếu phiếu" aria-label="Đối chiếu">${ic('checkc')}</button><button class="icon-btn act-edit" data-adj="${x.id}" title="Điều chỉnh phiếu" aria-label="Điều chỉnh">${ic('pencil')}</button><button class="icon-btn" data-del="${x.id}" title="Xóa phiếu" aria-label="Xóa">${ic('trash')}</button></div></td></tr>`; }).join('')}</tbody></table></div>` : '<p class="empty">Chưa có phiếu nạp / rút hay điều chỉnh nào trong khoảng thời gian này.</p>'}</div>
    <div class="card"><h2>${gi('table')} Lịch sử đối chiếu & điều chỉnh</h2>${cbLogHtml(d.log)}</div>`;
  const again = () => tienMatCk(el);
  const f = $('#cbf', el); bindMoney(f);
  const syncCh = () => { const sw = ['tm_sang_ck', 'ck_sang_tm'].includes($('#k', f).value); $('#chp', f).hidden = sw; };
  $('#k', f).onchange = syncCh; syncCh();
  f.onsubmit = safe(async e => {
    e.preventDefault();
    const kind = $('#k', f).value;
    await post('/api/cashbank', { branch_id: Number($('#b', f)?.value || me.branches[0]?.id), date: $('#d', f).value, kind, channel: $('#ch', f).value, amount: mv($('#a', f)), note: $('#n', f).value });
    clearReportMem(); toast(['tm_sang_ck', 'ck_sang_tm'].includes(kind) ? 'Đã lưu chuyển quỹ nội bộ' : 'Đã lưu giao dịch'); again();
  });
  $('#btnRecBal', el).onclick = () => openCbReconcileBal(d, again);
  $('#ff', el).onchange = e => { cbFl.from = e.target.value || cbFl.from; again(); };
  $('#ft', el).onchange = e => { cbFl.to = e.target.value || cbFl.to; again(); };
  $('#fch', el).onchange = e => { cbFl.channel = e.target.value; again(); };
  $('#fk', el).onchange = e => { cbFl.kind = e.target.value; again(); };
  $('#frc', el).onchange = e => { cbFl.reconciled = e.target.value; again(); };
  $$('[data-rec]', el).forEach(b => b.onclick = () => { const row = d.rows.find(x => String(x.id) === b.dataset.rec); if (row) openCbReconcileRow(row, again); });
  $$('[data-adj]', el).forEach(b => b.onclick = () => { const row = d.rows.find(x => String(x.id) === b.dataset.adj); if (row) openCbAdjustRow(row, again); });
  $$('[data-del]', el).forEach(b => b.onclick = safe(async () => { if (await confirmBox('Xóa phiếu này khỏi sổ Tiền mặt & CK? (Thao tác được lưu lại trong lịch sử.)')) { await post(`/api/cashbank/${b.dataset.del}/delete`, {}); clearReportMem(); toast('Đã xóa phiếu'); again(); } }));
}

// ================= BÁO CÁO =================
let tab = 'kqkd';
const TABS = { kqkd: 'Kết quả kinh doanh', dongtien: 'Dòng tiền', taisan: 'Tài sản và tồn kho' };
const reportTabs = () => canCb() ? { ...TABS, tienmatck: 'Tiền mặt & CK' } : TABS;
// Mỗi báo cáo là một ma trận: cột là chi nhánh (+ Tổng), dòng có nhãn, kiểu (money | pct | cnt | sum | sub). Dùng chung cho màn hình và xuất Excel.
function cbMatrix(cbR) {
  const cols = [...cbR.cols, ...(cbR.cols.length > 1 ? [cbR.total] : [])], row = (label, f, kind = 'money') => ({ label, kind, vals: cols.map(f) });
  return {
    cols,
    rows: [
      row('Tiền mặt — Số dư Bảng chính (chỉ đọc)', c => c.main_cash, 'sub'),
      row('Tiền mặt — Nạp trong kỳ', c => c.nap_cash, 'sub'),
      row('Tiền mặt — Rút trong kỳ', c => c.rut_cash, 'sub'),
      row('Tiền mặt — Điều chỉnh trong kỳ', c => c.adj_cash_p, 'sub'),
      row('Tiền mặt — Tổng Nạp − Rút + Điều chỉnh (lũy kế)', c => c.cb_cash, 'sub'),
      row('TIỀN MẶT SAU ĐIỀU CHỈNH (BẢNG PHỤ)', c => c.adj_cash, 'sum'),
      row('Chuyển khoản — Số dư Bảng chính (chỉ đọc)', c => c.main_bank, 'sub'),
      row('Chuyển khoản — Nạp trong kỳ', c => c.nap_bank, 'sub'),
      row('Chuyển khoản — Rút trong kỳ', c => c.rut_bank, 'sub'),
      row('Chuyển khoản — Điều chỉnh trong kỳ', c => c.adj_bank_p, 'sub'),
      row('Chuyển khoản — Tổng Nạp − Rút + Điều chỉnh (lũy kế)', c => c.cb_bank, 'sub'),
      row('CHUYỂN KHOẢN SAU ĐIỀU CHỈNH (BẢNG PHỤ)', c => c.adj_bank, 'sum'),
      row('TỔNG QUỸ SAU ĐIỀU CHỈNH (TM + CK)', c => c.adj_total, 'sum'),
      row('Phiếu chưa đối chiếu (trong kỳ)', c => c.cnt_chua, 'cnt'),
      row('Phiếu đã khớp (trong kỳ)', c => c.cnt_khop, 'cnt'),
      row('Phiếu đang lệch (trong kỳ)', c => c.cnt_lech, 'cnt'),
    ],
  };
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
const cellHtml = (x, kind) => kind === 'pct' ? pc(x) : kind === 'cnt' ? `${Number(x || 0).toLocaleString('vi-VN')} phiếu` : v(x);
const table = (m, extra = '') => `<div class="table-wrap report-tbl"><table><thead><tr><th></th>${m.cols.map(c => `<th class="num">${esc(c.name)}</th>`).join('')}</tr></thead><tbody>${m.rows.map(r => `<tr class="${r.kind === 'sum' ? 'sum' : r.kind === 'sub' ? 'sub' : ''}"><td>${esc(r.label)}</td>${r.vals.map(x => `<td class="num">${cellHtml(x, r.kind)}</td>`).join('')}</tr>`).join('')}${extra}</tbody></table></div>`;

async function fetchCbReport(signal) {
  const br = localStorage.getItem('nv-branch') || '', memKey = `${me.user.id}:${br}:${per}`, hit = cbReportMem.get(memKey);
  if (hit && Date.now() - hit.at < 30_000) return hit.data;
  const data = await api('/api/cashbank/report?period=' + per, { signal });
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
      catch (e) { if (seq === painting && tab === 'tienmatck' && e?.name !== 'AbortError') paintBaoCao(el, r, { error: e.message || 'Không tải được dữ liệu Tiền mặt & CK' }, false); }
    } else {
      paintBaoCao(el, r, null, false);
    }
  }, signal);
};
function paintBaoCao(el, r, cbR = null, cbLoading = false) {
  const tabs = reportTabs();
  if (!tabs[tab]) tab = 'kqkd';
  const m = tab === 'tienmatck' ? (cbR && !cbR.error ? cbMatrix(cbR) : null) : matrix(tab, r), t = r.total, a = r.assets;
  const body = tab === 'kqkd' ? `<div class="card"><h2>${gi('table')} Báo cáo kết quả kinh doanh</h2><p class="muted" style="margin-top:-4px">Doanh thu − giá vốn = lãi gộp; lãi gộp − chi phí vận hành = lãi ròng. Giá vốn tự lấy từ kiểm kho (xuất dùng + hàng hủy đã duyệt).</p>${table(m)}
      <p class="muted" style="margin:10px 0 0">Mua hàng nhập kho trong kỳ: <b>${vnd(t.purchases)}</b>. Khoản này không cộng vào chi phí vì đã tính vào giá vốn khi hàng được xuất dùng.</p></div>`
    : tab === 'dongtien' ? `<div class="card"><h2>${gi('cash')} Báo cáo dòng tiền</h2><p class="muted" style="margin-top:-4px">Theo ngày thực thu, thực chi. Tách tiền mặt, ngân hàng và tài khoản chi tiêu.</p>${table(m)}
      <ul class="list" style="margin-top:12px"><li><div><b>Đã nạp vào TK chi tiêu trong kỳ</b><div class="muted">trừ ngân hàng của quán, ghi là chi phí mua hàng</div></div><b>${vnd(r.fund.nap_period)}</b></li><li><div><b>Số dư TK chi tiêu hiện tại</b></div><b>${vnd(r.fund.balance)}</b></li></ul></div>`
    : tab === 'tienmatck' ? `<div class="card"><h2>${gi('wallet')} Bảng phụ Tiền mặt & Chuyển khoản (kế thừa 1 chiều từ Bảng chính)</h2>
      <p class="muted" style="margin-top:-4px">Số dư Bảng phụ = Số dư Bảng chính + Tổng (Nạp − Rút + Điều chỉnh). Không làm thay đổi Doanh thu, Chi phí hay Bảng chính. <a href="#/tien-mat-ck">Mở sổ Nạp / Rút & Đối chiếu →</a></p>
      ${cbLoading ? '<p class="muted">Đang tải số liệu Tiền mặt & CK…</p>' : cbR?.error ? `<div class="notice bad">${ic('alert')} ${esc(cbR.error)}</div>` : `${cbR?.kho_warn ? `<div class="notice bad">${ic('alert')} ${esc(cbR.kho_warn)}</div>` : ''}${table(m)}`}</div>`
    : `<div class="card"><h2>${gi('box')} Trị giá tồn kho (tự động theo kiểm kho chi nhánh)</h2>${table(m)}</div>
      ${r.debts ? `<div class="card"><h2>${gi('receipt')} Công nợ Kho Tổng (hiện tại, theo Kho Tổng)</h2><ul class="list"><li><div><b>Phải thu</b><div class="muted">khách còn nợ Kho</div></div><b>${vnd(r.debts.receivable)}</b></li><li><div><b>Phải trả</b><div class="muted">Kho còn nợ nhà cung cấp</div></div><b>${vnd(r.debts.payable)}</b></li><li class="sum"><div><b>Chênh lệch (phải thu − phải trả)</b></div><b>${v(r.debts.receivable - r.debts.payable)}</b></li></ul><p class="muted" style="margin:10px 0 0">Công nợ chưa cộng vào tổng tài sản bên dưới.</p></div>` : ''}
      <div class="card"><h2>${gi('cash')} Tài sản ghi nhận</h2><p class="muted" style="margin-top:-4px">Số dư đầu kỳ cộng các giao dịch từ ngày bắt đầu ghi sổ của từng chi nhánh${r.cols.some(c => !c.start_date) ? ' (chi nhánh chưa nhập số dư đầu kỳ thì tính từ 0)' : ''}.</p><ul class="list">
        <li class="sum"><div><b>Tổng tiền quán</b><div class="muted">tiền mặt + tiền ngân hàng, trừ dần theo chi phí</div></div><b>${v(a.cash + a.bank)}</b></li><li><div><b>Tiền mặt tại quán</b><div class="muted">thu tiền mặt − chi tiền mặt</div></div><b>${v(a.cash)}</b></li>
        <li><div><b>Tiền ngân hàng</b><div class="muted">thu chuyển khoản − chi chuyển khoản (gồm nạp tiền chi tiêu)</div></div><b>${v(a.bank)}</b></li>
        ${a.fund != null ? `<li><div><b>Tài khoản chi tiêu</b></div><b>${v(a.fund)}</b></li>` : ''}<li><div><b>Hàng tồn kho</b><div class="muted">theo giá nhập</div></div><b>${v(a.stock)}</b></li>
        <li class="sum"><div><b>Tổng tài sản ghi nhận</b></div><b>${a.stock == null ? '<span class="muted">Chưa có</span>' : vnd(a.cash + a.bank + (a.fund || 0) + a.stock)}</b></li></ul>
        ${r.debts ? '<p class="muted" style="margin:10px 0 0">Tiền bán hàng của Kho Tổng tính hoàn toàn là chuyển khoản, cộng vào tiền ngân hàng từ ngày bắt đầu ghi sổ của Kho (Kho Tổng chỉ cho xem tối đa 90 ngày gần nhất).</p>' : ''}</div>`;
  el.innerHTML = `<div class="page-head"><div><h1>Báo cáo tài chính</h1><div class="upd">${dmyFull(r.from)} đến ${dmyFull(r.to)}</div></div><div class="row" style="flex:0 0 auto">${perSelect()}<button id="xl" ${!m ? 'disabled' : ''}>${ic('save')} Xuất Excel</button></div></div>
    ${!r.kho_ok ? `<div class="notice bad">${ic('alert')} ${esc(r.kho_error)}. Các dòng cần kiểm kho hiện "Chưa có".</div>` : ''}
    ${r.adjustments.length ? `<div class="card"><h2>${gi('alert')} Điều chỉnh số dư đầu kỳ</h2>${logHtml(r.adjustments)}</div>` : ''}
    <div class="tabs">${Object.entries(tabs).map(([k, l]) => `<button data-t="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('')}</div>${body}`;
  bindPer(el, () => baoCao(el));
  $$('[data-t]', el).forEach(b => b.onclick = async () => {
    tab = b.dataset.t;
    if (tab === 'tienmatck' && canCb()) {
      const seq = painting;
      paintBaoCao(el, r, null, true);
      try { const data = await fetchCbReport(); if (seq === painting && tab === 'tienmatck') paintBaoCao(el, r, data, false); }
      catch (e) { if (seq === painting && tab === 'tienmatck') paintBaoCao(el, r, { error: e.message || 'Không tải được dữ liệu Tiền mặt & CK' }, false); }
    } else {
      paintBaoCao(el, r, null, false);
    }
  });
  $('#xl', el).onclick = () => m && xlsx(`bao-cao-${tab}-${r.from}_${r.to}.xlsx`, [sheet(tabs[tab].slice(0, 30), [['Chỉ tiêu', 'text'], ...m.cols.map(c => [c.name, 'money'])], m.rows.map(x => [x.label, ...x.vals.map(n => n ?? '')]))]);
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
  clearReportMem();
  try { sessionStorage.removeItem('me:v1'); } catch {}
  try { Object.keys(localStorage).filter(k => k.startsWith('swr:')).forEach(k => localStorage.removeItem(k)); } catch {}
};
const authSig = d => d ? JSON.stringify({ u: d.user, c: d.chain, a: d.acc, l: d.leader, d: d.demo, b: d.branches }) : '';

async function boot() {
  let cached = null;
  try { cached = JSON.parse(sessionStorage.getItem('me:v1') || 'null'); } catch {}
  let booted = false, routeFn = null, routeAc = null;
  const mount = data => {
    Object.assign(me, { kho_id: data.kho_id, user: data.user, chain: data.chain, acc: data.acc, leader: data.leader, demo: data.demo, cats: data.cats, chitieu: data.chitieu, nap: data.nap, mua: data.mua, op: data.op, methods: data.methods, branches: data.branches });
    const items = ITEMS.filter(i => (!i.mgr || !me.leader) && (!i.chainOnly || me.chain) && (!i.cbOnly || canCb())), ids = new Set(items.map(i => i.id)), home = items[0].id, tabs = items.slice(0, 4), noMore = items.length <= 4, roleLabel = me.chain ? 'TỔNG' : me.leader ? 'Leader' : me.acc ? 'Kế toán' : 'Quản lý';
    const link = i => `<a href="#/${i.id}" data-id="${i.id}"><span class="ic">${gi(i.icon)}</span><span class="lbl">${esc(i.short || i.label)}</span></a>`;
    const brand = `<a class="brand" href="#/"><img src="/logo.png" alt="Logo Kẻng BBQ"><span><b>Tài Chính CN</b><small>Kẻng BBQ · ${roleLabel}</small></span></a>`;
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
      $('#branchSel').onchange = e => { clearReportMem(); localStorage.setItem('nv-branch', e.target.value); routeFn(); };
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
    const fresh = await api('/api/auth/me');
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
  document.body.innerHTML = `<section class="auth-hero"><img src="/logo.png" alt="Logo Kẻng BBQ"><div class="name">Tài Chính CN</div><div class="sub">Kẻng BBQ · thu chi và báo cáo tài chính từng chi nhánh</div>
    <ul><li>${gi('cash')} Theo dõi tiền mặt và chuyển khoản</li><li>${gi('wallet')} Tài khoản chi tiêu riêng từng chi nhánh</li><li>${gi('table')} Lãi gộp, lãi ròng, trị giá tồn kho tự động</li></ul></section>
    <section class="auth-pane"><div style="width:min(400px,100%)"><form class="card" id="f" style="padding:30px"><h1>Đăng nhập</h1><p class="muted" style="margin-top:0">Dành cho quản lý và leader chi nhánh, quản lý chuỗi.</p>
    <p><label for="u">Tên đăng nhập</label><input id="u" autocomplete="username" required autofocus></p><p><label for="p">Mật khẩu</label><input id="p" type="password" autocomplete="current-password" required></p>
    <button class="primary" style="width:100%;padding:14px;margin-top:6px">Đăng nhập</button>${hint ? `<p class="demo-hint">${ic('alert')} ${esc(hint)}</p>` : ''}</form></div></section>`;
  $('#f').onsubmit = safe(async e => { e.preventDefault(); await post('/api/auth/login', { username: $('#u').value, password: $('#p').value }); location.hash = ''; location.reload(); });
}
boot();
