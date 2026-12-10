#!/usr/bin/env python3
"""A4b S2（Nest 服务层）变异自检。

目的：验证 Nest 层的三条关键判据**真的会红**：
  - AC-B4 fail-closed（计划缺失/非法 ⇒ 不建事务）
  - AC-B3 指纹比对（计划改写 ⇒ 不得继续推进）
  - AC-B8 幂等（重复启动 ⇒ 复用同一事务）

用法：python3 scripts/a4b-mutation-s2.py
"""
import json
import os
import shutil
import subprocess
import sys

WT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERVER = os.path.join(WT, "apps", "server")
TARGET = os.path.join(SERVER, "src", "agent", "delivery-execution.service.ts")
TEST = "src/agent/delivery-execution.service.test.ts"
RESULT_JSON = "/tmp/a4b_mutation_s2_result.json"
VITEST = os.path.join(
    WT,
    "node_modules/.pnpm/vitest@3.2.7_@types+node@22.20.1_jiti@2.7.0_jsdom@29.1.1_"
    "canvas@3.2.1__tsx@4.23.0_yaml@2.9.0/node_modules/vitest/vitest.mjs",
)

MUTATIONS = [
    (
        "N1 fail-closed 失效：计划缺失时仍建事务",
        "\t\tif (!plan) {\n\t\t\treturn {\n\t\t\t\tok: false,\n\t\t\t\terror: '节点上没有可用的交付计划（deliveryPlan 缺失或非法）',\n\t\t\t\treason: 'missing_delivery_plan',\n\t\t\t}\n\t\t}",
        "\t\tif (!plan) {\n\t\t\t// 变异：不再 fail-closed\n\t\t}",
        "fail-closed",
    ),
    (
        "N2 指纹比对恒真（放行计划变更）",
        "\t\tif (!digest || !deliveryExecutionPlanMatches(execution, digest)) {",
        "\t\tif (false) {",
        "计划被改写",
    ),
    (
        "N3 幂等失效：重复启动产生第二个事务",
        "\t\tif (existing && existing.id === deliveryExecutionId(digest, input.sessionId)) {",
        "\t\tif (false) {",
        "重复启动同一节点",
    ),
    (
        "N4 推进时不校验事务存在（凭空推进）",
        "\t\tif (!execution) return { ok: false, execution: null, error: 'no_execution' }",
        "\t\tif (!execution) return { ok: true, execution: null }",
        "无事务时推进",
    ),
    (
        "N5 失败不置 needs_repair",
        "\t\t\tnext = failDeliveryExecution(next, input.key, input.detail, new Date().toISOString())",
        "\t\t\t// 变异：失败不置态",
        "某步失败",
    ),
    (
        "N6 写事务时不落盘（执行事实丢失）",
        "\t\tawait this.writeExecution(input.sessionId, input.nodeId, next)\n\t\treturn { ok: true, execution: next }",
        "\t\treturn { ok: true, execution: next }",
        "全部步骤 done",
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
            if (assertion.get("status") == "failed"):
                failed.append(assertion.get("fullName") or assertion.get("title") or "")
    return len(failed), failed


def main():
    backup = "/tmp/a4b_mutation_s2_backup.ts"
    shutil.copyfile(TARGET, backup)
    passed = 0
    failed = 0
    try:
        for desc, frm, to, expect_red in MUTATIONS:
            with open(backup, encoding="utf-8") as fh:
                original = fh.read()
            if frm not in original:
                print(f"[FAIL] {desc} -- 变异目标未找到（判据文本已漂移，需同步脚本）")
                failed += 1
                continue
            with open(TARGET, "w", encoding="utf-8") as fh:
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
        shutil.copyfile(backup, TARGET)

    print(f"=== 结果：通过 {passed} / 失败 {failed} ===")
    count, names = run_tests()
    if count == 0:
        print("[ OK ] 复原后基线全绿")
    else:
        print(f"[FAIL] 复原后基线有 {count} 条失败: {names}")
        failed += 1
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
