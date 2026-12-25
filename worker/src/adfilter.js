// Cloudflare Workers 版 HLS / m3u8 服务端去广告。
// 规则与 Docker 版 app/adfilter.py（参考 MoonTVPlus hls-ad-filter）的「默认规则」完全一致：
//   - 关键字命中切片 URL 时，连同其 #EXTINF 行一起丢弃
//   - 移除 #EXT-X-DISCONTINUITY
//   - 可选丢弃极短切片
//   - 全被删光时回退原文（安全兜底，避免黑屏）
//   - ?adblock=false 关闭过滤且递归到子 m3u8
// Workers 运行时禁用 eval / new Function，无法执行自定义去广告代码（Docker 版的 Python 沙箱）；
// 因此本版只提供配置化规则，配置项 custom_code 会被忽略并在 /adfilter 返回 custom_supported=false。
import { b64u, DEFAULT_AD_KEYWORDS, defaultAdConfig } from './core.js';

export const DEFAULT_KEYWORDS = DEFAULT_AD_KEYWORDS;
export const defaultConfig = defaultAdConfig;

const EXTINF_RE = /^#EXTINF:([0-9]*\.?[0-9]+)/i;

export function emptyStats() {
  return {
    requests: 0, filtered_requests: 0, removed_segments: 0,
    removed_discontinuity: 0, bytes_saved: 0, last_hit_at: 0,
  };
}

export function normalizeKeywords(v) {
  if (typeof v === 'string') v = v.split(/[\r\n,;]+/);
  if (!Array.isArray(v)) return DEFAULT_KEYWORDS.slice();
  const out = v.map(x => String(x == null ? '' : x).trim().toLowerCase()).filter(Boolean);
  return out.length ? Array.from(new Set(out)) : [];
}

// 合并配置补丁（POST /adfilter 与配置导入共用），只保留白名单字段
export function normalizeConfig(input, baseCfg) {
  const cfg = Object.assign(defaultConfig(), baseCfg && typeof baseCfg === 'object' ? baseCfg : {});
  const src = input && typeof input === 'object' ? input : {};
  if ('enabled' in src) cfg.enabled = !!src.enabled;
  if ('strip_discontinuity' in src) cfg.strip_discontinuity = !!src.strip_discontinuity;
  if ('keywords' in src) cfg.keywords = normalizeKeywords(src.keywords);
  if ('short_clip_sec' in src) {
    const n = parseFloat(src.short_clip_sec);
    cfg.short_clip_sec = Number.isFinite(n) && n > 0 ? n : 0;
  }
  if ('version' in src) cfg.version = parseInt(src.version, 10) || 0;
  if (!Array.isArray(cfg.keywords)) cfg.keywords = normalizeKeywords(cfg.keywords);
  return cfg;
}

function byteLen(s) { return new TextEncoder().encode(s).length; }

// 返回 { text, inc }；inc 为本次统计增量
export function filterM3u8(content, cfg, opts = {}) {
  const force = !!(opts && opts.force);
  const c = Object.assign(defaultConfig(), cfg || {});
  const inc = { removed_segments: 0, removed_discontinuity: 0, bytes_saved: 0, custom: false };
  if (!content || (!force && !c.enabled)) return { text: content || '', inc };
  const kws = normalizeKeywords(c.keywords).map(k => k.toLowerCase());
  const short = Number(c.short_clip_sec) || 0;
  const lines = String(content).split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const low = line.toLowerCase();
    if (c.strip_discontinuity && low.includes('#ext-x-discontinuity')) {
      inc.removed_discontinuity++;
      inc.bytes_saved += byteLen(line) + 1;
      continue;
    }
    if (low.includes('#extinf:')) {
      const nxt = i + 1 < lines.length ? lines[i + 1] : '';
      const m = EXTINF_RE.exec(line.trim());
      const dur = m ? parseFloat(m[1]) : 0;
      const hitKw = kws.some(k => nxt.toLowerCase().includes(k));
      const hitShort = !!(short && dur > 0 && dur <= short);
      if (hitKw || hitShort) {
        inc.removed_segments++;
        inc.bytes_saved += byteLen(line) + byteLen(nxt) + 2;
        i += 1;
        continue;
      }
    }
    out.push(line);
  }
  let text = out.join('\n') + (/\r?\n$/.test(String(content)) ? '\n' : '');
  // 安全兜底：全部切片被规则删光则回退原文
  if (String(content).includes('#EXTINF:') && !text.includes('#EXTINF:')) {
    text = String(content);
    inc.removed_segments = 0;
    inc.removed_discontinuity = 0;
    inc.bytes_saved = 0;
  }
  return { text, inc };
}

// 把统计增量累加到全量统计对象（原地修改并返回）
export function accumulate(stats, inc, content, text) {
  const s = Object.assign(emptyStats(), stats || {});
  s.requests += 1;
  const changed = text !== content || !!(inc && inc.custom);
  if (changed) { s.filtered_requests += 1; s.last_hit_at = Math.floor(Date.now() / 1000); }
  ['removed_segments', 'removed_discontinuity', 'bytes_saved'].forEach(k => {
    s[k] += Math.max(0, parseInt((inc && inc[k]) || 0, 10) || 0);
  });
  return s;
}

function proxyUrl(abs, base, adblock) {
  return String(base || '').replace(/\/+$/, '') + '/p/' + b64u(abs) + (adblock ? '' : '?adblock=false');
}

// 把 m3u8 中的分片 / 子播放列表 / 密钥 URI 重写为 /p/ 代理地址，
// 保证子请求继续走代理（防盗链头透传）并递归沿用同一 adblock 开关。
export function rewriteM3u8(text, targetUrl, base, opts = {}) {
  const adblock = !(opts && opts.adblock === false);
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    if (line.startsWith('#')) {
      out.push(line.replace(/URI="([^"]+)"/g, (m, uri) => {
        if (/^(data:|blob:)/i.test(uri)) return m;
        let abs;
        try { abs = new URL(uri, targetUrl).href; } catch (e) { return m; }
        return 'URI="' + proxyUrl(abs, base, adblock) + '"';
      }));
    } else if (line.trim()) {
      const uri = line.trim();
      if (/^(data:|blob:)/i.test(uri)) { out.push(line); continue; }
      let abs;
      try { abs = new URL(uri, targetUrl).href; } catch (e) { out.push(line); continue; }
      out.push(proxyUrl(abs, base, adblock));
    } else {
      out.push(line);
    }
  }
  return out.join('\n') + '\n';
}

export function adblockEnabled(url) {
  const v = String((url && url.searchParams && url.searchParams.get('adblock')) || '1').trim().toLowerCase();
  return !['false', '0', 'no', 'off'].includes(v);
}

export function isM3u8(urlLike, contentType, head) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('mpegurl') || ct.includes('application/vnd.apple.mpegurl')) return true;
  try { if (/\.m3u8?(\?|$)/i.test(new URL(String(urlLike)).pathname)) return true; } catch (e) { /* ignore */ }
  return /^\s*#EXTM3U/i.test(String(head || ''));
}
