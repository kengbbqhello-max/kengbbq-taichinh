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
const urlMap = new Map();
for (const f of assetFiles) {
  const ext = extname(f), base = basename(f, ext);
  urlMap.set('/' + f, `/assets/${base}.${hash8(contents.get(f))}${ext}`);
}
// Hai lượt: viết lại import nội bộ giữa các file .js/.css rồi tính lại hash cuối cùng.
const rewriteRefs = text => {
  let out = text;
  for (const [oldUrl, newUrl] of urlMap) {
    out = out.replace(new RegExp(`(['"\\(])${escRe(oldUrl)}(['"\\)])`, 'g'), `$1${newUrl}$2`);
  }
  return out;
};
const finalMap = new Map();
const finalContents = new Map();
for (const f of assetFiles) {
  const rewritten = rewriteRefs(contents.get(f));
  const ext = extname(f), base = basename(f, ext);
  const newUrl = `/assets/${base}.${hash8(rewritten)}${ext}`;
  finalMap.set('/' + f, newUrl);
  finalContents.set(f, rewritten);
}
const rewriteFinal = text => {
  let out = text;
  for (const [oldUrl, newUrl] of finalMap) {
    out = out.replace(new RegExp(`(['"\\(])${escRe(oldUrl)}(['"\\)])`, 'g'), `$1${newUrl}$2`);
  }
  return out;
};
for (const f of assetFiles) {
  const finalBody = rewriteFinal(finalContents.get(f));
  const newUrl = finalMap.get('/' + f);
  writeFileSync(join('dist', newUrl.slice(1)), finalBody);
  unlinkSync(join('dist', f));
}
for (const f of rootFiles.filter(f => f.endsWith('.html'))) {
  const htmlPath = join('dist', f);
  const updated = rewriteFinal(readFileSync(htmlPath, 'utf8'));
  writeFileSync(htmlPath, updated);
  for (const oldUrl of finalMap.keys()) {
    if (new RegExp(`["']${escRe(oldUrl)}["']`).test(updated)) {
      throw new Error(`Chưa đổi hết đường dẫn ${oldUrl} trong ${f}`);
    }
  }
}

writeFileSync('dist/_routes.json', JSON.stringify({ version: 1, include: ['/api/*', '/internal/*', '/sso'], exclude: [] }, null, 1));
writeFileSync('wrangler.toml', `# Tạo tự động bởi build.mjs (không sửa tay, không đưa lên GitHub)
name = "kengbbq-taichinh"
pages_build_output_dir = "dist"
compatibility_date = "2026-04-01"
compatibility_flags = ["nodejs_compat"]

[observability.logs]
enabled = true
invocation_logs = false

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
