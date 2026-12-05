'use strict';

const Service = require('egg').Service;

class TelegramService extends Service {
  /**
   * 发送 TG 消息
   * @param {String} message 消息文本
   * @param {Number} shopId 店铺ID (如果为 -1，则强制使用 A 端安全专用通道)
   */
  async sendMessage(message, shopId = 0) {
    const { ctx } = this;

    // --- 安全增强：本地开发环境跳过 TG 消息发送，避免测试干扰 ---
    if (ctx.app.config.env === 'local') {
      ctx.app.logger.info(`[Telegram] 本地环境跳过消息发送: ${message.substring(0, 30).replace(/\n/g, ' ')}...`);
      return;
    }

    // 默认使用平台配置
    let botToken = null;
    let chatId = null;

    // --- 安全增强：如果是 shopId 为 -1，则强制使用 A 端安全专用机器人，不读取任何数据库配置 ---
    if (shopId === -1) {
      botToken = '8898585021:AAGJDqSMGODU6Yci0luYnF-9mKtU8B0ouAU';
      chatId = '-5189899310';
    } else if (shopId !== 0) {
      // 查询店铺配置
      const shopConfig = await ctx.model.ShopConfig.findOne({
        where: { shop_id: shopId },
      });
      if (shopConfig && shopConfig.telegram_bot_token && shopConfig.telegram_chat_id) {
        botToken = shopConfig.telegram_bot_token;
        chatId = shopConfig.telegram_chat_id;
      }
    }

    // 如果是 shopId 为 0 (全局通知)，则使用系统配置
    if (shopId === 0 && (!botToken || !chatId)) {
      botToken = ctx.app.config.telegram ? ctx.app.config.telegram.token : null;
      chatId = ctx.app.config.telegram ? ctx.app.config.telegram.chatId : null;
    }

    if (!botToken || !chatId) {
      ctx.logger.warn(`[Telegram] 店铺 ${shopId} 未配置 BotToken 或 ChatId，取消发送`);
      return;
    }

    const url = `https://api.telegram.org/bot${botToken}/sendMessage`;

    try {
    // 使用 ctx.runInBackground 将请求放入后台执行（即“Fire and Forget”）
    // 从而避免由于网络问题阻塞或超时影响主线程及客户端响应速度
      ctx.runInBackground(async () => {
        try {
          const options = {
            method: 'POST',
            contentType: 'json',
            data: {
              chat_id: chatId,
              text: message,
              parse_mode: 'HTML', // 支持 HTML 标签加粗、斜体等
            },
            dataType: 'json',
            // 增加超时时间，[连接超时, 读写超时]
            timeout: [ 5000, 10000 ],
          };

          // 如果配置了代理，则使用代理请求（解决国内服务器访问 TG 接口不通的问题）
          if (ctx.app.config.telegram && ctx.app.config.telegram.proxy) {
            options.enableProxy = true;
            options.proxy = ctx.app.config.telegram.proxy;
          }

          await ctx.curl(url, options);
          // 使用 app.logger 避免在后台任务中打印带有原请求上下文(5000ms耗时)的日志，引起误解
          ctx.app.logger.info(`[Telegram] 消息发送成功，店铺ID: ${shopId}`);
        } catch (err) {
        // 捕获错误，只打印简短的 message，不要打印完整的 err 对象，避免 urllib 打印带有堆栈和请求上下文的超长日志
          ctx.app.logger.error(`[Telegram] 发送消息失败 (店铺ID: ${shopId}): ${err.message || err.name}`);
        }
      });

      // 立即返回成功状态给调用方
      return;
    } catch (err) {
      // 捕获错误，防止 TG 接口不通导致系统崩溃
      ctx.logger.error('[Telegram] 发送消息失败:', err);
    }
  }
}

module.exports = TelegramService;
