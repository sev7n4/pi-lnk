import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { ProjectCoverBackfillModule } from './project-cover-backfill.worker.module'
import { ProjectCoverBackfillService } from './project-cover-backfill.service'

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(ProjectCoverBackfillModule, {
    logger: ['error', 'warn', 'log'],
  })
  try {
    const service = app.get(ProjectCoverBackfillService)
    const limit = Number(process.env.BACKFILL_LIMIT ?? 50)
    const dryRun = process.env.BACKFILL_DRY_RUN === 'true'
    const summary = await service.runOnce({ limit, dryRun })
    console.log(JSON.stringify({ event: 'project_cover_backfill_done', dryRun, ...summary }))
  } finally {
    await app.close()
  }
}

void main().catch((err) => {
  console.error('[project-cover-backfill] failed', err)
  process.exit(1)
})
