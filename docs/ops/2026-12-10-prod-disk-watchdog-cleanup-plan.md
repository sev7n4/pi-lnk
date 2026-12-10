# 生产磁盘水位告警 · 清理方案（待拍板）

日期：2026-12-10
状态：**只读取证已完成，清理动作待授权**
触发：Disk Watchdog run 48313792847（sha 96cd8fd1）failure；`disk-guard` 自愈已连续 4 轮释放 0B。

## 1. 现状事实（只读取证）

| 指标 | 实测 | 告警线 | 失败线 | 判定 |
|---|---|---|---|---|
| 根分区可用 | 6,656,500 KB ≈ **6.35 GiB** | 10,485,760 KB（10G） | 6,815,744 KB（6.5G） | **已破 WARN 线，且已破 FAIL 线** |
| 根分区使用率 | **84.1%** | 80% | 90% | 已破 WARN 线 |
| docker 镜像 | 11 个 / 13.76GB（7 active，12.09GB reclaimable 87%） | — | — | — |
| docker build cache | 101 条 / **8.545GB**（reclaimable 8.545GB） | — | — | — |
| containerd | **14G**（其中 overlayfs 快照 **12G / 267 个**） | — | — | — |
| containerd content blobs | 2289 个 / 1.7G | — | — | — |
| docker local volumes | 21 个 / 4.465GB（4 active） | — | — | — |
| `/root/lnkpi-db-backups` | 663MB / 5 份 | — | — | watchdog 阈值 4 份 |

## 2. 根因判定

### 2.1 为什么自愈无效

`/var/log/disk-guard.log` 末轮（2026-12-10 01:09:40）原文：

```
Untagged: lnkpi-api:e19bc5bf7ca4b7b8d06cef6c553ccc13672b6ab7
Deleted: sha256:6d132aaa8af93085a3d4cead08f7ded404ff2f193a4143e04483f221ac767c89
日常清理完成 avail=5907724KB
激进清理完成 avail=5907724KB     ← 与上一行完全相同 ⇒ 两轮清理释放 0B
ALERT: 可用 6682404KB 仍低于告警线
```

`/var/log/disk-guard.alert`：
```
2026-12-10 01:09:40 根分区可用空间仅 6682404KB（8388608KB 以下），已执行清理仍不足，需人工介入
```

⇒ **disk-guard 的清理集合已耗尽**（registry 无可删 tag、pi-runtime 无可删 blob、sessions 无可删目录、备份已保留 3 份）。
⇒ 占用主体**不在 disk-guard 的清理范围内**，必须人工介入。

### 2.2 占用主体（按量级）

1. **containerd overlayfs 快照 12G / 267 个** ← **最大头，且是根因**
   - k3s 只有 **5 个 pod**、**5 个镜像**（crictl images 实测）；
   - 267 个快照 ⇒ 历史 pod 重建 / rollout 的快照层未被 GC 回收；
   - 54 个快照 mtime > 30 天、54 个在 7–30 天区间 ⇒ 长期积压。
2. **docker build cache 8.545GB**（reclaimable 8.545GB）—— 本次与前几次部署的构建产物。
3. **docker 未引用镜像**（UNUSED，容器均未引用）：
   - `lnkpi-api:0df49fb5c959…`（1.94GB，上一版生产镜像）
   - `lnkpi-api:latest`（1.94GB，与 00228f1e 同层）
   - `127.0.0.1:5000/pi-runtime:96cd8fd1`（590MB）
   - `node:22-bookworm-slim`（325MB）
   - `free-multimodal-proxy-inferenceport-proxy:latest`（212MB，**注意：容器名 inferenceport-proxy 引用的是 `free-multimodal-proxy-inferenceport-proxy`（无 `:latest`），故 `:latest` tag 判定为 UNUSED —— 删除前需再确认**）
   - `prom/alertmanager:v0.27.0`（105MB）
4. **`/root/lnkpi-db-backups` 5 份 × 138MB = 663MB**（watchdog 阈值 4 份，disk-guard 保留 3 份 named backup + 2 份未在保留名单内）。
5. **`/root/pi-eval` 229MB**（评测产物）。
6. `/root/log-trash-20261209` 49MB（上轮已归档的日志）。

## 3. 清理方案（分档，逐档验证）

### 档位 A — 零风险，立即可做（预期回收 ≈ 10.5GB）

```bash
# A1. docker build cache（8.545GB，可重建）
docker builder prune -af

# A2. 未被任何容器引用的旧镜像（保留当前生产镜像 00228f1e 与 vt-worker 的 85d40021）
docker rmi 127.0.0.1:5000/pi-runtime:96cd8fd1 \
           lnkpi-api:0df49fb5c95951b4bfe0aa2d2f972c6b11ac8200 \
           node:22-bookworm-slim \
           prom/alertmanager:v0.27.0
# lnkpi-api:latest 不单独删（与当前 tag 同层，删 tag 不释放层，留待 A1 后由 GC 自然处理）
```

**不碰**：`lnkpi-api:00228f1e…`（当前生产）、`lnkpi-api:85d40021…`（vt-worker 在用）、
`lnkpi-segment:local` / `lnkpi-matting:local` / `prom/prometheus` / `registry:2`（均 IN-USE）。

### 档位 B — 需要判断（预期回收 ≈ 12G，最大头）

**containerd 快照 GC**。两条路径：

- **B1（推荐）：让 kubelet 自己 GC** —— 快照未被引用时应由 image GC 回收，但 267 个残留说明 GC 阈值配置或 GC 未生效。
  查 `kubeletconfig` 的 `imageGCHighThreshold/imageGCLowThreshold`（本次实测 grep 无输出 ⇒ **该配置未显式设置，走默认值**，
  默认 High=85% / Low=80% —— 当前 84.1% **刚好卡在阈值下方** ⇒ GC 不触发，这解释了快照为何长期积压）。
  ⇒ **显式设置 `imageGCHighThreshold=70` / `imageGCLowThreshold=60`** 后重启 kubelet 触发 GC。
- **B2（更直接，风险更高）**：`crictl rmi --prune` 删未使用镜像，或 `systemctl restart k3s` 让 GC 全量跑。
  ⚠️ B2 会**中断 k3s 上的 pi-lnk-runtime pod**（8h 前刚起的那个）⇒ 需停机窗口。

⚠️ 磁盘可用**已跌破 kubelet 驱逐线（6.3G）**，此时若触发一次 pod 重启，kubelet 可能已无法腾出空间 ⇒
**建议先做档位 A（回收 ~10.5GB，把可用拉回 16G+），再做档位 B**。这个顺序不是偏好，是安全前提。

### 档位 C — 人工判断项（预期回收 ≈ 0.9GB）

- `/root/lnkpi-db-backups`：5 份 → 保留最近 3 份（watchdog 阈值 4，disk-guard 保留 3），
  建议删 `lnkpi.db.before-cost-rate-switch-20261116-1252.db`、`lnkpi.db.before-p2a-retest-20261116-1240.db`（均为 11-16 的旧档）。
  ⚠️ **数据库备份属重要资产，删除前须确认保留策略**；本轮**建议不动**，仅报告。
- `/root/pi-eval` 229MB、`/root/log-trash-20261209` 49MB：可留可清，影响很小。

## 4. 执行纪律

1. 本方案**只出清单，不自动执行** ⇒ 生产破坏性操作须显式授权。
2. 执行前**再次取证**（磁盘可能已被 disk-guard 变化）：
   `df --output=avail -k /`、`docker system df`、`du -sh /var/lib/containerd/*`。
3. 每档执行后**立即复验** `df` 并确认 `lnkpi-api` 容器仍 healthy、health 端点 200。
4. **不动**：生产数据库 `/app/apps/server/data/lnkpi.db`、当前生产镜像、registry 内 15 个 tag、sessions PVC。
5. 若档位 A 执行后可用仍 < 10G，再评估档位 B（需停机窗口 ⇒ 单独授权）。

## 5. 待拍板事项

1. 是否授权**档位 A**（零风险，回收 ~10.5GB）？
2. 档位 B 走 **B1（改 kubelet GC 阈值 + 重启 kubelet）** 还是 **B2（crictl prune / 重启 k3s，需停机）**？
   若先做 A，则 B 的紧急度下降，可延后到有停机窗口时做。
3. 档位 C 的 DB 备份保留策略（几份）？
