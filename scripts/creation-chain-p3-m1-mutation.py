#!/usr/bin/env python3
"""剧情七步创作链路 P3 · Task 1（M1 入口硬分流）变异自检台架。

纪律（plan Task 1 Step 5 / spec P3 D3/D4/D8）：
  - 逐条把**生产代码**改回缺陷形态 ⇒ 目标用例必须变红；
  - 改完**回读校验**（确认变异真的落到磁盘上）；
  - 恢复原文件必须**逐字节还原**（sha256 比对）；
  - 挂 SIGTERM / SIGINT 处理器：被杀 ⇒ 立即还原所有已改文件 ⇒ 不留残留污染后续结论；
  - 变异必须**精确命中**目标用例：**首个** FAIL 的用例名必须 **==** 目标用例名
    （沿用 P2 波 3 的 W-N6 口径：只做子串包含 ⇒ 无法自动守住「红在兄弟上」）。

变异点：
  M-A：服务端 Story 门改成「放行」（查不到 Story 也建链）⇒ 用例 1 必红
  M-B：`format` 校验改成「任意值都接受」⇒ 非法 format 用例必红
  M-C：`storyId` 写入删掉 ⇒ storyId 落库用例必红
  M-D（web 附加）：UI 门控改成「不门控」（canStart 恒真）⇒ 商业画布无入口用例必红
  M-H（复审 F1）：`parseChainFormat` 挪回**链查找之前**（读路径越界）⇒ 只读 + 非法 format 用例必红
  M-I（复审 F2）：删掉 P2002 兜底分支的 Story 门 ⇒ P2002 无 Story 用例必红
  M-J（复审 F3）：删掉服务端门的 `userId` 过滤（判据不同源）⇒ Story 属主 ≠ 会话属主用例必红
  M-K（复审 F6）：web strip 改成「恒渲染」⇒ 商业画布整条 strip 不渲染用例必红

用法：
    python3 scripts/creation-chain-p3-m1-mutation.py            # 跑全部变异点
    python3 scripts/creation-chain-p3-m1-mutation.py M-A M-B    # 只跑指定变异点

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
SERVER = ROOT / "apps/server"
WEB = ROOT / "apps/web"

CONTROLLER = SERVER / "src/agent/creation-chain.controller.ts"
STRIP_VUE = WEB / "src/components/workflow/CreationChainStrip.vue"

VITEST = str(SERVER / "node_modules/.bin/vitest")
WEB_VITEST = str(WEB / "node_modules/.bin/vitest")

# 目标用例名（首个 FAIL 必须 == 它）
T_ENTRY_NO_STORY = "无 Story 的 session + ?create=true ⇒ HTTP 400 且 creationChain.create 零调用"
T_ENTRY_BAD_FORMAT = "?format=bogus ⇒ HTTP 400 且 creationChain.create 零调用"
T_ENTRY_STORY_ID = "有 Story 的 session + ?create=true ⇒ 建链成功且落库 storyId === story.id"
T_WEB_NO_START = "无剧情项目（Story）⇒ 不渲染 creation-chain-start，且零 create 请求"
# 复审修复波（F1/F2/F3/F6）新增用例
T_F1_READ_BAD_FORMAT = "只读模式 + 非法 ?format=bogus ⇒ HTTP 200 + null（纯读请求不得 400）"
T_F2_P2002_GATE = "无 Story + create 抛 P2002 ⇒ HTTP 400 session_not_story_project 且不返回那条链"
T_F3_USERID_GATE = "Story 属主 ≠ 会话属主 ⇒ 建链被拒（400 session_not_story_project，零建链）"
T_F6_NO_STRIP = "无剧情项目（Story）且无链 ⇒ 整条 strip 不渲染（零阶段行、零启动入口）"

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
    fd, tmp = tempfile.mkstemp(prefix="p3m1-", suffix=".bak")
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
    # M-A：Story 门放行（不查 Story 也建链）
    "M-A": {
        "desc": "服务端 Story 门改成「放行」（查不到 Story 也建链）",
        "target": "用例 1：无 Story 的 session 建链被拒",
        "files": [(CONTROLLER, [
            (
                "\t\t\t\t\tconst story = await tx.story.findFirst({ where: { sessionId, userId: req.user.sub } })\n"
                "\t\t\t\t\tif (!story) {\n",
                "\t\t\t\t\tconst story = (await tx.story.findFirst({ where: { sessionId, userId: req.user.sub } })) ?? { id: 'mutant-fallback-story' }\n"
                "\t\t\t\t\tif (false) {\n",
            ),
        ])],
        "cmd": [VITEST, "run", "src/agent/creation-chain.entry-gate.test.ts"],
        "cwd": SERVER,
        "expect": "fail",
        # ⚠️ 标记必须是**失败输出**里出现的字面量（不能是被变异删掉的 reason token）。
        "must_contain": ["必须抛错（不得静默成功）", "BadRequestException"],
        "first_fail_test": T_ENTRY_NO_STORY,
    },
    # M-B：format 校验改成「任意值都接受」
    "M-B": {
        "desc": "`format` 校验改成「任意值都接受」",
        "target": "用例 4：?format=bogus ⇒ 400 且零建链",
        "files": [(CONTROLLER, [
            (
                "\tthrow new BadRequestException({\n"
                "\t\treason: 'invalid_chain_format',\n"
                "\t\tmessage: `invalid_chain_format：format 必须是 ${CHAIN_FORMATS.join(' / ')}`,\n"
                "\t})\n",
                "\treturn 'drama_short'\n",
            ),
        ])],
        "cmd": [VITEST, "run", "src/agent/creation-chain.entry-gate.test.ts"],
        "cwd": SERVER,
        "expect": "fail",
        # ⚠️ 同上：标记取**失败输出**里的字面量（reason token 在变异后已不存在于输出里）。
        "must_contain": ["必须抛错（不得静默成功）", "BadRequestException"],
        "first_fail_test": T_ENTRY_BAD_FORMAT,
    },
    # M-C：删掉 storyId 写入
    "M-C": {
        "desc": "删掉建链时的 `storyId` 写入",
        "target": "用例 3：有 Story 的 session 建链 ⇒ 落库 storyId",
        "files": [(CONTROLLER, [
            (
                "\t\t\t\t\t\tstoryId: story.id,\n",
                "",
            ),
        ])],
        "cmd": [VITEST, "run", "src/agent/creation-chain.entry-gate.test.ts"],
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": ["storyId", "expected"],
        "first_fail_test": T_ENTRY_STORY_ID,
    },
    # M-D（web 附加）：UI 门控失效（canStart 恒真）
    "M-D": {
        "desc": "web UI 门控失效（canStart 恒真 ⇒ 商业画布也给启动入口）",
        "target": "web 用例 8：商业画布不渲染启动入口",
        "files": [(STRIP_VUE, [
            (
                "const canStart = computed(() => storyProjectState.value === 'ready' && hasStoryProject.value)",
                "const canStart = computed(() => true)",
            ),
        ])],
        "cmd": [WEB_VITEST, "run", "src/components/workflow/CreationChainStrip.entry-gate.test.ts"],
        "cwd": WEB,
        "expect": "fail",
        "must_contain": ["creation-chain-start"],
        "first_fail_test": T_WEB_NO_START,
    },
    # M-H（复审 F1）：把 format 闭集校验挪回「链查找之前」（恢复读路径越界的缺陷形态）
    "M-H": {
        "desc": "`parseChainFormat` 挪回链查找之前（读路径 / 已有链也吃 format 校验）",
        "target": "F1 用例：只读模式 + 非法 ?format=bogus ⇒ HTTP 200 + null",
        "files": [(CONTROLLER, [
            # 编辑 1：删掉建链分支内的校验（挪到外层）
            (
                "\t\t\tconst requestedFormat = parseChainFormat(format)\n",
                "",
            ),
            # 编辑 2：在链查找之前无条件校验（= 缺陷形态）
            (
                "\t\tlet chain = await this.prisma.creationChain.findFirst({\n",
                "\t\tconst requestedFormat = parseChainFormat(format)\n"
                "\t\tlet chain = await this.prisma.creationChain.findFirst({\n",
            ),
        ])],
        "cmd": [VITEST, "run", "src/agent/creation-chain.entry-gate.test.ts"],
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": ["invalid_chain_format"],
        "first_fail_test": T_F1_READ_BAD_FORMAT,
    },
    # M-I（复审 F2）：删掉 P2002 兜底分支的剧情项目门
    "M-I": {
        "desc": "删掉 P2002 兜底分支的剧情项目门校验（纵深防御缺口）",
        "target": "F2 用例：无 Story + create 抛 P2002 ⇒ 400 且不返回那条链",
        "files": [(CONTROLLER, [
            (
                "\t\t\t\tawait this.assertStoryProjectOwner(sessionId, req.user.sub)\n",
                "",
            ),
        ])],
        "cmd": [VITEST, "run", "src/agent/creation-chain.entry-gate.test.ts"],
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": ["必须抛错（不得静默成功）"],
        "first_fail_test": T_F2_P2002_GATE,
    },
    # M-J（复审 F3）：删掉服务端门的 userId 过滤（判据不再与 web 同源）
    "M-J": {
        "desc": "服务端建链门删掉 `userId` 过滤（判据不再与 web 的 stories 查询同源）",
        "target": "F3 用例：Story 属主 ≠ 会话属主 ⇒ 建链被拒",
        "files": [(CONTROLLER, [
            (
                "const story = await tx.story.findFirst({ where: { sessionId, userId: req.user.sub } })",
                "const story = await tx.story.findFirst({ where: { sessionId } })",
            ),
        ])],
        "cmd": [VITEST, "run", "src/agent/creation-chain.entry-gate.test.ts"],
        "cwd": SERVER,
        "expect": "fail",
        "must_contain": ["必须抛错（不得静默成功）"],
        "first_fail_test": T_F3_USERID_GATE,
    },
    # M-K（复审 F6）：strip 恒渲染（商业画布又出现「创作链路 + 7 步待开始」视觉噪音）
    "M-K": {
        "desc": "web strip 改成「恒渲染」（商业画布不渲染整条 strip 的门失效）",
        "target": "F6 用例：无剧情项目且无链 ⇒ 整条 strip 不渲染",
        "files": [(STRIP_VUE, [
            (
                "const stripVisible = computed(\n"
                "  () =>\n"
                "    hasChain.value\n"
                "    || canStart.value\n"
                "    || loadError.value !== null\n"
                "    || storyProjectState.value === 'error',\n"
                ")",
                "const stripVisible = computed(() => true)",
            ),
        ])],
        "cmd": [WEB_VITEST, "run", "src/components/workflow/CreationChainStrip.entry-gate.test.ts"],
        "cwd": WEB,
        "expect": "fail",
        "must_contain": ["商业画布不得渲染整条 strip"],
        "first_fail_test": T_F6_NO_STRIP,
    },
}


def run_mutation(key: str) -> bool:
    spec = MUTATIONS[key]
    print(f"\n===== {key}: {spec['desc']} =====")
    digests: dict[Path, str] = {}
    precision_ok = True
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
