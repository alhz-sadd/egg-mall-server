'use strict';

const Controller = require('egg').Controller;

/**
 * @controller Security 安全管理
 */
class SecurityController extends Controller {
  /**
   * @summary 获取 IP 黑名单列表
   * @router get /api/admin-inner/security/ip-blacklist
   */
  async getIpBlacklist() {
    const { ctx, service } = this;
    const list = await service.security.getIpBlacklist();
    ctx.body = {
      code: 200,
      message: '获取成功',
      data: list,
    };
  }

  /**
   * @summary 添加 IP 到黑名单
   * @router post /api/admin-inner/security/ip-blacklist
   */
  async addIpToBlacklist() {
    const { ctx, service } = this;
    const { ip, remark } = ctx.request.body;

    if (!ip) {
      ctx.throw(400, 'IP 地址不能为空');
    }

    await service.security.addIpToBlacklist(ip, remark);
    
    ctx.body = {
      code: 200,
      message: '添加成功',
      data: null,
    };
  }

  /**
   * @summary 从黑名单移除 IP
   * @router delete /api/admin-inner/security/ip-blacklist
   */
  async removeIpFromBlacklist() {
    const { ctx, service } = this;
    const { ip } = ctx.query;

    if (!ip) {
      ctx.throw(400, 'IP 地址不能为空');
    }

    await service.security.removeIpFromBlacklist(ip);

    ctx.body = {
      code: 200,
      message: '移除成功',
      data: null,
    };
  }
}

module.exports = SecurityController;
