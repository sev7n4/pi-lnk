#!/usr/bin/env python3
"""剧情七步创作链路 P2 · 审查修复变异自检（wave1 M1–M9 + wave2 W1–W4 + wave3 V1–V3）。

纪律（简报 §5 / 波 2 §3 / 波 3 §3）：
  - 逐条把**生产代码**改回缺陷形态 ⇒ 目标用例必须变红；
  - 改完**回读校验**（确认变异真的落到磁盘上）；
  - 恢复原文件必须**逐字节还原**（sha256 比对）；
  - 挂 SIGTERM / SIGINT 处理器：被杀 ⇒ 立即还原所有已改文件 ⇒ 不留残留污染后续结论；
  - 变异必须**精确命中**目标用例：**首个** FAIL 的用例名必须 **==** 目标用例名
    （波 3 W-N6：原先只做子串包含 ⇒ 无法自动守住「红在兄弟上」）。

用法：
    python3 scripts/creation-chain-p2-fix-wave1-mutation.py            # 跑全部变异点
    python3 scripts/creation-chain-p2-fix-wave1-mutation.py M3 M4      # 只跑指定变异点
    python3 scripts/creation-chain-p2-fix-wave1-mutation.py V1 V2 V3 M6 W1 W2 W3   # 波 3 的点 + 复跑

退出码 0 = 全部变异点都按预期转红且已逐字节还原；非 0 = 有变异点未转红 / 还原失败。
"""
from __future__ import annotations

import hashlib
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SERVER = ROOT / "apps" / "server"
SHARED = ROOT / "packages" / "shared"
WEB = ROOT / "apps" / "web"

SERVICE = ROOT / "apps/server/src/agent/creation-chain.service.ts"
CONTRACT = ROOT / "packages/shared/src/degradeDeliveryContract.ts"
GATE = ROOT / "scripts/verify-drama-render-degrade-contract.ts"
RERUN_TEST = ROOT / "apps/server/src/agent/creation-chain.rerun.test.ts"
STRIP_VUE = ROOT / "apps/web/src/components/workflow/CreationChainStrip.vue"

# 已备份文件：path -> 备份文件路径
_BACKUPS: dict[Path, Path] = {}
_INTERRUPTED = False


def _restore_all() -> None:
    for path, backup in list(_BACKUPS.items()):
        try:
            shutil.copyfile(backup, path)
        except Exception as exc:  # pragma: no cover - 兜底
            print(f"[mutation] 还原失败 {path}: {exc}", file=sys.stderr)
    _BACKUPS.clear()


def _on_signal(signum, _frame):  # pragma: no cover - 信号路径
    global _INTERRUPTED
    _INTERRUPTED = True
    print(f"\n[mutation] 收到信号 {signum} ⇒ 立即还原已改文件后退出", file=sys.stderr)
    _restore_all()
    sys.exit(130)


for _sig in (signal.SIGTERM, signal.SIGINT):
    signal.signal(_sig, _on_signal)


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def backup(path: Path) -> str:
    """备份原文件（逐字节），返回原文件 sha256。"""
    digest = sha256(path)
    fd, tmp = tempfile.mkstemp(prefix="fixwave1-", suffix=".bak")
    os.close(fd)
    shutil.copyfile(path, tmp)
    _BACKUPS[path] = Path(tmp)
    return digest


def restore(path: Path, digest: str) -> None:
    """逐字节还原并校验 sha256 一致。"""
    backup_path = _BACKUPS.pop(path)
    shutil.copyfile(backup_path, path)
    backup_path.unlink(missing_ok=True)
    now = sha256(path)
    if now != digest:
        raise SystemExit(f"[mutation] 还原校验失败：{path} sha256 {now} != {digest}")
    print(f"[mutation] 已逐字节还原并校验通过：{path.relative_to(ROOT)}")


def patch(path: Path, old: str, new: str) -> None:
    """精确替换；命中数必须恰好为 1。"""
    text = path.read_text(encoding="utf-8")
    count = text.count(old)
    if count != 1:
        raise SystemExit(f"[mutation] 变异锚点命中 {count} 次（应为 1）：{path.relative_to(ROOT)} :: {old[:60]!r}")
    path.write_text(text.replace(old, new), encoding="utf-8")


def readback(path: Path, old: str, new: str) -> None:
    """回读校验：确认变异真的落到磁盘上（删除型变异 ⇒ 确认旧锚点已消失）。"""
    text = path.read_text(encoding="utf-8")
    if new.strip():
        if new not in text:
            raise SystemExit(f"[mutation] 回读校验失败：{path.relative_to(ROOT)} 未找到变异特征 {new[:60]!r}")
    else:
        if old in text:
            raise SystemExit(f"[mutation] 回读校验失败：{path.relative_to(ROOT)} 仍残留被删变异 {old[:60]!r}")
    print(f"[mutation] 回读校验通过：{path.relative_to(ROOT)}")


def run(cmd: list[str], cwd: Path) -> tuple[int, str]:
    proc = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, env={**os.environ, "NODE_OPTIONS": ""})
    out = (proc.stdout or "") + (proc.stderr or "")
    return proc.returncode, out


# ── 波 3 · W-N6：解析 vitest 输出的**首个** FAIL 行 ⇒ 用例名（最后一段 ' > ' 之后）──
FAIL_LINE_RE = re.compile(r"^\s*FAIL\s+\S+\s+>\s+(.+?)\s*$")


def parse_first_failed_test(output: str) -> str | None:
    """返回首个失败用例的**标题**（不含 describe 前缀）；解析不出返回 None。

    ⚠️ 解析不可靠时返回 None ⇒ 调用方**如实说明**「本点未自动验证首个红点」，
    只保留 `must_contain` 兜底（不得假称已守住「红在兄弟上」）。
    """
    for line in output.splitlines():
        m = FAIL_LINE_RE.match(line)
        if not m:
            continue
        title = m.group(1).split(" > ")[-1].strip()
        if title:
            return title
    return None


VITEST = str(SERVER / "node_modules/.bin/vitest")
SHARED_VITEST = str(SHARED / "node_modules/.bin/vitest")
WEB_VITEST = str(WEB / "node_modules/.bin/vitest")

# 目标用例名（首个 FAIL 必须 == 它）
T_F5_LEGAL = "needs_repair + 合法证据键 ⇒ 重入成功、autoRerunCount 归零、下一 tick 真的能再次 autoRerun S5"
T_P2_START_FAILED = "start 返回 ok:false ⇒ repair delivery_execution_start_failed、tick 零调用、S7 不是 done"
T_P2_UNAVAILABLE = "未注入 runner/execution ⇒ repair delivery_execution_unavailable，绝不 dispatch、零画布写入"
T_P2_F2_NO_FILM = "F2：说明单缺「未出片」正向标记 ⇒ repair degrade_honesty_violation（禁词兜底抓不到）"
T_P2_F3_DRIFT = "F3：S6 阶段行 artifactHash 是旧指纹 ⇒ repair delivery_plan_anchor_drift 且 runner.tick 零调用"
T_P2_F4_ONE = "F4：只给 1 个产物（说明单）⇒ repair missing_review_report"
T_P2_F9_PAID = "F9：渲染关 + 说明单声称「已出片」⇒ repair 且 paid.runGenerate 零调用（付费在全部校验之后）"
T_P2_N2_SELF_CERT = "N2：说明单带「审片」二字 + 第二个无关产物 ⇒ repair missing_review_report（说明单不得自证）"
T_P2_N3_RENDER_ON = "N3：渲染开时无说明单、只有成片节点 + 审片报告 ⇒ dispatch（不是 repair）"
T_P2_N3_NEED_REVIEW = "N3：渲染开时仍要求审片报告（2 个成片节点均无审片标记 ⇒ repair missing_review_report）"
T_P2_WN1_OFF = "W-N1：不误伤（渲染关：审片报告节点排在说明单之前、正文罗列三要素 ⇒ dispatch）"
T_P2_WN1_ON = "W-N1：不误伤（渲染开：审片报告节点排在前面、正文罗列三要素 ⇒ dispatch）"
T_SHARED_SELF_CERT = "N2 / W-N1：审片报告不得由说明单自证（说明单带审片标记 + 另一个无关产物 ⇒ missing_review_report）"
T_SHARED_WN1_OFF = "W-N1：不误伤（渲染关：审片报告排在说明单之前、正文罗列三要素 ⇒ ok：true）"
T_SHARED_WN1_ON = "W-N1：不误伤（渲染开：审片报告排在前面、正文罗列三要素 ⇒ ok：true）"
T_SHARED_N3_TWO = "N3：渲染开时 2 个产物均无审片标记 ⇒ missing_review_report（审片报告必需这条判定本身可证伪）"
T_WEB_F5 = "F5：needs_repair 时「确认执行回溯」带上合法证据键 impact_reconfirmed（running 态不带证据）"

MUTATIONS: dict[str, dict] = {
    # M1：删掉 start/tick 的 !result?.ok 判定（恢复成丢弃返回值）
    "M1": {
        "desc": "删掉 start/tick 的 `!result?.ok` 判定（恢复成丢弃返回值）",
        "target": "F1-1 / F1-2（F1-3 由 M2 覆盖）",
        "files": [(SERVICE, [
            ("\t\t\tif (!started?.ok) {", "\t\t\tif (false) {"),
            ("\t\t\tif (!ticked?.ok) {", "\t\t\tif (false) {"),
        ])],
        "cmd": [VITEST, "run", "src/agent/creation-chain.p2.test.ts"],
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": "delivery_execution_start_failed",
        "first_fail_test": T_P2_START_FAILED,
    },
    # M2：把 delivery_execution_unavailable 分支去掉（缺执行器也放行）
    "M2": {
        "desc": "去掉 `delivery_execution_unavailable` 分支（缺执行器也放行）",
        "target": "F1-3",
        "files": [(SERVICE, [
            (
                "\t\t\t\t\t\tif (isS7Dispatch && (!this.deliveryRunner || !this.deliveryExecution)) {\n"
                "\t\t\t\t\t\t\tthrow new ChainDirectiveError('delivery_execution_unavailable')\n"
                "\t\t\t\t\t\t}\n",
                "",
            ),
        ])],
        "cmd": [VITEST, "run", "src/agent/creation-chain.p2.test.ts"],
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": "delivery_execution_unavailable",
        "first_fail_test": T_P2_UNAVAILABLE,
    },
    # M3：去掉无片标记正向断言（F2）
    "M3": {
        "desc": "去掉无片标记正向断言（`DEGRADE_NO_FILM_MARKERS` 检查）",
        "target": "F2 正向断言用例（server + shared 单测）",
        "files": [(CONTRACT, [
            (
                "\tif (contents.some((c) => !DEGRADE_NO_FILM_MARKERS.some((k) => mdIncludes(c, k)))) {\n"
                "\t\treturn { ok: false, reason: 'degrade_honesty_violation' }\n"
                "\t}\n",
                "",
            ),
        ])],
        "cmd": [VITEST, "run", "src/agent/creation-chain.p2.test.ts"],
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": "degrade_honesty_violation",
        "first_fail_test": T_P2_F2_NO_FILM,
    },
    # M4：去掉 deliveryPlanDigest 指纹比对（F3）
    "M4": {
        "desc": "去掉 S6 锚点 `deliveryPlanDigest` 指纹比对",
        "target": "F3 漂移用例",
        "files": [(SERVICE, [
            (
                "\t\t\t\t\t\tif (s6.artifactHash !== deliveryPlanDigest(checked.plan)) {\n"
                "\t\t\t\t\t\t\tthrow new ChainDirectiveError('delivery_plan_anchor_drift')\n"
                "\t\t\t\t\t\t}\n",
                "",
            ),
        ])],
        "cmd": [VITEST, "run", "src/agent/creation-chain.p2.test.ts"],
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": "delivery_plan_anchor_drift",
        "first_fail_test": T_P2_F3_DRIFT,
    },
    # M5：去掉「≥2 产物 / 审片报告」判定（F4）
    "M5": {
        "desc": "去掉「≥2 产物 / 审片报告」判定（F4；波 3 口径：审片报告判定 = 配对判定）",
        "target": "F4 用例（1 产物 / 无审片标记）",
        "files": [(CONTRACT, [
            (
                "export function checkRequiredProducts(contents: string[]): DegradeDeliveryVerdict {\n"
                "\tif (contents.length < 2) return { ok: false, reason: 'missing_review_report' }\n"
                "\tif (reviewIndexes(contents).length === 0) {\n"
                "\t\treturn { ok: false, reason: 'missing_review_report' }\n"
                "\t}\n",
                "export function checkRequiredProducts(contents: string[]): DegradeDeliveryVerdict {\n",
            ),
            (
                "export function checkDegradeDelivery(contents: string[]): DegradeDeliveryVerdict {\n"
                "\tif (contents.length < 2) return { ok: false, reason: 'missing_review_report' }\n"
                "\tconst receipts = receiptIndexes(contents)\n"
                "\tif (receipts.length === 0) return { ok: false, reason: 'degrade_honesty_violation' }\n"
                "\tif (!hasDistinctReviewAndReceipt(reviewIndexes(contents), receipts)) {\n"
                "\t\treturn { ok: false, reason: 'missing_review_report' }\n"
                "\t}\n",
                "export function checkDegradeDelivery(contents: string[]): DegradeDeliveryVerdict {\n"
                "\tconst receipts = receiptIndexes(contents)\n"
                "\tif (receipts.length === 0) return { ok: false, reason: 'degrade_honesty_violation' }\n",
            ),
        ])],
        "cmd": [VITEST, "run", "src/agent/creation-chain.p2.test.ts"],
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": "missing_review_report",
        "first_fail_test": T_P2_F4_ONE,
    },
    # M6：把 needs_repair 放行条件改回只允许 awaiting_user（F5）
    "M6": {
        "desc": "把 `needs_repair` 放行条件改回只允许 `awaiting_user`（F5）",
        "target": "F5-1 / F5-4（波 2 拆分后：**必须精确红在「合法证据键」那条用例上**）",
        "files": [(SERVICE, [
            (
                "\t\t\tif (chain.state === 'awaiting_user' || chain.state === 'needs_repair') {",
                "\t\t\tif (chain.state === 'awaiting_user') {",
            ),
        ])],
        "cmd": [VITEST, "run", "src/agent/creation-chain.rerun.test.ts"],
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": ["合法证据键", "chain_state_needs_repair_requires_evidence"],
        "first_fail_test": T_F5_LEGAL,
    },
    # M7：去掉重入时的 autoRerunCount 重置（F5）
    "M7": {
        "desc": "去掉重入（needs_repair）时的 `autoRerunCount` 重置（F5）",
        "target": "F5-4（波 2 拆分后：红在「合法证据键」那条用例上）",
        "files": [(SERVICE, [
            (
                "\t\t\t\t\t\t// 重入（needs_repair）⇒ 自愈计数窗口重置（A2-3：用户主动选择 ⇒ 计数重置）。\n"
                "\t\t\t\t\t\t// `awaiting_user` 的常规影响面确认**不重置**（否则自动重跑上界永远达不到）。\n"
                "\t\t\t\t\t\t...(reentry ? { autoRerunCount: 0 } : {}),\n",
                "",
            ),
        ])],
        "cmd": [VITEST, "run", "src/agent/creation-chain.rerun.test.ts"],
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": ["合法证据键", "autoRerunCount"],
        "first_fail_test": T_F5_LEGAL,
    },
    # M8：门禁禁词判定改回字面 includes（F6）
    "M8": {
        "desc": "门禁禁词判定改回字面 `includes`（markdown 加粗变体漏检 ⇒ 假绿）",
        "target": "门禁自检必须 exit 1",
        "files": [(GATE, [
            (
                "\t\tif (mdPattern(bad).test(text)) missing.push(",
                "\t\tif (text.includes(bad)) missing.push(",
            ),
        ])],
        "cmd": ["pnpm", "verify-drama-render-degrade-contract"],
        "cwd": ROOT,
        "expect": "fail",
        "must_contain": "注入",
        # 非 vitest 目标（门禁脚本自带自检）⇒ 不做「首个 FAIL」判定
        "no_first_fail_check": True,
    },
    # M9（额外）：把 paid.runGenerate 提前到校验之前（F9）
    "M9": {
        "desc": "把 `paid.runGenerate` 复制一份提前到校验之前（F9：付费必须在全部校验之后）",
        "target": "F9 用例（付费零调用断言）",
        "files": [(SERVICE, [
            (
                "\t\tconst isS7Dispatch = stageId === plan.gates.hardExecute && decision.kind === 'dispatch'\n",
                "\t\tconst isS7Dispatch = stageId === plan.gates.hardExecute && decision.kind === 'dispatch'\n"
                "\t\t// [MUTATION] 付费调用提前到校验之前\n"
                "\t\tif (decision.kind === 'dispatch' && stageId === plan.gates.hardExecute && this.paid.runGenerate) {\n"
                "\t\t\tawait this.paid.runGenerate({ chainId, stageId })\n"
                "\t\t}\n",
            ),
        ])],
        "cmd": [VITEST, "run", "src/agent/creation-chain.p2.test.ts"],
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": ["F9：渲染关 + 说明单声称", "runGenerate"],
        "first_fail_test": T_P2_F9_PAID,
    },
    # ===== 修复波 2 =====
    # W1：把「审片报告 ≠ 说明单」按**下标耦合**实现（波 2 形态；波 3 改造后重锚到渲染开分支）
    "W1": {
        "desc": "把渲染开的「审片报告 ≠ 说明单」判定按**下标耦合**实现（波 2 形态 ⇒ 重引入顺序依赖）",
        "target": "W-N1 的渲染开「审片报告排在前面 ⇒ ok」用例（shared + server）",
        "files": [(CONTRACT, [
            (
                "export function checkRequiredProducts(contents: string[]): DegradeDeliveryVerdict {\n"
                "\tif (contents.length < 2) return { ok: false, reason: 'missing_review_report' }\n"
                "\tif (reviewIndexes(contents).length === 0) {\n"
                "\t\treturn { ok: false, reason: 'missing_review_report' }\n"
                "\t}\n",
                "export function checkRequiredProducts(contents: string[]): DegradeDeliveryVerdict {\n"
                "\tif (contents.length < 2) return { ok: false, reason: 'missing_review_report' }\n"
                "\tconst receiptIndex = contents.findIndex((c) => DEGRADE_DELIVERABLE_ELEMENTS.every((k) => mdIncludes(c, k)))\n"
                "\tif (!contents.some((c, i) => i !== receiptIndex && DEGRADE_REVIEW_REPORT_MARKERS.some((k) => mdIncludesIgnoreCase(c, k)))) {\n"
                "\t\treturn { ok: false, reason: 'missing_review_report' }\n"
                "\t}\n",
            ),
        ])],
        "cmds": [
            {
                "cmd": [SHARED_VITEST, "run", "src/degradeDeliveryContract.test.ts", "-t", "W-N1：不误伤（渲染开"],
                "cwd": SHARED,
                "must_contain": ["missing_review_report"],
                "first_fail_test": T_SHARED_WN1_ON,
            },
            {
                "cmd": [VITEST, "run", "src/agent/creation-chain.p2.test.ts", "-t", "W-N1：不误伤（渲染开"],
                "cwd": SERVER,
                "must_contain": ["missing_review_report"],
                "first_fail_test": T_P2_WN1_ON,
            },
        ],
        "expect": "fail",
        "must_contain": ["missing_review_report"],
    },
    # W2：渲染开时又要求三要素说明单（把 N3 的分段核验合回单一严格口径）
    "W2": {
        "desc": "渲染开时又要求三要素说明单（把 N3 的分段核验合回单一严格口径）",
        "target": "N3 的渲染开用例（渲染开 + 无说明单 ⇒ 必须 ok，改回后必须 repair）",
        "files": [(SERVICE, [
            (
                "\t\t\t\t\t\tconst verdict = isVideoTimelineRenderEnabled()\n"
                "\t\t\t\t\t\t\t? checkRequiredProducts(contents)\n"
                "\t\t\t\t\t\t\t: checkDegradeDelivery(contents)\n",
                "\t\t\t\t\t\tconst verdict = checkDegradeDelivery(contents)\n",
            ),
        ])],
        "cmd": [VITEST, "run", "src/agent/creation-chain.p2.test.ts"],
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": ["渲染开时无说明单", "degrade_honesty_violation"],
        "first_fail_test": T_P2_N3_RENDER_ON,
    },
    # W3：把 F5 的「合法证据重入」那条断言改坏（autoRerunCount 期望值改回上界 3）
    "W3": {
        "desc": "把 F5 的「合法证据重入」那条断言改坏（`autoRerunCount` 期望值改回 3）",
        "target": "N4 拆出的独立用例（合法证据重入）—— 证明该断言**可证伪**（不是恒真）",
        "files": [(RERUN_TEST, [
            (
                "\t\texpect(s.stages.find((x) => x.stageId === 'S5')!.autoRerunCount).toBe(0)\n",
                "\t\texpect(s.stages.find((x) => x.stageId === 'S5')!.autoRerunCount).toBe(CHAIN_AUTO_RERUN_MAX)\n",
            ),
        ])],
        "cmd": [VITEST, "run", "src/agent/creation-chain.rerun.test.ts"],
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": ["合法证据键", "to be 3"],
        "first_fail_test": T_F5_LEGAL,
    },
    # W4（波 2 附加）：web 组件不再给 needs_repair 态带重入证据
    "W4": {
        "desc": "web 组件的 `needs_repair` 态不再带重入证据键（只保留 awaiting_user）",
        "target": "N6 的 web 交互用例（needs_repair ⇒ 请求体带 impact_reconfirmed）",
        "files": [(STRIP_VUE, [
            (
                "    const evidence = state === 'awaiting_user' || state === 'needs_repair'\n",
                "    const evidence = state === 'awaiting_user'\n",
            ),
        ])],
        "cmd": [WEB_VITEST, "run", "src/components/workflow/CreationChainStrip.interaction.test.ts"],
        "cwd": WEB,
        "expect": "fail",
        "must_contain": ["needs_repair 时「确认执行回溯」带上合法证据键", "impact_reconfirmed"],
        "first_fail_test": T_WEB_F5,
    },
    # ===== 修复波 3 =====
    # V1：把配对判定退回「排除首个下标」（波 2 形态 ⇒ 顺序依赖回归）
    "V1": {
        "desc": "把配对判定退回「排除首个三要素下标」（波 2 形态 ⇒ 重引入顺序依赖误伤）",
        "target": "W-N1 的「审片报告排在说明单之前的合法交付 ⇒ ok」用例（shared + server）",
        "files": [(CONTRACT, [
            (
                "\tconst receipts = receiptIndexes(contents)\n"
                "\tif (receipts.length === 0) return { ok: false, reason: 'degrade_honesty_violation' }\n"
                "\tif (!hasDistinctReviewAndReceipt(reviewIndexes(contents), receipts)) {\n"
                "\t\treturn { ok: false, reason: 'missing_review_report' }\n"
                "\t}\n",
                "\tconst receiptIndex = contents.findIndex((c) => DEGRADE_DELIVERABLE_ELEMENTS.every((k) => mdIncludes(c, k)))\n"
                "\tif (receiptIndex < 0) return { ok: false, reason: 'degrade_honesty_violation' }\n"
                "\tif (!contents.some((c, i) => i !== receiptIndex && DEGRADE_REVIEW_REPORT_MARKERS.some((k) => mdIncludesIgnoreCase(c, k)))) {\n"
                "\t\treturn { ok: false, reason: 'missing_review_report' }\n"
                "\t}\n",
            ),
        ])],
        "cmds": [
            {
                "cmd": [SHARED_VITEST, "run", "src/degradeDeliveryContract.test.ts", "-t", "W-N1：不误伤（渲染关"],
                "cwd": SHARED,
                "must_contain": ["missing_review_report"],
                "first_fail_test": T_SHARED_WN1_OFF,
            },
            {
                "cmd": [VITEST, "run", "src/agent/creation-chain.p2.test.ts", "-t", "W-N1：不误伤（渲染关"],
                "cwd": SERVER,
                "must_contain": ["missing_review_report"],
                "first_fail_test": T_P2_WN1_OFF,
            },
        ],
        "expect": "fail",
        "must_contain": ["missing_review_report"],
    },
    # V2：把配对判定退回 contents.some（自证放行）
    "V2": {
        "desc": "把配对判定退回 `contents.some`（说明单自证审片报告被放行）",
        "target": "W-N1 的「自证仍被拦」用例（shared + server）",
        "files": [(CONTRACT, [
            (
                "\tif (!hasDistinctReviewAndReceipt(reviewIndexes(contents), receipts)) {\n"
                "\t\treturn { ok: false, reason: 'missing_review_report' }\n"
                "\t}\n",
                "\tif (!contents.some((c) => DEGRADE_REVIEW_REPORT_MARKERS.some((k) => mdIncludesIgnoreCase(c, k)))) {\n"
                "\t\treturn { ok: false, reason: 'missing_review_report' }\n"
                "\t}\n",
            ),
        ])],
        "cmds": [
            {
                "cmd": [SHARED_VITEST, "run", "src/degradeDeliveryContract.test.ts", "-t", "审片报告不得由说明单自证"],
                "cwd": SHARED,
                "must_contain": ["missing_review_report"],
                "first_fail_test": T_SHARED_SELF_CERT,
            },
            {
                "cmd": [VITEST, "run", "src/agent/creation-chain.p2.test.ts", "-t", "说明单带「审片」二字"],
                "cwd": SERVER,
                "must_contain": ["missing_review_report"],
                "first_fail_test": T_P2_N2_SELF_CERT,
            },
        ],
        "expect": "fail",
        "must_contain": ["missing_review_report"],
    },
    # V3：渲染开时不再要求审片报告（删掉 R 为空的判定）
    "V3": {
        "desc": "渲染开时不再要求审片报告（删掉「R 为空 ⇒ missing_review_report」判定）",
        "target": "W-N2 修好的 server 用例（2 产物均无审片标记 ⇒ 必须 repair）",
        "files": [(CONTRACT, [
            (
                "\tif (reviewIndexes(contents).length === 0) {\n"
                "\t\treturn { ok: false, reason: 'missing_review_report' }\n"
                "\t}\n",
                "",
            ),
        ])],
        "cmds": [
            {
                "cmd": [SHARED_VITEST, "run", "src/degradeDeliveryContract.test.ts", "-t", "N3：渲染开时 2 个产物均无审片标记"],
                "cwd": SHARED,
                "must_contain": ["missing_review_report"],
                "first_fail_test": T_SHARED_N3_TWO,
            },
            {
                "cmd": [VITEST, "run", "src/agent/creation-chain.p2.test.ts", "-t", "N3：渲染开时仍要求审片报告"],
                "cwd": SERVER,
                "must_contain": ["missing_review_report"],
                "first_fail_test": T_P2_N3_NEED_REVIEW,
            },
        ],
        "expect": "fail",
        "must_contain": ["missing_review_report"],
    },
}


def run_mutation(key: str) -> bool:
    spec = MUTATIONS[key]
    print(f"\n===== {key}: {spec['desc']} =====")
    digests: dict[Path, str] = {}
    precision_ok = True
    try:
        for path, edits in spec["files"]:
            digests[path] = backup(path)
        for path, edits in spec["files"]:
            for old, new in edits:
                patch(path, old, new)
            readback(path, edits[0][0], edits[0][1])
        jobs = spec.get("cmds") or [{"cmd": spec["cmd"], "cwd": spec["cwd"]}]
        codes: list[int] = []
        outs: list[str] = []
        for job in jobs:
            code, out = run(list(job["cmd"]), job["cwd"])
            codes.append(code)
            outs.append(out)
            job_out = out
            job_markers = job.get("must_contain")
            if job_markers:
                hit = all(marker in job_out for marker in job_markers)
                print(f"[mutation] {key} 子命令 {' '.join(job['cmd'][-2:])} 退出码 {code}；命中 {job_markers}：{hit}")
                if not hit:
                    print(job_out[-3000:])
                    precision_ok = False
            # 波 3 · W-N6：首个 FAIL 必须 == 目标用例名（否则「红在兄弟上」也能过关）
            expected_first = job.get("first_fail_test") or spec.get("first_fail_test")
            if expected_first and not (job.get("no_first_fail_check") or spec.get("no_first_fail_check")):
                first = parse_first_failed_test(out)
                if first is None:
                    precision_ok = False
                    print(f"[mutation] {key} ⚠️ 未能解析出首个 FAIL 用例名 ⇒ 本点**未**自动验证「首个红点」，"
                          f"仅靠 must_contain 兜底（台架仍不能自动排除红在兄弟上）")
                elif first != expected_first:
                    precision_ok = False
                    print(f"[mutation] {key} ❌ 首个 FAIL 用例名 != 目标：\n    实际: {first}\n    目标: {expected_first}")
                else:
                    print(f"[mutation] {key} ✅ 首个 FAIL 精确命中目标用例：{first}")
    finally:
        for path, digest in digests.items():
            restore(path, digest)
    out = "\n".join(outs)
    if any(code == 0 for code in codes):
        print(f"[mutation] {key} 致命：目标用例**未变红**（存在退出码 0 的目标命令）⇒ 判据假绿")
        print(out[-3000:])
        return False
    hit = all(marker in out for marker in spec["must_contain"])
    print(f"[mutation] {key} 目标用例已变红（退出码 {codes}）；失败信息命中 {spec['must_contain']}：{hit}")
    if not hit:
        print(out[-3000:])
    tail = [line for line in out.splitlines() if "FAIL" in line or "×" in line or "变异自检失败" in line]
    for line in tail[:12]:
        print("    " + line)
    return hit and precision_ok


def main() -> int:
    keys = sys.argv[1:] or list(MUTATIONS)
    failed: list[str] = []
    for key in keys:
        if key not in MUTATIONS:
            print(f"未知变异点：{key}")
            return 2
        if not run_mutation(key):
            failed.append(key)
    if failed:
        print(f"\n[mutation] 失败变异点：{', '.join(failed)}")
        return 1
    print(f"\n[mutation] 全部 {len(keys)} 个变异点均按预期转红、首个红点精确命中，且生产代码已逐字节还原。")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception as exc:  # pragma: no cover
        _restore_all()
        print(f"[mutation] 异常中止：{exc}", file=sys.stderr)
        sys.exit(2)
