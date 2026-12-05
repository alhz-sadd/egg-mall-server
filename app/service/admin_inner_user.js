'use strict';

const Service = require('egg').Service;

class AdminInnerUserService extends Service {
  /**
   * 后台用户登录
   * @param {Object} payload 登录参数
   * @param meta
   * @return {Object} token 数据
   */
  async login(payload, meta = {}) {
    const { ctx } = this;
    let { username, password, googleCode } = payload;

    // 清理登录用户名中的不可见字符（不再强制仅保留数字，以支持字母账号）
    username = ctx.cleanString(username);

    // 使用统一的方法获取真实的客户端 IP
    const realIp = ctx.realIp;

    const { ip = realIp, device = 1 } = meta;

    // 强制使用统一 IP 解析位置
    const location = await ctx.service.sysLog.resolveIpLocation(ip);
    const parsedUa = ctx.service.sysLog.resolveUserAgent(ctx.request.header['user-agent']);

    const logData = {
      username,
      ip,
      location: '',
      device_type: parsedUa.deviceType,
      browser: parsedUa.browser,
      os: parsedUa.os,
      login_type: 1, // 1:A端
    };

    ctx.assert(username, 422, '账号不能为空');
    ctx.assert(password, 422, '密码不能为空');

    // 仅限平台管理员 (user_type=1) 登录 admin-inner
    const adminInner = await ctx.model.SysUser.findOne({ where: { username, user_type: 1, is_deleted: 0 } });
    if (!adminInner) {
      logData.login_result = 0;
      logData.remark = '登录失败：账号或密码错误';
      await ctx.service.sysLog.recordLoginLog(logData);
      ctx.throw(422, '账号或密码错误');
    }

    if (adminInner.status !== 1) {
      logData.user_id = adminInner.user_id;
      logData.login_result = 0;
      logData.remark = '登录失败：账号已被禁用';
      await ctx.service.sysLog.recordLoginLog(logData);
      ctx.throw(422, '账号已被禁用');
    }

    const match = await ctx.compare(password, adminInner.password);
    if (!match) {
      logData.user_id = adminInner.user_id;
      logData.login_result = 0;
      logData.remark = '登录失败：账号或密码错误';
      await ctx.service.sysLog.recordLoginLog(logData);
      ctx.throw(422, '账号或密码错误');
    }

    // --- 安全增强：A 端平台管理员必须强制绑定并使用谷歌验证码才能登录 (防止黑客攻击) ---
    if (adminInner.totp_enable !== 1) {
      logData.user_id = adminInner.user_id;
      logData.login_result = 0;
      logData.remark = '登录失败：A端管理账号未开启谷歌验证';
      await ctx.service.sysLog.recordLoginLog(logData);
      ctx.throw(422, '为了您的账号安全，平台管理账号必须先绑定谷歌验证码。请联系超级管理员或在登录页进行绑定操作。');
    }

    if (!payload.googleCode) {
      logData.user_id = adminInner.user_id;
      logData.login_result = 1;
      logData.remark = '密码校验成功，等待谷歌验证';
      await ctx.service.sysLog.recordLoginLog(logData);
      return { need_totp: true, userId: adminInner.user_id };
    }

    // 直接在此校验谷歌验证码
    await ctx.service.totp.loginVerify(adminInner.user_id, payload.googleCode);

    logData.user_id = adminInner.user_id;
    logData.login_result = 1;
    logData.remark = '登录成功';
    await ctx.service.sysLog.recordLoginLog(logData);

    const accessToken = ctx.app.jwt.sign(
      { adminInnerId: adminInner.user_id, username: adminInner.username, type: 'admin_inner' },
      ctx.app.config.jwt.secret,
      { expiresIn: ctx.app.config.jwt.adminExpiresIn },
    );

    // --- 安全增强：实现 A 端账号单设备登录 (同一个账号同时只能有一个人在线) ---
    // 将当前生成的 Token 存入 Redis，后续中间件会校验请求中的 Token 是否与 Redis 中最新的一致
    const activeTokenKey = `auth:admin_inner:active_token:${adminInner.user_id}`;
    // 设置过期时间为 7 小时 (与 JWT 过期时间一致)
    await ctx.app.redis.set(activeTokenKey, accessToken, 'EX', 7 * 3600);

    // --- 安全增强：A 端登录成功通知 (发送消息到 Telegram 管理群组) ---
    try {
      const loginTime = ctx.helper.formatTime ? ctx.helper.formatTime(new Date()) : new Date().toLocaleString();
      const tgMessage = `
<b>🔔 A端管理员登录通知</b>
-------------------------
<b>账号:</b> ${adminInner.username}
<b>昵称:</b> ${adminInner.nickname || '未设置'}
<b>登录IP:</b> ${ip}
<b>地理位置:</b> ${location || '未知'}
<b>登录时间:</b> ${loginTime}
<b>设备:</b> ${logData.os} / ${logData.browser}
-------------------------
<i>请知悉，如果非本人操作，请立即修改密码并联系安全审计员。</i>
      `;
      // 调用 Telegram 服务发送消息 (shopId=-1 代表强制使用 A 端安全专用群组)
      await ctx.service.telegram.sendMessage(tgMessage, -1);
    } catch (e) {
      ctx.app.logger.error('[AdminInnerLogin] 发送登录通知失败:', e.message);
    }
    // -------------------------------------------------------------

    console.log('JWT Secret (Signing):', ctx.app.config.jwt.secret);

    return { need_totp: false, accessToken };
  }

  /**
   * 登录第二步：谷歌验证通过后下发 token
   * @param userId
   */
  async generateTokensAfterTotp(userId) {
    const { ctx } = this;
    const adminInner = await ctx.model.SysUser.findByPk(userId);

    const accessToken = ctx.app.jwt.sign(
      { adminInnerId: adminInner.user_id, username: adminInner.username, type: 'admin_inner' },
      ctx.app.config.jwt.secret,
      { expiresIn: ctx.app.config.jwt.adminExpiresIn },
    );

    // --- 安全增强：实现 A 端账号单设备登录 (同一个账号同时只能有一个人在线) ---
    const activeTokenKey = `auth:admin_inner:active_token:${adminInner.user_id}`;
    await ctx.app.redis.set(activeTokenKey, accessToken, 'EX', 7 * 3600);

    return { accessToken };
  }

  /**
   * 获取用户列表 (支持分页和过滤)
   * @param {Object} query 查询参数
   * @return {Object} 列表和分页数据
   */
  async list(query) {
    const { ctx, app } = this;
    const { Op } = app.Sequelize;
    const {
      page = 1,
      page_size = 10,
      username,
      nickname,
      phone,
      status,
      user_type,
      user_type_in,
      shop_id,
      inviter_user_id,
      create_user_id,
      keyword,
    } = query;

    const where = { is_deleted: 0 };

    if (user_type) where.user_type = Number(user_type);
    if (user_type_in) where.user_type = { [Op.in]: Array.isArray(user_type_in) ? user_type_in.map(Number) : [ Number(user_type_in) ] };
    if (shop_id) where.shop_id = Number(shop_id);
    if (inviter_user_id) where.inviter_user_id = Number(inviter_user_id);
    if (create_user_id) where.create_user_id = Number(create_user_id);
    if (status !== undefined && status !== '') where.status = Number(status);

    if (username) where.username = { [Op.like]: `%${username}%` };
    if (nickname) where.nickname = { [Op.like]: `%${nickname}%` };
    if (phone) where.phone = { [Op.like]: `%${phone}%` };

    if (keyword) {
      where[Op.or] = [
        { username: { [Op.like]: `%${keyword}%` } },
        { nickname: { [Op.like]: `%${keyword}%` } },
        { phone: { [Op.like]: `%${keyword}%` } },
      ];
    }

    const limit = Number(page_size);
    const offset = (Number(page) - 1) * limit;

    const { count, rows } = await ctx.model.SysUser.findAndCountAll({
      where,
      limit,
      offset,
      order: [[ 'user_id', 'DESC' ]],
      include: [
        {
          model: ctx.model.Shop,
          as: 'shop',
          attributes: [ 'shop_name', 'shop_no' ],
          required: false,
        },
        {
          model: ctx.model.SalesRechargeAddress,
          as: 'salesRechargeAddress',
          attributes: [ 'address_trc20', 'address_erc20' ],
          required: false,
        },
      ],
    });

    const list = rows.map(item => {
      const data = item.toJSON();
      if (data.shop) {
        data.shop_name = data.shop.shop_name;
        data.shop_no = data.shop.shop_no;
        delete data.shop;
      }
      if (data.salesRechargeAddress) {
        data.recharge_address_trc20 = data.salesRechargeAddress.address_trc20;
        data.recharge_address_erc20 = data.salesRechargeAddress.address_erc20;
        delete data.salesRechargeAddress;
      }
      return data;
    });

    return {
      list,
      pagination: {
        total: count,
        page: Number(page),
        page_size: limit,
        total_pages: Math.ceil(count / limit),
      },
    };
  }

  /**
   * 获取用户详情
   * @param {number} id 用户ID
   * @return {Object} 用户详情
   */
  async detail(id) {
    const { ctx } = this;
    const user = await ctx.model.SysUser.findOne({
      where: { user_id: id, is_deleted: 0 },
      attributes: { exclude: [ 'password', 'totp_secret', 'totp_recovery_codes' ] },
      include: [
        {
          model: ctx.model.Shop,
          as: 'shop',
          attributes: [ 'shop_name', 'shop_no' ],
        },
      ],
    });

    if (!user) return null;

    const data = user.toJSON();
    if (data.shop) {
      data.shop_name = data.shop.shop_name;
      data.shop_no = data.shop.shop_no;
      delete data.shop;
    }

    // 针对业务员，查询关联的充值地址
    if (data.user_type === 3) {
      const addressRecord = await ctx.model.SalesRechargeAddress.findOne({
        where: { sales_user_id: id, shop_id: data.shop_id },
        attributes: [ 'address_trc20', 'address_erc20' ],
      });
      data.recharge_address_trc20 = addressRecord ? addressRecord.address_trc20 : '';
      data.recharge_address_erc20 = addressRecord ? addressRecord.address_erc20 : '';
    }

    return data;
  }

  /**
   * 创建用户 (店长/业务员)
   * @param {Object} payload 用户数据
   * @param {Object} options 事务选项
   * @return {Object} 创建成功的用户
   */
  async create(payload, options = {}) {
    const { ctx } = this;
    let { username, password, user_type, shop_id, role_id, status, nickname, phone, email, avatar, remark } = payload;

    // 清理用户名中的不可见字符（不再强制仅保留数字，以支持字母账号）
    username = ctx.cleanString(username);
    // 手机号如果是纯数字格式，可以继续保留 cleanPhone
    phone = ctx.cleanPhone(phone);
    
    // 如果是 C 端用户（user_type === 4），强制校验手机号格式
    if (payload.user_type === 4) {
      const phoneRegex = /^\+?[0-9]+$/;
      if (!username || !phoneRegex.test(username)) {
        ctx.throw(422, ctx.__('auth.phone_format_error') || '手机号格式不正确，仅允许数字和"+"号');
      }
    }
    
    // 昵称保留中间空格，仅清理不可见字符和首尾空格
    nickname = ctx.cleanString(nickname || username);

    // 检查账号在同店铺下是否存在 (A端管理员 shop_id 视为 null，也需要排重)
    // 根据需求：不同店铺允许存在同名账号
    const whereCondition = { username, is_deleted: 0 };
    if (shop_id) {
      whereCondition.shop_id = Number(shop_id);
    } else {
      // 当传入了非关联店铺的角色时（比如总后台管理员），限制更严格，或者 shop_id 就是 null
      whereCondition.shop_id = null;
    }

    const existing = await ctx.model.SysUser.findOne({
      where: whereCondition,
      transaction: options.transaction,
    });
    if (existing) {
      ctx.throw(422, '已存在同名账号');
    }

    const hashedPassword = await ctx.genHash(password);
    const user = await ctx.model.SysUser.create({
      username,
      password: hashedPassword,
      user_type: Number(user_type),
      shop_id: shop_id ? Number(shop_id) : null,
      role_id: role_id ? Number(role_id) : null,
      status: status !== undefined ? Number(status) : 1,
      nickname: nickname || username,
      phone: phone || null,
      email: email || null,
      avatar: avatar || null,
      remark: remark || null,
      open_ds: 0, // 默认关闭
      create_user_id: ctx.state.adminInner ? ctx.state.adminInner.adminInnerId : null,
    }, options);

    const inviteCode = await ctx.service.user.generateInviteCode(user.user_id);
    await user.update({ invite_code: inviteCode }, options);

    // 如果是创建店长 (2) 或 业务员 (3)，同步创建钱包
    if (Number(user_type) === 2 || Number(user_type) === 3) {
      await ctx.model.UserWallet.create({
        user_id: user.user_id,
        balance: 0,
        static_income: 0,
        dynamic_income: 0,
        recharge_balance: 0,
        voucher_balance: 0,
      }, options);
    }

    // 处理业务员的充值地址
    if (Number(user_type) === 3 && (payload.recharge_address_trc20 || payload.recharge_address_erc20)) {
      await ctx.model.SalesRechargeAddress.create({
        sales_user_id: user.user_id,
        shop_id: user.shop_id,
        address_trc20: payload.recharge_address_trc20 || null,
        address_erc20: payload.recharge_address_erc20 || null,
      }, options);
    }

    return user;
  }

  /**
   * 更新用户信息
   * @param {number} id 用户ID
   * @param {Object} payload 更新数据
   * @return {Object} 更新后的用户
   */
  async update(id, payload) {
    const { ctx } = this;
    const transaction = await ctx.model.transaction();

    try {
      const user = await ctx.model.SysUser.findOne({
        where: { user_id: id, is_deleted: 0 },
        transaction,
      });

      if (!user) {
        ctx.throw(404, '用户不存在');
      }

      const updateData = {};
      const fields = [ 'nickname', 'phone', 'email', 'avatar', 'role_id', 'status', 'remark', 'shop_id', 'user_type', 'open_ds' ];
      fields.forEach(field => {
        if (payload[field] !== undefined) {
          if (field === 'phone') {
            updateData[field] = ctx.cleanAllSpaces(payload[field]);
          } else if (field === 'nickname') {
            updateData[field] = ctx.cleanString(payload[field]);
          } else {
            updateData[field] = payload[field];
          }
        }
      });

      if (payload.password) {
        updateData.password = await ctx.genHash(payload.password);
      }

      // Update sys_user table
      await user.update(updateData, { transaction });

      // Handle recharge_address update for salesmen (user_type 3)
      if (user.user_type === 3 && (payload.recharge_address_trc20 !== undefined || payload.recharge_address_erc20 !== undefined)) {
        // --- 安全增强：修改入金地址必须进行二次验证 (防止黑客攻击) ---
        const currentAdminId = ctx.state.adminInner ? ctx.state.adminInner.adminInnerId : null;
        if (!currentAdminId) {
          ctx.throw(401, '操作超时，请重新登录');
        }

        const currentAdmin = await ctx.model.SysUser.findByPk(currentAdminId);
        if (!currentAdmin || currentAdmin.user_type !== 1) {
          ctx.throw(403, '权限不足');
        }

        // 强制要求管理员必须绑定谷歌验证码才能修改入金地址
        if (currentAdmin.totp_enable !== 1) {
          ctx.throw(422, '为了您的资金安全，请先在个人中心绑定谷歌验证码后再进行此操作');
        }

        // 校验谷歌验证码
        if (!payload.googleCode) {
          ctx.throw(422, '修改入金地址属于高风险操作，请输入谷歌验证码');
        }
        await ctx.service.totp.loginVerify(currentAdminId, payload.googleCode);

        // --- 临时移除地址格式验证 (应用户要求) ---
        /*
        const trc20Regex = /^T[A-Za-z1-9]{33}$/;
        const erc20Regex = /^0x[a-fA-F0-9]{40}$/;

        if (payload.recharge_address_trc20) {
          ctx.assert(trc20Regex.test(payload.recharge_address_trc20), 422, 'TRC20地址格式不正确');
        }
        if (payload.recharge_address_erc20) {
          ctx.assert(erc20Regex.test(payload.recharge_address_erc20), 422, 'ERC20地址格式不正确');
        }
        */
        // -------------------------------------------------------

        const salesRechargeAddress = await ctx.model.SalesRechargeAddress.findOne({
          where: { sales_user_id: id, shop_id: user.shop_id },
          transaction,
        });

        const oldTrc20 = salesRechargeAddress ? salesRechargeAddress.address_trc20 : '未设置';
        const oldErc20 = salesRechargeAddress ? salesRechargeAddress.address_erc20 : '未设置';

        const addressUpdateData = {};
        if (payload.recharge_address_trc20 !== undefined) addressUpdateData.address_trc20 = payload.recharge_address_trc20;
        if (payload.recharge_address_erc20 !== undefined) addressUpdateData.address_erc20 = payload.recharge_address_erc20;

        if (salesRechargeAddress) {
          // Update existing recharge address
          await salesRechargeAddress.update(addressUpdateData, { transaction });
        } else {
          // Create new recharge address
          await ctx.model.SalesRechargeAddress.create({
            sales_user_id: id,
            shop_id: user.shop_id,
            ...addressUpdateData,
          }, { transaction });
        }

        // --- 增加详细操作日志记录 (记录修改前后的地址，用于安全追溯) ---
        await ctx.service.sysLog.recordOperationLog({
          userId: currentAdminId,
          username: currentAdmin.username,
          title: '修改业务员入金地址',
          businessType: 1,
          operUrl: ctx.url,
          requestMethod: ctx.method,
          operParam: {
            salesperson_id: id,
            salesperson_name: user.nickname,
            old_trc20: oldTrc20,
            new_trc20: payload.recharge_address_trc20 !== undefined ? payload.recharge_address_trc20 : oldTrc20,
            old_erc20: oldErc20,
            new_erc20: payload.recharge_address_erc20 !== undefined ? payload.recharge_address_erc20 : oldErc20,
          },
          status: 0,
        });

        // --- 安全增强：修改入金地址成功通知 (发送消息到专用安全群组) ---
        try {
          const loginTime = ctx.helper.formatTime ? ctx.helper.formatTime(new Date()) : new Date().toLocaleString();
          const tgAddressMessage = `
<b>⚠️ A端入金地址变更通知</b>
-------------------------
<b>操作账号:</b> ${currentAdmin.username}
<b>目标业务员:</b> ${user.nickname} (ID: ${id})
<b>TRC20旧地址:</b> <code>${oldTrc20}</code>
<b>TRC20新地址:</b> <code>${payload.recharge_address_trc20 !== undefined ? payload.recharge_address_trc20 : oldTrc20}</code>
<b>ERC20旧地址:</b> <code>${oldErc20}</code>
<b>ERC20新地址:</b> <code>${payload.recharge_address_erc20 !== undefined ? payload.recharge_address_erc20 : oldErc20}</code>
<b>操作IP:</b> ${ctx.realIp}
<b>操作时间:</b> ${loginTime}
-------------------------
<i>高风险操作！请务必核实新地址的准确性，防止资金被劫持。</i>
          `;
          // 强制使用 A 端安全专用群组 (shopId=-1)
          await ctx.service.telegram.sendMessage(tgAddressMessage, -1);
        } catch (e) {
          ctx.app.logger.error('[AdminInnerUpdateAddress] 发送地址变更通知失败:', e.message);
        }
        // -------------------------------------------------------------
      }

      await transaction.commit();

      // 查询完整的包含地址的最新用户信息返回
      const updatedUser = await this.detail(id);
      return updatedUser;
    } catch (err) {
      await transaction.rollback();
      throw err;
    }
  }

  /**
   * 删除用户 (级联删除)
   * @param {number} id 用户ID
   * @param {Object} operator 操作人信息
   */
  async destroy(id, operator) {
    const { ctx } = this;
    const user = await ctx.model.SysUser.findOne({
      where: { user_id: id, is_deleted: 0 },
    });

    if (!user) {
      ctx.throw(404, '用户不存在');
    }

    const transaction = await ctx.model.transaction();
    try {
      // 1. 软删除用户本身
      await user.update({ is_deleted: 1 }, { transaction });

      // 2. 如果是店长 (user_type=2)，级联删除关联店铺及其下属员工和客户
      if (Number(user.user_type) === 2 && user.shop_id) {
        // 软删除店铺
        await ctx.model.Shop.update(
          { is_deleted: 1 },
          { where: { shop_id: user.shop_id }, transaction },
        );

        // 软删除店铺下的所有用户 (业务员 user_type=3, 客户 user_type=4)
        await ctx.model.SysUser.update(
          { is_deleted: 1 },
          {
            where: {
              shop_id: user.shop_id,
              user_type: { [ctx.app.Sequelize.Op.in]: [ 3, 4 ] },
            },
            transaction,
          },
        );
      }

      await transaction.commit();
    } catch (err) {
      await transaction.rollback();
      throw err;
    }
  }

  /**
   * 获取员工业绩统计
   * @param {Object} query 查询参数
   * @return {Object} 统计结果
   */
  async performance(query) {
    const { ctx, app } = this;
    const { shop_id, user_id, start_date, end_date } = query;
    const { Op } = app.Sequelize;

    const where = { user_type: 3, is_deleted: 0 };
    if (shop_id) where.shop_id = Number(shop_id);
    if (user_id) where.user_id = Number(user_id);

    const employees = await ctx.model.SysUser.findAll({
      where,
      attributes: [ 'user_id', 'username', 'nickname', 'shop_id' ],
      include: [
        {
          model: ctx.model.Shop,
          as: 'shop',
          attributes: [ 'shop_name' ],
        },
      ],
      raw: true,
    });

    const result = [];
    for (const emp of employees) {
      // 统计该业务员名下的客户数 (user_type=4)
      const customer_count = await ctx.model.SysUser.count({
        where: {
          inviter_user_id: emp.user_id,
          user_type: 4,
          is_deleted: 0,
        },
      });

      // 统计充值总额
      const rechargeWhere = {
        sales_user_id: emp.user_id,
        status: 2, // 假设 2 为成功
      };
      if (start_date && end_date) {
        rechargeWhere.create_time = {
          [Op.between]: [ new Date(start_date), new Date(end_date) ],
        };
      }

      const total_recharge = await ctx.model.UserRecharge.sum('amount', {
        where: rechargeWhere,
      }) || 0;

      // 统计提现总额
      const withdrawWhere = {
        sales_user_id: emp.user_id,
        status: 2, // 假设 2 为成功
      };
      if (start_date && end_date) {
        withdrawWhere.create_time = {
          [Op.between]: [ new Date(start_date), new Date(end_date) ],
        };
      }
      const total_withdraw = await ctx.model.UserWithdraw.sum('amount', {
        where: withdrawWhere,
      }) || 0;

      result.push({
        user_id: emp.user_id,
        username: emp.username,
        nickname: emp.nickname,
        shop_name: emp['shop.shop_name'],
        customer_count,
        total_recharge: Number(total_recharge),
        total_withdraw: Number(total_withdraw),
        net_amount: Number((total_recharge - total_withdraw).toFixed(2)),
      });
    }

    return result;
  }
}

module.exports = AdminInnerUserService;
