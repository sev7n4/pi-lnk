import { describe, expect, it } from "vitest";
import {
  AXIS_SIDES, SHOT_SIZES, SCREEN_DIRECTIONS,
  parseAssetNodeData, parseMaterialMeta,
} from "./assetContract.js";

describe("AssetNodeData", () => {
  it("合法形态：全字段通过并归一化", () => {
    const r = parseAssetNodeData({
      assetId: "char-hero", contentHash: "a".repeat(64), version: 3,
      pinnedVersion: 2, derivedFrom: "char-hero", stale: false,
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.version).toBe(3);
  });
  it("空 data 也合法（字段全可选，不破坏既有节点）", () => {
    expect(parseAssetNodeData({}).ok).toBe(true);
  });
  it("未知键 fail-closed：拒绝并回执合法键清单", () => {
    const r = parseAssetNodeData({ assetId: "x", note: "自由文本" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.allowedKeys).toContain("assetId");
  });
  it("负例 fixture（spec §8.2-8）：类型非法 ⇒ 拒绝", () => {
    expect(parseAssetNodeData({ version: "v3" }).ok).toBe(false);
    expect(parseAssetNodeData({ stale: "no" }).ok).toBe(false);
    expect(parseAssetNodeData({ derivedFrom: 42 }).ok).toBe(false);
  });
});

describe("MaterialMeta", () => {
  it("null / 空串 ⇒ ok 空对象（既有数据零迁移成本）", () => {
    expect(parseMaterialMeta(null).ok).toBe(true);
    expect(parseMaterialMeta("").ok).toBe(true);
  });
  it("权威维度闭集：face/firstFrame/lastFrame/scene/prop 之外的键拒绝", () => {
    const bad = JSON.stringify({ authority: { costume: { level: "primary" } } });
    expect(parseMaterialMeta(bad).ok).toBe(false);
    const good = JSON.stringify({ authority: { face: { level: "primary", pinnedVersion: 2 } } });
    expect(parseMaterialMeta(good).ok).toBe(true);
  });
  it("authority.level 闭集 primary|fallback，非法值拒绝", () => {
    const bad = JSON.stringify({ authority: { face: { level: "best" } } });
    expect(parseMaterialMeta(bad).ok).toBe(false);
  });
  it("authority.pinnedVersionId：非空字符串版本 id 解析通过", () => {
    const r = parseMaterialMeta(JSON.stringify({
      authority: { face: { level: "primary", pinnedVersionId: "ver-uuid" } },
    }));
    expect(r).toEqual({
      ok: true,
      value: { authority: { face: { level: "primary", pinnedVersionId: "ver-uuid" } } },
    });
  });
  it("authority.pinnedVersionId：空串拒绝并指向该字段", () => {
    const r = parseMaterialMeta(JSON.stringify({
      authority: { face: { level: "primary", pinnedVersionId: "" } },
    }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/^authority\.face\.pinnedVersionId:/);
  });
  it("authority.pinnedVersionId：非字符串拒绝并指向该字段", () => {
    const r = parseMaterialMeta(JSON.stringify({
      authority: { face: { level: "primary", pinnedVersionId: 123 } },
    }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/^authority\.face\.pinnedVersionId:/);
  });
  it("authority.pinnedVersion：旧 int 钉版仍解析通过（deprecated 不删）", () => {
    const r = parseMaterialMeta(JSON.stringify({
      authority: { face: { level: "primary", pinnedVersion: 2 } },
    }));
    expect(r).toEqual({
      ok: true,
      value: { authority: { face: { level: "primary", pinnedVersion: 2 } } },
    });
  });
  it("P1：真实 metadata（诊断键）不再被 strict parser 全盘拒收，且只摘取 authority", () => {
    const real = JSON.stringify({
      model: "agnes-2.5-flash",
      chargedPoints: 12,
      referenceImages: ["https://x/1.png"],
      mediaInfo: { width: 1280, height: 720 },
      authority: { face: { level: "primary", pinnedVersion: 3 } },
    });
    const r = parseMaterialMeta(real);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value).toEqual({ authority: { face: { level: "primary", pinnedVersion: 3 } } });
      expect("model" in r.value).toBe(false);
    }
  });
  it("P1：诊断键存在但 authority 非法仍拒绝（放行未知键 ≠ 放宽语义门）", () => {
    const bad = JSON.stringify({ model: "m", authority: { face: { level: "best" } } });
    expect(parseMaterialMeta(bad).ok).toBe(false);
  });
});

describe("枚举闭集", () => {
  it("三组枚举与 spec §7 一致且为 const 元组", () => {
    expect(AXIS_SIDES).toEqual(["left", "right"]);
    expect(SCREEN_DIRECTIONS).toEqual(["in", "out", "neutral"]);
    expect(SHOT_SIZES).toEqual(["wide", "medium", "close", "insert"]);
  });
});
