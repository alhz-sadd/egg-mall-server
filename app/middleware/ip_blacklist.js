'use strict';

/**
 * IP 黑名单中间件
 * 拦截任何在黑名单中的 IP 请求
 */
module.exports = () => {
  return async function ipBlacklist(ctx, next) {
    const { app } = ctx;
    
    // 获取客户端真实 IP
    let ip = ctx.realIp;

    if (!ip) {
      return await next();
    }

    // IP 标准化处理：去除 IPv6 映射前缀
    if (ip.startsWith('::ffff:')) {
      ip = ip.substring(7);
    }
    if (ip === '::1' || ip === 'localhost') {
      ip = '127.0.0.1';
    }

    // 记录日志：方便调试查看当前请求被解析出的真实 IP
    ctx.logger.info(`[IP黑名单检查] 访问 IP: ${ip}, URL: ${ctx.url}`);

    // 从 Redis 中查询该 IP 是否在黑名单中
    // 使用 Redis Hash 存储，Key 名为 system:ip_blacklist_hash
    const isBlacklisted = await app.redis.hexists('system:ip_blacklist_hash', ip);

    if (isBlacklisted) {
      ctx.logger.warn(`[IP拦截] 拦截黑名单 IP 访问: ${ip}, 请求路径: ${ctx.url}`);
      ctx.status = 403;
      ctx.body = {
        code: 403,
        message: 'Your IP has been blacklisted and access is prohibited.',
      };
      return;
    }

    await next();
  };
};
