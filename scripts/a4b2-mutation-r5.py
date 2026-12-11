#!/usr/bin/env python3
"""A4b-2 R5（周期驱动）变异自检。

锁住三条 IO/生命周期判据：
  1. 默认关闭 flag（未经授权不得自动扣费 — 安全红线）；
  2. onModuleDestroy 清 timer（不留悬挂定时器）；
  3. 事务离开 running ⇒ 自动移出活跃集合（不永久占用）。

⛔ 刻意不测「flag=true 起 timer」的单独变异：它会让「默认关闭」用例转红但
   这是同一行判据的另一侧（等价覆盖），不计入。

用法：python3 scripts/a4b2-mutation-r5.py
"""
import json
import os
import shutil
import subprocess
import sys

WT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERVER = os.path.join(WT, "apps", "server")
RESULT_JSON = "/tmp/a4b2_mutation_r5_result.json"
VITEST = os.path.join(
    WT,
    "node_modules/.pnpm/vitest@3.2.7_@types+node@22.20.1_jiti@2.7.0_jsdom@29.1.1_"
    "canvas@3.2.1__tsx@4.23.0_yaml@2.9.0/node_modules/vitest/vitest.mjs",
)
DRIVER = os.path.join(SERVER, "src", "agent", "delivery-runner.driver.ts")
TEST = "src/agent/delivery-runner.driver.test.ts"

MUTATIONS = [
    (
        "R5-A1 默认关闭失效（无 flag 也起 timer ⇒ 未授权自动扣费）",
        "\t\tif (process.env.DELIVERY_RUNNER_ENABLED !== 'true') return",
        "\t\t// 变异：不检查 flag，默认起 timer",
        "默认未设 flag",
    ),
    (
        "R5-A2 onModuleDestroy 不清 timer（悬挂定时器）",
        "\t\tif (this.timer) {\n\t\t\tclearInterval(this.timer)\n\t\t\tthis.timer = undefined\n\t\t}",
        "\t\t// 变异：不清 timer",
        "onModuleDestroy 清掉",
    ),
    (
        "R5-A3 事务完成不移出活跃集合（永久占用）",
        "\t\t\t\t\tif (node && !isRunningExecution(node.data?.[DELIVERY_EXECUTION_KEY])) {\n\t\t\t\t\t\tthis.unregister(sessionId, nodeId)\n\t\t\t\t\t}",
        "\t\t\t\t\t// 变异：不清理已完成事务",
        "事务离开 running",
    ),
    (
        "R5-A4 恢复扫描不设截止时间（全表扫）",
        "\t\tconst cutoff = new Date(now.getTime() - RECOVER_LOOKBACK_MS)",
        "\t\tconst cutoff = new Date(0)",
        "有界扫描",
    ),
]


def run_tests():
    if os.path.exists(RESULT_JSON):
        os.remove(RESULT_JSON)
    subprocess.run(
        ["node", VITEST, "run", TEST, "--reporter=json", "--outputFile=" + RESULT_JSON],
        cwd=SERVER,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    if not os.path.exists(RESULT_JSON):
        return -1, []
    with open(RESULT_JSON, encoding="utf-8") as fh:
        data = json.load(fh)
    failed = []
    for suite in data.get("testResults", []):
        for assertion in suite.get("assertionResults", []):
            if assertion.get("status") == "failed":
                failed.append(assertion.get("fullName") or assertion.get("title") or "")
    return len(failed), failed


def main():
    backup = "/tmp/a4b2_mutation_r5_backup.ts"
    shutil.copyfile(DRIVER, backup)
    with open(backup, encoding="utf-8") as fh:
        original = fh.read()
    passed = 0
    failed = 0
    try:
        for desc, frm, to, expect_red in MUTATIONS:
            if frm not in original:
                print(f"[FAIL] {desc} -- 变异目标未找到（判据文本已漂移，需同步脚本）")
                failed += 1
                continue
            with open(DRIVER, "w", encoding="utf-8") as fh:
                fh.write(original.replace(frm, to, 1))
            count, names = run_tests()
            if count < 0:
                print(f"[FAIL] {desc} -- 测试进程未产出结果")
                failed += 1
            elif count == 0:
                print(f"[FAIL] {desc} -- 未转红（假绿！判据无效）")
                failed += 1
            elif not any(expect_red in n for n in names):
                print(f"[FAIL] {desc} -- 转红了但非期望用例（期望含: {expect_red}）")
                print(f"         实际: {names}")
                failed += 1
            else:
                print(f"[ OK ] {desc} -- 转红 {count} 条（含期望: {expect_red}）")
                passed += 1
    finally:
        shutil.copyfile(backup, DRIVER)

    print(f"=== 结果：通过 {passed} / 失败 {failed} ===")
    count, names = run_tests()
    if count == 0:
        print("[ OK ] 复原后基线全绿：delivery-runner.driver.ts")
    else:
        print(f"[FAIL] 复原后基线有 {count} 条失败: {names}")
        failed += 1
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
