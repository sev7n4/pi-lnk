# P0-skill 实施计划

> 状态：已实现（2027-01-01）；合并 / 部署（runtime-deploy，skill 随 pi-runtime 镜像发布）需单独授权

## M1 spec/plan + SKILL.md 0.8.0
1. 删付费卡点正文（D3 六处）+ 完播节奏替换；结构规范节加 references 指针；新增「写手协议（逐集）」小节；QA 闸门加 rubric 引用与「只观测不硬拦」声明；踩坑表「付费点过密」行改「钩子同型疲劳」；变更记录 0.8.0。
2. description / 数字档 / 既有断言句零改动。

## M2 references/ 九文件（E-1 模式：文件 + SKILL.md 内联要点）
method-short-drama / method-long-form / template-s2-outline / template-s3-episode / rubric-editor / rubric-script-doctor / rubric-continuity / rubric-compliance / rubric-produce。

## M3 门禁同步
`verify-drama-s3-layer.ts` → 0.8.0（版本 / references 存在性与关键标题 / 付费负向 / 写手协议与只观测声明 / 变异自检目标更新）。跑：s3-layer（含变异）+ length-profile + b-docs + verify-spec-figures。

## DoD
M1–M3 全绿；docs/README 登记；PR（合并与 runtime 部署需授权）。
