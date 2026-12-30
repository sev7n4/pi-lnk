#!/usr/bin/env python3
"""生产取证 E2E：角色卡锁定边（PR #1191）在真实生产环境跑通全链路。

链路：登录 → 建角色卡(真实 designed 音色) → 建画布 → 写入角色卡节点 + 锁定边
      → 建绑定(带 edgeId/sourceNodeId) → 读 session-bindings 事实 → 回读校验。

用法：python3 deploy/prod-character-card-lock-verify.py
输出：SESSION_ID=... 供截图步骤使用。
"""

from __future__ import annotations

import json
import os
import sys
import time
from typing import Any
from urllib.request import Request, urlopen

BASE = os.environ.get("BASE_URL", "http://119.29.173.89:8888").rstrip("/")
API = f"{BASE}/api"
PHONE = os.environ.get("PHONE", "17279698608")
CODE = os.environ.get("CODE", "123456")
VOICE_PROFILE = os.environ.get("VOICE_PROFILE", "lnk-probe-my8x9w23")

PASS = FAIL = 0


def record(case: str, ok: bool, detail: str = "") -> None:
    global PASS, FAIL
    if ok:
        PASS += 1
        print(f"✅ PASS  {case}" + (f"  :: {detail}" if detail else ""))
    else:
        FAIL += 1
        print(f"❌ FAIL  {case}" + (f"  :: {detail}" if detail else ""))


def http(method: str, path: str, body: Any = None, token: str | None = None) -> Any:
    data = json.dumps(body).encode() if body is not None else None
    req = Request(API + path, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    with urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode())


def main() -> int:
    # ① 登录
    try:
        tok = http("POST", "/auth/login", {"phone": PHONE, "code": CODE})["data"]["token"]
        record("① 登录拿到 JWT", bool(tok))
    except Exception as e:  # noqa: BLE001
        record("① 登录拿到 JWT", False, str(e))
        print("VERDICT HAS_FAILURE")
        return 1

    stamp = int(time.time())
    card_name = f"锁定取证卡-{stamp}"

    # ② 建角色卡（真实音色归属校验会过：designed 源不需要 refUrl 留痕）
    try:
        created = http("POST", "/character-cards", {
            "name": card_name,
            "alias": "e2e",
            "snapshot": {
                "turnaroundUrl": f"https://picsum.photos/seed/lnkpi-cc-e2e-{stamp}/800/400",
                "turnaroundSource": {"source": "upload"},
                "anchorPhrase": "她站在窗前侧身回头,茶褐色齐耳短发,左眼下泪痣,米色风衣,肩背旧帆布袋,走路时习惯把右手插在口袋里,语速偏慢尾音放轻,整体气质安静克制。",
                "immutableTraits": {"signature": ["左眼下泪痣", "茶褐色齐耳短发"], "palette": ["#C8B49B"]},
                "voiceProfileId": VOICE_PROFILE,
            },
        }, tok)["data"]
        # create 返回 {cardId, versionId, versionNo}；再拉一次完整视图拿版本详情
        card = http("GET", f"/character-cards/{created['cardId']}", None, tok)["data"]
        versions = card.get("versions") or []
        version = next((v for v in versions if v.get("id") == card.get("currentVersionId")), None) or (versions[0] if versions else {})
        record("② 建角色卡成功", bool(card.get("id")) and bool(version.get("id")), f"cardId={card.get('id')} versionId={version.get('id')} v{version.get('versionNo')}")
    except Exception as e:  # noqa: BLE001
        record("② 建角色卡成功", False, str(e))
        print("VERDICT HAS_FAILURE")
        return 1

    card_id = card["id"]
    version_id = version["id"]
    version_no = version.get("versionNo")

    # ③ 建画布
    try:
        session = http("POST", "/sessions", {"title": f"cc-lock-e2e-{stamp}"}, tok)["data"]
        session_id = session["id"]
        record("③ 建画布成功", bool(session_id), f"sessionId={session_id}")
    except Exception as e:  # noqa: BLE001
        record("③ 建画布成功", False, str(e))
        print("VERDICT HAS_FAILURE")
        return 1

    # ④ 写入角色卡节点 + 目标节点 + 锁定边
    #    ⚠️ 必须走 ops 通道 PATCH /sessions/:id/canvas（带 canvasData 的 PUT 已进入弃用期，不落库）
    cc_node_id = "cc-node-01"
    shot_node_id = "shot-01"
    edge_id = f"e-{cc_node_id}-{shot_node_id}"
    ops = [
        {
            "type": "add_node",
            "payload": {
                "id": cc_node_id,
                "nodeType": "characterCard",
                "position": {"x": 80, "y": 140},
                "data": {
                    "characterCardId": card_id,
                    "characterCardVersionId": version_id,
                    "versionNo": version_no,
                    "turnaroundUrl": version.get("turnaroundUrl"),
                    "voiceProfileId": version.get("voiceProfileId"),
                    "voiceRefUrl": version.get("voiceRefUrl"),
                    "anchorPhrase": version.get("anchorPhrase"),
                    "label": card_name,
                },
            },
        },
        {
            "type": "add_node",
            "payload": {
                "id": shot_node_id,
                "nodeType": "video",
                "position": {"x": 560, "y": 200},
                "data": {"label": "镜头 01", "prompt": "她转身,镜头推近"},
            },
        },
        {"type": "add_edge", "payload": {"id": edge_id, "source": cc_node_id, "target": shot_node_id}},
        {"type": "set_viewport", "payload": {"viewport": {"x": 40, "y": 60, "zoom": 0.75}}},
    ]
    try:
        applied = http("PATCH", f"/sessions/{session_id}/canvas", {"ops": ops}, tok)["data"]
        record("④ 画布写入角色卡节点 + 锁定边", applied.get("applied", 0) >= 3, f"applied={applied.get('applied')} edgeId={edge_id}")
    except Exception as e:  # noqa: BLE001
        record("④ 画布写入角色卡节点 + 锁定边", False, str(e))

    # ⑤ 建绑定（乙方案：绑定是 SSOT，边是视图）
    try:
        bound = http("POST", "/character-cards/bind", {
            "sessionId": session_id,
            "nodeId": shot_node_id,
            "slot": "primary",
            "cardVersionId": version_id,
            "sourceNodeId": cc_node_id,
            "edgeId": edge_id,
        }, tok)["data"]
        record("⑤ 建绑定成功（带 edgeId + sourceNodeId）", bool(bound.get("id")), json.dumps(bound, ensure_ascii=False)[:160])
    except Exception as e:  # noqa: BLE001
        record("⑤ 建绑定成功（带 edgeId + sourceNodeId）", False, str(e))

    # ⑥ 读会话绑定事实（前端锁定边 / 节点锁标记的数据源）
    try:
        facts = http("GET", f"/character-cards/session-bindings?sessionId={session_id}", None, tok)["data"]
        record("⑥ session-bindings 返回 1 条", len(facts) == 1, json.dumps(facts, ensure_ascii=False)[:260])
        if facts:
            f0 = facts[0]
            record("⑥1 edgeId 透传", f0.get("edgeId") == edge_id, f"edgeId={f0.get('edgeId')}")
            record("⑥2 sourceNodeId 透传", f0.get("sourceNodeId") == cc_node_id, f"sourceNodeId={f0.get('sourceNodeId')}")
            record("⑥3 stale=false（版本未落后）", f0.get("stale") is False, f"stale={f0.get('stale')}")
            record("⑥4 版本号对齐", f0.get("boundVersionNo") == version_no, f"bound={f0.get('boundVersionNo')} current={f0.get('currentVersionNo')}")
            record("⑥5 角色名可解析（节点锁标记 tooltip 需要）", bool(f0.get("cardName")), f"cardName={f0.get('cardName')}")
    except Exception as e:  # noqa: BLE001
        record("⑥ session-bindings 返回", False, str(e))

    # ⑦ 画布回读：节点与边都在
    try:
        got = http("GET", f"/sessions/{session_id}", None, tok)["data"]
        cd = got.get("canvasData") or {}
        nodes = cd.get("nodes") or []
        edges = cd.get("edges") or []
        record("⑦1 画布含 characterCard 节点", any(n.get("type") == "characterCard" for n in nodes), f"nodes={len(nodes)}")
        record("⑦2 画布含锁定边", any(e.get("id") == edge_id for e in edges), f"edges={len(edges)}")
    except Exception as e:  # noqa: BLE001
        record("⑦ 画布回读", False, str(e))

    print(f"\nSESSION_ID={session_id}")
    print(f"CARD_ID={card_id}")
    print(f"EDGE_ID={edge_id}")
    print(f"VERDICT {'ALL_PASS' if FAIL == 0 else 'HAS_FAILURE'} pass={PASS} fail={FAIL}")
    return 0 if FAIL == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
