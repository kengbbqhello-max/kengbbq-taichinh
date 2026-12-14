// Dựng dist cho Cloudflare Pages (project kengbbq-taichinh): node build.mjs.
// Đóng gói asset .js/.css có content-hash (/assets/<name>.<hash>.<ext>) để trình duyệt cache immutable 1 năm.
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { extname, basename, join } from 'node:path';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/assets', { recursive: true });
cpSync('public', 'dist', { recursive: true });

const hash8 = buf => createHash('sha256').update(buf).digest('hex').slice(0, 8);
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rootFiles = readdirSync('dist', { withFileTypes: true }).filter(d => d.isFile()).map(d => d.name);
const assetFiles = rootFiles.filter(f => /\.(js|css)$/.test(f));

const contents = new Map(assetFiles.map(f => [f, readFileSync(join('dist', f), 'utf8')]));
const applyMap = (text, map) => {
  let out = text;
  for (const [oldUrl, newUrl] of map) {
    out = out.replace(new RegExp(`(['"\\(])${escRe(oldUrl)}(['"\\)])`, 'g'), `$1${newUrl}$2`);
  }
  return out;
};
// Lặp cố định điểm để chuỗi import nhiều tầng (app.js -> core.js -> icons.js) luôn khớp hash cuối cùng.
let finalMap = new Map(assetFiles.map(f => ['/' + f, '/' + f]));
let finalContents = new Map(contents);
for (let pass = 0; pass < 6; pass++) {
  const nextContents = new Map();
  const nextMap = new Map();
  for (const f of assetFiles) {
    const out = applyMap(contents.get(f), finalMap);
    const ext = extname(f), base = basename(f, ext);
    nextContents.set(f, out);
    nextMap.set('/' + f, `/assets/${base}.${hash8(out)}${ext}`);
  }
  const same = [...nextMap].every(([k, v]) => finalMap.get(k) === v);
  finalMap = nextMap;
  finalContents = nextContents;
  if (same) break;
}
const writtenAssets = new Set();
for (const f of assetFiles) {
  const newUrl = finalMap.get('/' + f);
  writeFileSync(join('dist', newUrl.slice(1)), finalContents.get(f));
  writtenAssets.add(newUrl);
  unlinkSync(join('dist', f));
}
for (const f of assetFiles) {
  const body = finalContents.get(f);
  for (const m of body.matchAll(/\/assets\/[A-Za-z0-9_.-]+\.(?:js|css)/g)) {
    if (!writtenAssets.has(m[0])) throw new Error(`Thiếu file đích ${m[0]} được import từ ${f}`);
  }
}
for (const f of rootFiles.filter(f => f.endsWith('.html'))) {
  const htmlPath = join('dist', f);
  const updated = applyMap(readFileSync(htmlPath, 'utf8'), finalMap);
  writeFileSync(htmlPath, updated);
  for (const oldUrl of finalMap.keys()) {
    if (new RegExp(`["']${escRe(oldUrl)}["']`).test(updated)) {
      throw new Error(`Chưa đổi hết đường dẫn ${oldUrl} trong ${f}`);
    }
  }
  for (const m of updated.matchAll(/\/assets\/[A-Za-z0-9_.-]+\.(?:js|css)/g)) {
    if (!writtenAssets.has(m[0])) throw new Error(`Thiếu file đích ${m[0]} trong ${f}`);
  }
}

writeFileSync('dist/_routes.json', JSON.stringify({ version: 1, include: ['/api/*', '/internal/*', '/sso'], exclude: [] }, null, 1));
writeFileSync('wrangler.toml', `# Tạo tự động bởi build.mjs (không sửa tay, không đưa lên GitHub)
name = "kengbbq-taichinh"
pages_build_output_dir = "dist"
compatibility_date = "2026-04-01"
compatibility_flags = ["nodejs_compat"]

# Cho code chạy gần database (Supabase Tokyo), đỡ mỗi truy vấn một vòng xa
[placement]
mode = "smart"

[vars]
KIEMKHO_URL = "https://kengbbq-kiemkho.pages.dev"

# Hyperdrive nối tới Supabase (mã cấu hình, không phải bí mật)
[[hyperdrive]]
binding = "HYPERDRIVE"
id = "070088671a13463d8c348a61fa56b50b"
`);
writeFileSync('dist/_headers', [
  '/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n',
  '/fonts/*\n  Cache-Control: public, max-age=31536000, immutable\n',
  '/vendor/*\n  Cache-Control: public, max-age=2592000\n',
  '/img/*\n  Cache-Control: public, max-age=604800\n',
  '/logo.png\n  Cache-Control: public, max-age=604800\n',
  '/*.html\n  Cache-Control: no-cache\n',
  '/\n  Cache-Control: no-cache\n',
].join(''));
console.log(`Đã dựng dist (${finalMap.size} assets đã hash)`);
