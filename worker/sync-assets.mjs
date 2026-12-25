// 把 Docker 版的管理台样式 app/ui/app.css 同步为可被 Worker 内联的模块 src/assets.js。
// 用法：node worker/sync-assets.mjs（在仓库根目录或 worker 目录执行均可）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cssPath = path.resolve(here, '..', 'app', 'ui', 'app.css');
const outPath = path.resolve(here, 'src', 'assets.js');

const css = fs.readFileSync(cssPath, 'utf8');
if (/<\/style/i.test(css)) {
  console.error('app.css 含有 </style> 字样，无法安全内联');
  process.exit(1);
}
const banner = '// 由 worker/sync-assets.mjs 自动生成（来源 app/ui/app.css），请勿手工修改。\n';
fs.writeFileSync(outPath, banner + 'export const APP_CSS = ' + JSON.stringify(css) + ';\n', 'utf8');
console.log('已生成 ' + path.relative(here, outPath) + '（' + css.length + ' 字符）');
