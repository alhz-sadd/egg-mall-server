'use strict';

const Service = require('egg').Service;

class SecurityService extends Service {
  /**
   * 将 IP 添加到黑名单
   * @param {string} ip IP 地址
   * @param {string} remark 备注
   */
  async addIpToBlacklist(ip, remark = '手动封禁') {
    const { redis } = this.app;
    // 使用 Hash 存储，Key 为 system:ip_blacklist_hash, Field 为 IP, Value 为备注
    await redis.hset('system:ip_blacklist_hash', ip, remark);
    this.ctx.logger.info(`[IP黑名单] 已添加 IP: ${ip}, 备注: ${remark}`);
  }

  /**
   * 将 IP 从黑名单移除
   * @param {string} ip IP 地址
   */
  async removeIpFromBlacklist(ip) {
    const { redis } = this.app;
    await redis.hdel('system:ip_blacklist_hash', ip);
    this.ctx.logger.info(`[IP黑名单] 已移除 IP: ${ip}`);
  }

  /**
   * 获取所有黑名单 IP 列表 (带备注)
   */
  async getIpBlacklist() {
    const { redis } = this.app;
    const data = await redis.hgetall('system:ip_blacklist_hash');
    // 转换为数组格式返回
    return Object.keys(data).map(ip => ({
      ip,
      remark: data[ip],
    }));
  }

  /**
   * 检查 IP 是否在黑名单中
   * @param {string} ip IP 地址
   */
  async isIpBlacklisted(ip) {
    const { redis } = this.app;
    return await redis.hexists('system:ip_blacklist_hash', ip);
  }
}

module.exports = SecurityService;
