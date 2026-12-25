// 存储适配：绑定 D1 时用 D1（表 kv），否则用 KV。文档以 JSON 字符串存放在 key 下。
export function createStore(env) {
  if (env.DB) return d1Store(env.DB);
  if (env.KV) return kvStore(env.KV);
  throw new Error('未绑定存储：请在 wrangler.toml 中配置 D1（binding = "DB"）或 KV（binding = "KV"）');
}

function d1Store(db) {
  return {
    kind: 'd1',
    async get(key, fallback = null) {
      try {
        const row = await db.prepare('SELECT value FROM kv WHERE key = ?').bind(key).first();
        if (!row || row.value == null) return fallback;
        return JSON.parse(row.value);
      } catch (e) {
        return fallback;
      }
    },
    async put(key, value) {
      await db.prepare(
        'INSERT INTO kv (key, value, updated_at) VALUES (?, ?, unixepoch()) ' +
        'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = unixepoch()'
      ).bind(key, JSON.stringify(value)).run();
    },
    async del(key) {
      await db.prepare('DELETE FROM kv WHERE key = ?').bind(key).run();
    },
  };
}

function kvStore(kv) {
  return {
    kind: 'kv',
    async get(key, fallback = null) {
      try {
        const v = await kv.get(key, 'json');
        return v == null ? fallback : v;
      } catch (e) {
        return fallback;
      }
    },
    async put(key, value) {
      await kv.put(key, JSON.stringify(value));
    },
    async del(key) {
      await kv.delete(key);
    },
  };
}
