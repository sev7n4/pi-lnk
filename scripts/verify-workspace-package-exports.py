#!/usr/bin/env python3
"""守卫 src 侧 package.json exports 与 Docker 构建补丁 exports 逐键一致。

根因（#900 / #1170）：`deploy/docker/patch-workspace-packages.cjs` 在镜像构建阶段
重写 `@lnkpi/shared/package.json` 的 exports。新增 subpath 导出只改 src 侧
package.json 时，本地/CI 全绿，但生产镜像容器启动即
`ERR_PACKAGE_PATH_NOT_EXPORTED` 无限重启。

判据：
  V1 两侧 subpath 键集合逐键相等（含 `.`）
  V2 每个 patch 的 default/dist 目标在 src 侧有对应 `.ts` 源文件
  V3 反向自检：从 patch 文本抽掉任一非 `.` 键后，V1 必须判失败
零写盘：变异只在内存副本上执行，不改写被跟踪文件。
"""
from __future__ import annotations

import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SHARED_PKG = ROOT / 'packages/shared/package.json'
PATCH = ROOT / 'deploy/docker/patch-workspace-packages.cjs'
PATCH_EXPORT_BLOCK = re.compile(
    r'pkg\.exports\s*=\s*\{(?P<body>.*?)\n  \}', re.S
)
SUBPATH_KEY = re.compile(r"^\s*'([^']+)':\s*\{", re.M)
DEFAULT_TARGET = re.compile(r"default:\s*'([^']+)'")


def patch_keys_and_targets(text: str) -> tuple[set[str], dict[str, str]]:
    m = PATCH_EXPORT_BLOCK.search(text)
    if not m:
        raise AssertionError('patch 脚本未找到 pkg.exports = { ... } 块')
    body = m.group('body')
    keys = set(SUBPATH_KEY.findall(body))
    targets: dict[str, str] = {}
    for km in SUBPATH_KEY.finditer(body):
        key = km.group(1)
        start = km.end()
        nxt = SUBPATH_KEY.search(body, start)
        segment = body[start:nxt.start() if nxt else len(body)]
        dm = DEFAULT_TARGET.search(segment)
        if dm:
            targets[key] = dm.group(1)
    return keys, targets


def main() -> int:
    src_exports = set(json.loads(SHARED_PKG.read_text(encoding='utf8'))['exports'].keys())
    patch_text = PATCH.read_text(encoding='utf8')
    patch_keys, targets = patch_keys_and_targets(patch_text)

    if src_exports != patch_keys:
        print(f'FAIL V1 src exports={sorted(src_exports)}')
        print(f'     patch exports={sorted(patch_keys)}')
        print(f'     missing_in_patch={sorted(src_exports - patch_keys)}')
        print(f'     extra_in_patch={sorted(patch_keys - src_exports)}')
        return 1
    print(f'PASS V1 两侧 exports 逐键相等（{len(src_exports)} 项）')

    for key, target in sorted(targets.items()):
        if not target.startswith('./dist/'):
            print(f'FAIL V2 {key} default 非 dist 目标: {target}')
            return 1
        src_rel = 'packages/shared/src/' + target[len('./dist/'):].replace('.js', '.ts')
        if not (ROOT / src_rel).is_file():
            print(f'FAIL V2 {key} 源文件缺失: {src_rel}')
            return 1
    print('PASS V2 每个 dist 目标均有对应 src 源文件')

    non_root = sorted(k for k in src_exports if k != '.')
    if not non_root:
        print('FAIL V3 无非根 subpath，自检无意义')
        return 1
    for victim in non_root:
        mutated = patch_text.replace(f"'{victim}':", "'__mutated__':", 1)
        mutated_keys, _ = patch_keys_and_targets(mutated)
        if src_exports == mutated_keys:
            print(f'FAIL V3 反向自检未咬住：删 {victim} 后 V1 仍判通过')
            return 1
    print(f'PASS V3 反向自检咬住（逐个内存变异 {len(non_root)} 个 subpath ⇒ V1 必红，零写盘）')
    print('VERDICT ALL_PASS')
    return 0


if __name__ == '__main__':
    sys.exit(main())
