#!/usr/bin/env python3
"""A4b S5（进度投影层）变异自检。

目的：验证「服务端直产 task 事件」这条链路的判据**真的会红**：
  - 状态映射必须落在前端既有词表内（越界 ⇒ 前端按 pending 渲染 ⇒ 进度静默失效）
  - 事务整体只产出一条 task_list（同一张卡片，FR-4）
  - needs_repair ⇒ needs_user（用户要选修复方式）
  - item id 稳定为 dexec:<key>（前端按 id 增量合并）
  - 总线通道：路由键过滤 / 防泄漏 / 同 fn 去重
  - 投影失败不炸事务；幂等复用不重复投影

用法：python3 scripts/a4b-mutation-s5.py
"""
import json
import os
import shutil
import subprocess
import sys

WT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERVER = os.path.join(WT, "apps", "server")
RESULT_JSON = "/tmp/a4b_mutation_s5_result.json"
VITEST = os.path.join(
    WT,
    "node_modules/.pnpm/vitest@3.2.7_@types+node@22.20.1_jiti@2.7.0_jsdom@29.1.1_"
    "canvas@3.2.1__tsx@4.23.0_yaml@2.9.0/node_modules/vitest/vitest.mjs",
)

PI_EVENTS = os.path.join(SERVER, "src", "agent", "pi-runtime", "pi-events.ts")
BUS = os.path.join(SERVER, "src", "points", "session-event-bus.service.ts")
SVC = os.path.join(SERVER, "src", "agent", "delivery-execution.service.ts")

TEST_PI_EVENTS = "src/agent/pi-runtime/pi-events.delivery-execution.test.ts"
TEST_BUS = "src/points/session-event-bus.delivery-execution.test.ts"
TEST_SVC = "src/agent/delivery-execution.service.test.ts"

# ── pi-events.ts：整函数替换用的文本（用于「每步一条 task_list」变异）──
_ORIGINAL_EVENTS_FN = """\tif (!execution || !Array.isArray(execution.steps) || execution.steps.length === 0) return [];
\treturn [
\t\t{
\t\t\ttype: "task_list",
\t\t\tdata: {
\t\t\t\titems: execution.steps.map((s) => ({
\t\t\t\t\tid: `dexec:${s.key}`,
\t\t\t\t\ttitle: DELIVERY_EXECUTION_STEP_TITLES[s.key] ?? s.key,
\t\t\t\t\tstatus: deliveryExecutionTaskStatus(s.status, execution.state),
\t\t\t\t\t...(DELIVERY_EXECUTION_ACTIVE_FORMS[s.key]
\t\t\t\t\t\t? { activeForm: DELIVERY_EXECUTION_ACTIVE_FORMS[s.key] }
\t\t\t\t\t\t: {}),
\t\t\t\t\t...(s.detail ? { errorHint: s.detail } : {}),
\t\t\t\t})),
\t\t\t},
\t\t},
\t];
"""

_MUTATED_EVENTS_FN = """\tif (!execution || !Array.isArray(execution.steps) || execution.steps.length === 0) return [];
\treturn execution.steps.map((s) => ({
\t\ttype: "task_list" as const,
\t\tdata: {
\t\t\titems: [
\t\t\t\t{
\t\t\t\t\tid: `dexec:${s.key}`,
\t\t\t\t\ttitle: DELIVERY_EXECUTION_STEP_TITLES[s.key] ?? s.key,
\t\t\t\t\tstatus: deliveryExecutionTaskStatus(s.status, execution.state),
\t\t\t\t\t...(DELIVERY_EXECUTION_ACTIVE_FORMS[s.key]
\t\t\t\t\t\t? { activeForm: DELIVERY_EXECUTION_ACTIVE_FORMS[s.key] }
\t\t\t\t\t\t: {}),
\t\t\t\t\t...(s.detail ? { errorHint: s.detail } : {}),
\t\t\t\t},
\t\t\t],
\t\t},
\t}));
"""

MUTATIONS = [
    (
        "P1 状态映射越界（done → completed，前端不认 ⇒ 进度静默失效）",
        PI_EVENTS,
        '\tif (stepStatus === "done") return "done";',
        '\tif (stepStatus === "done") return "completed";',
        TEST_PI_EVENTS,
        "全部状态落在前端词表内",
    ),
    (
        "P2 needs_repair 特例失效（failed + needs_repair → failed）",
        PI_EVENTS,
        '\tif (stepStatus === "failed") return executionState === "needs_repair" ? "needs_user" : "failed";',
        '\tif (stepStatus === "failed") return "failed";',
        TEST_PI_EVENTS,
        "needs_repair ⇒ needs_user",
    ),
    (
        "P3 每步一条 task_list（多卡片，违反 FR-4）",
        PI_EVENTS,
        _ORIGINAL_EVENTS_FN,
        _MUTATED_EVENTS_FN,
        TEST_PI_EVENTS,
        "事务整体只产出一条 task_list",
    ),
    (
        "P4 item id 前缀改变（前端增量合并失效 ⇒ 进度不更新）",
        PI_EVENTS,
        "id: `dexec:${s.key}`,",
        "id: `exec:${s.key}`,",
        TEST_PI_EVENTS,
        "id 稳定为 dexec:<key>",
    ),
    (
        "B1 无路由键也广播（不过滤就投递）",
        BUS,
        "    if (!ev.sessionId) return\n    this.deliveryExecutionEmitters.get(ev.sessionId)?.emit('delivery_execution', ev)",
        "    this.deliveryExecutionEmitters.forEach((e) => e.emit('delivery_execution', ev))",
        TEST_BUS,
        "无路由键 emit 静默丢弃",
    ),
    (
        "B1b 路由失效：有路由键也广播给所有 key（串台）",
        BUS,
        "    if (!ev.sessionId) return\n    this.deliveryExecutionEmitters.get(ev.sessionId)?.emit('delivery_execution', ev)",
        "    if (!ev.sessionId) return\n    this.deliveryExecutionEmitters.forEach((e) => e.emit('delivery_execution', ev))",
        TEST_BUS,
        "不同 key 不串台",
    ),
    (
        "B2 退订后不清理注册表（emitter 泄漏）",
        BUS,
        "      if (emitter!.listenerCount(event) === 0) {\n        registry.delete(key)\n      }",
        "      // 变异：不清理注册表",
        TEST_BUS,
        "注册表清空（防泄漏）",
    ),
    (
        "B3 同 fn 去重失效（重复订阅重复计数）",
        BUS,
        "    if (!emitter.listeners(event).includes(fn)) {",
        "    if (true) {",
        TEST_BUS,
        "同一 fn 重复订阅只计一次",
    ),
    (
        "E1 启动后不投影（前端看不到执行中状态）",
        SVC,
        "\t\tthis.emitProgress(input.sessionId, input.nodeId, execution)",
        "\t\t// 变异：不投影",
        TEST_SVC,
        "启动成功后向总线投一次进度事件",
    ),
    (
        "E2 幂等复用时也投影（重复卡片刷新）",
        SVC,
        "\t\tif (existing && existing.id === deliveryExecutionId(digest, input.sessionId)) {\n\t\t\treturn { ok: true, data: { execution: existing, deduped: true } }\n\t\t}",
        "\t\tif (existing && existing.id === deliveryExecutionId(digest, input.sessionId)) {\n\t\t\tthis.emitProgress(input.sessionId, input.nodeId, existing)\n\t\t\treturn { ok: true, data: { execution: existing, deduped: true } }\n\t\t}",
        TEST_SVC,
        "幂等复用（deduped）时不重复投进度",
    ),
    (
        "E3 投影抛错向上冒泡（展示故障拖垮事务）",
        SVC,
        "\t\t} catch {\n\t\t\t/* 投影失败不炸事务 */\n\t\t}",
        "\t\t} catch (err) {\n\t\t\tthrow err;\n\t\t}",
        TEST_SVC,
        "总线投递抛错",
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
    backups = {}
    for _, target, _, _, _, _ in MUTATIONS:
        if target not in backups:
            backups[target] = "/tmp/a4b_mutation_s5_backup_" + os.path.basename(target)
            shutil.copyfile(target, backups[target])
    passed = 0
    failed = 0
    try:
        for desc, target, frm, to, test_file, expect_red in MUTATIONS:
            backup = backups[target]
            with open(backup, encoding="utf-8") as fh:
                original = fh.read()
            if frm not in original:
                print(f"[FAIL] {desc} -- 变异目标未找到（判据文本已漂移，需同步脚本）")
                failed += 1
                continue
            with open(target, "w", encoding="utf-8") as fh:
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
        for target, backup in backups.items():
            shutil.copyfile(backup, target)

    print(f"=== 结果：通过 {passed} / 失败 {failed} ===")
    for target, backup in backups.items():
        test_file = TEST_PI_EVENTS if target == PI_EVENTS else (TEST_BUS if target == BUS else TEST_SVC)
        count, names = run_tests(test_file)
        if count == 0:
            print(f"[ OK ] 复原后基线全绿：{os.path.basename(target)}")
        else:
            print(f"[FAIL] 复原后基线有 {count} 条失败: {names}")
            failed += 1
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
