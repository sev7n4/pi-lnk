import { Controller, Get } from '@nestjs/common'
import { deliveryMetrics } from '../agent/delivery-metrics'
import { outOfTurnMetrics } from '../agent/out-of-turn-metrics'
import { notifyMetrics } from '../studio/notify-metrics'
import { isTerminalWriteTapEnabled } from '../prisma/prisma.module'
import { canvasPatchMetrics } from '../sessions/canvas-patch-metrics'

@Controller('health')
export class HealthController {
  @Get()
  getHealth() {
    return {
      ok: true,
      service: 'lnkpi-api',
      timestamp: new Date().toISOString(),
    }
  }

  /**
   * E1 度量端点（G-1）：暴露「已通报记录数」口径的终态通报计数。
   * 与 generation-reaper 的 notifyMetrics 同实例（模块级单例）。
   * terminalWriteTap 关闭时 intercepted 事件不注入 ⇒ notified 恒为 0。
   */
  @Get('notify-metrics')
  getNotifyMetrics() {
    return {
      ok: true,
      terminalWriteTapEnabled: isTerminalWriteTapEnabled(),
      metrics: notifyMetrics.snapshot(),
      deliveryCard: deliveryMetrics.snapshot(),
      timestamp: new Date().toISOString(),
    }
  }

  /** SP-E 阶段 1：进程内存 PATCH 样本，供 14 天数据门取数（重启清零，取数须记录容器启动时间）。 */
  @Get('canvas-patch-metrics')
  getCanvasPatchMetrics() {
    return {
      ok: true,
      metrics: canvasPatchMetrics.snapshot(),
      timestamp: new Date().toISOString(),
    }
  }

  /**
   * 缺口 B B-1：回合外投影（arm → notify → project）失败可观测性。
   *
   * ⭐ `accept.dropped_no_agent_start` 是本端点的**核心可观测量**——它量化
   * 「因错过 `agent_start` 而整轮被丢弃」的简报轮数（当前完全静默）。
   * 若恒为 0 ⇒ 窗口 ① 从未发生 ⇒ B-2 兜底路径无需立项。
   *
   * 口径自洽：`arm` 各 outcome 之和 = arm 总进入次数；`project` 同理；
   * `accept.snapshot + accept.dropped_no_agent_start` = 收束 run 总数。
   */
  @Get('out-of-turn-metrics')
  getOutOfTurnMetrics() {
    return {
      ok: true,
      metrics: outOfTurnMetrics.snapshot(),
      timestamp: new Date().toISOString(),
    }
  }
}
