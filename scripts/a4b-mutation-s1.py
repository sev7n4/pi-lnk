#!/usr/bin/env python3
"""A4b S1（shared 纯逻辑层）变异自检。

目的：验证验收判据**真的会红**（不是恒绿）。
纪律来源：父计划 §3.4「变异自检随写随做」+ 记忆教训：
  ① 数值锁易被等价变异绕过 ⇒ 聚合值断言必须配「可变量传导」断言；
  ② 防御纵深让单点变异天然不红 ⇒ 端到端口径必须双点同破才验得到。

判据：每个变异都必须让**指定的测试**转红，且必须包含期望的那一条（精准变异）。
用法：python3 scripts/a4b-mutation-s1.py
"""
import json
import os
import shutil
import subprocess
import sys

WT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHARED = os.path.join(WT, "packages", "shared")
TARGET = os.path.join(SHARED, "src", "deliveryExecution.ts")
TEST = "src/deliveryExecution.test.ts"
RESULT_JSON = "/tmp/a4b_mutation_result.json"
VITEST = os.path.join(
    WT,
    "node_modules/.pnpm/vitest@3.2.7_@types+node@22.20.1_jiti@2.7.0_jsdom@29.1.1_"
    "canvas@3.2.1__tsx@4.23.0_yaml@2.9.0/node_modules/vitest/vitest.mjs",
)

# (描述, 原文, 变异后, 期望转红的测试名片段)
MUTATIONS = [
    (
        "M1 去掉 completeDeliveryExecution 的 allDone 守卫",
        "\tconst allDone = exec.steps.length > 0 && exec.steps.every((s) => s.status === 'done')",
        "\tconst allDone = true",
        "仍有 pending 步骤",
    ),
    (
        "M2 去掉 advance 的单调性守卫（允许 done → running）",
        "\tif (current.status === 'done' || current.status === 'failed') return exec",
        "",
        "已完成的步骤不会被回退",
    ),
    (
        "M3 事务 id 改为随机（破坏幂等确定性）",
        "\treturn `dexec:${sessionId}:${planDigest}`",
        "\treturn `dexec:${sessionId}:${Math.random()}`",
        "确定性推导",
    ),
    (
        "M4 计划指纹比对恒真（放行计划变更）",
        "\treturn exec.planDigest === currentDigest",
        "\treturn true",
        "指纹不一致",
    ),
    (
        "M5 失败不置 needs_repair 状态",
        "\treturn { ...exec, state: 'needs_repair', steps, updatedAt: now ?? exec.updatedAt }",
        "\treturn { ...exec, steps, updatedAt: now ?? exec.updatedAt }",
        "state=needs_repair",
    ),
    (
        "M6 无条件加 trim 步（忽略计划里的 trims）",
        "\tif ((plan.timeline.trims ?? []).length > 0) steps.push({ key: 'trim', status: 'pending' })",
        "\tsteps.push({ key: 'trim', status: 'pending' })",
        "无 trims 时不产生 trim 步",
    ),
    (
        "M7 advance 允许塞入计划外步骤",
        "\tconst idx = exec.steps.findIndex((s) => s.key === key)\n\tif (idx < 0) return exec",
        "\tconst idx = exec.steps.findIndex((s) => s.key === key)\n"
        "\tif (idx < 0) { exec.steps.push({ key, status }); return { ...exec, steps: exec.steps } }",
        "计划外步骤无法塞入",
    ),
]


def run_tests():
    """跑目标测试文件，返回 (失败数, 失败用例名列表)。"""
    if os.path.exists(RESULT_JSON):
        os.remove(RESULT_JSON)
    subprocess.run(
        ["node", VITEST, "run", TEST, "--reporter=json", "--outputFile=" + RESULT_JSON],
        cwd=SHARED,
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
    backup = "/tmp/a4b_mutation_backup.ts"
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
                print(f"[FAIL] {desc} -- 测试进程未产出结果（vitest 崩溃？）")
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
    print("=== 复原后基线复跑（确认文件已还原且仍全绿） ===")
    count, names = run_tests()
    if count == 0:
        print("[ OK ] 复原后基线全绿")
    else:
        print(f"[FAIL] 复原后基线有 {count} 条失败: {names}")
        failed += 1
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
