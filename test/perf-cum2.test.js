import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudApp } from './cloud-env.js';
import { clearRevokeCache, syncRevocations } from '../src/cloud/session-cookie.js';

const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

test('Cụm 2 Tài Chính: sc_tc giảm 1 DB query & CTE /api/fund, /api/cashbank, /api/cashbank/report đúng số liệu', async () => {
  const { db, app, pg, rawDb } = await createCloudApp({
    syncSecret: 'sec-tc-perf',
    seed: async ({ run, hashPw }) => {
      await run("insert into tc_branches (id, name) values (1, 'Kẻng Q1'), (2, 'Kẻng Q3')");
      const pw = await hashPw('demo1234');
      await run("insert into tc_users (username, name, role, pass, branch_id) values ('ql1', 'QL Q1', 'quanly', ?, 1)", pw);
    },
  });
  try {
    let qCount = 0;
    const countedDb = {
      all: (...a) => { qCount++; return rawDb.all(...a); },
      get: (...a) => { qCount++; return rawDb.get(...a); },
      run: (...a) => { qCount++; return rawDb.run(...a); },
      insert: (...a) => { qCount++; return rawDb.insert(...a); },
      tx: fn => rawDb.tx(fn),
    };
    const login = async u => {
      const r = await app.handle(new Request('https://tc.test/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: u, password: 'demo1234' }),
      }), { db: countedDb });
      assert.equal(r.status, 200);
      const cs = r.headers.getSetCookie();
      return { sid: cs.find(c => c.startsWith('sid_tc='))?.split(';')[0], sc: cs.find(c => c.startsWith('sc_tc='))?.split(';')[0] };
    };
    const adm = await login('admin'), ql1 = await login('ql1');
    assert.ok(adm.sid && adm.sc, 'login phải cấp cả sid_tc và sc_tc');

    // Seed qua API thật
    const post = (ck, p, body) => app.handle(new Request('https://tc.test' + p, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: ck }, body: JSON.stringify(body),
    }), { db: countedDb });
    assert.equal((await post(ql1.sid, '/api/revenue', { date: today, cash: 1000000, transfer: 2000000, note: 'DT' })).status, 200);
    assert.equal((await post(ql1.sid, '/api/costs', { date: today, cat: 'Điện nước', method: 'tienmat', amount: 200000, note: 'CP' })).status, 200);
    assert.equal((await post(adm.sid, '/api/fund/nap', { branch_id: 1, date: today, amount: 500000, note: 'Nạp' })).status, 200);
    assert.equal((await post(ql1.sid, '/api/expenses', { date: today, cat: 'Rau Củ Quả', amount: 150000, note: 'Chi' })).status, 200);

    qCount = 0;
    const fNoSc = await app.handle(new Request('https://tc.test/api/fund?branch=1', { headers: { Cookie: adm.sid } }), { db: countedDb });
    assert.equal(fNoSc.status, 200);
    const qWithout = qCount;

    qCount = 0;
    const fWithSc = await app.handle(new Request('https://tc.test/api/fund?branch=1', { headers: { Cookie: `${adm.sid}; ${adm.sc}` } }), { db: countedDb });
    assert.equal(fWithSc.status, 200);
    const qWith = qCount;
    assert.equal(qWith, qWithout - 1, `có sc_tc phải giảm 1 DB query (${qWithout} -> ${qWith})`);
    const fundData = await fWithSc.json();
    assert.equal(fundData.nap_total, 500000);
    assert.equal(fundData.spent_total, 150000);
    assert.equal(fundData.balance, 350000);

    // CTE /api/cashbank và /api/cashbank/report
    qCount = 0;
    const cbRes = await app.handle(new Request('https://tc.test/api/cashbank?branch=1&mode=all', { headers: { Cookie: `${adm.sid}; ${adm.sc}` } }), { db: countedDb });
    assert.equal(cbRes.status, 200);
    assert.ok(qCount <= 4, `/api/cashbank CTE với sc_tc phải <= 4q, thực tế ${qCount}q`);
    const cb = await cbRes.json();
    assert.equal(cb.summary.main_cash, 800000);
    assert.equal(cb.summary.main_bank, 1500000); // 2,000,000 thu CK - 500,000 nạp quỹ CK

    const cbrRes = await app.handle(new Request('https://tc.test/api/cashbank/report?mode=all', { headers: { Cookie: `${adm.sid}; ${adm.sc}` } }), { db: countedDb });
    assert.equal(cbrRes.status, 200);
    const cbr = await cbrRes.json();
    assert.ok(Array.isArray(cbr.cols) && cbr.cols.some(r => r.id === 1 && r.main_cash === 800000));

    // Tampered sc_tc falls back cleanly
    const tRes = await app.handle(new Request('https://tc.test/api/fund?branch=1', { headers: { Cookie: `${adm.sid}; sc_tc=tampered.value` } }), { db: countedDb });
    assert.equal(tRes.status, 200);

    // Thu hồi phiên xuyên isolate: /internal/sync khóa ql1 -> POST chặn ngay 401, GET chặn sau sync
    await pg.exec('create table if not exists app_session_revokes (scope text not null, user_id int not null default 0, revoked_at bigint not null, primary key (scope, user_id))');
    const synRes = await app.handle(new Request('https://tc.test/internal/sync', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Sync-Secret': 'sec-tc-perf' },
      body: JSON.stringify({ branches: [], account: { username: 'ql1', name: 'QL Q1', role: 'quanly', branch_id: 1, active: false } }),
    }), { db: rawDb });
    assert.equal(synRes.status, 200);
    clearRevokeCache();
    const postRev = await app.handle(new Request('https://tc.test/api/revenue', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: `${ql1.sid}; ${ql1.sc}` },
      body: JSON.stringify({ date: today, cash: 1000, transfer: 0 }),
    }), { db: rawDb });
    assert.equal(postRev.status, 401);
    await syncRevocations(rawDb, 'tc', { force: true });
    const getRev = await app.handle(new Request('https://tc.test/api/revenue', {
      headers: { Cookie: `${ql1.sid}; ${ql1.sc}` },
    }), { db: rawDb });
    assert.equal(getRev.status, 401);
  } finally {
    await db.close();
  }
});
