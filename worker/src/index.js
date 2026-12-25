import { handleRequest, handleScheduled } from './app.js';

export default {
  async fetch(request, env, ctx) {
    return handleRequest(request, env, ctx);
  },
  // Cloudflare Cron Triggers：默认 UTC 19:00（北京时间 03:00）执行直播源自动检测
  async scheduled(event, env, ctx) {
    ctx.waitUntil(handleScheduled(env));
  },
};
