#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# 隔离复现测试：registry 孤儿 manifest revision 清理（缺口 7）
#
# 为什么需要这个测试（决策背景）：
#   生产实测：15 个 tag / 341 个 revision，其中 326 个无 tag 指向，钉住
#   764 个 blob / 2898MB ⇒ GC 每 2 小时都跑却每次「0 blobs eligible」。
#   治本动作是「DELETE by digest 删僵尸 revision → plain GC 回收 blob」。
#   这个动作在生产上**不可逆**（DELETE 会连 manifest 本体一起删），
#   所以必须先在一个**完全隔离的** registry 上把整条链路跑通：
#   造一个「有 tag 的存活版本」+ 一个「无 tag 的僵尸版本」⇒ 跑清理 ⇒
#   断言「存活版本完好（manifest 200 + 层仍在）」且「僵尸层被回收（体积下降）」。
#
# ⛔ 本脚本**不碰生产 registry**：独立容器、独立数据目录、独立端口。
# 用法：bash deploy/test-registry-orphan-gc.sh
# 退出码：0 = 全部断言通过；非 0 = 至少一条断言失败。
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

PORT="${TEST_REG_PORT:-5111}"
REPO="${TEST_REG_REPO:-testrepo}"
CN="reg-orphan-test-$$"
DATA="$(mktemp -d)"
PRUNER="$(cd "$(dirname "$0")" && pwd)/prune-orphan-registry-revisions.py"
BASE="http://127.0.0.1:${PORT}"

fatal() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "  ok - $*"; }

cleanup() {
  docker rm -f "$CN" >/dev/null 2>&1 || true
  # ⚠️ 清理本脚本产生的**镜像**：registry 数据目录删了，但镜像还留在 docker 里。
  #    本脚本每次 build+push 出 `127.0.0.1:<port>/<repo>:{v1,v2}` 两个镜像，
  #    cleanup 原来只删容器与数据目录 ⇒ **每次运行都泄漏一批镜像**
  #    （2026-12-12 实测：7 次运行在 CVM 上留下 14 个 testrepo 镜像 / ~212MB，
  #    与 CVM 根分区长期低于 10GB 清理线直接相关）。
  #    `testrepo` 是本脚本专用仓库名 ⇒ 按前缀清是安全的。
  # ⚠️ 清理失败必须完全不影响退出码（同下面的理由）。
  docker images --format '{{.Repository}}:{{.Tag}}' 2>/dev/null \
    | grep -E "^127\.0\.0\.1:[0-9]+/${REPO}:" \
    | while IFS= read -r img; do
        [ -z "$img" ] && continue
        docker rmi -f "$img" >/dev/null 2>&1 || true
      done
  # ⚠️ 容器以 root 写入 registry 数据 ⇒ 宿主普通用户（CI runner）**删不掉**
  #    （rm: Permission denied）。而 `set -e` 下 cleanup 返回非 0 ⇒
  #    **整个 job 会被判失败**，哪怕测试主体全过（CI 上就是这样炸的）。
  # ⇒ 清理失败必须完全不影响退出码。
  chmod -R u+w "$DATA" 2>/dev/null || true
  rm -rf "$DATA" 2>/dev/null || true
  return 0
}
trap cleanup EXIT

[ -f "$PRUNER" ] || fatal "找不到 $PRUNER"
command -v docker >/dev/null 2>&1 || { echo "SKIP: 无 docker"; exit 0; }
command -v curl >/dev/null 2>&1 || fatal "无 curl"
command -v python3 >/dev/null 2>&1 || fatal "无 python3"

# ── 准备：registry 必须开 delete（registry:2 默认关闭）─────────────────────
# ⚠️ 用**环境变量**而不是挂 config.yml：
#   registry:2 的 entrypoint 会**生成** /etc/docker/registry/config.yml ⇒ 挂只读
#   文件会与 entrypoint 打架；而且 config 里一旦缺 `http.addr`，registry 会
#   监听**随机端口**（实测日志 "listening on [::]:42197"）⇒ 端口映射失效。
#   环境变量由 entrypoint 正常生成完整配置，两个坑都避开。
echo "== 启动隔离 registry（$CN, 端口 ${PORT}）=="
docker run -d --name "$CN" -p "127.0.0.1:${PORT}:5000" \
  -v "$DATA/data:/var/lib/registry" \
  -e REGISTRY_STORAGE_DELETE_ENABLED=true \
  -e REGISTRY_STORAGE_FILESYSTEM_ROOTDIRECTORY=/var/lib/registry \
  -e REGISTRY_HTTP_ADDR=:5000 \
  registry:2 >/dev/null

for _ in $(seq 1 30); do
  curl -fsS -m 2 -o /dev/null "${BASE}/v2/" 2>/dev/null && break
  sleep 1
done
if ! curl -fsS -m 2 -o /dev/null "${BASE}/v2/"; then
  # 就绪失败必须可诊断：把容器日志打出来（否则只能看到一句 404）
  echo "--- registry 容器日志 ---" >&2
  docker logs "$CN" 2>&1 | tail -20 >&2
  echo "--- 容器状态 ---" >&2
  docker ps -a --filter "name=$CN" --format '{{.Names}}|{{.Status}}|{{.Ports}}' >&2
  fatal "registry 未就绪"
fi

# ── 造数据 ────────────────────────────────────────────────────────────────
# ⭐ 用 **docker build + push** 造真实镜像，而不是手搓 HTTP PUT：
#   手搓 PUT blob 在 registry 2.8 上会踩 upload 会话校验（404，与
#   http.secret 随机生成的 upload 签名有关）⇒ 测的是 registry 的 upload
#   语义，不是我们要验的「僵尸 revision 回收」语义。
#   docker push 走真实发布路径 ⇒ 更接近生产。
#
# ⭐ 两个版本必须**层不同**，否则它们共享全部 blob ⇒ 删掉其中一个的
#   revision 也回收不到任何空间，断言会假失败。⇒ 用同一个本地基础镜像
#   各加一个不同的文件层（无网络）。
echo "== 造两个版本：v1(有 tag，存活) + v2(随后删 tag 目录 => 僵尸) =="
SRC_IMAGE="registry:2"
docker image inspect "$SRC_IMAGE" >/dev/null 2>&1 || fatal "本地无 $SRC_IMAGE 镜像（无法造数据）"

build_variant() {
  local tag="$1" marker="$2"
  mkdir -p "$DATA/ctx"
  # marker 层做成 4MB 随机数据 ⇒ 回收量可观测（几 KB 的层看不出「回收」）
  printf 'FROM %s\nRUN head -c 4194304 /dev/urandom > /tmp/variant-marker-%s\n' "$SRC_IMAGE" "$marker" >"$DATA/ctx/Dockerfile"
  # ⚠️ **不要用 `docker build -q`**：GitHub runner 上 `docker build` 走 buildx
  #   （DOCKER_BUILDKIT=1），而 buildx **不支持 -q** ⇒ 直接参数报错退出。
  #   经典 builder 支持 -q ⇒ 两者都兼容的写法是「不用 -q，只重定向输出」。
  docker build -t "127.0.0.1:${PORT}/${REPO}:${tag}" "$DATA/ctx" >/dev/null 2>&1
}
build_variant v1 one
build_variant v2 two
docker push -q "127.0.0.1:${PORT}/${REPO}:v1" >/dev/null
docker push -q "127.0.0.1:${PORT}/${REPO}:v2" >/dev/null

TAGS_JSON=$(curl -fsS "${BASE}/v2/${REPO}/tags/list")
echo "  push 后 tags/list = ${TAGS_JSON}"
echo "$TAGS_JSON" | grep -q '"v1"' || fatal "v1 tag 没建起来"

V2_DIR="$DATA/data/docker/registry/v2"
# 在删 tag **之前**记下两个版本各自的层 => 后面能算出「v2 独占层」并精确断言它被回收。
python3 - "$V2_DIR" "$REPO" >"$DATA/layers.json" <<'LAYER_PY'
import json, os, sys
v2, repo = sys.argv[1], sys.argv[2]
tdir = os.path.join(v2, "repositories", repo, "_manifests", "tags")


def bp(dig):
    h = dig.split(":")[1]
    return os.path.join(v2, "blobs/sha256", h[:2], h, "data")


def layers_of(tag):
    link = os.path.join(tdir, tag, "current", "link")
    dig = open(link).read().strip()
    m = json.load(open(bp(dig)))
    subs = [x["digest"] for x in (m.get("manifests") or [])] or [dig]
    out = set()
    for d in subs:
        sm = json.load(open(bp(d)))
        for l in sm.get("layers", []):
            out.add(l["digest"])
    return out


v1 = layers_of("v1")
v2 = layers_of("v2")
print(json.dumps({"v1": sorted(v1), "v2": sorted(v2), "v2_only": sorted(v2 - v1)}))
LAYER_PY
V2_ONLY_COUNT=$(python3 -c "import json;print(len(json.load(open('$DATA/layers.json'))['v2_only']))")
[ "${V2_ONLY_COUNT:-0}" -ge 1 ] || fatal "两个版本的层应不同（v2 独占层数=${V2_ONLY_COUNT:-0}）"

# ⭐ 关键：制造「僵尸 revision」——**直接删 tag 目录**（绕过 DELETE API）。
#   这正是 2026-11-05 之前生产上的真实脏做法（disk-guard 注释里记着
#   「否则磁盘治理只能『删 tag 目录』这种绕过 API 的脏做法」）⇒
#   测的成因与生产上 326 个僵尸 revision 的成因**完全一致**，不是臆造场景。
# ⚠️ 必须用**容器内的 root** 去删：registry 容器以 root 运行 ⇒ tag 目录属 root
#    ⇒ CI runner（普通用户）直接 rm 会 "Permission denied" ⇒ set -e 直接退出 1。
#    （生产上 disk-guard 以 root 跑所以不暴露 —— 这就是「CI 才能抓到」的典型。）
#    用容器内路径（rootdirectory=/var/lib/registry ⇒ 数据在 /var/lib/registry/docker/registry/v2）。
docker exec -u 0 "$CN" rm -rf "/var/lib/registry/docker/registry/v2/repositories/${REPO}/_manifests/tags/v2"
if [ -e "${V2_DIR}/repositories/${REPO}/_manifests/tags/v2" ]; then
  fatal "tag 目录 v2 未被删除（权限或路径问题）"
fi
echo "  已删 tag 目录 v2（模拟绕过 API 的脏删除）=> v2 的 revision 变孤儿"

sleep 1
# ⚠️ 数 **link 文件**而不是目录：registry 的 DELETE 会删掉 revision 的 link
#    文件但**留下空目录** ⇒ 数目录会误判「revision 没被清理」。
count_revs() {
  find "$V2_DIR/repositories/${REPO}/_manifests/revisions/sha256" -name link -type f 2>/dev/null | wc -l | tr -d ' '
}
REV_COUNT_BEFORE=$(count_revs)
BLOB_BYTES_BEFORE=$(du -sk "$V2_DIR/blobs" | cut -f1)
echo "  revision 数=$REV_COUNT_BEFORE  blobs=${BLOB_BYTES_BEFORE}KB  v2独占层=${V2_ONLY_COUNT}个"
TAGS_AFTER=$(curl -fsS "${BASE}/v2/${REPO}/tags/list")
echo "  删 tag 目录后 tags/list = ${TAGS_AFTER}"
echo "$TAGS_AFTER" | grep -q '"v1"' || fatal "v1 应仍在 tags/list"
if echo "$TAGS_AFTER" | grep -q '"v2"'; then
  fatal "v2 已从 tags/list 消失（说明 registry 自己清理了，不构成僵尸）"
fi

# ── 判据 1：plan 必须只认出「无 tag」的那个候选，且算得出可回收量 ──────────
echo "== 判据 1：plan 模式 =="
PLAN_OUT=$(python3 "$PRUNER" --mode plan --v2-dir "$V2_DIR" --repo "$REPO" \
  --base "$BASE" --min-age-sec 0)
echo "$PLAN_OUT" | sed 's/^/  /'
CAND=$(echo "$PLAN_OUT" | sed -n 's/^CANDIDATES=//p')
RECLAIM_MB=$(echo "$PLAN_OUT" | sed -n 's/^RECLAIM_MB=//p')
# ⚠️ 候选数**不能写死成 1**：docker push 一个镜像会留下 index + manifest +
#   attestation manifest 共 3 个 revision，它们**全都**无 tag 指向 ⇒ 全是候选。
#   写死 1 会让测试在真实 push 形态下假失败（这正是第一版断言的错）。
[ "${CAND:-0}" -ge 1 ] || fatal "plan 至少应认出 1 个候选（实际 ${CAND:-0}）"
[ "${RECLAIM_MB:-0}" -ge 3 ] || fatal "plan 应算出 ≥3MB 可回收（实际 ${RECLAIM_MB:-0}MB）"
ok "plan 认出 ${CAND} 个孤儿候选，可回收 ${RECLAIM_MB}MB"

# ── 判据 2：min-age 保护 —— 刚写入的候选不能被选中 ────────────────────────
echo "== 判据 2：min-age 保护（排除正在 push 的中间态）=="
PLAN_AGED=$(python3 "$PRUNER" --mode plan --v2-dir "$V2_DIR" --repo "$REPO" \
  --base "$BASE" --min-age-sec 3600)
CAND_AGED=$(echo "$PLAN_AGED" | sed -n 's/^CANDIDATES=//p')
[ "$CAND_AGED" = "0" ] || fatal "min-age=3600 时不应选中刚写入的候选（实际 ${CAND_AGED}）"
ok "min-age 门槛生效（3600s 时候选数=0）"

# ── 判据 3：apply ⇒ 备份 + DELETE 成功，存活镜像完好 ──────────────────────
echo "== 判据 3：apply 备份 + DELETE =="
BKDIR="$DATA/backup"
APPLY_OUT=$(python3 "$PRUNER" --mode apply --v2-dir "$V2_DIR" --repo "$REPO" \
  --base "$BASE" --min-age-sec 0 --backup-dir "$BKDIR")
echo "$APPLY_OUT" | sed 's/^/  /'
DELETED=$(echo "$APPLY_OUT" | sed -n 's/^DELETED=//p')
DELETE_FAILED=$(echo "$APPLY_OUT" | sed -n 's/^DELETE_FAILED=//p')
[ "${DELETED:-0}" -ge 1 ] || fatal "应至少删除 1 个孤儿 revision（实际 ${DELETED:-0}）"
[ "$DELETE_FAILED" = "0" ] || fatal "删除不应失败（实际失败 ${DELETE_FAILED}）"
[ -s "$BKDIR/digests.txt" ] || fatal "备份清单缺失"
ok "孤儿 revision 已删除，备份清单已生成"

# ⚠️ Accept 头必须**完整**（含 OCI index 类型）：docker push 产出的是 OCI index，
#    只给 v2 manifest 类型 ⇒ registry 返回 404 "OCI index found, but accept header
#    does not support OCI indexes" ⇒ 会被误读成「清理把存活镜像删了」。
#    （生产上 15 个 pi-runtime tag 也全是 OCI index，同一个坑。）
# 存活版本 v1 的 manifest 仍可拉取
CODE=$(curl -s -o /dev/null -w '%{http_code}' \
  -H "Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json" \
  "${BASE}/v2/${REPO}/manifests/v1")
[ "$CODE" = "200" ] || fatal "存活版本 v1 的 manifest 应仍 200（实际 ${CODE}）"
ok "存活版本 v1 的 manifest 仍 200"

# ── 判据 4：plain GC ⇒ 僵尸层被回收，存活层仍在 ──────────────────────────
echo "== 判据 4：plain GC 回收僵尸层 =="
docker stop "$CN" >/dev/null
docker run --rm --network none -v "$DATA/data:/var/lib/registry" \
  -e REGISTRY_STORAGE_DELETE_ENABLED=true \
  -e REGISTRY_STORAGE_FILESYSTEM_ROOTDIRECTORY=/var/lib/registry \
  -e REGISTRY_HTTP_ADDR=:5000 \
  --entrypoint /bin/registry registry:2 \
  garbage-collect /etc/docker/registry/config.yml 2>&1 | tail -2
docker start "$CN" >/dev/null
for _ in $(seq 1 30); do
  curl -fsS -m 2 -o /dev/null "${BASE}/v2/" 2>/dev/null && break
  sleep 1
done

BLOB_BYTES_AFTER=$(du -sk "$V2_DIR/blobs" | cut -f1)
REV_COUNT_AFTER=$(count_revs)
echo "  revision 数 $REV_COUNT_BEFORE → ${REV_COUNT_AFTER}；blobs ${BLOB_BYTES_BEFORE}KB → ${BLOB_BYTES_AFTER}KB"
[ "$REV_COUNT_AFTER" -lt "$REV_COUNT_BEFORE" ] || fatal "revision 数应下降（$REV_COUNT_BEFORE → ${REV_COUNT_AFTER}）"
# ⭐ 精确断言：**v2 独占的层必须被回收**（这才是「回收」的本质），
#   而 **v1 的层必须完好**（这才是「不误伤」的本质）。
python3 - "$V2_DIR" "$DATA/layers.json" <<'ASSERT_PY'
import json, os, sys
v2, lf = sys.argv[1], sys.argv[2]
data = json.load(open(lf))


def bp(dig):
    h = dig.split(":")[1]
    return os.path.join(v2, "blobs/sha256", h[:2], h, "data")


gone = [d for d in data["v2_only"] if not os.path.exists(bp(d))]
lost = [d for d in data["v1"] if not os.path.exists(bp(d))]
print("  v2 独占层 %d 个，已回收 %d 个；v1 层 %d 个，缺失 %d 个"
      % (len(data["v2_only"]), len(gone), len(data["v1"]), len(lost)))
if len(gone) != len(data["v2_only"]):
    sys.exit("FAIL: v2 独占层未被完全回收（还剩 %d 个）" % (len(data["v2_only"]) - len(gone)))
if lost:
    sys.exit("FAIL: v1 的层被误删 %d 个" % len(lost))
ASSERT_PY
ok "v2 独占层已回收、v1 层完好"

# 存活版本 v1 仍可拉取（GC 不能毁掉带 tag 的镜像）
CODE=$(curl -s -o /dev/null -w '%{http_code}' \
  -H "Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json" \
  "${BASE}/v2/${REPO}/manifests/v1")
[ "$CODE" = "200" ] || fatal "GC 后存活版本 v1 的 manifest 应仍 200（实际 ${CODE}）"
ok "GC 后存活版本 v1 仍可拉取"

# 僵尸的 revision 目录已消失
REV_DIR="$V2_DIR/repositories/${REPO}/_manifests/revisions/sha256"
if [ "$REV_COUNT_AFTER" -ge "$REV_COUNT_BEFORE" ]; then
  fatal "僵尸 revision 未被清理"
fi
ok "僵尸 revision 已被清理"

echo
echo "PASS: 全部断言通过（存活镜像完好 + 僵尸层可回收）"
