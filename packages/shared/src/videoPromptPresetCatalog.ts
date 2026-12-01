export type VideoPromptPresetDimension = 'style' | 'color' | 'composition' | 'rhythm'

export interface VideoPromptPresetEntry {
  id: string
  label: string
  promptScaffold: string
  negativeScaffold: string
  useWhen: string
  example: string
  marker: string
}

export const VIDEO_PROMPT_AUTO = 'auto'

export const VIDEO_PROMPT_STYLE_LABELS = [
  '古偶仙侠风',
  '武侠江湖风',
  '新中式美学风',
  '民国谍战风',
  '港风复古风',
  '年代怀旧风',
  '都市精英风',
  '中式民俗怪谈风',
  '高美感风',
  '末日废土风',
  '3D国漫风',
  '2D国风动画风',
  '国风经典美术片风',
  '粘土动画风',
] as const

export const VIDEO_PROMPT_COLOR_LABELS = [
  '暗黑绿色调',
  '清冷蓝色调',
  '月光蓝色调',
  '暖阳金色色调',
  '荒原燃烧色调',
  '暗红夜幕色调',
  '粉紫暮色调',
  '暖沙褐色调',
  '黑白光影色调',
  '红金迷醉色调',
  '复古红绿色调',
  '朦胧霓虹色调',
  '马卡龙色调',
  '红蓝幻境色调',
  '蓝紫流金色调',
  '缤纷糖果色调',
] as const

export const VIDEO_PROMPT_COMPOSITION_LABELS = [
  '三分法构图',
  '中心对称构图',
  '对角线构图',
  '十字形构图',
  'L形构图',
  'S形构图',
  '圆形构图',
  '金字塔构图',
  '放射线构图',
  '黄金螺旋构图',
  '框架构图',
  '水平线构图',
] as const

export const VIDEO_PROMPT_RHYTHM_LABELS = [
  '一镜到底',
  '舒缓平稳',
  '多景别交替',
  '蒙太奇快切',
  '升格变速',
  '抽帧拖影',
  '正反交替',
  '渐进加速',
  '交叉剪辑',
] as const

export const VIDEO_PROMPT_CAMERA_BODIES = [
  'Sony Venice',
  'Arri Alexa35',
  'Arri Alexa65',
  'Red V-Raptor',
  'Panavision DXL2',
  'Arricam LT',
  'Arriflex 435',
  'IMAX Keighley',
  'IMAX film camera',
  'auto',
] as const

export const VIDEO_PROMPT_CAMERA_LENSES = [
  'Zeiss Ultra Prime',
  'Cooke SF 1.8x',
  'Canon K-35',
  'Cooke S4',
  'Cooke Panchro',
  'Arri Signature Prime',
  'Helios',
  'Panavision C-series',
  'Panavision Primo',
  'Hawk Class X',
  'auto',
] as const

export const VIDEO_PROMPT_CAMERA_FOCALS = ['8mm', '14mm', '24mm', '35mm', '50mm', '75mm', '125mm', 'auto'] as const
export const VIDEO_PROMPT_CAMERA_APERTURES = ['f/1.4', 'f/4', 'f/11', 'auto'] as const

const STYLE_DESCRIPTORS: Record<string, string> = {
  古偶仙侠风: '飘逸古装、雾气山水、柔和仙侠光效与轻盈衣料运动',
  武侠江湖风: '粗粝布衣、冷硬刀光、尘土与木材质感',
  新中式美学风: '留白构图、克制色彩、现代剪裁与传统纹样并置',
  民国谍战风: '低饱和西装与旗袍、暗中透光、悬念化阴影',
  港风复古风: '霓虹与暖黄混光、胶片颗粒、复古街头材质',
  年代怀旧风: '褪色织物、旧家具、暖褐色调与轻微颗粒',
  都市精英风: '干净线条、玻璃反射、冷调室内与精致材质',
  中式民俗怪谈风: '纸符、旧木、暗部纹理与民俗器物压迫感',
  高美感风: '高级灰层次、稳定光线、材质细节与克制运动',
  末日废土风: '风沙、磨损金属、破损衣物与荒凉地平线',
  '3D国漫风': '三维体积光、清晰材质分层、动漫化表演节奏',
  '2D国风动画风': '平涂色块、墨线轮廓、国风纹样与装饰性运动',
  国风经典美术片风: '手绘颗粒、传统色彩、戏曲化姿态与舞台感',
  粘土动画风: '可塑材质、轻微指纹、定格感运动与柔软边缘',
}

const COLOR_DESCRIPTORS: Record<string, string> = {
  暗黑绿色调: '以深墨绿为主、低亮度冷阴影交替，保持暗部层次',
  清冷蓝色调: '以青蓝为主、灰蓝作过渡，形成干净冷感',
  月光蓝色调: '以月光蓝铺底、银灰提亮暗部，维持夜间可读性',
  暖阳金色色调: '以金黄和暖橙为主，高光柔和、阴影带褐',
  荒原燃烧色调: '焦褐、暗红与沙尘黄并置，制造干热燃烧感',
  暗红夜幕色调: '深红压低整体亮度，边缘用黑紫收束',
  粉紫暮色调: '粉紫与暮蓝渐变，柔和高光与轻雾',
  暖沙褐色调: '沙褐与米黄为主，低对比但保留纹理',
  黑白光影色调: '以黑白灰阶塑造形体，仅靠光比建立层次',
  红金迷醉色调: '高饱和红与金属金对撞，适合强烈情绪场面',
  复古红绿色调: '暗红与墨绿互补，压低亮度带出旧时代质感',
  朦胧霓虹色调: '霓虹青粉在雾中扩散，反射柔化、边缘发光',
  马卡龙色调: '低饱和粉彩并置，轻快明亮但不刺眼',
  红蓝幻境色调: '红蓝强对比分区，冷热水面或光带交错',
  蓝紫流金色调: '蓝紫底色上流动金线，增加梦幻奢华感',
  缤纷糖果色调: '多色高饱和但面积受控，保持玩趣与秩序',
}

const COMPOSITION_DESCRIPTORS: Record<string, string> = {
  三分法构图: '主体落在三分交点，视线方向保留引导空间',
  中心对称构图: '主体居中、左右重量相近，利用轴线强化仪式感',
  对角线构图: '主运动沿对角线展开，增强速度与纵深',
  十字形构图: '横竖结构交叉处承载主体，边界提供稳定框架',
  L形构图: '主体沿两条垂直边组织，留白集中在对角',
  S形构图: '视线沿 S 曲线穿过前景与后景，保持连续引导',
  圆形构图: '主体或光圈形成圆形包围，视线回落到中心',
  金字塔构图: '主体形成稳定三角形，底部宽、顶部收束',
  放射线构图: '线条从中心向外发散，强化冲击与聚焦',
  黄金螺旋构图: '主体落在螺旋收束点，视线沿弧线自然移动',
  框架构图: '前景形成门窗或肢体框架，主体位于框内',
  水平线构图: '地平线稳定，主体沿水平关系展开，强调宽广与静止',
}

const RHYTHM_DESCRIPTORS: Record<string, string> = {
  一镜到底: '单镜头连续完成，不切换机位，动作与相机运动保持同一时间线',
  舒缓平稳: '低速匀速运动，动作间隔留白充足',
  多景别交替: '按景别递进组织信息，切换点由动作节拍驱动',
  蒙太奇快切: '短镜头高密度切换，用动作匹配衔接',
  升格变速: '关键动作局部放慢，前后速度自然衔接',
  抽帧拖影: '保留抽帧节奏与拖影方向，制造不稳定时间感',
  正反交替: '正反视角互换，视线与动作方向保持连贯',
  渐进加速: '速度从低到高逐级推进，避免突然跳档',
  交叉剪辑: '两条动作线并行推进，切换点由因果关系对齐',
}

function makeEntries(
  dimension: VideoPromptPresetDimension,
  labels: readonly string[],
  descriptors: Record<string, string>,
  negativeScaffoldByDimension: string,
  useWhenByDimension: string,
): readonly VideoPromptPresetEntry[] {
  return labels.map((label, index) => {
    const descriptor = descriptors[label] ?? label
    return {
      id: `${dimension}-${String(index + 1).padStart(2, '0')}`,
      label,
      promptScaffold: `${label}：${descriptor}；只写镜头内的可见变化，不伪造真实拍摄元数据。`,
      negativeScaffold: negativeScaffoldByDimension,
      useWhen: `${useWhenByDimension}；适用于 ${label} 的分镜视频。`,
      example: `${label} 下，主体完成一个清晰动作，光线与材质保持稳定。`,
      marker: `[${label}]`,
    }
  })
}

export const VIDEO_PROMPT_STYLE_PRESETS = makeEntries(
  'style',
  VIDEO_PROMPT_STYLE_LABELS,
  STYLE_DESCRIPTORS,
  '避免风格标签互相叠加、现代元素乱入和真实器材声明。',
  '需要建立整体视觉气质',
)

export const VIDEO_PROMPT_COLOR_PRESETS = makeEntries(
  'color',
  VIDEO_PROMPT_COLOR_LABELS,
  COLOR_DESCRIPTORS,
  '避免无依据的色温跳变、色彩互相打架和纯色空洞。',
  '需要锁定色彩关系',
)

export const VIDEO_PROMPT_COMPOSITION_PRESETS = makeEntries(
  'composition',
  VIDEO_PROMPT_COMPOSITION_LABELS,
  COMPOSITION_DESCRIPTORS,
  '避免同一镜头出现多套构图法则、主体失重和遮挡关系含混。',
  '需要安排主体位置与视线',
)

export const VIDEO_PROMPT_RHYTHM_PRESETS = makeEntries(
  'rhythm',
  VIDEO_PROMPT_RHYTHM_LABELS,
  RHYTHM_DESCRIPTORS,
  '避免节奏与 one continuous take 冲突、动作节拍断裂。',
  '需要确定时间组织方式',
)

const PRESET_GROUPS: Record<VideoPromptPresetDimension, readonly VideoPromptPresetEntry[]> = {
  style: VIDEO_PROMPT_STYLE_PRESETS,
  color: VIDEO_PROMPT_COLOR_PRESETS,
  composition: VIDEO_PROMPT_COMPOSITION_PRESETS,
  rhythm: VIDEO_PROMPT_RHYTHM_PRESETS,
}

export function listVideoPromptPresets(dimension: VideoPromptPresetDimension): readonly VideoPromptPresetEntry[] {
  return PRESET_GROUPS[dimension]
}

export function getVideoPromptPresetById(
  dimension: VideoPromptPresetDimension,
  id: string,
): VideoPromptPresetEntry | undefined {
  return PRESET_GROUPS[dimension].find((preset) => preset.id === id)
}

export function getVideoPromptPresetByLabel(
  dimension: VideoPromptPresetDimension,
  label: string,
): VideoPromptPresetEntry | undefined {
  return PRESET_GROUPS[dimension].find((preset) => preset.label === label)
}

export interface VideoPromptPresetSlotResolution {
  id: string
  resolved: string
}

export function resolvePresetSlotFromLabel(
  dimension: VideoPromptPresetDimension,
  label: string,
): VideoPromptPresetSlotResolution | null {
  if (typeof label !== 'string' || label.length === 0) return null
  const entry = getVideoPromptPresetByLabel(dimension, label)
  if (!entry) return null
  return { id: entry.id, resolved: entry.label }
}

export function formatPresetCatalogForSystem(): string {
  const dimensionNames: Record<VideoPromptPresetDimension, string> = {
    style: '风格',
    color: '配色',
    composition: '构图',
    rhythm: '节奏',
  }
  const dimensionLines = (Object.keys(PRESET_GROUPS) as VideoPromptPresetDimension[]).map((dimension) => {
    const entries = PRESET_GROUPS[dimension]
    return `${dimensionNames[dimension]}(${entries.length})：${entries.map((entry) => entry.label).join('、')}`
  })
  const cameraLine = `相机：body=${VIDEO_PROMPT_CAMERA_BODIES.join('|')}；lens=${VIDEO_PROMPT_CAMERA_LENSES.join('|')}；focal=${VIDEO_PROMPT_CAMERA_FOCALS.join('|')}；aperture=${VIDEO_PROMPT_CAMERA_APERTURES.join('|')}`
  return [`视频 prompt 模板 catalog（label 必须逐字精确）：`, ...dimensionLines, cameraLine].join('\n')
}
