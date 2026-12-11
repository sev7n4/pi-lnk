#!/usr/bin/env python3
"""交付事务恢复（needs_repair 续跑）· 变异自检。

缺陷单 2026-12-12 §11.6：每个变异必须让**指定**用例转红，否则判据是假绿。

用法：python3 scripts/delivery-resume-mutation.py [--keep]
"""
from __future__ import annotations

import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SHARED = ROOT / "packages/shared/src"

RUNNER = SHARED / "deliveryRunner.ts"
EXECUTION = SHARED / "deliveryExecution.ts"

TEST = "src/deliveryResume.test.ts"

# (编号, 说明, 文件, 原文, 替换, 必须转红的用例名片段)
MUTATIONS = [
    (
        "M1",
        "R2「全部 clip completed」改成「任一 completed」⇒ AC-3 必须转红（可变量传导锁）",
        RUNNER,
        "return ids.every((id) => nodeStatuses[id] === GENERATE_TERMINAL_SUCCESS)",
        "return ids.some((id) => nodeStatuses[id] === GENERATE_TERMINAL_SUCCESS)",
        "AC-3",
    ),
    (
        "M2",
        "去掉 R4 计划指纹守卫 ⇒ AC-4 必须转红",
        RUNNER,
        "if (!deliveryExecutionPlanMatches(execution, currentPlanDigest)) return { kind: 'noop' }",
        "if (false) return { kind: 'noop' }",
        "AC-4",
    ),
    (
        "M3",
        "去掉 R5 恢复次数上界 ⇒ AC-5 必须转红",
        RUNNER,
        "if (deliveryResumeCount(execution) >= RESUME_MAX_COUNT) return { kind: 'noop' }",
        "if (false) return { kind: 'noop' }",
        "AC-5",
    ),
    (
        "M4",
        "恢复时不重置步骤状态（仍 failed）⇒ AC-13 必须转红",
        EXECUTION,
        "steps[idx] = { key, status: 'pending', detail: reason }",
        "steps[idx] = { key, status: 'failed', detail: reason }",
        "AC-13",
    ),
    (
        "M5",
        "恢复不幂等：needs_repair 守卫去掉 ⇒ state 守卫隔离用例必须转红",
        EXECUTION,
        "if (exec.state !== 'needs_repair') return exec",
        "if (false) return exec",
        "state 守卫",
    ),
    (
        "M6",
        "恢复次数解析恒为 0（计数失效）⇒ 恢复次数留存用例必须转红",
        RUNNER,
        "const n = Number.parseInt(raw, 10)\n\t\tif (Number.isInteger(n) && n >= 0) return n",
        "const n = 0\n\t\tif (Number.isInteger(n) && n >= 0) return n",
        "恢复次数",
    ),
    (
        "M7",
        "失败时覆盖恢复计数（resume#N 被抹掉）⇒ 恢复计数留存用例必须转红",
        EXECUTION,
        "const marker = /resume#\\d+/.exec(previous)",
        "const marker = null",
        "恢复次数",
    ),
    (
        "M8",
        "R1：允许非 generate 步也恢复 ⇒ AC-6 必须转红",
        RUNNER,
        "if (!failedStep || failedStep.key !== 'generate') return { kind: 'noop' }",
        "if (!failedStep) return { kind: 'noop' }",
        "AC-6",
    ),
]


def run_tests() -> tuple[int, str]:
    proc = subprocess.run(
        ["./node_modules/.bin/vitest", "run", TEST],
        cwd=ROOT / "packages/shared",
        capture_output=True,
        text=True,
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
            results.append((code, False, f"❌ 定位失败：原文未命中（变异可能被提前改过）"))
            continue
        backup = original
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
            path.write_text(backup)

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
