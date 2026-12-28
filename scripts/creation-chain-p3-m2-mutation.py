#!/usr/bin/env python3
"""剧情七步创作链路 P3 · Task 2（M2 篇幅参数分支）变异自检台架。

纪律（plan Task 2 Step 6 / spec P3 D1 / D2 / D10）：
  - 逐条把**生产代码**改回缺陷形态 ⇒ 目标用例必须变红；
  - 改完**回读校验**（确认变异真的落到磁盘上）；
  - 恢复原文件必须**逐字节还原**（sha256 比对）；
  - 挂 SIGTERM / SIGINT 处理器：被杀 ⇒ 立即还原所有已改文件 ⇒ 不留残留污染后续结论；
  - 变异必须**精确命中**目标用例：**首个** FAIL 的用例名必须 **==** 目标用例名
    （沿用 P3-M1 的 W-N6 口径：只做子串包含 ⇒ 无法自动守住「红在兄弟上」）。

变异点：
  M-D：`CHAIN_LENGTH_PROFILES.drama_long.minVisualBeats` 改 9→8 ⇒ 门禁「与 skill 一致」必红
  M-E：`compileChainPlan` 让两个 format 都填 `CHAIN_LENGTH_PROFILES.drama_short` ⇒ AC-1 用例必红
  M-F：`chainPlanDigest` 的归一化去掉 `length` ⇒ AC-2a 用例必红
  M-G：`validateChainPlan` 对 `length` 改成「只要是对象就放过」⇒ C8 用例必红

用法：
    python3 scripts/creation-chain-p3-m2-mutation.py            # 跑全部变异点
    python3 scripts/creation-chain-p3-m2-mutation.py M-D M-E    # 只跑指定变异点

退出码 0 = 全部变异点都按预期转红、首个红点精确命中，且生产代码已逐字节还原；非 0 = 有变异点未转红 / 还原失败。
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
SHARED = ROOT / "packages/shared"

CREATION_CHAIN = SHARED / "src/creationChain.ts"
CREATION_CHAIN_SERVER = SHARED / "src/creationChain.server.ts"

VITEST = str(SHARED / "node_modules/.bin/vitest")
GATE_CMD = ["npx", "tsx", "scripts/verify-drama-length-profile-contract.ts"]

# 目标用例名（首个 FAIL 必须 == 它）
T_AC1 = "AC-1：两个 format 的阶段契约逐字段相同，只有篇幅参数不同（长片仅调篇幅参数）"
T_AC2A = "AC-2a：改 length ⇒ 摘要变化；改 format ⇒ 摘要变化"
T_C8 = "C8：length 被改（自造区间 / 改边界 / 混入别的 format 的字段）⇒ 拒绝"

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
    fd, tmp = tempfile.mkstemp(prefix="p3m2-", suffix=".bak")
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


MUTATIONS: dict[str, dict] = {
    # M-D：shared 常量与 skill 散文漂移（beat 数 9→8）⇒ 门禁必红
    "M-D": {
        "desc": "`CHAIN_LENGTH_PROFILES.drama_long.minVisualBeats` 改 9→8（与 skill 散文漂移）",
        "target": "门禁：shared → skill 一致性判据",
        "files": [(CREATION_CHAIN, [
            (
                "\t\tminVisualBeats: 9,\n",
                "\t\tminVisualBeats: 8,\n",
            ),
        ])],
        "cmd": GATE_CMD,
        "cwd": ROOT,
        "expect": "fail",
        "must_contain": ["可视化 beat 8"],
        "first_fail_test": None,
    },
    # M-E：两个 format 都填短剧篇幅参数 ⇒ AC-1 必红
    "M-E": {
        "desc": "`compileChainPlan` 让两个 format 都填 `CHAIN_LENGTH_PROFILES.drama_short`",
        "target": "AC-1：两个 format 的篇幅参数必须不同",
        "files": [(CREATION_CHAIN, [
            (
                "\tconst length = CHAIN_LENGTH_PROFILES[format]\n",
                "\tconst length = CHAIN_LENGTH_PROFILES.drama_short\n",
            ),
        ])],
        "cmd": [VITEST, "run", "src/creationChain.length.test.ts"],
        "cwd": SHARED,
        "expect": "fail",
        "must_contain": ["篇幅参数不同"],
        "first_fail_test": T_AC1,
    },
    # M-F：摘要归一化去掉 length ⇒ AC-2a 必红
    "M-F": {
        "desc": "`chainPlanDigest` 的归一化去掉 `length`（摘要不覆盖篇幅参数）",
        "target": "AC-2a：改 length ⇒ 摘要变化",
        "files": [(CREATION_CHAIN_SERVER, [
            (
                "\t\tgates: plan.gates,\n\t\tlength: plan.length,\n",
                "\t\tgates: plan.gates,\n",
            ),
        ])],
        "cmd": [VITEST, "run", "src/creationChain.length.test.ts"],
        "cwd": SHARED,
        "expect": "fail",
        "must_contain": ["摘要变化"],
        "first_fail_test": T_AC2A,
    },
    # M-G：length 校验改成「只要是对象就放过」⇒ C8 必红
    "M-G": {
        "desc": "`validateChainPlan` 对 `length` 改成「只要是对象就放过」（自造区间放过）",
        "target": "C8：length 必须是 format 对应 profile 的等价物",
        "files": [(CREATION_CHAIN, [
            (
                "\tif (p.length !== undefined && (p.format === 'drama_short' || p.format === 'drama_long')) {\n"
                "\t\terrors.push(...lengthProfileErrors(p.length, CHAIN_LENGTH_PROFILES[p.format]))\n"
                "\t}\n",
                "\tif (p.length !== undefined && (p.format === 'drama_short' || p.format === 'drama_long')) {\n"
                "\t\tif (typeof p.length !== 'object') errors.push('length must be object')\n"
                "\t}\n",
            ),
        ])],
        "cmd": [VITEST, "run", "src/creationChain.length.test.ts"],
        "cwd": SHARED,
        "expect": "fail",
        "must_contain": ["length 被改"],
        "first_fail_test": T_C8,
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
        hit = all(marker in out for marker in markers)
        print(f"[mutation] {key} 目标命令退出码 {code}；失败信息命中 {markers}：{hit}")
        expected_first = spec.get("first_fail_test")
        if expected_first:
            first = parse_first_failed_test(out)
            if first is None:
                precision_ok = False
                print(f"[mutation] {key} ⚠️ 未能解析出首个 FAIL 用例名 ⇒ 本点**未**自动验证「首个红点」")
            elif first != expected_first:
                precision_ok = False
                print(f"[mutation] {key} ❌ 首个 FAIL 用例名 != 目标：\n    实际: {first}\n    目标: {expected_first}")
            else:
                print(f"[mutation] {key} ✅ 首个 FAIL 精确命中目标用例：{first}")
    finally:
        for path, digest in digests.items():
            restore(path, digest)
    if code == 0:
        print(f"[mutation] {key} 致命：目标用例**未变红**（退出码 0）⇒ 判据假绿")
        print(out[-3000:])
        return False
    if not hit:
        print(out[-3000:])
    tail = [line for line in out.splitlines() if "FAIL" in line or "×" in line]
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
