import type { NestClient } from "../tools/nest-client.js"

export interface ConnectorAuditDto {
  /** M6：userId 缺失时省略该字段（不写空串，避免污染按用户建索引的审计维度）。 */
  userId?: string
  sessionId: string
  connectorId: string
  tool: string
  decision: string
  status: string
  durationMs: number
  redactedSummary?: string
}

/** 审计写入失败不阻断主链路（fire-and-forget，错误在内部吞掉）。 */
export function createConnectorAudit(client: NestClient) {
  return async (dto: ConnectorAuditDto): Promise<void> => {
    try {
      await client.post("/internal/connectors/audit", dto)
    } catch {
      /* 审计失败不阻断主链路 */
    }
  }
}
