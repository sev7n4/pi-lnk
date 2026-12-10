#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""清理 registry 里「无 tag 指向」的孤儿 manifest revision（缺口 7，2026-12-10）。

背景（实测得出，不是推断）：
  registry 的 GC **只删 blob，不删 manifest revision**；而 revision 一旦存在，
  它引用的 layers 就会被 GC 标记为「保留」⇒ blob 永远回收不了。
  2026-11-05 之前的磁盘治理是「直接删 tag 目录」绕过 DELETE API ⇒ tag link
  没了、revision 还在 ⇒ 僵尸 revision 持续累积。
  实测：15 个 tag / 341 个 revision，其中 326 个无 tag 指向，钉住 764 个
  blob / 2898MB（≈ blobs 目录全部）；真正的孤儿 blob 只有 138 个 / 0.6MB。
  ⇒ 症状：GC 每 2 小时都在跑，却每次报「0 blobs eligible」，blob 却贴死红线。

为什么这些 revision 可以删（三条都必须在代码里成立）：
  ① 无 tag 指向 ⇒ `tags/list` 不返回它们 ⇒ 发布/回退的「tag 是否已存在」
     preflight 看不见它们 ⇒ 对任何工作流零功能影响；
  ② 不被任何**存活** manifest 引用（存活集合 = tag 直指的 index ∪ 这些 index
     的子 manifest）⇒ 删掉不破坏任何还能拉取的镜像；
  ③ 运行态镜像在存活集合里。

保护：
  ⛔ 候选 mtime 早于 `--min-age-sec`（默认 3600）⇒ 排除「正在 push」的中间态
     （多架构 push 先 PUT 子 manifest、几秒后才 PUT index 建 tag）。
  ⛔ `--mode apply` 前先把 manifest 本体备份到 `--backup-dir` ⇒ 可手工恢复。
  ⛔ 只做 DELETE，不做 GC ⇒ 停 registry 的时机交给调用方控制。

本脚本**不做 GC**（调用方负责停/启 registry），也不改任何存活对象。
输出（stdout，每行 key=value）：
  CANDIDATES=<n> RECLAIM_BYTES=<n> RECLAIM_MB=<n>
  DELETED=<n> DELETE_FAILED=<n> BACKUP_DIR=<path>
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time

ACC = (
    "Accept: application/vnd.oci.image.index.v1+json, "
    "application/vnd.docker.distribution.manifest.list.v2+json, "
    "application/vnd.oci.image.manifest.v1+json, "
    "application/vnd.docker.distribution.manifest.v2+json"
)


def blob_path(v2_dir: str, dig: str) -> str:
    h = dig.split(":")[1]
    return os.path.join(v2_dir, "blobs/sha256", h[:2], h, "data")


def blob_size(v2_dir: str, dig: str) -> int:
    p = blob_path(v2_dir, dig)
    return os.path.getsize(p) if os.path.exists(p) else 0


def load_blob(v2_dir: str, dig: str):
    p = blob_path(v2_dir, dig)
    if not os.path.exists(p):
        return None
    try:
        with open(p, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def collect_alive(v2_dir: str, repo: str):
    """存活集合 = tag 直指的 index ∪ 这些 index 的子 manifest；并收集存活层。"""
    tdir = os.path.join(v2_dir, "repositories", repo, "_manifests", "tags")
    alive_idx, alive_children, alive_layers = set(), set(), set()
    if not os.path.isdir(tdir):
        return alive_idx, alive_children, alive_layers
    for tag in os.listdir(tdir):
        link = os.path.join(tdir, tag, "current", "link")
        if not os.path.exists(link):
            continue
        with open(link, "r", encoding="utf-8") as f:
            dig = f.read().strip()
        alive_idx.add(dig)
        idx = load_blob(v2_dir, dig)
        if not idx:
            continue
        for sub in idx.get("manifests") or []:
            d = sub["digest"]
            alive_children.add(d)
            sm = load_blob(v2_dir, d)
            if sm:
                for layer in sm.get("layers", []):
                    alive_layers.add(layer["digest"])
    return alive_idx, alive_children, alive_layers


def collect_candidates(v2_dir: str, repo: str, min_age_sec: int):
    """候选 = 无 tag 指向 ∧ 不被存活 index 引用 ∧ mtime 早于 min_age_sec。"""
    rdir = os.path.join(v2_dir, "repositories", repo, "_manifests", "revisions/sha256")
    alive_idx, alive_children, alive_layers = collect_alive(v2_dir, repo)
    now = time.time()
    cands = []
    if os.path.isdir(rdir):
        for h in os.listdir(rdir):
            dig = "sha256:" + h
            if dig in alive_idx or dig in alive_children:
                continue
            # ⚠️ 必须要求 revision 的 **link 文件存在**：registry 的 DELETE 会删掉
            #    link 但**留下空目录**（实测生产：341 个目录里只有 153 个有 link，
            #    其余 188 个是空目录）。只按目录名收集 ⇒ 候选里混进大量「已不存在的
            #    manifest」⇒ 会发出一堆注定 404 的 DELETE，把 DELETE_FAILED 计数污染。
            if not os.path.exists(os.path.join(rdir, h, "link")):
                continue
            try:
                if now - os.path.getmtime(os.path.join(rdir, h)) < min_age_sec:
                    continue
            except OSError:
                continue
            cands.append(dig)
    return cands, alive_layers


def candidate_blobs(v2_dir: str, cands):
    blobs = set()
    for dig in cands:
        m = load_blob(v2_dir, dig)
        if not m:
            blobs.add(dig)
            continue
        subs = [s["digest"] for s in (m.get("manifests") or [])] or [dig]
        for d in subs:
            blobs.add(d)
            sm = load_blob(v2_dir, d)
            if sm:
                for layer in sm.get("layers", []):
                    blobs.add(layer["digest"])
    return blobs


def backup_manifests(v2_dir: str, cands, backup_dir: str) -> int:
    os.makedirs(backup_dir, exist_ok=True)
    n = 0
    for dig in cands:
        src = blob_path(v2_dir, dig)
        if not os.path.exists(src):
            continue
        try:
            shutil.copyfile(src, os.path.join(backup_dir, dig.split(":")[1]))
            n += 1
        except OSError:
            pass
    with open(os.path.join(backup_dir, "digests.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(cands) + "\n")
    return n


def delete_by_digest(base: str, repo: str, dig: str) -> int:
    r = subprocess.run(
        [
            "curl", "-s", "-o", "/dev/null", "-w", "%{http_code}",
            "-X", "DELETE", "%s/v2/%s/manifests/%s" % (base, repo, dig),
            "-H", ACC,
        ],
        capture_output=True, text=True,
    )
    return r.stdout.strip()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--v2-dir", required=True)
    ap.add_argument("--repo", default="pi-runtime")
    ap.add_argument("--base", default="http://127.0.0.1:5000")
    ap.add_argument("--min-age-sec", type=int, default=3600)
    ap.add_argument("--mode", choices=["plan", "apply"], default="plan")
    ap.add_argument("--backup-dir", default="")
    args = ap.parse_args()

    cands, alive_layers = collect_candidates(args.v2_dir, args.repo, args.min_age_sec)
    blobs = candidate_blobs(args.v2_dir, cands)
    reclaim = sum(blob_size(args.v2_dir, b) for b in (blobs - alive_layers))
    print("CANDIDATES=%d" % len(cands))
    print("RECLAIM_BYTES=%d" % reclaim)
    print("RECLAIM_MB=%d" % (reclaim // 1048576))

    if args.mode != "apply":
        for d in cands:
            print("CAND=" + d)
        return 0

    if not args.backup_dir:
        print("BACKUP_DIR=", end="")
        print()
        print("ERROR=apply 模式必须给 --backup-dir（DELETE by digest 会连 manifest 本体一起删）")
        return 2
    n = backup_manifests(args.v2_dir, cands, args.backup_dir)
    print("BACKUP_DIR=%s" % args.backup_dir)
    print("BACKED_UP=%d" % n)

    ok = 0
    fail = 0
    for d in cands:
        code = delete_by_digest(args.base, args.repo, d)
        if code == "202":
            ok += 1
        else:
            fail += 1
            print("ORPHAN_DEL_FAIL=%s digest=%s" % (code, d))
    print("DELETED=%d" % ok)
    print("DELETE_FAILED=%d" % fail)
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
