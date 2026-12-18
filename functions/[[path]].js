// Cloudflare Pages Functions cho TÀI CHÍNH. Bí mật (SYNC_SECRET) đặt trên Cloudflare, không để trong code.
import { createApp } from '../src/cloud/app.js';
import { connectPostgres, readCache } from '../src/cloud/pg.js';

let app; // dựng 1 lần mỗi isolate
export async function onRequest({ request, env, waitUntil }) {
  const url = env.HYPERDRIVE?.connectionString || env.DATABASE_URL;
  if (!url) return Response.json({ error: 'Chưa cấu hình kết nối database (Hyperdrive hoặc DATABASE_URL)' }, { status: 500 });
  app ||= createApp({ syncSecret: env.SYNC_SECRET || '', sessionSecret: env.SESSION_SECRET || env.SYNC_SECRET || '', khoUrl: env.KIEMKHO_URL || 'https://kengbbq-kiemkho.pages.dev', khoTongUrl: env.TONGKHO_URL || 'https://kengbbq-tongkho.pages.dev', directPg: env.DIRECT_PG !== '0' });
  const t0 = performance.now();
  const { db: raw, stats, close } = connectPostgres(url, { ssl: !env.HYPERDRIVE, max: 4 });
  const db = request.method === 'GET' ? readCache(raw) : raw;
  const bg = [];
  const track = p => { const pr = Promise.resolve(p).catch(() => {}); bg.push(pr); waitUntil(pr); };
  try {
    const res = await app.handle(request, { db, assets: r => env.ASSETS.fetch(r), waitUntil: track });
    const tot = performance.now() - t0;
    const h = new Headers(res.headers);
    h.set('Server-Timing', `db;dur=${stats.ms.toFixed(1)};desc="${stats.q}q", tot;dur=${tot.toFixed(1)}`);
    if (tot > 800 || res.status >= 500) console.log(JSON.stringify({ app: 'taichinh', m: request.method, p: new URL(request.url).pathname, s: res.status, tot: Math.round(tot), dbMs: Math.round(stats.ms), dbQ: stats.q }));
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
  } finally {
    waitUntil((async () => {
      while (bg.length) {
        const batch = bg.splice(0);
        await Promise.allSettled(batch);
      }
      await close();
    })());
  }
}
