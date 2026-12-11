#!/usr/bin/env python3
"""A4b-2 R1（方案 X 显式授权判定）变异自检。

目的：验证三条判据**真的会红**：
  - 范围有界（范围外节点不得放行）；
  - 指纹绑定（计划变了必须重新确认）；
  - render 双 gate（status + proposalKind 缺一不可）。

用法：python3 scripts/a4b2-mutation-r1.py
"""
import json
import os
import shutil
import subprocess
import sys

WT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERVER = os.path.join(WT, "apps", "server")
RESULT_JSON = "/tmp/a4b2_mutation_r1_result.json"
VITEST = os.path.join(
    WT,
    "node_modules/.pnpm/vitest@3.2.7_@types+node@22.20.1_jiti@2.7.0_jsdom@29.1.1_"
    "canvas@3.2.1__tsx@4.23.0_yaml@2.9.0/node_modules/vitest/vitest.mjs",
)
AUTH = os.path.join(SERVER, "src", "agent", "delivery-authorization.ts")
TEST_AUTH = "src/agent/delivery-authorization.test.ts"

MUTATIONS = [
    (
        "A1 范围判定失效（放行任意节点 = 方案 Z 红线）",
        '\tif (!input.planScope.includes(input.nodeId)) return { ok: false, reason: \'not_in_plan_scope\' }',
        "\t// 变异：不做范围判定",
        TEST_AUTH,
        "范围外节点即便 pending_confirm 也拒绝",
    ),
    (
        "A2 指纹绑定失效（计划变了仍继续执行）",
        "\tif (input.planDigest !== input.executionPlanDigest) return { ok: false, reason: 'plan_digest_mismatch' }",
        "\t// 变异：不做指纹比对",
        TEST_AUTH,
        "计划指纹不一致 ⇒ 拒绝",
    ),
    (
        "A3 render 状态 gate 失效（draft 也放行 render）",
        "\t\tif (input.nodeStatus !== 'pending_confirm') return { ok: false, reason: 'not_pending_confirm' }",
        "\t\t// 变异：不检查 render 的 status",
        TEST_AUTH,
        "status 非 pending_confirm",
    ),
    (
        "A4 render proposalKind gate 失效（缺词表也放行）",
        "\t\tif (input.nodeProposalKind !== 'video_timeline_render') return { ok: false, reason: 'missing_proposal_kind' }",
        "\t\t// 变异：不检查 proposalKind",
        TEST_AUTH,
        "proposalKind 缺失",
    ),
    (
        "A5 短路顺序颠倒（先判指纹再判范围）",
        "\tif (!input.planScope.includes(input.nodeId)) return { ok: false, reason: 'not_in_plan_scope' }\n\tif (input.planDigest !== input.executionPlanDigest) return { ok: false, reason: 'plan_digest_mismatch' }",
        "\tif (input.planDigest !== input.executionPlanDigest) return { ok: false, reason: 'plan_digest_mismatch' }\n\tif (!input.planScope.includes(input.nodeId)) return { ok: false, reason: 'not_in_plan_scope' }",
        TEST_AUTH,
        "范围外节点先判范围",
    ),
    (
        "A6 scope 构造漏掉 sourceNodeIds（授权面缩水）",
        "\tfor (const nodeId of plan.timeline.sourceNodeIds) {\n\t\tscope.add(nodeId)\n\t}",
        "\t// 变异：不纳入 sourceNodeIds",
        TEST_AUTH,
        "取 clips.nodeId ∪ timeline.sourceNodeIds",
    ),
]


def run_tests(test_file):
    if os.path.exists(RESULT_JSON):
        os.remove(RESULT_JSON)
    subprocess.run(
        ["node", VITEST, "run", test_file, "--reporter=json", "--outputFile=" + RESULT_JSON],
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
    backup = "/tmp/a4b2_mutation_r1_backup.ts"
    shutil.copyfile(AUTH, backup)
    with open(backup, encoding="utf-8") as fh:
        original = fh.read()
    passed = 0
    failed = 0
    try:
        for desc, frm, to, test_file, expect_red in MUTATIONS:
            if frm not in original:
                print(f"[FAIL] {desc} -- 变异目标未找到（判据文本已漂移，需同步脚本）")
                failed += 1
                continue
            with open(AUTH, "w", encoding="utf-8") as fh:
                fh.write(original.replace(frm, to, 1))
            count, names = run_tests(test_file)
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
        shutil.copyfile(backup, AUTH)

    print(f"=== 结果：通过 {passed} / 失败 {failed} ===")
    count, names = run_tests(TEST_AUTH)
    if count == 0:
        print("[ OK ] 复原后基线全绿：delivery-authorization.ts")
    else:
        print(f"[FAIL] 复原后基线有 {count} 条失败: {names}")
        failed += 1
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
