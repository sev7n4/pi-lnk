#!/usr/bin/env python3
"""A4b-2 R3（Nest 执行器 IO 层）变异自检。

锁住 IO 桥接层**独有**的四条判据（纯函数 R2 已另有变异集）：
  1. 指纹不匹配的 fail-closed（不得推进/不得发起付费生成）；
  2. 派发异常必须置 failed（不吞）；
  3. render 防重来自 generationRecord.count（进程重启也生效）；
  4. 草稿 id 落盘失败必须置 failed（否则下次重复 create）。

⛔ 刻意不测「计划外节点不发起」的单点/双点变异：
   该判据有**三层防御**——①派发目标 ids 来自 plan.clips（结构性有界）；
   ②R2 decideRunnerStep 按 authorizedNodeIds 过滤；③R3 dispatch 再校验 gate。
   ⇒ 破任意两层仍不红是**正确的**（防御纵深）。该判据已在 R1(A1) 与 R2(B14)
   分别被检出；在此再造一个「必须转红」的变异只会得到假失败。
   （纪律：防御纵深让单点变异天然不红 ⇒ 端到端口径必须双点同破；此处三层皆破才红。）

用法：python3 scripts/a4b2-mutation-r3.py
"""
import json
import os
import shutil
import subprocess
import sys

WT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERVER = os.path.join(WT, "apps", "server")
RESULT_JSON = "/tmp/a4b2_mutation_r3_result.json"
VITEST = os.path.join(
    WT,
    "node_modules/.pnpm/vitest@3.2.7_@types+node@22.20.1_jiti@2.7.0_jsdom@29.1.1_"
    "canvas@3.2.1__tsx@4.23.0_yaml@2.9.0/node_modules/vitest/vitest.mjs",
)
SVC = os.path.join(SERVER, "src", "agent", "delivery-runner.service.ts")
TEST = "src/agent/delivery-runner.service.test.ts"

MUTATIONS = [
    (
        "R3-A1 指纹 fail-closed 失效（计划变了仍行动）",
        "\t\tif (deliveryPlanDigest(plan) !== exec.planDigest) {\n\t\t\treturn { ok: false, decision: { kind: 'noop' }, error: 'plan_changed' }\n\t\t}",
        "\t\t// 变异：不做指纹比对",
        "计划已改",
    ),
    (
        "R3-A3 派发异常被吞（不置 failed）",
        "\t\t\t\tawait this.execution.advance({\n\t\t\t\t\t...input,\n\t\t\t\t\tkey: decision.step,\n\t\t\t\t\tstatus: 'failed',\n\t\t\t\t\tdetail: `派发异常:${(err as Error).message}`,\n\t\t\t\t})",
        "\t\t\t\t// 变异：吞掉异常不置失败",
        "派发异常",
    ),
    (
        "R3-A4 render 防重信号失效（硬编码 0 ⇒ 重复排队）",
        "\t\t\trenderQueued: queued > 0,",
        "\t\t\trenderQueued: false,",
        "已有 queued 记录",
    ),
    (
        "R3-A5 草稿 id 落盘失败被吞（重复 create）",
        "\t\t\t\tif (!written) {\n\t\t\t\t\tawait this.execution.advance({ ...input, key: 'timeline', status: 'failed', detail: 'draft_node_id_write_failed' })\n\t\t\t\t}",
        "\t\t\t\t// 变异：落盘失败被吞",
        "草稿 id 落盘失败",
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
    backup = "/tmp/a4b2_mutation_r3_backup.ts"
    shutil.copyfile(SVC, backup)
    with open(backup, encoding="utf-8") as fh:
        original = fh.read()
    passed = 0
    failed = 0
    try:
        for desc, frm, to, expect_red in MUTATIONS:
            pairs = frm if isinstance(frm, list) else [(frm, to)]
            mutated = original
            missing = False
            for f, t in pairs:
                if f not in mutated:
                    print(f"[FAIL] {desc} -- 变异目标未找到（判据文本已漂移，需同步脚本）")
                    missing = True
                    break
                mutated = mutated.replace(f, t, 1)
            if missing:
                failed += 1
                continue
            with open(SVC, "w", encoding="utf-8") as fh:
                fh.write(mutated)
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
        shutil.copyfile(backup, SVC)

    print(f"=== 结果：通过 {passed} / 失败 {failed} ===")
    count, names = run_tests()
    if count == 0:
        print("[ OK ] 复原后基线全绿：delivery-runner.service.ts")
    else:
        print(f"[FAIL] 复原后基线有 {count} 条失败: {names}")
        failed += 1
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
