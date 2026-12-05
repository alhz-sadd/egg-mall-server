'use strict';

/**
 * IP 黑名单中间件
 * 拦截任何在黑名单中的 IP 请求
 */
module.exports = () => {
  return async function ipBlacklist(ctx, next) {
    const { app, redis } = ctx;
    
    // 获取客户端真实 IP
    const ip = ctx.realIp;

    if (!ip) {
      return await next();
    }

    // 从 Redis 中查询该 IP 是否在黑名单中
    // 使用 Redis Hash 存储，Key 名为 system:ip_blacklist_hash
    const isBlacklisted = await app.redis.hexists('system:ip_blacklist_hash', ip);

    if (isBlacklisted) {
      ctx.logger.warn(`[IP拦截] 拦截黑名单 IP 访问: ${ip}, 请求路径: ${ctx.url}`);
      ctx.status = 403;
      ctx.body = {
        code: 403,
        message: '您的 IP 已被列入黑名单，禁止访问。',
      };
      return;
    }

    await next();
  };
};
