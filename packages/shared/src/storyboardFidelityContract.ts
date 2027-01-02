/**
 * 分镜表「内容契约」确定性校验（2027-01-02，缺陷 D1/D4/D5）。
 *
 * 背景（`docs/discussion/2027-01-01-storyboard-fidelity-e2e-audit.md`）：
 *  - `validateStoryboardTable` 只验「时间轴 / 分组」，不验内容；
 *  - 结果：3 个普通用户生产会话里，剧本 23 句台词只有 3 句逐字进了 Audio 列（13%），
 *    关键反转被「…」吞掉，但 agent 仍声称 Gate 1 通过并交付。
 *
 * 本模块把分镜师的业务目标（把一集定稿剧本无损还原为可执行镜头表）落成**纯函数**判据：
 *  1. **L1 结构**：11 列固定顺序 + `validateStoryboardTable`（时间轴 / 分组 / 时长上限）；
 *  2. **L2 剧本忠实度**：剧本中的每句台词（说话人 + 内容）必须**逐字**出现在镜头表
 *     `Audio` 列（不得省略、缩写、以「…」截断；允许标点/空白差异与跨行分段）；
 *  3. **L3 工艺项（逐行）**：景别 / 角度 / 运动闭集；非 static 运动必须带动机词；
 *     连续性锚点必须有光线状态；Audio / 主体非空；Beat 段落必须带叙事目的（软警告）。
 *
 * 边界（第一原则）：纯函数、零 IO、零 DB、零 agent；不新造字段——一切从既有
 * 11 列镜头表与剧本正文派生。不含 LLM 主观判断（Beat 目的性仅作 warning）。
 */

import {
  parseStoryboardBeats,
  validateStoryboardTable,
  type StoryboardTableVerdict,
} from './storyboardBeatContract'

/** 镜头表固定 11 列（顺序即契约）。 */
export const STORYBOARD_COLUMNS = [
  'Shot ID',
  'Beat',
  '景别',
  '角度',
  '主体',
  '运动',
  '时长',
  'Action',
  'Blocking',
  'Audio',
  '连续性锚点',
] as const

/** 景别闭集（与 skill 阶段三词表一致）。 */
export const STORYBOARD_SHOT_SIZES = ['ECU', 'CU', 'MCU', 'MS', 'MLS', 'LS', 'WS', 'EWS'] as const
/** 角度闭集（OTS 允许带「谁的肩」说明）。 */
export const STORYBOARD_ANGLES = ['平视', '高角', '低角', '鸟瞰', '荷兰角', 'OTS'] as const
/** 运动闭集（小写词，可带修饰语）。 */
export const STORYBOARD_MOVEMENTS = [
  'static',
  'pan',
  'tilt',
  'dolly',
  'truck',
  'crane',
  'zoom',
  'handheld',
] as const
/** 运动动机闭集（与 skill 「运动必须有动机」词表一致）。 */
export const STORYBOARD_MOTIVES = [
  '揭示',
  '跟随',
  '权力',
  '不安',
  '尺度',
  '强调',
  '反转',
  '铺垫',
  '留白',
  '节奏',
  '距离',
  '压迫',
  '悬念',
  '递进',
  '建立',
  '情绪',
  '对比',
  '冲突',
  '对峙',
  '收束',
] as const

const MOTION_RE = new RegExp(
  `^(${STORYBOARD_MOVEMENTS.join('|')})(?=$|[\\s（(：:,，、·\\-—])`,
  'i',
)
const MOTIVE_RE = new RegExp(STORYBOARD_MOTIVES.join('|'))
const ANGLE_RE = new RegExp(`^(${STORYBOARD_ANGLES.join('|')})`)
const SHOT_SIZE_RE = new RegExp(`^(${STORYBOARD_SHOT_SIZES.join('|')})$`)
/** 连续性锚点里的光线/时段线索（宽松词表，只判「有没有写光线状态」）。 */
const LIGHT_RE = /光|灯|亮|暗|色温|暖|冷|夜|日|晨|暮|烛|影|霓虹|荧|闪|黑屏|逆光|顺光|顶光|曝/
/** Beat 段落里的叙事目的线索（仅 warning 用，不阻断）。 */
const BEAT_PURPOSE_RE =
  /建立|施压|揭示|触发|升级|反转|高潮|留白|收束|递进|冲突|钩子|压迫|转折|推进|悬念|铺垫|情绪|对峙|爆发|揭露|交待|交代|收尾|开场|定调|引入|推动|强化|制造|抉择|发现|点破|审视/

/** 剧本行里「说话人」黑名单：结构性元信息 / 场记标签，不是角色（避免把 `时长：约70秒` 当台词）。 */
const NON_SPEAKER_TOKENS = new Set([
  '场景',
  '地点',
  '时间',
  '时长',
  '景别',
  '角度',
  '运动',
  '色调',
  '构图',
  '节奏',
  '光线',
  '风格',
  '画面',
  '镜头',
  '运镜',
  '转场',
  '集数',
  '单集',
  '格式',
  '平台',
  '目标平台',
  '类型',
  '题材',
  '主题',
  '情绪',
  '音乐',
  '音效',
  '备注',
  '提示',
  '提示词',
  '分镜提示',
  '分镜提示词',
  '目标',
  '目标时长',
  '片长',
  '视觉',
  '字数',
  '字数与节奏自检',
  '节奏自检',
  '自检',
  '人设',
  '人设一致性',
  '尾钩',
  '钩子',
  '开场',
  '结尾',
  '审核',
  '状态',
  '背景',
  '设定',
  '人物',
  '人物关系',
  '道具',
  '说明',
  '注意',
  '要求',
  '规则',
  '约束',
  '核心',
  '卖点',
  '受众',
  '主旨',
  '标题',
  '版本',
  '日期',
  '作者',
  '结构',
  '定位',
  '简介',
  '梗概',
  '大纲',
  '文案',
  '旁白',
  '画外音',
  '字幕',
  '镜头表',
  '资产表',
  '检查项',
  '结论',
  '评分',
  '总计',
  '合计',
  '结果',
  '输出',
  '输入',
  '更新',
  '修改',
  '建议',
  '问题',
  '风险',
  '下一步',
  '分场清单',
  '与大纲出入',
  '人物状态',
  '已发生事件',
  '待兑现承诺',
  '核心看点',
  '一句话',
])

/** 说话人 token 形态：中英文字母开头，只允许中文/字母/数字/间隔号，1–12 字符（无空格、无标点）。 */
const SPEAKER_TOKEN_RE = /^[\u4e00-\u9fffA-Za-z][\u4e00-\u9fffA-Za-z0-9·]{0,11}$/
const SPEAKER_STOP_RE =
  /(提示|自检|字幕|说明|备注|注意|目标|平台|格式|时长|节奏|景别|色调|光线|构图|音效|音乐|道具|场景|集数|人物|设定|大纲|梗概|清单|列表|结论|总结|要点|规则|边界|接口|契约|指向|制度|要求|尾钩|动作|镜头|画面|转场|开场|结尾)/

/** 是否为结构性标签（精确命中黑名单 / 以黑名单词开头 / 含标签词根）——不应当作台词说话人。 */
function isMetaSpeaker(speaker: string): boolean {
  if (NON_SPEAKER_TOKENS.has(speaker)) return true
  for (const tok of NON_SPEAKER_TOKENS) {
    if (tok.length >= 2 && speaker.startsWith(tok)) return true
  }
  return SPEAKER_STOP_RE.test(speaker)
}

export interface ScriptDialogueLine {
  /** 说话人（已剥离 markdown 加粗与「（画外，平静）」这类前置括号注）。 */
  speaker: string
  /** 台词正文（已剥离首尾引号与「（抬头）」这类舞台提示括号）。 */
  text: string
  /** 原文行号（1-based）。 */
  lineNumber: number
}

/** 去掉括号舞台注（`（抬头）` / `（声音低了一格）`）与引号/空白/标点，仅保留可比字符。 */
export function normalizeDialogueText(raw: string): string {
  return String(raw ?? '')
    .replace(/[（(][^（）()]*[）)]/g, '')
    .replace(/\*\*/g, '')
    .replace(/[\s\p{P}\p{S}]/gu, '')
}

function stripLeadingStageNotes(raw: string): string {
  let text = raw.trim()
  for (let i = 0; i < 4; i++) {
    const next = text.replace(/^[（(][^（）()]*[）)]\s*/, '')
    if (next === text) break
    text = next
  }
  return text.trim()
}

function stripOuterQuotes(raw: string): string {
  let text = raw.trim()
  const pairs: Array<[string, string]> = [
    ['「', '」'],
    ['『', '』'],
    ['“', '”'],
    ['"', '"'],
    ['‘', '’'],
  ]
  for (const [open, close] of pairs) {
    if (text.length >= 2 && text.startsWith(open) && text.endsWith(close)) {
      text = text.slice(open.length, text.length - close.length).trim()
      break
    }
  }
  return text
}

/**
 * 从剧本正文中**确定性提取** uttered 台词行。
 *
 * 支持生产里出现过的两类格式：
 *  - `**角色**（提示）：台词` / `**角色**：（提示）台词`（标准影视格式）
 *  - `- 角色（画外）：「台词」`（列表体 / 视觉优先格式）
 *
 * 只认「整行 = 说话人：内容」且说话人像人名（无标点、非元信息键）。宁可漏提元信息行，
 * 也绝不把 `时长：70 秒`、`场景：…` 当作台词（否则 gate 会误拦正常分镜）。
 */
export function extractScriptDialogues(scriptText: string): ScriptDialogueLine[] {
  const lines = String(scriptText ?? '').split(/\r?\n/)
  const out: ScriptDialogueLine[] = []
  lines.forEach((rawLine, idx) => {
    let line = rawLine.trim()
    if (!line) return
    if (/^(#{1,6}\s|\||>|```|-{3,}|\*{3,})/.test(line)) return
    line = line.replace(/^[-*+]\s+/, '').replace(/\*\*/g, '').trim()
    if (!line) return

    // 整行 = 说话人 + 冒号 + 正文；冒号前不含句末标点、不超 40 字符
    const m = /^([^：:]{1,40})[：:]\s*(.+)$/.exec(line)
    if (!m) return
    const rawSpeaker = m[1]!.trim()
    const body = m[2]!.trim()
    if (!body) return
    // 剥离说话人尾/前置括号注（`江眠（画外，平静）` → `江眠`）
    let speaker = rawSpeaker.replace(/[（(][^（）()]*[）)]/g, '').replace(/\*\*/g, '').trim()
    if (!speaker) return
    // 兜底形态：`江眠起身，把协议往他面前一推：「签是签了。…」`
    // ——冒号前是「角色 + 动作」的复合句，从行首取角色名（2–4 字）当标签，正文取引号内文本。
    if (!SPEAKER_TOKEN_RE.test(speaker)) {
      const quoted = /^([\u4e00-\u9fffA-Za-z]{2,4})[^：:「」“”"]{0,24}[：:]\s*[「“"『]([^」”"』]+)[」”"』]/.exec(
        line,
      )
      if (!quoted) return
      speaker = quoted[1]!
      if (isMetaSpeaker(speaker)) return
      const text = stripOuterQuotes(quoted[2]!.trim())
      if (!text || normalizeDialogueText(text).length < 1) return
      out.push({ speaker, text, lineNumber: idx + 1 })
      return
    }
    if (isMetaSpeaker(speaker)) return

    const text = stripOuterQuotes(stripLeadingStageNotes(stripOuterQuotes(body)))
    if (!text) return
    if (normalizeDialogueText(text).length < 1) return
    out.push({ speaker, text, lineNumber: idx + 1 })
  })
  return out
}

export interface StoryboardRowView {
  lineNumber: number
  cells: string[]
  byName: Record<string, string>
  /** 当 cells.length ≠ 表头列数时 = 实际列数（多为单元格内含未转义 `|` 导致列错位）。 */
  columnMismatch?: number
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => String(c ?? '').replace(/[`*]/g, '').trim())
}

/** 解析镜头表（表头 + 数据行）为按列名可读的视图；找不到表头返回 null。 */
export function parseStoryboardRows(markdown: string): {
  header: string[]
  headerLine: number
  rows: StoryboardRowView[]
} | null {
  const lines = String(markdown ?? '').split(/\r?\n/)
  const headerIndex = lines.findIndex((l) => {
    if (!l.trim().startsWith('|')) return false
    const cells = splitRow(l)
    return cells.includes('Shot ID') && cells.includes('Beat') && cells.includes('时长')
  })
  if (headerIndex < 0) return null
  const header = splitRow(lines[headerIndex]!)
  const rows: StoryboardRowView[] = []
  for (let i = headerIndex + 1; i < lines.length; i++) {
    const line = lines[i]!
    if (!line.trim().startsWith('|')) {
      if (i > headerIndex + 1 && line.trim() !== '') break
      continue
    }
    if (/^\|[\s:|-]+\|$/.test(line.trim())) continue
    const cells = splitRow(line)
    if (cells.length < header.length) continue
    const byName: Record<string, string> = {}
    header.forEach((h, idx) => {
      byName[h] = cells[idx] ?? ''
    })
    rows.push({
      lineNumber: i + 1,
      cells,
      byName,
      ...(cells.length !== header.length ? { columnMismatch: cells.length } : {}),
    })
  }
  return { header, headerLine: headerIndex + 1, rows }
}

/** 台词按行序跨多个 Audio 单元格承接：每段都必须在当前单元格里连续命中。 */
function matchesAcrossCells(needle: string, cells: string[]): boolean {
  let pos = 0
  for (const cell of cells) {
    if (pos >= needle.length) break
    if (!cell) continue
    let best = 0
    for (let len = needle.length - pos; len >= 1; len--) {
      if (cell.includes(needle.slice(pos, pos + len))) {
        best = len
        break
      }
    }
    if (best > 0) pos += best
  }
  return pos >= needle.length
}

/**
 * 判断一段文本是否为「分镜表」（而不是讨论/提纲/资产表）。
 * 触发口径要宽于 `parseStoryboardRows`：表头写残（缺列）也必须进校验而不是被静默放过。
 */
export function looksLikeStoryboardTable(markdown: string): boolean {
  const text = String(markdown ?? '')
  if (parseStoryboardRows(text)) return true
  return text.includes('|') && text.includes('Shot ID') && text.includes('Beat')
}

export interface StoryboardFidelityOptions {
  /** 目标模型 `duration.max`（来自 @lnkpi/shared capability，不硬编码）。 */
  maxDuration?: number
  /** 对应集剧本正文。缺省只做结构 + 工艺项（不判台词忠实度）。 */
  scriptText?: string
  /**
   * 跳过逐行工艺项（景别/角度/运动/光线等）。仅用于**结构化分镜脚本序列化表**：
   * `serializeStoryboardScriptToTable` 的景别/角度/主体为占位 `—`，真源在 `StoryboardScript`
   * 本身（另有 `validateStoryboardScript` 校验）；此时仍校验 11 列、时间轴与台词覆盖。
   */
  skipTechnique?: boolean
}

export interface StoryboardFidelityVerdict {
  ok: boolean
  /** 阻断性错误（人类可读中文，可直接回喂 agent）。 */
  errors: string[]
  /** 非阻断提示（如 Beat 更像画面内容）。 */
  warnings: string[]
  table: StoryboardTableVerdict
  dialogues: {
    total: number
    matched: number
    lines: ScriptDialogueLine[]
    missing: ScriptDialogueLine[]
  }
  rows: number
}

/**
 * 分镜表内容契约校验（L1 结构 + L2 台词忠实度 + L3 逐行工艺项）。
 *
 * `ok === false` 时调用方应**拒收写入**（或标 S5 repair）并把 `errors` 回喂 agent 修复。
 */
export function validateStoryboardFidelity(
  markdown: string,
  opts: StoryboardFidelityOptions = {},
): StoryboardFidelityVerdict {
  const errors: string[] = []
  const warnings: string[] = []
  const table = validateStoryboardTable(markdown, { maxDuration: opts.maxDuration })
  if (!table.ok) {
    // 时间轴/分组/时长上限错误（原样透出，前面补上下文）
    for (const e of table.errors) errors.push(`镜头表时间轴/分组：${e}`)
  }

  const parsed = parseStoryboardRows(markdown)
  const dialogues: StoryboardFidelityVerdict['dialogues'] = {
    total: 0,
    matched: 0,
    lines: [],
    missing: [],
  }

  if (!parsed) {
    if (table.ok) errors.push('找不到镜头表表头（需含 Shot ID / Beat / 时长 三列）')
    return { ok: false, errors, warnings, table, dialogues, rows: 0 }
  }

  // 1) 11 列固定顺序
  const header = parsed.header
  const headerExact =
    header.length === STORYBOARD_COLUMNS.length &&
    STORYBOARD_COLUMNS.every((c, i) => header[i] === c)
  if (!headerExact) {
    errors.push(
      `镜头表表头必须为固定 11 列顺序：${STORYBOARD_COLUMNS.join(' | ')}（当前：${header.join(' | ')}）`,
    )
  }
  const audioIdx = header.indexOf('Audio')
  const hasAudioColumn = audioIdx >= 0

  // 2) 逐行工艺项
  const audioCells: string[] = []
  for (const row of parsed.rows) {
    const n = row.lineNumber
    const get = (k: string) => row.byName[k] ?? ''
    if (hasAudioColumn) audioCells.push(get('Audio'))
    // 单元格内含未转义 `|` ⇒ 行被多切几列 ⇒ 按列名取值全部错位（曾误报「缺光线状态」）。
    // 明确报结构错误并跳过逐列工艺判定，避免把格式问题伪装成内容问题。
    if (row.columnMismatch !== undefined) {
      errors.push(
        `第 ${n} 行表格列数 ${row.columnMismatch} ≠ 表头 ${header.length} 列（单元格内含未转义 | 会把列切错位；改用全角｜或分号）`,
      )
      continue
    }
    if (opts.skipTechnique) continue

    if (!get('主体')) errors.push(`第 ${n} 行「主体」为空（须写本镜镜头主体）`)

    const size = get('景别').toUpperCase()
    if (!SHOT_SIZE_RE.test(size)) {
      errors.push(`第 ${n} 行「景别」非法：${get('景别') || '(空)'}（闭集：${STORYBOARD_SHOT_SIZES.join('/')}）`)
    }

    const angle = get('角度')
    if (!ANGLE_RE.test(angle)) {
      errors.push(`第 ${n} 行「角度」非法：${angle || '(空)'}（闭集：${STORYBOARD_ANGLES.join('/')}）`)
    }

    const move = get('运动')
    const motionMatch = MOTION_RE.exec(move)
    if (!motionMatch) {
      errors.push(
        `第 ${n} 行「运动」须以闭集运动词开头：${STORYBOARD_MOVEMENTS.join('/')}（当前：${move || '(空)'}）`,
      )
    } else if (motionMatch[1]!.toLowerCase() !== 'static' && !MOTIVE_RE.test(move)) {
      errors.push(
        `第 ${n} 行「运动」缺少动机词（${move}）：非 static 运动必须写出动机（闭集：${STORYBOARD_MOTIVES.join('/')}）`,
      )
    }

    const continuity = get('连续性锚点')
    if (!continuity) {
      errors.push(`第 ${n} 行「连续性锚点」为空（须含角色/道具状态与光线）`)
    } else if (!LIGHT_RE.test(continuity)) {
      errors.push(`第 ${n} 行「连续性锚点」缺少光线状态（如 冷白顶光 / 暖橙侧光 / 灯微闪）`)
    }

    if (!get('Audio')) errors.push(`第 ${n} 行「Audio」为空（须写对白 / SFX / BGM / 静默）`)

    // Beat 叙事目的（软判据：只警告不阻断）
    const beats = parseStoryboardBeats(get('Beat'))
    for (const beat of beats) {
      if (beat.action && !BEAT_PURPOSE_RE.test(beat.action)) {
        warnings.push(`第 ${n} 行 Beat 段落「${beat.action.slice(0, 30)}」缺少叙事目的词（像画面内容）`)
      }
    }
  }

  // 3) 台词逐字覆盖（Audio 列）
  if (opts.scriptText && opts.scriptText.trim()) {
    const lines = extractScriptDialogues(opts.scriptText)
    const allRowText = parsed.rows
      .map((r) => r.cells.map(normalizeDialogueText).join('\u0001'))
      .join('\u0002')
    const normalizedAudio = audioCells.map(normalizeDialogueText)
    const joinedAudio = normalizedAudio.join('\u0001')
    dialogues.lines = lines
    dialogues.total = lines.length
    for (const line of lines) {
      const needle = normalizeDialogueText(line.text)
      if (!needle) continue
      // 整句在单个 Audio 单元格内，或按行序被拆到多个 Audio 单元格（L-cut 跨镜承接）
      if (joinedAudio.includes(needle) || matchesAcrossCells(needle, normalizedAudio)) {
        dialogues.matched += 1
        continue
      }
      dialogues.missing.push(line)
      const label = `${line.speaker}：「${line.text.length > 48 ? line.text.slice(0, 48) + '…' : line.text}」`
      if (allRowText.includes(needle)) {
        errors.push(`台词未进入 Audio 列（出现在其他列）${label}`)
      } else {
        errors.push(`台词未逐字进入 Audio 列（缺失 / 被改写 / 被省略号截断）${label}`)
      }
    }
    if (dialogues.total > 0 && dialogues.matched < dialogues.total) {
      errors.push(
        `剧本 ${dialogues.total} 句台词仅 ${dialogues.matched} 句逐字进入 Audio 列：每句必须原样写进对应镜头的 Audio（不得缩写/改写/用「…」截断）`,
      )
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    table,
    dialogues,
    rows: parsed.rows.length,
  }
}

export interface ScriptNodeLike {
  id?: string
  type?: string
  title?: string
  content?: string
}

export type EpisodeScriptResolution =
  | { kind: 'none' }
  | { kind: 'missing_episode'; episode: number }
  | { kind: 'ambiguous'; count: number }
  | {
      kind: 'found'
      episode: number | null
      nodeId?: string
      title: string
      content: string
    }

const EPISODE_SCRIPT_TITLE_RE = /^EP0*(\d{1,3})\s*剧本/
const EPISODE_HINT_RE = /EP\s*0*(\d{1,3})/i

/**
 * 为分镜表解析对应的集剧本节点（画布数据驱动，不写死节点 id）：
 *  - 先看 hint（`storyboard.episode` / 分镜表标题里的 `EPnn`）；
 *  - 单集剧本唯一 ⇒ 直接用；
 *  - 多集且无 hint ⇒ `ambiguous`（调用方应要求考虑传 `storyboard.episode`）。
 */
export function resolveEpisodeScriptForStoryboard(
  nodes: ReadonlyArray<ScriptNodeLike>,
  hint?: { episode?: number | null; title?: string | null },
): EpisodeScriptResolution {
  const scripts = nodes
    .filter((n) => {
      const t = String(n.title ?? n.content ?? '')
      const isTextLike = n.type === undefined || n.type === 'text'
      return isTextLike && EPISODE_SCRIPT_TITLE_RE.test(t.trim())
    })
    .map((n) => {
      const title = String(n.title ?? '')
      const m = EPISODE_SCRIPT_TITLE_RE.exec(title.trim())
      return {
        nodeId: n.id,
        title,
        episode: m ? Number(m[1]) : null,
        content: String(n.content ?? ''),
      }
    })
    .filter((s) => s.content.trim().length > 0)

  if (!scripts.length) return { kind: 'none' }

  let episodeHint: number | null =
    typeof hint?.episode === 'number' && Number.isFinite(hint.episode) ? hint.episode : null
  if (episodeHint === null && hint?.title) {
    const m = EPISODE_HINT_RE.exec(hint.title)
    if (m) episodeHint = Number(m[1])
  }

  if (episodeHint !== null) {
    const hit = scripts.find((s) => s.episode === episodeHint)
    if (!hit) return { kind: 'missing_episode', episode: episodeHint }
    return { kind: 'found', ...hit }
  }
  if (scripts.length === 1) {
    const only = scripts[0]!
    return { kind: 'found', ...only }
  }
  return { kind: 'ambiguous', count: scripts.length }
}
