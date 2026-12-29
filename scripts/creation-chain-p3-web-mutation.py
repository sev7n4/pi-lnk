#!/usr/bin/env python3
"""剧情七步创作链路 P3 · **web 展示层**（P3-D16 死链修复）变异自检台架。

背景（P3-D16 建链即完成）：
  服务端建链时把 S1 直接写成 `status='done'`、`artifactNodeId = <S1 的产物锚点>`。
  S1 的产出是 **Story 行**（**不是画布节点**）⇒ 该锚点是**产物类型名**，画布上根本没有这个节点
  ⇒ web 链路条若照单渲染「定位产物」按钮，就是一个**死链**（点了定位不到任何东西）。

判据（语义级，禁硬编码字面量）：
  web 侧只对**真实画布节点 id** 渲染定位按钮；判据取自服务端下发的**计划契约**
  （`plan.stages[].outputAnchor / inputAnchor` 组成的产物类型名词表）——
  画布节点 id 绝不会等于产物类型名，而服务端把类型名写进 `artifactNodeId` 时必然命中该词表。

纪律（沿用 P3-M1 / M2 / M3 台架风格）：
  - 逐条把**生产代码**改回缺陷形态 ⇒ 目标用例必须变红；
  - 改完**回读校验**（确认变异真的落到磁盘上）；
  - 恢复原文件必须**逐字节还原**（sha256 比对）；
  - 挂 SIGTERM / SIGINT 处理器：被杀 ⇒ 立即还原所有已改文件 ⇒ 不留残留污染后续结论；
  - 目标命令**直接执行** `./node_modules/.bin/vitest`（不经 `node` 包装器：包装器可能零测试执行
    ⇒ 误判判据成立）；
  - 用 **JSON reporter** 精确取失败用例名；
  - 变异必须**精确命中**目标用例：**首个** FAIL 的用例名必须 **==** 目标用例名。

变异点：
  M-S：web 链路条把「锚点过滤」删掉（改回「有 artifactNodeId 就渲染」）⇒ S1 死链用例必红
  M-T：判据函数本身失效（任何非空 id 都当画布节点 id）⇒ S1 死链用例必红

用法：
    python3 scripts/creation-chain-p3-web-mutation.py            # 跑全部变异点
    python3 scripts/creation-chain-p3-web-mutation.py M-S        # 只跑指定变异点

退出码 0 = 全部变异点都按预期转红、首个红点精确命中，且生产代码已逐字节还原；非 0 = 有变异点未转红 / 还原失败。
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "apps/web"

STRIP_VUE = WEB / "src/components/workflow/CreationChainStrip.vue"
CHAIN_API = WEB / "src/services/creation-chain-api.ts"

# ⛔ 直接执行 vitest 二进制（不经 `["node", ...]` 包装器：包装器可能零测试执行 ⇒ 误判判据成立）。
WEB_VITEST = str(WEB / "node_modules/.bin/vitest")
TEST_FILE = "src/components/workflow/CreationChainStrip.interaction.test.ts"

# 目标用例名（首个 FAIL 必须 == 它）
T_S1_NO_DEAD_LINK = (
    "P3-D16：S1 已完成且锚点是产物类型名（story_row）⇒ 不渲染 S1 的「定位产物」按钮（无死链）"
)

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
    fd, tmp = tempfile.mkstemp(prefix="p3web-", suffix=".bak")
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


def vitest_cmd(test_file: str) -> list[str]:
    """vitest 目标命令：**直接执行** `./node_modules/.bin/vitest`（不经 `node` 包装器）；
    用 **JSON reporter** 精确取失败用例名。"""
    return [WEB_VITEST, "run", test_file, "--reporter=json"]


MUTATIONS: dict[str, dict] = {
    # M-S：web 链路条删掉锚点过滤（改回「有 artifactNodeId 就渲染」）⇒ S1 死链用例必红
    "M-S": {
        "desc": "web 链路条删掉「锚点是不是画布节点」的过滤（改回「有 artifactNodeId 就渲染」）",
        "target": "P3-D16：S1 已完成且锚点是产物类型名（story_row）⇒ 不渲染 S1 的「定位产物」按钮（无死链）",
        "files": [(STRIP_VUE, [
            (
                "      artifactNodeId: isCanvasNodeAnchorId(plan, fact?.artifactNodeId) ? fact?.artifactNodeId : undefined,\n"
                "      artifactNodeIds: (fact?.artifactNodeIds ?? []).filter((id) => isCanvasNodeAnchorId(plan, id)),\n",
                "      artifactNodeId: fact?.artifactNodeId,\n"
                "      artifactNodeIds: fact?.artifactNodeIds ?? [],\n",
            ),
        ])],
        "cmd": vitest_cmd(TEST_FILE),
        "cwd": WEB,
        "expect": "fail",
        "must_contain": ["不得渲染定位按钮", "story_row"],
        "first_fail_test": T_S1_NO_DEAD_LINK,
    },
    # M-T：判据函数本身失效（任何非空 id 都当画布节点 id）⇒ S1 死链用例必红
    "M-T": {
        "desc": "判据函数失效（任何非空锚点 id 都当画布节点 id ⇒ S1 又变回死链）",
        "target": "P3-D16：S1 已完成且锚点是产物类型名（story_row）⇒ 不渲染 S1 的「定位产物」按钮（无死链）",
        "files": [(CHAIN_API, [
            (
                "  return !collectChainArtifactTypeIds(plan).has(nodeId)\n",
                "  return typeof nodeId === 'string' && nodeId.length > 0\n",
            ),
        ])],
        "cmd": vitest_cmd(TEST_FILE),
        "cwd": WEB,
        "expect": "fail",
        "must_contain": ["不得渲染定位按钮", "story_row"],
        "first_fail_test": T_S1_NO_DEAD_LINK,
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
            # ⚠️ 每条编辑都要回读校验（多编辑变异点不能只验第一条）。
            for old, new in edits:
                readback(path, old, new)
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
            first = titles[0] if titles else None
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
