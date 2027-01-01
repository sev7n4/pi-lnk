-- P2-c（spec 2027-01-01-p2c-writer-subrun-continuity §3.3）：D2 子任务单据透传子代理 profile
ALTER TABLE "SubagentTask" ADD COLUMN "profile" TEXT;
