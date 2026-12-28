#!/usr/bin/env python3
"""剧情七步创作链路 P2 · 审查修复变异自检（fix wave 1 的 M1–M9 + fix wave 2 的 W1–W4）。

纪律（简报 §5 / 波 2 §3）：
  - 逐条把**生产代码**改回缺陷形态 ⇒ 目标用例必须变红；
  - 改完**回读校验**（确认变异真的落到磁盘上）；
  - 恢复原文件必须**逐字节还原**（sha256 比对）；
  - 挂 SIGTERM / SIGINT 处理器：被杀 ⇒ 立即还原所有已改文件 ⇒ 不留残留污染后续结论；
  - 变异必须**精确命中**目标用例（`must_contain` 命中目标用例名），不是「红在别处」也算过。

用法：
    python3 scripts/creation-chain-p2-fix-wave1-mutation.py            # 跑全部变异点
    python3 scripts/creation-chain-p2-fix-wave1-mutation.py M3 M4      # 只跑指定变异点
    python3 scripts/creation-chain-p2-fix-wave1-mutation.py W1 W2 W3 W4 M6   # 波 2 的点 + 复跑 M6

退出码 0 = 全部变异点都按预期转红且已逐字节还原；非 0 = 有变异点未转红 / 还原失败。
"""
from __future__ import annotations

import hashlib
import os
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


VITEST = str(SERVER / "node_modules/.bin/vitest")
SHARED_VITEST = str(SHARED / "node_modules/.bin/vitest")
WEB_VITEST = str(WEB / "node_modules/.bin/vitest")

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
    },
    # M5：去掉「≥2 产物 / 审片标记」判定（F4）
    "M5": {
        "desc": "去掉「≥2 产物 / 审片标记」判定（F4）",
        "target": "F4 用例（1 产物 / 无审片标记）",
        "files": [(CONTRACT, [
            (
                "export function checkRequiredProducts(contents: string[]): DegradeDeliveryVerdict {\n"
                "\tif (contents.length < 2) return { ok: false, reason: 'missing_review_report' }\n"
                "\tif (!hasReviewReport(contents, findReceiptIndex(contents))) {\n"
                "\t\treturn { ok: false, reason: 'missing_review_report' }\n"
                "\t}\n",
                "export function checkRequiredProducts(contents: string[]): DegradeDeliveryVerdict {\n",
            ),
            (
                "export function checkDegradeDelivery(contents: string[]): DegradeDeliveryVerdict {\n"
                "\tif (contents.length < 2) return { ok: false, reason: 'missing_review_report' }\n"
                "\tconst receiptIndex = findReceiptIndex(contents)\n"
                "\tif (receiptIndex < 0) return { ok: false, reason: 'degrade_honesty_violation' }\n"
                "\tif (!hasReviewReport(contents, receiptIndex)) return { ok: false, reason: 'missing_review_report' }\n",
                "export function checkDegradeDelivery(contents: string[]): DegradeDeliveryVerdict {\n"
                "\tconst receiptIndex = findReceiptIndex(contents)\n"
                "\tif (receiptIndex < 0) return { ok: false, reason: 'degrade_honesty_violation' }\n",
            ),
        ])],
        "cmd": [VITEST, "run", "src/agent/creation-chain.p2.test.ts"],
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": "missing_review_report",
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
    },
    # ===== 修复波 2 =====
    # W1：把 shared 的「审片报告必须与说明单不同」判定去掉（退回 contents.some）
    "W1": {
        "desc": "把 shared 的「审片报告必须与说明单不同」判定去掉（退回 `contents.some`）",
        "target": "N2 的 shared 用例 + server 用例（missing_review_report）",
        "files": [(CONTRACT, [
            (
                "function hasReviewReport(contents: string[], excludeIndex: number): boolean {\n"
                "\treturn contents.some((c, i) =>\n"
                "\t\ti !== excludeIndex && DEGRADE_REVIEW_REPORT_MARKERS.some((k) => mdIncludesIgnoreCase(c, k)))\n"
                "}",
                "function hasReviewReport(contents: string[], excludeIndex: number): boolean {\n"
                "\tvoid excludeIndex\n"
                "\treturn contents.some((c) => DEGRADE_REVIEW_REPORT_MARKERS.some((k) => mdIncludesIgnoreCase(c, k)))\n"
                "}",
            ),
        ])],
        "cmds": [
            {
                "cmd": [SHARED_VITEST, "run", "src/degradeDeliveryContract.test.ts"],
                "cwd": SHARED,
                "must_contain": ["审片报告不得由说明单自证", "missing_review_report"],
            },
            {
                "cmd": [VITEST, "run", "src/agent/creation-chain.p2.test.ts"],
                "cwd": SERVER,
                "must_contain": ["说明单带「审片」二字", "missing_review_report"],
            },
        ],
        "expect": "fail",
        "must_contain": ["missing_review_report", "说明单不得自证"],
    },
    # W2：渲染开时又要求三要素说明单（把 N3 的分段核验合回单一严格口径）
    "W2": {
        "desc": "渲染开时又要求三要素说明单（把 N3 的分段核验合回单一严格口径）",
        "target": "N3 的渲染开用例（渲染开 + 无说明单 ⇒ 必须 ok，改回后必须 repair）",
        "files": [(SERVICE, [
            (
                "\t\t\t\t\tconst verdict = isVideoTimelineRenderEnabled()\n"
                "\t\t\t\t\t\t? checkRequiredProducts(contents)\n"
                "\t\t\t\t\t\t: checkDegradeDelivery(contents)\n",
                "\t\t\t\t\tconst verdict = checkDegradeDelivery(contents)\n",
            ),
        ])],
        "cmd": [VITEST, "run", "src/agent/creation-chain.p2.test.ts"],
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": ["渲染开时无说明单", "degrade_honesty_violation"],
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
    },
}


def run_mutation(key: str) -> bool:
    spec = MUTATIONS[key]
    print(f"\n===== {key}: {spec['desc']} =====")
    digests: dict[Path, str] = {}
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
                print(f"[mutation] {key} 子命令 {' '.join(job['cmd'][-1:])} 退出码 {code}；命中 {job_markers}：{hit}")
                if not hit:
                    print(job_out[-3000:])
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
    return hit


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
    print(f"\n[mutation] 全部 {len(keys)} 个变异点均按预期转红，且生产代码已逐字节还原。")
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
