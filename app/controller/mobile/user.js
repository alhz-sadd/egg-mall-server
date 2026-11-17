'use strict';

const Controller = require('egg').Controller;

/**
 * @Controller 移动端-用户相关
 * 移动端用户控制器
 */
class UserController extends Controller {
  /**
   * @summary 用户注册
   * @description 使用手机号、密码、确认密码、邀请码进行注册
   * @router post /api/mobile/users/register
   * @request body RegisterRequest *body 注册信息
   * @response 200 ApiResponse 注册成功
   */
  async register() {
    const { ctx, service } = this;

    // 获取注册 IP
    const clientIp = ctx.realIp;

    const { phone, password, confirm_password, invite_code, user_phone, user_password, user_invite_code } = ctx.request.body;

    // 兼容两种参数名，并确保是字符串后去除所有空格（包括中间的空格）
    const registerPhone = typeof (user_phone || phone) === 'string' ? (user_phone || phone).replace(/\s+/g, '') : String(user_phone || phone || '').replace(/\s+/g, '');
    const registerPassword = user_password || password;
    const registerInviteCode = typeof (user_invite_code || invite_code) === 'string' ? (user_invite_code || invite_code).replace(/\s+/g, '') : String(user_invite_code || invite_code || '').replace(/\s+/g, '');

    // 基础参数校验
    ctx.assert(registerPhone, 422, ctx.__('user.phone_empty'));
    ctx.assert(registerPhone.length <= 20, 422, ctx.__('user.phone_length_error') || '账号长度不能超过20位');
    ctx.assert(registerPassword, 422, ctx.__('auth.pwd_empty'));
    ctx.assert(registerPassword.length >= 6 && registerPassword.length <= 32, 422, ctx.__('auth.pwd_length_error') || '密码长度需在6-32位之间');
    ctx.assert(confirm_password, 422, ctx.__('auth.confirm_pwd_empty'));

    const user = await service.user.register({
      user_phone: registerPhone,
      user_password: registerPassword,
      confirm_password,
      user_invite_code: registerInviteCode,
      user_ip: clientIp,
    });

    ctx.body = {
      code: 200,
      message: ctx.__('auth.register_success'),
      data: user,
    };
  }

  /**
   * @summary 用户登录
   * @description 使用手机号和密码登录，返回 JWT Token
   * @router post /api/mobile/users/login
   * @request body LoginRequest *body 登录信息
   * @response 200 ApiResponse 登录成功
   */
  async login() {
    const { ctx, service } = this;
    const { phone, password, user_phone, user_password } = ctx.request.body;

    // 兼容两种参数名：phone/password 或 user_phone/user_password
    const loginPhone = user_phone || phone;
    const loginPassword = user_password || password;

    ctx.assert(loginPhone, 422, ctx.__('user.phone_empty'));
    ctx.assert(loginPassword, 422, ctx.__('auth.pwd_empty'));

    // 获取域名判断店铺归属
    let host = ctx.request.header.origin || ctx.request.header.host || '';
    host = host.replace(/^https?:\/\//, '');

    // 如果带有端口号，去掉端口号进行匹配
    const hostWithoutPort = host.split(':')[0];

    let shopId = ctx.request.header['shop-id'] ? parseInt(ctx.request.header['shop-id'], 10) : 0;

    if (!shopId && host) {
      const binding = await ctx.model.ShopH5Binding.findOne({
        where: {
          [ctx.app.Sequelize.Op.or]: [
            { h5_url: { [ctx.app.Sequelize.Op.like]: `%${host}%` } },
            { h5_url: { [ctx.app.Sequelize.Op.like]: `%${hostWithoutPort}%` } },
          ],
          type: 'h5',
        },
      });
      if (binding) {
        shopId = binding.shop_id;
      }
    }

    const meta = {
      ip: ctx.realIp,
      userAgent: ctx.get('user-agent') || '',
      shopId,
    };
    const result = await service.user.login({ user_phone: loginPhone, user_password: loginPassword }, meta);

    ctx.body = {
      code: 200,
      message: ctx.__('auth.login_success'),
      data: result,
    };
  }

  /**
   * @summary 用户退出登录
   * @description 退出登录并记录退出日志（前端需清除本地 token）
   * @router post /api/mobile/users/logout
   * @request header string Authorization Bearer token
   * @response 200 ApiResponse 退出成功
   */
  async logout() {
    const { ctx, service } = this;

    // 取消了个人中心的登出日志记录
    ctx.body = {
      code: 200,
      message: ctx.__('auth.logout_success'),
      data: null,
    };
  }

  /**
   * @summary 获取当前登录用户信息
   * @description 获取当前登录用户的详细信息
   * @router get /api/mobile/users/current
   * @request header string Authorization Bearer token
   * @response 200 ApiResponse 用户信息
   */
  async current() {
    const { ctx, service } = this;

    // 强制禁用移动端 GET 请求缓存
    ctx.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    ctx.set('Pragma', 'no-cache');
    ctx.set('Expires', '0');

    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;
    ctx.logger.info('Parsed userId from token:', userId, 'ctx.state.user:', ctx.state.user);

    if (!userId) {
      ctx.throw(401, ctx.__('common.missing_credentials') || 'Missing userId in token');
    }

    // 获取用户基本信息和钱包余额，如果找不到钱包，默认为 0
    const [ userModel, wallet ] = await Promise.all([
      service.user.findById(userId),
      ctx.model.UserWallet.findOne({ where: { user_id: userId } }),
    ]);

    ctx.logger.info('findById result:', userModel);

    if (!userModel) {
      ctx.throw(404, ctx.__('user.user_not_exist'));
    }

    // 处理 Sequelize 模型转换为普通对象，并安全处理可能的 BigInt
    let user = userModel.toJSON ? userModel.toJSON() : userModel;
    user = JSON.parse(JSON.stringify(user, (key, value) =>
      (typeof value === 'bigint' ? value.toString() : value),
    ));

    // 补充 VIP 等级详情，确保字段始终存在
    user.vip_name = '普通用户';
    user.vip_benefit = '';
    if (user.shop_id && user.vip_level !== undefined) {
      const vipInfo = await service.vipLevel.getVipLevelDetails(user.shop_id, user.vip_level);
      if (vipInfo) {
        user.vip_name = vipInfo.level_name;
        user.vip_benefit = vipInfo.benefit;
      }
    }

    // 补充用户余额及钱包相关所有字段，确保结构完整
    user.balance = 0;
    user.recharge_balance = 0;
    user.voucher_balance = 0;
    user.freeze_voucher_balance = 0;
    user.static_income = 0;
    user.dynamic_income = 0;

    if (wallet) {
      user.balance = isNaN(Number(wallet.balance)) ? 0 : Number(Number(wallet.balance).toFixed(2));
      user.recharge_balance = isNaN(Number(wallet.recharge_balance)) ? 0 : Number(Number(wallet.recharge_balance).toFixed(2));
      user.voucher_balance = isNaN(Number(wallet.voucher_balance)) ? 0 : Number(Number(wallet.voucher_balance).toFixed(2));
      user.freeze_voucher_balance = isNaN(Number(wallet.freeze_voucher_balance)) ? 0 : Number(Number(wallet.freeze_voucher_balance).toFixed(2));
      user.static_income = isNaN(Number(wallet.static_income)) ? 0 : Number(Number(wallet.static_income).toFixed(2));
      user.dynamic_income = isNaN(Number(wallet.dynamic_income)) ? 0 : Number(Number(wallet.dynamic_income).toFixed(2));
    }

    ctx.body = {
      code: 200,
      message: 'success',
      data: {
        ...user,
        balance: user.balance,
      },
    };
  }

  /**
   * @summary 获取当前登录用户信息 (POST方式，防强缓存)
   * @description 获取当前登录用户的详细信息，专为解决TG端GET强缓存设计的POST接口
   * @router post /api/mobile/account/info-sync
   * @request header string Authorization Bearer token
   * @response 200 ApiResponse 用户信息
   */
  async currentSync() {
    const { ctx, service } = this;

    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;

    if (!userId) {
      ctx.throw(401, ctx.__('common.missing_credentials') || 'Missing userId in token');
    }

    const [ userModel, wallet ] = await Promise.all([
      service.user.findById(userId),
      ctx.model.UserWallet.findOne({ where: { user_id: userId } }),
    ]);

    if (!userModel) {
      ctx.throw(404, ctx.__('user.user_not_exist'));
    }

    let user = userModel.toJSON ? userModel.toJSON() : userModel;
    user = JSON.parse(JSON.stringify(user, (key, value) =>
      (typeof value === 'bigint' ? value.toString() : value),
    ));

    // 补充 VIP 等级详情，确保字段始终存在
    user.vip_name = '普通用户';
    user.vip_benefit = '';
    if (user.shop_id && user.vip_level !== undefined) {
      const vipInfo = await service.vipLevel.getVipLevelDetails(user.shop_id, user.vip_level);
      if (vipInfo) {
        user.vip_name = vipInfo.level_name;
        user.vip_benefit = vipInfo.benefit;
      }
    }

    // 补充用户余额及钱包相关所有字段，确保结构完整
    user.balance = 0;
    user.recharge_balance = 0;
    user.voucher_balance = 0;
    user.freeze_voucher_balance = 0;
    user.static_income = 0;
    user.dynamic_income = 0;

    if (wallet) {
      user.balance = isNaN(Number(wallet.balance)) ? 0 : Number(Number(wallet.balance).toFixed(2));
      user.recharge_balance = isNaN(Number(wallet.recharge_balance)) ? 0 : Number(Number(wallet.recharge_balance).toFixed(2));
      user.voucher_balance = isNaN(Number(wallet.voucher_balance)) ? 0 : Number(Number(wallet.voucher_balance).toFixed(2));
      user.freeze_voucher_balance = isNaN(Number(wallet.freeze_voucher_balance)) ? 0 : Number(Number(wallet.freeze_voucher_balance).toFixed(2));
      user.static_income = isNaN(Number(wallet.static_income)) ? 0 : Number(Number(wallet.static_income).toFixed(2));
      user.dynamic_income = isNaN(Number(wallet.dynamic_income)) ? 0 : Number(Number(wallet.dynamic_income).toFixed(2));
    }

    ctx.body = {
      code: 200,
      message: 'success',
      data: {
        ...user,
        balance: user.balance,
      },
    };
  }

  /**
   * @summary 获取当前用户邀请码及邀请收入
   * @description 返回当前用户的邀请码和邀请收入统计
   * @router get /api/mobile/users/invite-code
   * @request header string Authorization Bearer token
   * @response 200 ApiResponse 邀请信息
   */
  async inviteCode() {
    const { ctx, service } = this;
    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;

    const result = await service.user.getInviteInfo(userId);

    ctx.body = {
      code: 200,
      message: 'success',
      data: result,
    };
  }

  /**
   * @summary 修改当前用户 VIP 等级
   * @description 修改当前用户的 VIP 等级（1-4）
   * @router put /api/mobile/users/vip-level
   * @request header string Authorization Bearer token
   * @request body UpdateVipLevelRequest *body VIP 等级信息
   * @response 200 ApiResponse 修改成功
   */
  async updateVipLevel() {
    const { ctx, service } = this;
    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;

    const user = await service.user.updateVipLevel(userId, ctx.request.body);

    ctx.body = {
      code: 200,
      message: ctx.__('user.vip_level_update_success'),
      data: user,
    };
  }

  /**
   * @summary 获取当前用户账户余额
   * @description 返回当前用户的账户余额 (支持 GET)
   * @router get /api/mobile/users/balance
   * @request header string Authorization Bearer token
   * @response 200 ApiResponse 余额信息
   */
  async balance() {
    const { ctx, service } = this;

    // 强制禁用移动端 GET 请求缓存
    ctx.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    ctx.set('Pragma', 'no-cache');
    ctx.set('Expires', '0');

    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;

    const result = await service.user.getBalance(userId);

    ctx.body = {
      code: 200,
      message: 'success',
      data: result,
    };
  }

  /**
   * @summary 获取当前用户账户余额 (POST方式，防强缓存)
   * @description 返回当前用户的账户余额，专为解决TG端GET强缓存设计的POST接口
   * @router post /api/mobile/users/balance-sync
   * @request header string Authorization Bearer token
   * @response 200 ApiResponse 余额信息
   */
  async balanceSync() {
    const { ctx, service } = this;

    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;
    const result = await service.user.getBalance(userId);

    ctx.body = {
      code: 200,
      message: 'success',
      data: result,
    };
  }

  /**
   * @summary 获取当前用户物流地址
   * @description 返回当前用户保存的物流地址
   * @router get /api/mobile/users/logistics-address
   * @request header string Authorization Bearer token
   * @response 200 ApiResponse 物流地址
   */
  async logisticsAddress() {
    const { ctx, service } = this;
    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;

    const result = await service.user.getLogisticsAddress(userId);

    ctx.body = {
      code: 200,
      message: 'success',
      data: result,
    };
  }

  /**
   * @summary 创建或修改当前用户物流地址
   * @description 创建或更新当前用户的物流地址
   * @router put /api/mobile/users/logistics-address
   * @request header string Authorization Bearer token
   * @request body LogisticsAddressRequest *body 物流地址信息
   * @response 200 ApiResponse 保存成功
   */
  async saveLogisticsAddress() {
    const { ctx, service } = this;
    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;

    const result = await service.user.saveLogisticsAddress(userId, ctx.request.body);

    ctx.body = {
      code: 200,
      message: ctx.__('address.logistics_address_save_success'),
      data: result,
    };
  }

  /**
   * @summary 删除当前用户物流地址
   * @description 删除当前用户的物流地址
   * @router delete /api/mobile/users/logistics-address
   * @request header string Authorization Bearer token
   * @response 200 ApiResponse 删除成功
   */
  async deleteLogisticsAddress() {
    const { ctx, service } = this;
    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;

    await service.user.deleteLogisticsAddress(userId);

    ctx.body = {
      code: 200,
      message: ctx.__('address.logistics_address_delete_success'),
      data: null,
    };
  }

  /**
   * @summary 上传当前用户凭证
   * @description 上传当前用户的凭证信息
   * @router post /api/mobile/users/credential
   * @request header string Authorization Bearer token
   * @request body CredentialRequest *body 凭证信息
   * @response 200 ApiResponse 上传成功
   */
  async uploadCredential() {
    const { ctx, service } = this;
    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;

    const result = await service.user.uploadCredential(userId, ctx.request.body);

    ctx.body = {
      code: 200,
      message: ctx.__('recharge.voucher_upload_success'),
      data: result,
    };
  }

  /**
   * @summary 删除当前用户凭证
   * @description 删除当前用户的凭证
   * @router delete /api/mobile/users/credential
   * @request header string Authorization Bearer token
   * @response 200 ApiResponse 删除成功
   */
  async deleteCredential() {
    const { ctx, service } = this;
    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;

    await service.user.deleteCredential(userId);

    ctx.body = {
      code: 200,
      message: ctx.__('recharge.voucher_delete_success'),
      data: null,
    };
  }

  /**
   * @summary 获取我的团队
   * @description 获取当前用户的团队列表及统计信息，支持分页
   * @router get /api/mobile/users/team
   * @request header string Authorization Bearer token
   * @request query integer page 页码 默认 1
   * @request query integer page_size 每页数量 默认 10
   * @response 200 ApiResponse 团队信息
   */
  async team() {
    const { ctx, service } = this;

    // 强制禁用移动端 GET 请求缓存
    ctx.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    ctx.set('Pragma', 'no-cache');
    ctx.set('Expires', '0');

    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;
    const { page, page_size } = ctx.query;

    const result = await service.user.getTeam(userId, { page, page_size });

    ctx.body = {
      code: 200,
      message: 'success',
      data: result,
    };
  }

  /**
   * @summary 获取当前用户收货信息
   * @description 返回当前用户保存的收货信息
   * @router get /api/mobile/users/receipt
   * @request header string Authorization Bearer token
   * @response 200 ApiResponse 收货信息
   */
  async getReceipt() {
    const { ctx, service } = this;
    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;

    const result = await service.user.getReceipt(userId);

    ctx.body = {
      code: 200,
      message: 'success',
      data: result,
    };
  }

  /**
   * @summary 创建或修改当前用户收货信息
   * @description 创建或更新当前用户的收货信息
   * @router put /api/mobile/users/receipt
   * @request header string Authorization Bearer token
   * @request body ReceiptRequest *body 收货信息
   * @response 200 ApiResponse 保存成功
   */
  async updateReceipt() {
    const { ctx, service } = this;
    const rule = {
      receipt_name: { type: 'string', required: true, message: ctx.__('address.consignee_name_required') },
      receipt_phone: { type: 'string', required: true, message: ctx.__('address.consignee_phone_required') },
      receipt_address: { type: 'string', required: true, message: ctx.__('address.shipping_address_required') },
    };
    ctx.validate(rule);
    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;

    const result = await service.user.updateReceipt(userId, ctx.request.body);

    ctx.body = {
      code: 200,
      message: ctx.__('address.shipping_info_save_success'),
      data: result,
    };
  }

  /**
   * @summary 修改当前用户登录密码
   * @description 使用旧密码、新密码、确认密码修改登录密码
   * @router put /api/mobile/users/password
   * @request header string Authorization Bearer token
   * @request body UpdatePasswordRequest *body 密码信息
   * @response 200 ApiResponse 修改成功
   */
  async updatePassword() {
    const { ctx, service } = this;
    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;

    await service.user.updatePassword(userId, ctx.request.body);

    ctx.body = {
      code: 200,
      message: ctx.__('user.login_pwd_update_success'),
      data: null,
    };
  }

  /**
   * @summary 修改当前用户提现密码
   * @description 使用旧密码、新密码、确认密码修改提现密码
   * @router put /api/mobile/users/withdraw-password
   * @request header string Authorization Bearer token
   * @request body UpdatePasswordRequest *body 密码信息
   * @response 200 ApiResponse 修改成功
   */
  async updateWithdrawPassword() {
    const { ctx, service } = this;
    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;

    await service.user.updateWithdrawPassword(userId, ctx.request.body);

    ctx.body = {
      code: 200,
      message: ctx.__('withdraw.withdraw_pwd_update_success'),
      data: null,
    };
  }

  /**
   * @summary 验证提现密码
   * @description 验证用户输入的提现密码是否正确
   * @router post /api/mobile/account/verify-withdraw-password
   * @request header string Authorization Bearer token
   * @request body VerifyWithdrawPasswordRequest *body 提现密码信息
   * @response 200 ApiResponse 验证成功
   */
  async verifyWithdrawPassword() {
    const { ctx, service } = this;
    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;
    const { password, withdraw_pwd } = ctx.request.body;

    const pwd = password || withdraw_pwd;
    ctx.assert(pwd, 422, ctx.__('withdraw.withdraw_pwd_empty'));

    await service.user.verifyWithdrawPassword(userId, pwd);

    ctx.body = {
      code: 200,
      message: ctx.__('common.verify_success') || '验证成功',
      data: true,
    };
  }

  /**
   * @summary 更新当前用户信息
   * @description 更新当前用户的昵称、头像等资料
   * @router put /api/mobile/users/profile
   * @request header string Authorization Bearer token
   * @request body UpdateProfileRequest *body 用户资料
   * @response 200 ApiResponse 更新成功
   */
  async updateProfile() {
    const { ctx, service } = this;
    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;

    const user = await service.user.updateProfile(userId, ctx.request.body);

    ctx.body = {
      code: 200,
      message: ctx.__('common.update_success'),
      data: user,
    };
  }

  /**
   * @summary 获取当前用户收货信息
   * @description 返回当前用户保存的收货人姓名、手机号和详细地址
   * @router get /api/mobile/users/receipt-info
   * @request header string Authorization Bearer token
   * @response 200 ApiResponse 收货信息
   */
  async getReceiptInfo() {
    const { ctx, service } = this;
    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;

    const result = await service.user.getReceiptInfo(userId);

    ctx.body = {
      code: 200,
      message: 'success',
      data: result,
    };
  }

  /**
   * @summary 提交当前用户收货地址
   * @description 更新当前用户的收货人姓名、手机号和详细地址
   * @router put /api/mobile/users/receipt-info
   * @request header string Authorization Bearer token
   * @request body ReceiptInfoRequest *body 收货信息
   * @response 200 ApiResponse 保存成功
   */
  async updateReceiptInfo() {
    const { ctx, service } = this;
    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;

    await service.user.updateReceiptInfo(userId, ctx.request.body);

    ctx.body = {
      code: 200,
      message: ctx.__('address.shipping_info_save_success'),
      data: null,
    };
  }

  /**
   * @summary 获取资金记录
   * @description 获取当前用户的充值和提现记录汇总
   * @router get /api/mobile/users/capital-logs
   * @request header string Authorization Bearer token
   * @request query integer type 类型：all全部 recharge充值 withdraw提现
   * @request query integer page 页码，默认1
   * @request query integer pageSize 每页数量，默认10
   * @response 200 ApiResponse 资金记录列表
   */
  async capitalLogs() {
    const { ctx, service } = this;

    // 强制禁用移动端 GET 请求缓存
    ctx.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    ctx.set('Pragma', 'no-cache');
    ctx.set('Expires', '0');

    const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;

    const result = await service.user.getCapitalLogs(userId, ctx.query);

    ctx.body = {
      code: 200,
      message: ctx.__('common.fetch_success'),
      data: result,
    };
  }

  /**
   * @summary 获取用户资产记录
   * @description 移动端 h5 用户获取用户资产记录
   * @router get /api/mobile/getUserRevenue
   * @request header string Authorization Bearer token
   * @response 200 ApiResponse 资产记录列表
   */
  async getUserRevenue() {
    const { ctx, service } = this;

    // 强制禁用移动端 GET 请求缓存
    ctx.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    ctx.set('Pragma', 'no-cache');
    ctx.set('Expires', '0');

    try {
      const userId = ctx.state.user.id || ctx.state.user.user_id || ctx.state.user.userId;

      // 调用统一的资金明细服务获取数据
      const result = await service.fundRecord.getFundDetails(userId, ctx.query);

      // 映射到接口规范所需的数据结构
      const formattedData = result.list.map(item => ({
        remark: item.remark || '',
        ids: null,
        googleCode: null,
        revenueId: item.revenue_id,
        userId: String(item.user_id), // 用户id
        orderNum: item.order_no || '',
        type: String(item.type),
        doMoney: item.doMoney,
        beforeMoney: String(item.beforeMoney || 0),
        afterMoney: String(item.afterMoney || 0),
        status: null,
        cTime: item.create_time,
        uTime: item.create_time,
      }));

      // 在返回前对 result 做一次深度的 BigInt 清洗，防止 JSON.stringify 炸掉
      const safeFormattedData = JSON.parse(JSON.stringify(formattedData, (key, value) =>
        (typeof value === 'bigint' ? value.toString() : value),
      ));

      ctx.body = {
        total: result.pagination.total,
        data: {
          list: safeFormattedData,
          total_revenue: result.total_revenue || 0,
        },
        code: 200,
        status: true,
        msg: null,
      };
    } catch (err) {
      ctx.logger.error('Error in /api/mobile/getUserRevenue', err);
      throw err;
    }
  }
  /**
   * TEMPORARY: Create Mobile User (REMOVE AFTER USE)
   */
  async createMobileUser() {
    const { ctx } = this;
    const { username, password } = ctx.request.body;

    ctx.assert(username, 422, ctx.__('user.account_empty'));
    ctx.assert(password, 422, ctx.__('auth.pwd_empty'));

    const crypto = require('crypto');
    const hashedPassword = crypto.createHash('md5').update(password).digest('hex');

    const user = await ctx.model.SysUser.create({
      username,
      password: hashedPassword,
      user_type: 4, // C端用户
      status: 1,
      nickname: username,
      withdrawal_status: 1, // 默认可提现
      temp_withdraw_status: 0, // 默认不开启临时提现
      open_ds: 0, // 默认关闭
    });

    const inviteCode = await ctx.service.user.generateInviteCode(user.user_id);
    await user.update({ invite_code: inviteCode });

    // Get the shop created in dev/create-outer-admin
    const shop = await ctx.model.Shop.findOne({
      order: [[ 'shop_id', 'DESC' ]],
    });

    if (shop) {
      await ctx.model.CustomerRelation.create({
        c_user_id: user.user_id,
        shop_id: shop.shop_id || 1, // 使用主键id
        sales_user_id: 1, // dummy
        bind_type: 1, // 数据库里是int
        is_active: 1,
      });
    }

    ctx.body = {
      code: 200,
      message: ctx.__('user.c_account_create_success'),
      data: user.toJSON(),
    };
  }
}

module.exports = UserController;
