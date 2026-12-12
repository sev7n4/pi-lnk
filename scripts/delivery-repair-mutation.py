#!/usr/bin/env python3
"""交付事务失败自愈阶梯（A2 / 交付物 3）· 变异自检。

规格 docs/superpowers/specs/2026-12-12-delivery-repair-ladder-design.md §6「变异自检最低集合」：
每个变异必须让**指定**用例转红，否则判据是假绿。

用法：python3 scripts/delivery-repair-mutation.py [--keep]
"""
from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SHARED = ROOT / "packages/shared/src"

REPAIR = SHARED / "deliveryRepair.ts"
EXECUTION = SHARED / "deliveryExecution.ts"

TEST = "src/deliveryRepair.test.ts"

# (编号, 说明, 文件, 原文, 替换, 必须转红的用例名片段)
MUTATIONS = [
    (
        "M1",
        "去掉 autoEligible 过滤 ⇒ 付费动作混入自动路径 ⇒ AC-C6 必须转红",
        REPAIR,
        "const candidates = repairActionsForStep(stepKey).filter((a) => a.autoEligible)",
        "const candidates = repairActionsForStep(stepKey)",
        "AC-C6",
    ),
    (
        "M2",
        "次数上界方向反了（>= 改成 >）⇒ AC-C4 必须转红",
        REPAIR,
        "if (deliveryRepairCount(ctx.exec) >= REPAIR_MAX_COUNT) {",
        "if (deliveryRepairCount(ctx.exec) > REPAIR_MAX_COUNT) {",
        "AC-C4",
    ),
    (
        "M3",
        "去掉 render 幂等防重（renderQueued 不再拦）⇒ AC-C13 必须转红",
        REPAIR,
        "if (a.kind === 'retry_render' && ctx.renderQueued) return false",
        "if (false) return false",
        "AC-C13",
    ),
    (
        "M4",
        "让 repair# 与 resume# 共用计数前缀 ⇒ AC-C10 必须转红",
        REPAIR,
        "const REPAIR_COUNT_PREFIX = 'repair#'",
        "const REPAIR_COUNT_PREFIX = '#'",
        "AC-C10",
    ),
    (
        "M5",
        "去掉单飞锁 ⇒ AC-C12 必须转红",
        REPAIR,
        "if (ctx.stepInFlight) {",
        "if (false as boolean) {",
        "AC-C12",
    ),
    (
        "M6",
        "去掉重入前置（状态重置）⇒ AC-C15 必须转红（否则重试静默空转）",
        REPAIR,
        "if (a.reentry !== 'none' && ctx.reentryReady?.[a.reentry] !== true) return false",
        "if (false) return false",
        "AC-C15",
    ),
    (
        "M7",
        "去掉 draftNodeId 存在性判断 ⇒ AC-C16 必须转红（否则长出第二个草稿节点）",
        REPAIR,
        "if (a.kind === 'retry_timeline_create' && ctx.draftNodeId) return false",
        "if (false) return false",
        "AC-C16",
    ),
    (
        "M8",
        "让 awaiting_user 态也进入自动路径 ⇒ AC-C17 必须转红（交回后空转）",
        REPAIR,
        "if (ctx.exec.state !== 'needs_repair') {",
        "if (ctx.exec.state !== 'needs_repair' && ctx.exec.state !== 'awaiting_user') {",
        "AC-C17",
    ),
    (
        "M9",
        "去掉 ask_only 直接交回 ⇒ AC-C2 必须转红",
        REPAIR,
        "if (ctx.policy === 'ask_only') {",
        "if (false as boolean) {",
        "AC-C2",
    ),
    (
        "M10",
        "去掉总时长闸 ⇒ AC-C5 必须转红",
        REPAIR,
        "if (ctx.autoElapsedMs >= REPAIR_MAX_TOTAL_MS) {",
        "if (false as boolean) {",
        "AC-C5",
    ),
    (
        "M11",
        "去掉单次时长闸 ⇒ AC-C21 必须转红",
        REPAIR,
        "if (ctx.singleActionStartedAt) {",
        "if (false as boolean) {",
        "AC-C21",
    ),
    (
        "M12",
        "去掉计划指纹守卫 ⇒ AC-C11 必须转红",
        REPAIR,
        "if (ctx.exec.planDigest !== ctx.currentPlanDigest) {",
        "if (false as boolean) {",
        "AC-C11",
    ),
    (
        "M13",
        "失败时覆盖而非合并计数 ⇒ 「二次失败不得抹掉自愈计数」必须转红（上界失效⇒无限自愈）",
        EXECUTION,
        "\t\tconst markers = previous.match(/(?:resume|repair)#\\d+/g) ?? []\n"
        "\t\tconst incoming = detail ?? ''\n"
        "\t\tconst kept = markers.filter((m) => !incoming.includes(m))\n"
        "\t\tconst merged = kept.length > 0 ? [incoming, ...kept].join(' ').trim() : detail",
        "\t\tconst incoming = detail ?? ''\n"
        "\t\tconst merged = incoming === '' ? previous : incoming",
        "二次失败不得抹掉自愈计数",
    ),
]


def run_tests() -> tuple[int, str]:
    # ⚠️ 必须**直接执行** vitest 的 bin 包装器：写成 ["node", "./node_modules/.bin/vitest"]
    #    会把 shell 包装器当 JS 解析 ⇒ 零测试执行 ⇒ rc!=0 但没有任何 FAIL 行 ⇒
    #    判定逻辑会误报「转红了但非期望用例（实际：[]）」。
    proc = subprocess.run(
        ["./node_modules/.bin/vitest", "run", TEST],
        cwd=ROOT / "packages/shared",
        capture_output=True,
        text=True,
        env={**__import__("os").environ, "NODE_OPTIONS": ""},
    )
    return proc.returncode, proc.stdout + proc.stderr


def failed_case_names(output: str) -> set[str]:
    names: set[str] = set()
    for line in output.splitlines():
        m = re.search(r"FAIL\s+.*?>\s*(.+?)\s*$", line)
        if m:
            names.add(m.group(1).strip())
    return names


def main() -> int:
    keep = "--keep" in sys.argv
    results: list[tuple[str, bool, str]] = []

    for code, desc, path, old, new, expect in MUTATIONS:
        original = path.read_text()
        if old not in original:
            results.append((code, False, "❌ 定位失败：原文未命中（变异可能被提前改过）"))
            continue
        try:
            path.write_text(original.replace(old, new, 1))
            rc, out = run_tests()
            failed = failed_case_names(out)
            hit = any(expect in name for name in failed)
            if rc == 0:
                results.append((code, False, "❌ 用例全绿 ⇒ 判据假绿（该变异逃逸）"))
            elif hit:
                results.append((code, True, f"✅ 已转红：{expect}"))
            else:
                results.append(
                    (code, False, f"❌ 转红了但非期望用例（期望含「{expect}」，实际：{sorted(failed)[:3]}）")
                )
        finally:
            path.write_text(original)

    if keep:
        print("（--keep：已还原全部变异）")

    print()
    print("=" * 78)
    for code, ok, msg in results:
        print(f"{code} {'PASS' if ok else 'FAIL'}  {msg}")
        print(f"        {desc}")
    print("=" * 78)
    bad = [r for r in results if not r[1]]
    if bad:
        print(f"❌ 变异自检失败：{len(bad)}/{len(results)} 项未达预期")
        return 1
    print(f"✅ 变异自检全部通过（{len(results)}/{len(results)}）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
