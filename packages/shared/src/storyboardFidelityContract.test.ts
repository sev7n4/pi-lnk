import { describe, expect, it } from 'vitest'
import {
  extractScriptDialogues,
  normalizeDialogueText,
  parseStoryboardRows,
  resolveEpisodeScriptForStoryboard,
  validateStoryboardFidelity,
} from './storyboardFidelityContract'

const HEADER =
  '| Shot ID | Beat | 景别 | 角度 | 主体 | 运动 | 时长 | Action | Blocking | Audio | 连续性锚点 |\n' +
  '|---|---|---|---|---|---|---|---|---|---|---|\n'

function row(overrides: Partial<Record<string, string>> = {}): string {
  const cells: Record<string, string> = {
    'Shot ID': 'V01·S01',
    Beat: '[0-4s] 建立冲突，揭示协议',
    景别: 'WS',
    角度: '平视',
    主体: '客厅与两人',
    运动: 'dolly 缓慢推近（揭示空间距离）',
    时长: '4s',
    Action: '林屿把协议拍到茶几上',
    Blocking: '江眠左、林屿右，180°轴线',
    Audio: '对白 林屿「冷静期第七天。孩子抚养权归我，你净身出户。签了。」',
    连续性锚点: '冷白顶光；协议正面朝上',
    ...overrides,
  }
  return '| ' + Object.keys(cells).map((k) => cells[k]).join(' | ') + ' |'
}

const SCRIPT_FORMATS = `# EP01 剧本 · 测试剧

**片长**：60–90 秒 | **字数**：约 180 字 | **情绪目标**：冲突锚定 → 绝境揭穿 → 首集钩子

## 场景 1 · 内景·客厅·日
- 林屿：「冷静期第七天。孩子抚养权归我，你净身出户。签了。」
- 江眠（画外，平静）：「我以为你会留后手。」

**林栩**：（抬头）13 层今天维修……门不该开。

**周廷深**（慢悠悠）：下一个，你爸那批"创意"的继承人——来。

**李林**：第三处——（声音低了一格）竞品C的方案，扉页没有署名。

**场景**：内景·提案评审室·白天
**时长**：约70秒
**黑屏，字幕**：某为之不为。
`

describe('extractScriptDialogues（剧本台词确定性提取）', () => {
  it('识别列表体 / 标准影视格式 / 前置与行内舞台提示，且排除元信息行', () => {
    const lines = extractScriptDialogues(SCRIPT_FORMATS)
    const pairs = lines.map((l) => [l.speaker, l.text])
    expect(pairs).toEqual([
      ['林屿', '冷静期第七天。孩子抚养权归我，你净身出户。签了。'],
      ['江眠', '我以为你会留后手。'],
      ['林栩', '13 层今天维修……门不该开。'],
      ['周廷深', '下一个，你爸那批"创意"的继承人——来。'],
      ['李林', '第三处——（声音低了一格）竞品C的方案，扉页没有署名。'],
    ])
  })

  it('场景标题 / 元信息键 / 含逗号的舞台提示行 不被误提为台词', () => {
    const lines = extractScriptDialogues(
      '# EP01 剧本\n**场景**：内景·客厅·白天\n**时长**：约70秒\n**黑屏，字幕**：某为之不为。\n切黑，留声：门锁「咔哒」一声没落下。\n- 尾钩白手套叠放动作：慢镜，约1.5秒\n',
    )
    expect(lines).toHaveLength(0)
  })

  it('「角色 + 动作：「台词」」复合行也能提出台词正文（视觉优先格式常见）', () => {
    const lines = extractScriptDialogues(
      '- 江眠起身，把协议往他面前一推：「签是签了。但这份，你拿得走吗？」\n',
    )
    expect(lines).toHaveLength(1)
    expect(lines[0]!.text).toBe('签是签了。但这份，你拿得走吗？')
  })

  it('正常化忽略标点/空白差异，但省略号截断仍判缺失', () => {
    const table =
      HEADER +
      row({
        Audio: '对白 林屿「冷静期第七天…签了」',
      })
    const v = validateStoryboardFidelity(table, {
      maxDuration: 12,
      scriptText: '- 林屿：「冷静期第七天。孩子抚养权归我，你净身出户。签了。」',
    })
    expect(v.ok).toBe(false)
    expect(v.dialogues.matched).toBe(0)
  })

  it('normalizeDialogueText 忽略空白/标点/括号舞台注（省略号截断仍会暴露）', () => {
    expect(normalizeDialogueText('（抬头）13 层今天维修……门不该开。')).toBe('13层今天维修门不该开')
    const full = '冷静期第七天。孩子抚养权归我，你净身出户。签了。'
    const truncated = '冷静期第七天…签了'
    expect(normalizeDialogueText(full).includes(normalizeDialogueText(truncated))).toBe(false)
  })
})

describe('validateStoryboardFidelity（L1 结构 + L2 台词 + L3 工艺项）', () => {
  const goodTable = HEADER + row()

  it('合规表 + 台词逐字进入 Audio ⇒ ok，零 error', () => {
    const v = validateStoryboardFidelity(goodTable, {
      maxDuration: 12,
      scriptText: '**林屿**（倨傲）：冷静期第七天。孩子抚养权归我，你净身出户。签了。',
    })
    expect(v.errors).toEqual([])
    expect(v.ok).toBe(true)
    expect(v.dialogues).toMatchObject({ total: 1, matched: 1 })
    expect(v.rows).toBe(1)
  })

  it('台词被省略号截断 / 缺失 ⇒ 报错并点名缺哪句（D1 核心）', () => {
    const table = HEADER + row({ Audio: '对白 林屿「冷静期第七天…签了」' })
    const v = validateStoryboardFidelity(table, {
      maxDuration: 12,
      scriptText:
        '**林屿**：冷静期第七天。孩子抚养权归我，你净身出户。签了。\n**江眠**：「急成这样？」',
    })
    expect(v.ok).toBe(false)
    expect(v.dialogues.total).toBe(2)
    expect(v.dialogues.matched).toBe(0)
    expect(v.errors.some((e) => e.includes('林屿') && e.includes('台词'))).toBe(true)
    expect(v.errors.some((e) => e.includes('江眠') && e.includes('急成这样'))).toBe(true)
  })

  it('台词出现在 Action / Blocking 但没有进入 Audio ⇒ 明确报「未进入 Audio 列」', () => {
    const table =
      HEADER +
      row({
        Action: '林屿说出 冷静期第七天。孩子抚养权归我，你净身出户。签了。',
        Audio: 'SFX 文件拍桌',
      })
    const v = validateStoryboardFidelity(table, {
      maxDuration: 12,
      scriptText: '林屿：冷静期第七天。孩子抚养权归我，你净身出户。签了。',
    })
    expect(v.ok).toBe(false)
    expect(v.errors.some((e) => e.includes('出现在其他列'))).toBe(true)
  })

  it('台词跨行分段进入多行 Audio（按序拼接）⇒ 通过', () => {
    const table =
      HEADER +
      row({
        'Shot ID': 'V01·S01',
        Audio: '对白 林屿「冷静期第七天。孩子抚养权归我，」',
      }) +
      '\n' +
      row({
        'Shot ID': 'V01·S02',
        Audio: '对白 林屿「你净身出户。签了。」',
        时长: '2s',
        Beat: '[0-2s] 林屿收尾施压',
      })
    const v = validateStoryboardFidelity(table, {
      maxDuration: 12,
      scriptText: '林屿：「冷静期第七天。孩子抚养权归我，你净身出户。签了。」',
    })
    expect(v.ok).toBe(true)
    expect(v.dialogues.matched).toBe(1)
  })

  it('表头非 11 列固定顺序 ⇒ 报错', () => {
    const bad =
      '| Shot ID | Beat | 时长 | 景别 | 角度 | 主体 | 运动 | Action | Blocking | Audio | 连续性锚点 |\n' +
      '|---|---|---|---|---|---|---|---|---|---|---|\n' +
      row()
    const v = validateStoryboardFidelity(bad, { maxDuration: 12 })
    expect(v.ok).toBe(false)
    expect(v.errors.some((e) => e.includes('11 列'))).toBe(true)
  })

  it('D4：Beat 全剧全局时间轴（不从 0 起）⇒ 被 validateStoryboardTable 拦下', () => {
    const table = HEADER + row({ 'Shot ID': 'V02·S02', Beat: '[6-9s] 施压', 时长: '3s' })
    const v = validateStoryboardFidelity(table, { maxDuration: 12 })
    expect(v.ok).toBe(false)
    expect(v.errors.some((e) => e.includes('0 秒') || e.includes('从 0'))).toBe(true)
  })

  it('D5：非 static 运动缺动机词 ⇒ 报错；static 豁免', () => {
    const noMotive = HEADER + row({ 运动: 'dolly 缓慢推近' })
    const v1 = validateStoryboardFidelity(noMotive, { maxDuration: 12 })
    expect(v1.ok).toBe(false)
    expect(v1.errors.some((e) => e.includes('缺少动机词'))).toBe(true)

    const still = HEADER + row({ 运动: 'static 固定' })
    expect(validateStoryboardFidelity(still, { maxDuration: 12 }).ok).toBe(true)
  })

  it('D5：景别/角度闭集 / 连续性锚点缺光线 / Audio 为空 ⇒ 报错', () => {
    const v = validateStoryboardFidelity(
      HEADER +
        row({ 景别: '中景', 角度: '俯视', 连续性锚点: '江眠藏青套装', Audio: '' }),
      { maxDuration: 12 },
    )
    expect(v.ok).toBe(false)
    expect(v.errors.some((e) => e.includes('景别'))).toBe(true)
    expect(v.errors.some((e) => e.includes('角度'))).toBe(true)
    expect(v.errors.some((e) => e.includes('光线'))).toBe(true)
    expect(v.errors.some((e) => e.includes('Audio'))).toBe(true)
  })

  it('D5：Beat 叙事目的缺失只告警不阻断（warning）', () => {
    const v = validateStoryboardFidelity(
      HEADER + row({ Beat: '[0-4s] 镜头里手机滑落', 运动: 'static 固定' }),
      { maxDuration: 12 },
    )
    expect(v.ok).toBe(true)
    expect(v.warnings.some((w) => w.includes('Beat'))).toBe(true)
  })
})

describe('resolveEpisodeScriptForStoryboard（按集匹配剧本节点）', () => {
  const nodes = [
    { id: 's1', type: 'text', title: 'EP01 剧本 · 甲', content: 'EP01 正文' },
    { id: 's2', type: 'text', title: 'EP02 剧本 · 甲', content: 'EP02 正文' },
    { id: 'c1', type: 'text', title: '分镜表 · 甲', content: 'x' },
  ]
  it('episode hint 命中对应集；单集剧本无需 hint 也能命中', () => {
    const r = resolveEpisodeScriptForStoryboard(nodes, { episode: 2 })
    expect(r).toMatchObject({ kind: 'found', episode: 2, nodeId: 's2' })
    const only = resolveEpisodeScriptForStoryboard([nodes[0]!])
    expect(only).toMatchObject({ kind: 'found', episode: 1, nodeId: 's1' })
  })
  it('标题里的 EPnn 作为 hint；多集无 hint ⇒ ambiguous；缺对应集 ⇒ missing_episode', () => {
    expect(resolveEpisodeScriptForStoryboard(nodes, { title: '分镜表 · 甲 · EP02' })).toMatchObject({
      kind: 'found',
      episode: 2,
    })
    expect(resolveEpisodeScriptForStoryboard(nodes)).toMatchObject({ kind: 'ambiguous', count: 2 })
    expect(resolveEpisodeScriptForStoryboard(nodes, { episode: 3 })).toMatchObject({
      kind: 'missing_episode',
      episode: 3,
    })
  })
})

describe('parseStoryboardRows', () => {
  it('定位镜头表并在前后存在其他表格/正文时只取镜头表行', () => {
    const md =
      '## 资产表\n| 类别 | 名称 |\n|---|---|\n| 角色 | 甲 |\n\n## 镜头表\n' +
      HEADER +
      row() +
      '\n\n## 说明\n文字'
    const p = parseStoryboardRows(md)!
    expect(p.rows).toHaveLength(1)
    expect(p.rows[0]!.byName['Shot ID']).toBe('V01·S01')
  })
})

describe('2027-01-02 s3 实测回归（硬门误拒死锁）', () => {
  it('顶部 `片长：… | 字数：… | 情绪目标：…` 元信息行不被当作台词（否则每张表都过不了台词逐字门）', () => {
    const script =
      '# 《回声鉴定所》EP01 · 剧本草稿\n\n' +
      '**片长**：60–90 秒 | **字数**：约 180 字 | **情绪目标**：冲突锚定 → 绝境揭穿 → 首集钩子\n\n' +
      '**周敬山**：（平静）"结论已批。意外坠楼。签字，归档。"\n'
    const lines = extractScriptDialogues(script)
    expect(lines.map((l) => l.speaker)).toEqual(['周敬山'])
  })

  it('单元格含未转义 | ⇒ 报「列数 ≠ 表头」结构错误，不再误报「连续性锚点缺少光线状态」', () => {
    const bad = row({ Audio: '片长：60–90 秒 | 字数：约 180 字 | SFX 耳鸣蜂鸣' })
    const v = validateStoryboardFidelity(HEADER + bad, { maxDuration: 12 })
    expect(v.ok).toBe(false)
    expect(v.errors.some((e) => /列数 \d+ ≠ 表头 11 列/.test(e))).toBe(true)
    expect(v.errors.some((e) => /缺少光线状态/.test(e))).toBe(false)
  })

  it('列数正常时行为不变（guard：同款内容把 | 换成全角｜ ⇒ 可过工艺项）', () => {
    const good = row({ Audio: '片长：60–90 秒｜字数：约 180 字｜SFX 耳鸣蜂鸣' })
    const v = validateStoryboardFidelity(HEADER + good, { maxDuration: 12 })
    expect(v.errors.some((e) => /列数|缺少光线状态/.test(e))).toBe(false)
  })
})
