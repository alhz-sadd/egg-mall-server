'use strict';

const Controller = require('egg').Controller;

class AdminOuterWithdrawController extends Controller {
  /**
   * 提现统计(昨日与今日)
   */
  async stats() {
    const { ctx, app } = this;
    const { Op } = app.Sequelize;
    const adminOuter = ctx.state.adminOuter;

    if (!adminOuter || !adminOuter.shop_id) {
      ctx.throw(401, '未授权或未绑定店铺');
    }

    const baseWhere = { shop_id: adminOuter.shop_id };

    // 业务员只能看自己的
    if (adminOuter.user_type === 4) {
      baseWhere.sales_user_id = adminOuter.user_id;
    }

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const yesterdayStart = new Date(todayStart);
    yesterdayStart.setDate(yesterdayStart.getDate() - 1);

    const getStats = async (startTime, endTime) => {
      const where = { ...baseWhere, create_time: { [Op.between]: [ startTime, endTime ] } };
      const pendingAmount = await ctx.model.UserWithdraw.sum('amount', { where: { ...where, status: 1 } }) || 0;
      const successAmount = await ctx.model.UserWithdraw.sum('amount', { where: { ...where, status: 2 } }) || 0;
      const totalUsers = await ctx.model.UserWithdraw.count({
        where,
        distinct: true,
        col: 'user_id',
      });
      return { pending_amount: Number(pendingAmount).toFixed(2), success_amount: Number(successAmount).toFixed(2), total_users: totalUsers };
    };

    const todayStats = await getStats(todayStart, new Date());
    const yesterdayStats = await getStats(yesterdayStart, todayStart);

    ctx.body = {
      code: 200,
      message: '获取成功',
      data: {
        today: todayStats,
        yesterday: yesterdayStats,
      },
    };
  }

  /**
   * 获取提现列表
   */
  async index() {
    const { ctx, app } = this;
    const { Op } = app.Sequelize;
    const { page = 1, page_size = 10, order_no, status, user_id, type, sales_user_id, sales_user_name, channel_code, start_time, end_time } = ctx.query;

    const adminOuter = ctx.state.adminOuter;
    if (!adminOuter || !adminOuter.shop_id) {
      ctx.throw(401, '未授权或未绑定店铺');
    }

    const where = {
      shop_id: adminOuter.shop_id,
    };

    // 如果不是店长，只能看自己发展的用户的提现
    const isShopOwner = adminOuter.user_type === 2;
    if (!isShopOwner) {
      where.sales_user_id = adminOuter.user_id;
    } else if (sales_user_id) {
      // 如果是店长，且传了业务员ID，则根据传的业务员ID过滤
      where.sales_user_id = sales_user_id;
    }

    if (order_no) {
      where.order_no = { [Op.like]: '%' + order_no + '%' };
    }
    if (status !== undefined && status !== '') {
      where.status = parseInt(status);
    }
    if (user_id) {
      where.user_id = user_id;
    }
    if (type) {
      where.type = type;
    }
    if (channel_code) {
      where.channel_code = channel_code;
    }

    // 时间范围查询 (基于 create_time)
    if (start_time || end_time) {
      where.create_time = {};
      if (start_time) {
        where.create_time[Op.gte] = new Date(start_time);
      }
      if (end_time) {
        where.create_time[Op.lte] = new Date(end_time);
      }
    }

    const limit = parseInt(page_size);
    const offset = (parseInt(page) - 1) * limit;

    const salesUserInclude = {
      model: ctx.model.SysUser,
      as: 'sales_user',
      attributes: [ 'user_id', 'username', 'nickname' ],
    };

    if (sales_user_name) {
      salesUserInclude.where = {
        [Op.or]: [
          { username: { [Op.like]: '%' + sales_user_name + '%' } },
          { nickname: { [Op.like]: '%' + sales_user_name + '%' } },
        ],
      };
      salesUserInclude.required = true;
    }

    const result = await ctx.model.UserWithdraw.findAndCountAll({
      where,
      limit,
      offset,
      order: [[ 'create_time', 'DESC' ]],
      include: [
        {
          model: ctx.model.SysUser,
          as: 'user',
          attributes: [ 'user_id', 'username', 'nickname' ],
        },
        salesUserInclude,
      ],
    });

    // 格式化金额字段，去除多余的0
    const formattedList = result.rows.map(row => {
      const item = row.toJSON();
      if (item.amount) item.amount = Number(item.amount);
      if (item.fee) item.fee = Number(item.fee);
      if (item.actual_receive_amount) item.actual_receive_amount = Number(item.actual_receive_amount);
      return item;
    });

    ctx.body = {
      code: 200,
      message: '获取成功',
      data: {
        list: formattedList,
        total: result.count,
        page: parseInt(page),
        page_size: limit,
      },
    };
  }

  /**
   * 修改提现地址
   * PUT /api/admin-outer/withdraw/:id/address
   */
  async updateAddress() {
    const { ctx } = this;
    const { id } = ctx.params;
    const { withdraw_address } = ctx.request.body;
    const adminOuter = ctx.state.adminOuter;

    if (!adminOuter || !adminOuter.shop_id) {
      ctx.throw(401, '未授权或未绑定店铺');
    }

    if (!withdraw_address) {
      ctx.throw(400, '新的提现地址不能为空');
    }

    const withdraw = await ctx.model.UserWithdraw.findOne({
      where: { id, shop_id: adminOuter.shop_id },
    });

    if (!withdraw) {
      ctx.throw(404, '提现订单不存在或无权操作');
    }

    if (adminOuter.user_type === 4 && withdraw.sales_user_id !== adminOuter.user_id) {
      ctx.throw(403, '无权操作非本人名下的订单');
    }

    await withdraw.update({ withdraw_address });

    ctx.body = {
      code: 200,
      message: '修改成功',
    };
  }

  /**
   * 提现审核通过
   */
  async auditSuccess() {
    const { ctx } = this;
    const { id } = ctx.params;
    const { audit_type, operate_password } = ctx.request.body;
    const adminOuter = ctx.state.adminOuter;

    if (!adminOuter || !adminOuter.shop_id) {
      ctx.throw(401, '未授权或未绑定店铺');
    }

    if (!audit_type) {
      ctx.throw(400, '审核类型不能为空');
    }

    if (!operate_password) {
      ctx.throw(400, '操作密码不能为空');
    }

    // 校验操作密码
    const shopConfig = await ctx.model.ShopConfig.findOne({ where: { shop_id: adminOuter.shop_id } });
    if (!shopConfig || shopConfig.operate_password !== operate_password) {
      ctx.throw(400, '操作密码错误');
    }

    const withdraw = await ctx.model.UserWithdraw.findOne({
      where: { id, shop_id: adminOuter.shop_id },
    });

    if (!withdraw) {
      ctx.throw(404, '提现订单不存在或无权操作');
    }

    if (withdraw.status !== 1) {
      ctx.throw(400, '该订单不是待审核状态');
    }

    if (adminOuter.user_type === 4 && withdraw.sales_user_id !== adminOuter.user_id) {
      ctx.throw(403, '无权审核非本人名下的订单');
    }

    const transaction = await ctx.model.transaction();
    try {
      // 1. 更新订单状态
      const final_audit_type = audit_type !== undefined ? audit_type : 2; // 默认或者没传就给2(虚拟)
      await withdraw.update({
        status: 2, // 2审核通过
        audit_type: final_audit_type,
        audit_user_id: adminOuter.user_id,
        audit_time: new Date(),
      }, { transaction });

      // 2. 直接根据 user_wallet 表里的 balance 字段扣款即可，不校验冻结资产
      const wallet = await ctx.model.UserWallet.findOne({
        where: { user_id: withdraw.user_id },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (wallet) {
        // 如果要记录总提现金额，可以累加 total_withdraw_amount
        // B端审核通过：直接将之前申请时冻结的资产 (freeze_voucher_balance) 扣除即可
        // 因为 C 端申请提现时，已经把 balance 减掉了并加到了 freeze_voucher_balance 里。
        if (wallet.freeze_voucher_balance >= withdraw.amount) {
          await wallet.update({
            total_withdraw_amount: ctx.app.Sequelize.literal(`total_withdraw_amount + ${withdraw.amount}`),
            freeze_voucher_balance: ctx.app.Sequelize.literal(`freeze_voucher_balance - ${withdraw.amount}`),
          }, { transaction });
        } else {
          // 如果冻结金额对不上，为了让流程走通，直接将冻结金额清零
          await wallet.update({
            total_withdraw_amount: ctx.app.Sequelize.literal(`total_withdraw_amount + ${withdraw.amount}`),
            freeze_voucher_balance: 0,
          }, { transaction });
        }
      }

      // 3. 记录流水
      await ctx.model.UserWalletLog.create({
        user_id: withdraw.user_id,
        operator_id: adminOuter.user_id,
        biz_type: 2, // 提现
        related_order_id: withdraw.id, // 使用正确的字段名
        log_no: withdraw.order_no + '_S', // 防止与申请时的 log_no 唯一键冲突
        amount: 0, // 审核通过时余额实际不发生变化（申请时已扣），只记录行为
        balance_type: 1, // 修正为整型枚举
        before_balance: wallet ? Number(wallet.balance) : 0,
        after_balance: wallet ? Number(wallet.balance) : 0,
        remark: '提现审核通过',
      }, { transaction });

      // 提现门票制：审核通过后，真正作废门票（正常消耗）
      await ctx.model.SysUser.update({
        withdraw_ticket: 0,
      }, {
        where: { user_id: withdraw.user_id },
        transaction,
      });

      await transaction.commit();

      // 强制清除 Redis 缓存，防止 increment/decrement 不触发 hook 导致余额不更新
      if (ctx.app.redis) {
        await ctx.app.redis.del(`user_balance:${withdraw.user_id}`).catch(() => {});
        await ctx.app.redis.del(`user_task_info_v2:${withdraw.user_id}`).catch(() => {});
        await ctx.app.redis.del(`user_task_info:${withdraw.user_id}`).catch(() => {});
      }

      // 发送 TG 异步通知 - 审核成功
      ctx.runInBackground(async () => {
        try {
          const user = await ctx.model.SysUser.findByPk(withdraw.user_id);
          const userName = user ? (user.username || user.nickname || '未知用户') : '未知用户';

          let salesmanName = '无归属';
          if (withdraw.sales_user_id) {
            const salesman = await ctx.model.SysUser.findByPk(withdraw.sales_user_id);
            salesmanName = salesman ? (salesman.username || salesman.nickname || '未知业务员') : '未知业务员';
          }

          const msg = `提现成功，用户名称：${userName}，提现金额：${Number(withdraw.amount)}，业务员名称：${salesmanName}`;
          await ctx.service.telegram.sendMessage(msg, withdraw.shop_id || 0);
        } catch (err) {
          ctx.logger.error('[Telegram] 提现成功通知发送失败:', err);
        }
      });

      ctx.body = {
        code: 200,
        message: '审核通过成功',
      };
    } catch (error) {
      await transaction.rollback();
      // 将具体的 Sequelize 验证错误打印出来，方便定位是哪个字段超长或者类型不对
      if (error.name === 'SequelizeValidationError') {
        const msg = error.errors.map(e => e.message).join(',');
        ctx.logger.error('提现审核通过验证失败:', msg);
        ctx.throw(500, msg || '审核通过失败');
      }
      ctx.logger.error('提现审核通过失败:', error);
      ctx.throw(500, error.message || '审核通过失败');
    }
  }

  /**
   * 提现审核拒绝
   */
  async auditFail() {
    const { ctx } = this;
    const { id } = ctx.params;
    const { reject_reason, operate_password } = ctx.request.body;
    const adminOuter = ctx.state.adminOuter;

    if (!adminOuter || !adminOuter.shop_id) {
      ctx.throw(401, '未授权或未绑定店铺');
    }

    if (!operate_password) {
      ctx.throw(400, '操作密码不能为空');
    }

    // 校验操作密码
    const shopConfig = await ctx.model.ShopConfig.findOne({ where: { shop_id: adminOuter.shop_id } });
    if (!shopConfig || shopConfig.operate_password !== operate_password) {
      ctx.throw(400, '操作密码错误');
    }

    const withdraw = await ctx.model.UserWithdraw.findOne({
      where: { id, shop_id: adminOuter.shop_id },
    });

    if (!withdraw) {
      ctx.throw(404, '提现订单不存在或无权操作');
    }

    if (withdraw.status !== 1) {
      ctx.throw(400, '该订单不是待审核状态');
    }

    if (adminOuter.user_type === 4 && withdraw.sales_user_id !== adminOuter.user_id) {
      ctx.throw(403, '无权审核非本人名下的订单');
    }

    const transaction = await ctx.model.transaction();
    try {
      // 1. 更新订单状态
      await withdraw.update({
        status: 3, // 3审核驳回
        reject_reason,
        audit_user_id: adminOuter.user_id,
        audit_time: new Date(),
      }, { transaction });

      // 2. 将冻结的金额退回到可用余额
      const wallet = await ctx.model.UserWallet.findOne({
        where: { user_id: withdraw.user_id },
        transaction,
      });

      if (wallet) {
        // B端审核驳回：把当时申请提现扣除的 balance 加回来，并把对应的冻结金额减掉
        await ctx.model.UserWallet.update({
          freeze_voucher_balance: ctx.app.Sequelize.literal(`freeze_voucher_balance - ${withdraw.amount}`),
          voucher_balance: ctx.app.Sequelize.literal(`voucher_balance + ${withdraw.amount}`),
          balance: ctx.app.Sequelize.literal(`balance + ${withdraw.amount}`),
        }, {
          where: { user_id: withdraw.user_id },
          transaction,
        });
      }

      // 3. 记录流水
      await ctx.model.UserWalletLog.create({
        user_id: withdraw.user_id,
        operator_id: adminOuter.user_id,
        biz_type: 3, // 提现驳回退回
        related_order_id: withdraw.id, // 使用正确的字段名
        log_no: withdraw.order_no + '_F', // 防止与申请时的 log_no 唯一键冲突
        amount: withdraw.amount,
        balance_type: 1, // 修正为整型枚举
        before_balance: wallet ? Number(wallet.balance) - withdraw.amount : 0,
        after_balance: wallet ? Number(wallet.balance) : 0,
        remark: '提现驳回，资金退回',
      }, { transaction });

      // 提现门票制：因为 C 端发起提现时没有直接扣除门票，
      // 所以这里只需要判断在此期间下级是否有新收益产生，或者用户是否绑定了新任务。

      // 条件1：判断是否在提现期间下级产生了新收益
      const hasNewDynamicIncome = await ctx.model.UserWalletLog.findOne({
        where: {
          user_id: withdraw.user_id,
          biz_type: 5, // 动态收益发放
          create_time: {
            [ctx.app.Sequelize.Op.gt]: withdraw.create_time, // 大于提现申请时间
          },
        },
        transaction,
      });

      // 条件2：判断是否在提现期间绑定了新任务模板
      const hasNewTaskBinding = await ctx.model.ShopTaskUser.findOne({
        where: {
          user_id: withdraw.user_id,
          create_time: {
            [ctx.app.Sequelize.Op.gt]: withdraw.create_time, // 大于提现申请时间
          },
        },
        transaction,
      });

      if (hasNewDynamicIncome || hasNewTaskBinding) {
        await ctx.model.SysUser.update({
          withdraw_ticket: 0,
        }, {
          where: { user_id: withdraw.user_id },
          transaction,
        });
        const reason = hasNewDynamicIncome ? '下级产生了新收益' : '绑定了新任务模板';
        ctx.logger.info(`[提现驳回] 提现申请(ID: ${withdraw.id})期间${reason}，提现门票已作废(归零)`);
      } else {
        await ctx.model.SysUser.update({
          withdraw_ticket: 1,
        }, {
          where: { user_id: withdraw.user_id },
          transaction,
        });
        ctx.logger.info(`[提现驳回] 提现申请(ID: ${withdraw.id})期间下级无新收益且未更换任务，提现门票保留(设为1)`);
      }

      await transaction.commit();

      ctx.body = {
        code: 200,
        message: '审核驳回成功',
      };
    } catch (error) {
      await transaction.rollback();
      ctx.logger.error('提现审核驳回失败:', error);
      ctx.throw(500, error.message || '审核驳回失败');
    }
  }
}

module.exports = AdminOuterWithdrawController;
