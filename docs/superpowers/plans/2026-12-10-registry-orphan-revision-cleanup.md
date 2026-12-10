# 生产 registry 磁盘治理：孤儿 manifest revision 清理（缺口 7）

> 日期：2026-12-10　分支：`ops/registry-keep-n`　基线：`origin/master` = `a7ac2766`（#1103 合并点）
> 状态：代码 + 隔离回归已就绪；**生产 apply 未执行（不可逆，待授权）**

## 一、为什么要做这件事（不是拍脑袋，是量出来的）

生产磁盘长期在 74–80% 徘徊，`disk-watchdog` 的「registry blob ≤ 3000MB」红线余量一度只剩 **98MB**，
且 master 上已有一次真实的 `Disk Watchdog failure`（schedule run `48472894861`）。

第一直觉是「registry 没开 GC ⇒ 跑一次 GC 就能回收」。**回代码核实后这个前提是错的**：

| 核实项 | 事实 |
|---|---|
| `delete.enabled` | **早就开了**（2026-11-05 改的，config.yml 里明写） |
| GC 是否真的回收过 | 从未：历史日志每次都是 `729 blobs marked, **0 blobs and 0 manifests eligible for deletion**` |
| 磁盘治理机制 | `disk-guard.sh` 早已内置 `prune_registry_tags()`（删 tag + plain GC），且每 2 小时跑一次 |

⚠️ 但机制**一直在空转**：日志里连续几十次都是「删除 **0** 个旧 tag」—— 因为
`KEEP_REGISTRY_TAGS=15` 而 tag 数恰好也是 15 ⇒ 永远删不到超额的 ⇒ 从来没制造过孤儿。
于是 blob 只增不减：每个 pi-runtime 版本独占 ~42–48MB，132→15 那次清理后稳态就停在 **2.9GB**。

## 二、真正的根因：僵尸 manifest revision 钉住了 blob

registry 的 GC 语义：**只删 blob，不删 manifest revision**；而 revision 存在 ⇒ 它引用的 layers 被标记为「保留」。

2026-11-05 之前的磁盘治理是「直接删 tag 目录」绕过 DELETE API ⇒ tag link 没了、**revision 还在**
⇒ 僵尸 revision 持续累积 ⇒ 它们钉住的 blob 永远回收不了。

**实测（2026-12-10，生产只读统计）**：

```
tag 数 = 15
revision 目录 = 341  →  其中有 link 的真 revision = 153  （188 个是 link 已删的空目录）
真孤儿 revision（无 tag 指向 ∧ 不被存活 index 引用）= 108 个
它们钉住的 blob = 450 个，其中**不被存活集合引用** = 2284.9 MB（= blobs 目录 2899MB 的 79%）
不被任何 revision 引用却仍在磁盘的 = 291 个 / 0.8 MB   ← 几乎为 0，故 GC 永远报「0 eligible」
存活集合（15 tag + 30 子 manifest）= 111 blob / 613.5 MB  ← 永不回收
```

⇒ **降 keep-N 是治标**：实测 keep 15→8 只能回收 ~256MB（每个 tag 独占层只有 ~42MB，
大头是共享 base 层），而治本能回收 **2.28GB**。
⇒ 且 keep-N 从 15 降到 8 会**缩短 runtime 回退窗口**（15 个 ≈ 1~2 周 ⇒ 8 个 ≈ 3~5 天）⇒ 纯亏。
⇒ **决策：keep-N 保持 15 不动**，只做孤儿清理 ⇒ 清完后稳态 613.5MB，对 3000MB 红线余量 2.4GB。

## 三、方案与三条保护

新增 `deploy/prune-orphan-registry-revisions.py`（可独立调用的清理器）+ 在
`deploy/disk-guard.sh` 里接入 `prune_orphan_registry_revisions()`。

候选判定 = 「**无 tag 指向**」∧「**不被任何存活 manifest 引用**」∧「**mtime 早于 1 小时**」。

| 保护 | 为什么必需 |
|---|---|
| ① 无 tag 指向 | `tags/list` 不返回它们 ⇒ 发布/回退的「tag 是否已存在」preflight 看不见 ⇒ 对任何工作流零功能影响 |
| ② 不被存活 manifest 引用 | 存活集合 = tag 直指的 index ∪ 这些 index 的子 manifest（子 manifest 自己没 tag，但被 index 引用，删了会破坏还能拉取的镜像） |
| ③ mtime 早于 1 小时 | 多架构 `docker push` 是「先 PUT 子 manifest（此时还没 tag）→ 再 PUT index（才建 tag）」⇒ 扫描撞上这个**秒级**窗口会误删、让 push 失败 |

另加两条工程约束：
- **先备份**：apply 前把候选 manifest 本体 + digest 清单备份到 `/data/pi-registry-orphan-backup-<ts>/`
  （DELETE by digest 会连 manifest 本体一起删 ⇒ 删错时层不可逆，但 manifest 本体可手工恢复）；
- **可回收量门槛**（默认 256MB）：低于门槛就**不停 registry** ⇒ 平时零打扰。

⚠️ **回收量门槛之外还要求它不受水位门槛限制**：`prune_registry_tags` 挂在 `avail < 10GB` 分支里，
而实测 avail 11.2GB（**未告警**）时 blob 已贴死红线 ⇒ 挂在水位门槛下等于「等磁盘告警了才回收」。
⇒ 新函数放在水位门槛**之外**，每次 disk-guard 都跑（但有回收量门槛 ⇒ 平时空转）。

## 四、判据：隔离复现测试（`deploy/test-registry-orphan-gc.sh`）

这个清理在生产上**不可逆** ⇒ 必须先在**完全隔离**的 registry 上把整条链路跑通：
独立容器 / 独立端口 / 独立数据目录，**不碰生产 registry**。

造场景（**与生产的成因完全一致**，不是臆造）：
1. 用同一个本地基础镜像 `docker build` 两个变体（各加一个 4MB 独占层 ⇒ 两版层不同，
   否则共享全部 blob、回收不到任何东西、断言会假失败）；
2. `docker push` 两个版本；
3. ⭐ **直接删 tag 目录**（绕过 DELETE API）⇒ 制造僵尸 revision —— 这正是 2026-11-05 之前生产上的真实脏做法。

四条判据：

| 判据 | 断言 |
|---|---|
| 1 plan | 认出候选并算出可回收量（候选数**不写死**：一次 push 会留下 index+manifest+attestation 共 3 个 revision） |
| 2 min-age 保护 | `--min-age-sec 3600` 时刚写入的候选**不被选中** |
| 3 apply | 备份生成、DELETE 全成功（`DELETE_FAILED=0`）、存活版本 manifest 仍 200 |
| 4 plain GC | revision link 数下降、**v2 独占层全部回收**、**v1 的层零缺失**、v1 仍可拉取 |

⭐ 该测试已接入 CI（`registry-orphan-gc` job）⇒ 「不误伤」持续可验，不靠人记得跑。

### 测试过程中实测踩到的三个坑（都已写进脚本注释）

1. **registry 挂 config.yml 会导致监听随机端口**：`registry:2` 的 entrypoint 会**生成**
   `/etc/docker/registry/config.yml` ⇒ 挂只读文件会与它打架；且 config 缺 `http.addr` 时
   registry 会监听随机端口（日志 `listening on [::]:42197`）⇒ 端口映射失效。
   ⇒ 改用环境变量（`REGISTRY_HTTP_ADDR` / `REGISTRY_STORAGE_DELETE_ENABLED` / ...）。
2. **Accept 头不全 ⇒ 假 404**：docker push 产出的是 **OCI index**，只用 v2 manifest 的
   Accept 头去取 ⇒ registry 返回 404「OCI index found, but accept header does not support OCI indexes」
   ⇒ **会被误读成「清理把存活镜像删了」**。（生产 15 个 pi-runtime tag 也全是 OCI index，同一个坑。）
3. **数目录 ≠ 数 revision**：registry 的 DELETE 会删掉 revision 的 **link 文件**但**留下空目录**
   ⇒ 数目录会误判「revision 没被清理」⇒ 必须数 link 文件。

## 五、生产只读 plan（apply 前的确认，未改动任何数据）

```
CANDIDATES=108
RECLAIM_BYTES=2395921427
RECLAIM_MB=2284
```

⭐ 预期效果：registry blob 2899MB → ~613MB ⇒ 生产磁盘从 ~9.2GB/78% 回到 **~11.5GB/71%**，
且 keep-N 保持 15（runtime 回退窗口不变）。

## 六、⚠️ 未闭环（不得当已闭环）

- **生产 apply 未执行**：DELETE by digest + GC 回收**不可逆**（层被回收后找不回）⇒ 需单独授权后再跑。
- 本函数**不清理 188 个空目录残留**（体积仅几百 KB，无害；且清理它们属于 registry 内部结构操作，风险大于收益）。
- 与 `runtime-deploy` 并发时存在秒级窗口：GC 期间 registry 停机，若恰好有 push 会失败
  （push 幂等，可重试；且 min-age 保护只覆盖「删除候选」，不覆盖「停 registry 的窗口」）。
- **未验证 CI 上该 job 是否通过**（本机无 docker daemon；已在生产上用等价环境跑通全绿）。

## 七、为什么代码要独立成脚本而不是塞进 shell heredoc

`disk-guard.sh` 里内嵌 python heredoc ⇒ **无法被单测覆盖**，且逻辑与测试会各写一份、必然漂移。
独立成 `deploy/prune-orphan-registry-revisions.py` 后：
判据与实现**同源**（隔离测试跑的就是生产要跑的那份脚本），
且 disk-guard 通过 `ORPHAN_PRUNER` 路径链解析（`/opt/lnkpi/deploy/` 优先，回落脚本同目录）⇒
不需要改部署流水线的 install 行（生产 `/opt/lnkpi` 是整仓 tar 同步的部署目录，脚本一定在）。
