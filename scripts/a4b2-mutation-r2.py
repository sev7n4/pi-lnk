#!/usr/bin/env python3
"""A4b-2 R2（执行器纯逻辑层）变异自检。

规格要求的最低集合（2026-12-11-delivery-execution-runner-design §4）：
  1. 全齐 completed → 任一 completed ⇒ AC-B10 转红；
  2. render 防重去掉 ⇒ AC-B13 转红；
  3. export 写回去掉 ⇒ AC-B11 转红；
  4. 授权范围过滤去掉 ⇒ AC-B14 转红。
另补：trim 口径、proposalKind gate、失败即 needs_repair 词表。

用法：python3 scripts/a4b2-mutation-r2.py
"""
import json
import os
import shutil
import subprocess
import sys

WT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHARED = os.path.join(WT, "packages", "shared")
RESULT_JSON = "/tmp/a4b2_mutation_r2_result.json"
VITEST = os.path.join(
    WT,
    "node_modules/.pnpm/vitest@3.2.7_@types+node@22.20.1_jiti@2.7.0_jsdom@29.1.1_"
    "canvas@3.2.1__tsx@4.23.0_yaml@2.9.0/node_modules/vitest/vitest.mjs",
)
RUNNER = os.path.join(SHARED, "src", "deliveryRunner.ts")
TEST = "src/deliveryRunner.test.ts"

MUTATIONS = [
    (
        "B10 全齐 completed 改成任一 completed（假完成）",
        "\t\t\tif (statuses.every((s) => s === GENERATE_TERMINAL_SUCCESS)) {",
        "\t\t\tif (statuses.some((s) => s === GENERATE_TERMINAL_SUCCESS)) {",
        "只有一个 completed",
    ),
    (
        "B13 render 防重失效（重复排队烧钱）",
        "\t\t\tif (draft?.renderQueued) return { kind: 'noop' }",
        "\t\t\t// 变异：不防重",
        "已有 queued render",
    ),
    (
        "B11 export 写回判据失效（成片参数丢弃）",
        "\t\t\t\tif (draft && !exportMatches(plan.timeline.export, draft.exportSnapshot)) {",
        "\t\t\t\tif (false) {",
        "export 未写回",
    ),
    (
        "B14 授权范围过滤失效（方案 Z 红线）",
        "\t\t\t\t\tauthorizedNodeIds.includes(id),",
        "\t\t\t\t\ttrue,",
        "范围外节点",
    ),
    (
        "B12 trim 口径失效（空 trims 也造步）",
        "\tif ((plan.timeline.trims ?? []).length > 0) steps.push({ key: 'trim', status: 'pending' })",
        "\tsteps.push({ key: 'trim', status: 'pending' })",
        "trims 为空",
    ),
    (
        "B13b proposalKind gate 失效（渲染必失败）",
        "\t\t\tif (draft && (draft.status !== 'pending_confirm' || draft.proposalKind !== 'video_timeline_render')) {",
        "\t\t\tif (false) {",
        "proposalKind 缺失",
    ),
    (
        "B10b 失败判定失效（error 节点被当成功）",
        "\t\t\tconst failedId = ids.find((_, i) => GENERATE_TERMINAL_FAILURE.has(statuses[i]))",
        "\t\t\tconst failedId = ids.find((_, i) => false)",
        "任一 error",
    ),
    (
        "B11b exportMatches 逐字段退化（只比 fileName）",
        "\treturn (\n\t\tactual.fileName === exp.fileName &&\n\t\tactual.resolution === exp.resolution &&\n\t\tactual.format === exp.format &&\n\t\tactual.volume === exp.volume &&\n\t\tactual.muted === exp.muted &&\n\t\tactual.keepFullAudioTail === exp.keepFullAudioTail\n\t)",
        "\treturn actual.fileName === exp.fileName",
        "volume 不同",
    ),
]


def run_tests():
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
    # trim 口径变异目标在 deliveryExecution.ts，其余在 deliveryRunner.ts
    EXEC = os.path.join(SHARED, "src", "deliveryExecution.ts")
    backups = {RUNNER: "/tmp/a4b2_mutation_r2_backup_runner.ts", EXEC: "/tmp/a4b2_mutation_r2_backup_exec.ts"}
    originals = {}
    for target, backup in backups.items():
        shutil.copyfile(target, backup)
        with open(backup, encoding="utf-8") as fh:
            originals[target] = fh.read()
    passed = 0
    failed = 0
    try:
        for desc, frm, to, expect_red in MUTATIONS:
            target = EXEC if "trim 口径" in desc else RUNNER
            original = originals[target]
            if frm not in original:
                print(f"[FAIL] {desc} -- 变异目标未找到（判据文本已漂移，需同步脚本）")
                failed += 1
                continue
            with open(target, "w", encoding="utf-8") as fh:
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
        for target, backup in backups.items():
            shutil.copyfile(backup, target)

    print(f"=== 结果：通过 {passed} / 失败 {failed} ===")
    count, names = run_tests()
    if count == 0:
        print("[ OK ] 复原后基线全绿：deliveryRunner.ts + deliveryExecution.ts")
    else:
        print(f"[FAIL] 复原后基线有 {count} 条失败: {names}")
        failed += 1
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
