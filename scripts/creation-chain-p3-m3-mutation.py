#!/usr/bin/env python3
"""剧情七步创作链路 P3 · Task 3（M3 画布发现器 + 集数核验）变异自检台架。

纪律（plan Task 3 Step 5 / spec P3 D5 / D11 / D14 / AC-7 / AC-11 / AC-12）：
  - 逐条把**生产代码**改回缺陷形态 ⇒ 目标用例必须变红；
  - 改完**回读校验**（确认变异真的落到磁盘上）；
  - 恢复原文件必须**逐字节还原**（sha256 比对）；
  - 挂 SIGTERM / SIGINT 处理器：被杀 ⇒ 立即还原所有已改文件 ⇒ 不留残留污染后续结论；
  - 变异必须**精确命中**目标用例：**首个** FAIL 的用例名必须 **==** 目标用例名
    （沿用 P3-M1 / M2 的 W-N6 口径：只做子串包含 ⇒ 无法自动守住「红在兄弟上」）。

变异点：
  M-J：标题匹配改成「只看 `data.title`、不看 `data.prompt`」⇒ 双字段容错用例必红
  M-K：S3 前缀放宽 ⇒ 旧形态标题（`EP01 归来 · 声纹追凶`）被**误分类为 S3** ⇒ 旧形态 fail-closed 用例必红
  M-L：集数核验被去掉（不再与 `Story.episodeCount` 比较）⇒ `episode_count_mismatch` 用例必红
  M-M：多节点 `artifactHash` 的 nodeId 排序被去掉 ⇒ 多节点 hash 一致性用例必红
  M-N：发现路径的 S4 冻结投影被删掉（不再调 `projectOnTextWrite`）⇒ 「S4 标 done ⇒
       `Story.contentHash` 非 null」用例必红（**真实缺陷形态**：硬门语义在发现路径下失效）
  M-O：发现路径 catch 里的 `ChainFreezeProjectionError` 映射被去掉（落到 `stage_execution_failed`）
       ⇒ reason 精确性用例必红

P3-M3 补全波（缺口 A 等待语义 + 缺口 B S1 建链即完成）新增：
  M-P：把「发现不到 ⇒ 等待」改回「发现不到 ⇒ `markRepair`」⇒ **D15 判据 1**（等待语义）必红
  M-Q：把 S1 建链时的 `done` 改回 `pending`（且 `currentStage` 改回 S1）⇒ **D16 判据 5**（建链即完成）必红
  M-R：把「有 directive 但不完整 ⇒ repair」改成「也等待」⇒ **D15 判据 3b**（真异常不放过）必红

P3-M3 第三波（等待**上界**：等待超时 ⇒ 交回 `needs_repair`）新增：
  M-S：把「等待超时」判定整段去掉 ⇒ **上界判据 1**（超过上界 ⇒ repair）必红
  M-T：把超时判定的 `>` 改成 `>=`（边界提前一拍）⇒ **上界判据 3**（恰好等于上界 ⇒ 不超时）必红
  M-U：把「缺省 `opts.nowMs` ⇒ 不判超时」的守卫改成「缺省 ⇒ 判超时」⇒ **上界判据 4**（缺省即不判超时）必红
  ⚠️ M-U 的**形态说明（与任务书措辞的偏差，如实登记）**：任务书写的是「把缺省时的行为改成『用 0 当 now』」，
     但在 `elapsed = now - since` 的口径下 `now = 0` ⇒ `elapsed` 恒为负 ⇒ **恒不超时** ⇒ 该形态
     **咬不住**判据 4（判据 4 不会红）。故改为**同守卫的等价可咬形态**（缺省 ⇒ 直接判超时），
     咬住的**同一条**不变量：「缺省时钟 ⇒ 不判超时」。

用法：
    python3 scripts/creation-chain-p3-m3-mutation.py            # 跑全部变异点
    python3 scripts/creation-chain-p3-m3-mutation.py M-J M-K    # 只跑指定变异点

退出码 0 = 全部变异点都按预期转红、首个红点精确命中，且生产代码已逐字节还原；非 0 = 有变异点未转红 / 还原失败。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SHARED = ROOT / "packages/shared"
SERVER = ROOT / "apps/server"

DISCOVERY = SHARED / "src/creationChainDiscovery.ts"
CHAIN_STEP = SHARED / "src/creationChainStep.ts"
CHAIN_SERVICE = SERVER / "src/agent/creation-chain.service.ts"
CHAIN_CONTROLLER = SERVER / "src/agent/creation-chain.controller.ts"

VITEST_SHARED = str(SHARED / "node_modules/.bin/vitest")
VITEST_SERVER = str(SERVER / "node_modules/.bin/vitest")

# 目标用例名（首个 FAIL 必须 == 它）
T_PROMPT_ONLY = "D11 双字段容错：只有 prompt 没有 title 时也能发现"
T_LEGACY = (
    "AC-12：旧形态分集标题 ⇒ needs_repair + reason 精确（stage_artifact_legacy_ep_title），且不被当成 S3 产物"
)
T_EPISODE_COUNT = (
    "AC-7 / AC-11：S3 发现数 ≠ Story.episodeCount（>1）⇒ needs_repair + reason 精确（episode_count_mismatch）"
)
T_HASH_ORDER = "AC-7：多节点阶段的 artifactHash 按 nodeId 排序（与既有写路径口径逐字一致）"
# P3-M3 修复波（F-1 / F-2）：发现路径 S4 冻结投影 + reason 精确化
T_FREEZE_PROJECTION = (
    "F-1：发现路径 S4 标 done ⇒ Story.contentHash 非 null（投影与写路径同口径 + 同事务 + 零画布写）"
)
T_FREEZE_REASON = (
    "F-2 / F-3：projectOnTextWrite 返回 false ⇒ S4 不标 done + reason 精确 script_freeze_projection_failed + 阶段事实零写"
)
# P3-M3 补全波：D15 等待语义 / D16 S1 建链即完成
T_WAIT = (
    "D15 判据 1：S2 画布上没有大纲节点 ⇒ 等待（链仍 running / S2 仍 pending / currentStage 不变 / 零 needs_repair）"
)
T_S1_DONE = (
    "D16 判据 5：建链后 S1 行 done（锚点 = story_row + hash 非空）+ currentStage = S2，其余 6 阶段仍 pending"
)
T_DIRECTIVE_INCOMPLETE = (
    "D15 判据 3b：有 directive 但内容不完整 ⇒ 仍 needs_repair + reason 精确 missing_stage_directive（真异常不放过）"
)
# P3-M3 第三波：等待**上界**（等待超时 ⇒ 交回 needs_repair）
T_WAIT_TIMEOUT = (
    "上界判据 1：pending 阶段等待超过上界 ⇒ repair + reason 精确 stage_artifact_timeout"
)
T_WAIT_TIMEOUT_EDGE = (
    "上界判据 3（边界）：等待差值恰好等于上界 ⇒ 不超时（严格 > 而非 >=）"
)
T_WAIT_NO_CLOCK = (
    "上界判据 4（向后兼容）：opts.nowMs 缺省 ⇒ 不判超时（仍 dispatch）"
)


def vitest_cmd(vitest: str, test_file: str) -> list[str]:
    """vitest 目标命令：**直接执行** `./node_modules/.bin/vitest`（不经 `node` 包装器：
    包装器可能零测试执行 ⇒ 误判判据成立）；用 **JSON reporter** 精确取失败用例名。"""
    return [vitest, "run", test_file, "--reporter=json"]


# 已备份文件：path -> 备份文件路径
_BACKUPS: dict[Path, Path] = {}


def _restore_all() -> None:
    for path, backup in list(_BACKUPS.items()):
        try:
            shutil.copyfile(backup, path)
        except Exception as exc:  # pragma: no cover - 兜底
            print(f"[mutation] 还原失败 {path}: {exc}", file=sys.stderr)
    _BACKUPS.clear()


def _on_signal(signum, _frame):  # pragma: no cover - 信号路径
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
    fd, tmp = tempfile.mkstemp(prefix="p3m3-", suffix=".bak")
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
    print(f"[mutation] 已逐字节还原并校验通过：{path.relative_to(ROOT)} sha256={now}")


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


FAIL_LINE_RE = re.compile(r"^\s*FAIL\s+\S+\s+>\s+(.+?)\s*$")


def parse_first_failed_test(output: str) -> str | None:
    """返回首个失败用例的**标题**（不含 describe 前缀）；解析不出返回 None。"""
    for line in output.splitlines():
        m = FAIL_LINE_RE.match(line)
        if not m:
            continue
        title = m.group(1).split(" > ")[-1].strip()
        if title:
            return title
    return None


def _loads_json(output: str):
    """尽力把 vitest JSON reporter 的 stdout 解析成 dict（解析不出返回 None）。"""
    try:
        return json.loads(output)
    except Exception:
        pass
    start = output.find("{")
    end = output.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        return json.loads(output[start : end + 1])
    except Exception:
        return None


def parse_failed_titles(output: str) -> list[str]:
    """JSON reporter ⇒ **按执行顺序**的失败用例标题列表（精确取名，不靠正则猜）。"""
    data = _loads_json(output)
    if not isinstance(data, dict):
        return []
    titles: list[str] = []
    for suite in data.get("testResults") or []:
        for assertion in (suite or {}).get("assertionResults") or []:
            if (assertion or {}).get("status") == "failed":
                title = str((assertion or {}).get("title") or "").strip()
                if title:
                    titles.append(title)
    return titles


def parse_failure_blob(output: str) -> str:
    """失败用例的「标题 + 失败信息」拼接串：判据 marker 必须命中**失败用例**，
    否则 marker 可能被「同名但通过」的用例误命中（假判据）。"""
    data = _loads_json(output)
    if not isinstance(data, dict):
        return output
    blob: list[str] = []
    for suite in data.get("testResults") or []:
        for assertion in (suite or {}).get("assertionResults") or []:
            if (assertion or {}).get("status") != "failed":
                continue
            blob.append(str((assertion or {}).get("title") or ""))
            blob.append(str((assertion or {}).get("fullName") or ""))
            for message in (assertion or {}).get("failureMessages") or []:
                blob.append(str(message))
    return "\n".join(blob)


MUTATIONS: dict[str, dict] = {
    # M-J：标题匹配只看 data.title（丢掉 data.prompt 兜底）⇒ 双字段容错用例必红
    "M-J": {
        "desc": "标题匹配改成「只看 `data.title`、不看 `data.prompt`」（丢掉 D11 双字段容错）",
        "target": "D11 双字段容错：只有 prompt 没有 title 时也能发现",
        "files": [(DISCOVERY, [
            (
                "\tconst title = String(data.title ?? '').trim()\n"
                "\tconst prompt = String(data.prompt ?? '').trim()\n"
                "\tif (title && prompt) return title === prompt ? [title] : [title, prompt]\n"
                "\tif (title) return [title]\n"
                "\tif (prompt) return [prompt]\n"
                "\treturn []\n",
                "\tconst title = String(data.title ?? '').trim()\n"
                "\treturn title ? [title] : []\n",
            ),
        ])],
        "cmd": vitest_cmd(VITEST_SHARED, "src/creationChainDiscovery.test.ts"),
        "cwd": SHARED,
        "expect": "fail",
        "must_contain": ["prompt-only"],
        "first_fail_test": T_PROMPT_ONLY,
    },
    # M-K：S3 前缀放宽 ⇒ 旧形态分集标题被误分类为 S3（生产真实缺陷形态）⇒ 旧形态 fail-closed 用例必红
    "M-K": {
        "desc": "S3 前缀放宽（`EP(\\d{2}) ` 即算 S3）⇒ 旧形态 `EP01 归来 · 声纹追凶` 被误分类为 S3",
        "target": "AC-12：旧形态分集标题 ⇒ needs_repair（stage_artifact_legacy_ep_title），且不被当成 S3 产物",
        "files": [(DISCOVERY, [
            (
                "export const DISCOVERY_S3_SYNOPSIS_PATTERN = /^EP(\\d{2})\\s+梗概\\s*·\\s*/\n",
                "export const DISCOVERY_S3_SYNOPSIS_PATTERN = /^EP(\\d{2})\\s+/\n",
            ),
        ])],
        "cmd": vitest_cmd(VITEST_SERVER, "src/agent/creation-chain.discovery.test.ts"),
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": ["stage_artifact_legacy_ep_title"],
        "first_fail_test": T_LEGACY,
    },
    # M-L：集数核验被去掉（不再与 Story.episodeCount 比较）⇒ episode_count_mismatch 用例必红
    "M-L": {
        "desc": "集数核验被去掉（发现数不再与 `Story.episodeCount` 比较）",
        "target": "AC-7 / AC-11：S3 发现数 ≠ Story.episodeCount ⇒ needs_repair（episode_count_mismatch）",
        "files": [(CHAIN_SERVICE, [
            (
                "\t\t\tconst episodeCount = await this.readEpisodeCount(chainId, sessionId)\n"
                "\t\t\tif (episodeCount > 1 && discovery.found.length !== episodeCount) {\n"
                "\t\t\t\treturn this.markRepair(chainId, stageId, 'episode_count_mismatch')\n"
                "\t\t\t}\n",
                "\t\t\tconst episodeCount = await this.readEpisodeCount(chainId, sessionId)\n"
                "\t\t\tvoid episodeCount\n",
            ),
        ])],
        "cmd": vitest_cmd(VITEST_SERVER, "src/agent/creation-chain.discovery.test.ts"),
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": ["episode_count_mismatch"],
        "first_fail_test": T_EPISODE_COUNT,
    },
    # M-M：多节点 artifactHash 的 nodeId 排序被去掉 ⇒ 多节点 hash 一致性用例必红
    "M-M": {
        "desc": "多节点 `artifactHash` 的 nodeId 排序被去掉（hash 与既有写路径口径漂移）",
        "target": "AC-7：多节点阶段的 artifactHash 按 nodeId 排序（与既有写路径口径逐字一致）",
        "files": [(CHAIN_SERVICE, [
            (
                "\t\t\t\t\t\t[...contents].sort((a, b) => a.nodeId.localeCompare(b.nodeId))\n"
                "\t\t\t\t\t\t\t.map((c) => [c.nodeId, c.content]),\n",
                "\t\t\t\t\t\t[...contents]\n"
                "\t\t\t\t\t\t\t.map((c) => [c.nodeId, c.content]),\n",
            ),
        ])],
        "cmd": vitest_cmd(VITEST_SERVER, "src/agent/creation-chain.discovery.test.ts"),
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": ["artifactHash"],
        "first_fail_test": T_HASH_ORDER,
    },
    # M-N：发现路径的 S4 冻结投影被删掉（不再调 projectOnTextWrite）⇒ 「S4 标 done ⇒ Story.contentHash 非 null」用例必红
    "M-N": {
        "desc": "发现路径的 S4 冻结投影被删掉（不再调 `projectOnTextWrite` ⇒ S4 标 done 而 Story.contentHash 仍为 null）",
        "target": "F-1：发现路径 S4 标 done ⇒ Story.contentHash 非 null（投影与写路径同口径 + 同事务 + 零画布写）",
        "files": [(CHAIN_SERVICE, [
            (
                "\t\t\t\tif (stageId === plan.gates.hardFreeze) {\n"
                "\t\t\t\t\tif (!this.scriptFreezeProjection) throw new ChainFreezeProjectionError()\n"
                "\t\t\t\t\tconst frozen = await this.scriptFreezeProjection.projectOnTextWrite(tx, sessionId, canvas, nodeIds)\n"
                "\t\t\t\t\t// projectOnTextWrite 吞错返 false：false 即抛错回滚事务并 needs_repair，\n"
                "\t\t\t\t\t// 绝不允许 S4 标 done 而 Story.contentHash 仍为 null。\n"
                "\t\t\t\t\tif (!frozen) throw new ChainFreezeProjectionError()\n"
                "\t\t\t\t}\n",
                "",
            ),
        ])],
        "cmd": vitest_cmd(VITEST_SERVER, "src/agent/creation-chain.discovery.test.ts"),
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": ["contentHash"],
        "first_fail_test": T_FREEZE_PROJECTION,
    },
    # M-O：发现路径 catch 里的 ChainFreezeProjectionError 映射被去掉（落到 stage_execution_failed）⇒ reason 用例必红
    "M-O": {
        "desc": "发现路径 catch 里的 `ChainFreezeProjectionError` 映射被去掉（冻结投影失败被报成 stage_execution_failed）",
        "target": "F-2 / F-3：projectOnTextWrite 返回 false ⇒ S4 不标 done + reason 精确 script_freeze_projection_failed + 阶段事实零写",
        "files": [(CHAIN_SERVICE, [
            (
                "\t\t\tconst reason = err instanceof ChainFreezeProjectionError ? 'script_freeze_projection_failed'\n"
                "\t\t\t\t: err instanceof ChainDirectiveError ? err.reason\n"
                "\t\t\t\t: 'stage_execution_failed'\n",
                "\t\t\tconst reason = err instanceof ChainDirectiveError ? err.reason\n"
                "\t\t\t\t: 'stage_execution_failed'\n",
            ),
        ])],
        "cmd": vitest_cmd(VITEST_SERVER, "src/agent/creation-chain.discovery.test.ts"),
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": ["script_freeze_projection_failed"],
        "first_fail_test": T_FREEZE_REASON,
    },
    # M-P：把「发现不到 ⇒ 等待」改回「发现不到 ⇒ markRepair」⇒ D15 判据 1（等待语义）必红
    "M-P": {
        "desc": "把「发现不到 ⇒ 等待」改回「发现不到 ⇒ `markRepair`」（缺口 A 的缺陷形态）",
        "target": "D15 判据 1：S2 画布上没有大纲节点 ⇒ 等待（链仍 running / S2 仍 pending / currentStage 不变 / 零 needs_repair）",
        "files": [(CHAIN_SERVICE, [
            (
                "\t\t\t//    ⇒ 返回 `{ kind: 'noop' }`（`tick()` 的 `case 'noop'` 直接返回）⇒ 下一 tick 再试。\n"
                "\t\t\t// ⛔ 仅限**可发现阶段**（S2 / S3 / S4 / S5）：S1 / S6 / S7 已按 `not_discoverable` 分流。\n"
                "\t\t\treturn { kind: 'noop' }\n",
                "\t\t\t//    ⇒ 返回 `{ kind: 'noop' }`（`tick()` 的 `case 'noop'` 直接返回）⇒ 下一 tick 再试。\n"
                "\t\t\t// ⛔ 仅限**可发现阶段**（S2 / S3 / S4 / S5）：S1 / S6 / S7 已按 `not_discoverable` 分流。\n"
                "\t\t\treturn this.markRepair(chainId, stageId, 'missing_stage_directive')\n",
            ),
        ])],
        "cmd": vitest_cmd(VITEST_SERVER, "src/agent/creation-chain.discovery.test.ts"),
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": ["noop"],
        "first_fail_test": T_WAIT,
    },
    # M-Q：把 S1 建链时的 done 改回 pending（且 currentStage 改回 S1）⇒ D16 判据 5 必红
    "M-Q": {
        "desc": "把 S1 建链时的 `done` 改回 `pending`（且 `currentStage` 改回 `'S1'`）（缺口 B 的缺陷形态）",
        "target": "D16 判据 5：建链后 S1 行 done（锚点 = story_row + hash 非空）+ currentStage = S2，其余 6 阶段仍 pending",
        "files": [(CHAIN_CONTROLLER, [
            (
                "\t\t\t\t\t\t\tcurrentStage: S1_NEXT_STAGE_ID,\n",
                "\t\t\t\t\t\t\tcurrentStage: S1_STAGE_ID,\n",
            ),
            (
                "\t\t\t\t\t\t\t\tstatus: 'done',\n"
                "\t\t\t\t\t\t\t\tartifactNodeId: s1Contract.outputAnchor,\n",
                "\t\t\t\t\t\t\t\tstatus: 'pending',\n"
                "\t\t\t\t\t\t\t\tartifactNodeId: s1Contract.outputAnchor,\n",
            ),
        ])],
        "cmd": vitest_cmd(VITEST_SERVER, "src/agent/creation-chain.controller.test.ts"),
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": ["'pending' to be 'done'"],
        "first_fail_test": T_S1_DONE,
    },
    # M-R：把「有 directive 但不完整 ⇒ repair」改成「也等待」⇒ D15 判据 3b 必红
    "M-R": {
        "desc": "把「有 directive 但不完整 ⇒ repair」改成「也等待」（真异常被放过 ⇒ 判据失效）",
        "target": "D15 判据 3b：有 directive 但内容不完整 ⇒ 仍 needs_repair + reason 精确 missing_stage_directive（真异常不放过）",
        "files": [(CHAIN_SERVICE, [
            (
                "\t\t\tif (directive) {\n"
                "\t\t\t\treturn this.markRepair(chainId, stageId, 'missing_stage_directive')\n"
                "\t\t\t}\n",
                "\t\t\tif (directive) {\n"
                "\t\t\t\treturn { kind: 'noop' }\n"
                "\t\t\t}\n",
            ),
        ])],
        "cmd": vitest_cmd(VITEST_SERVER, "src/agent/creation-chain.discovery.test.ts"),
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": ["missing_stage_directive"],
        "first_fail_test": T_DIRECTIVE_INCOMPLETE,
    },
    # M-S：把「等待超时」判定整段去掉 ⇒ 上界判据 1（超过上界 ⇒ repair）必红
    "M-S": {
        "desc": "把「等待超时」判定整段去掉（等待永不交回 ⇒ 链可永久悬挂）",
        "target": "上界判据 1：pending 阶段等待超过上界 ⇒ repair + reason 精确 stage_artifact_timeout",
        "files": [(CHAIN_STEP, [
            (
                "\tif (stage.status === 'pending' && stageArtifactWaitTimedOut(facts, opts?.nowMs)) {\n"
                "\t\treturn { kind: 'repair', stageId: stage.stageId, reason: 'stage_artifact_timeout' }\n"
                "\t}\n",
                "",
            ),
        ])],
        "cmd": vitest_cmd(VITEST_SHARED, "src/creationChainStep.test.ts"),
        "cwd": SHARED,
        "expect": "fail",
        "must_contain": ["stage_artifact_timeout"],
        "first_fail_test": T_WAIT_TIMEOUT,
    },
    # M-T：把超时判定的 `>` 改成 `>=`（边界提前一拍）⇒ 上界判据 3（恰好等于上界 ⇒ 不超时）必红
    "M-T": {
        "desc": "把等待超时判定的 `>` 改成 `>=`（边界提前一拍 ⇒ 恰好等于上界就判超时）",
        "target": "上界判据 3（边界）：等待差值恰好等于上界 ⇒ 不超时（严格 > 而非 >=）",
        "files": [(CHAIN_STEP, [
            (
                "\treturn nowMs - since > CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS\n",
                "\treturn nowMs - since >= CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS\n",
            ),
        ])],
        "cmd": vitest_cmd(VITEST_SHARED, "src/creationChainStep.test.ts"),
        "cwd": SHARED,
        "expect": "fail",
        # ⚠️ vitest 的 `toMatchObject` 失败信息会把 received 对象截断成 `…(N)`
        #    ⇒ reason 字面量可能**不出现**在信息里 ⇒ marker 取「收到的 kind」。
        "must_contain": ["kind: 'repair'"],
        "first_fail_test": T_WAIT_TIMEOUT_EDGE,
    },
    # M-U：把「缺省 opts.nowMs ⇒ 不判超时」的守卫改成「缺省 ⇒ 判超时」⇒ 上界判据 4（缺省即不判超时）必红
    "M-U": {
        "desc": "把「缺省 `opts.nowMs` ⇒ 不判超时」的守卫改成「缺省 ⇒ 判超时」（缺省时钟也咬住超时）",
        "target": "上界判据 4（向后兼容）：opts.nowMs 缺省 ⇒ 不判超时（仍 dispatch）",
        "files": [(CHAIN_STEP, [
            (
                "\tif (nowMs === undefined) return false\n",
                "\tif (nowMs === undefined) return true\n",
            ),
        ])],
        "cmd": vitest_cmd(VITEST_SHARED, "src/creationChainStep.test.ts"),
        "cwd": SHARED,
        "expect": "fail",
        # ⚠️ 同上：received 被截断 ⇒ marker 取「收到的 kind」。
        "must_contain": ["kind: 'repair'"],
        "first_fail_test": T_WAIT_NO_CLOCK,
    },
}


def run_mutation(key: str) -> bool:
    spec = MUTATIONS[key]
    print(f"\n===== {key}: {spec['desc']} =====")
    digests: dict[Path, str] = {}
    precision_ok = True
    code = 0
    hit = False
    out = ""
    try:
        for path, _edits in spec["files"]:
            digests[path] = backup(path)
        for path, edits in spec["files"]:
            for old, new in edits:
                patch(path, old, new)
            readback(path, edits[0][0], edits[0][1])
        code, out = run(list(spec["cmd"]), spec["cwd"])
        markers = spec["must_contain"]
        # 判据 marker 必须命中**失败用例**（vitest 走 JSON reporter 的失败 blob），
        # 否则 marker 可能被「同名但通过」的用例误命中 ⇒ 假判据。
        blob = parse_failure_blob(out) if spec.get("first_fail_test") else out
        hit = all(marker in blob for marker in markers)
        print(f"[mutation] {key} 目标命令退出码 {code}；失败信息命中 {markers}：{hit}")
        expected_first = spec.get("first_fail_test")
        if expected_first:
            titles = parse_failed_titles(out)
            first = titles[0] if titles else parse_first_failed_test(out)
            if first is None:
                precision_ok = False
                print(f"[mutation] {key} ⚠️ 未能解析出首个 FAIL 用例名 ⇒ 本点**未**自动验证「首个红点」")
            elif first != expected_first:
                precision_ok = False
                print(f"[mutation] {key} ❌ 首个 FAIL 用例名 != 目标：\n    实际: {first}\n    目标: {expected_first}")
            else:
                print(f"[mutation] {key} ✅ 首个 FAIL 精确命中目标用例：{first}")
            if len(titles) > 1:
                print(f"[mutation] {key} 其余失败用例：{titles[1:]}")
        else:
            for line in out.splitlines():
                if "error TS" in line:
                    print("    " + line.strip())
    finally:
        for path, digest in digests.items():
            restore(path, digest)
    if code == 0:
        print(f"[mutation] {key} 致命：目标用例**未变红**（退出码 0）⇒ 判据假绿")
        print(out[-3000:])
        return False
    if not hit:
        print(out[-3000:])
    tail = [line for line in out.splitlines() if "FAIL" in line or "×" in line or "error TS" in line]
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
