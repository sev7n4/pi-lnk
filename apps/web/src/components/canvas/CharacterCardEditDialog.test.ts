import { describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import CharacterCardEditDialog from './CharacterCardEditDialog.vue'

vi.mock('@/services/voice-profiles-api', () => ({
  voiceProfilesApi: {
    list: async () => ({
      data: {
        data: [
          { profileId: 'vp-1', profileName: 'lnk-u1-voice', displayName: '林晚', source: 'cloned', refUrl: '/api/uploads/u1/voice.wav' },
          { profileId: 'vp-2', profileName: 'lnk-u1-design', displayName: '设计音色', source: 'designed', refUrl: null },
        ],
      },
    }),
  },
}))

const ANCHOR = '林晚，二十五六岁，茶褐色齐耳短发，左眼下泪痣，米色风衣，肩背旧帆布袋，肤色偏白，指甲修剪整齐，走路时习惯把右手插在风衣口袋里，说话语速偏慢且尾音放轻，整体气质安静克制。'
const CURRENT = {
  id: 'v1',
  versionNo: 1,
  digest: 'aaa',
  turnaroundUrl: 'https://cdn.example.com/v1.png',
  anchorPhrase: ANCHOR,
  immutableTraits: { signature: ['左眼下泪痣'] },
  voiceProfileId: 'vp-1',
}

async function mountDialog(mode: 'edit-turnaround' | 'edit-voice' | 'create' = 'edit-turnaround') {
  const w = mount(CharacterCardEditDialog, {
    props: { open: true, mode, cardName: '林晚', currentVersion: mode === 'create' ? null : CURRENT },
  })
  await flushPromises()
  return w
}

describe('CharacterCardEditDialog — 共享编辑表单', () => {
  it('⭐ 只换三视图时继承音色/锚点/特征，提交完整快照（追加不可变版本）', async () => {
    const w = await mountDialog('edit-turnaround')
    await w.find('[data-testid="cc-edit-turnaround-url"]').setValue('https://cdn.example.com/v2.png')
    await w.find('[data-testid="cc-edit-submit"]').trigger('click')
    expect(w.emitted('submit')?.[0]?.[0]).toMatchObject({
      snapshot: {
        turnaroundUrl: 'https://cdn.example.com/v2.png',
        voiceProfileId: 'vp-1',
        anchorPhrase: ANCHOR,
        immutableTraits: { signature: ['左眼下泪痣'] },
      },
    })
  })

  it('⭐ 只换音色时继承三视图与锚点短语；音色下拉只列台账已登记项', async () => {
    const w = await mountDialog('edit-voice')
    const options = w.find('[data-testid="cc-edit-voice-select"]').findAll('option')
    expect(options.map((o) => o.attributes('value'))).toEqual(['', 'vp-1', 'vp-2'])
    await w.find('[data-testid="cc-edit-voice-select"]').setValue('vp-2')
    await w.find('[data-testid="cc-edit-submit"]').trigger('click')
    expect(w.emitted('submit')?.[0]?.[0]).toMatchObject({
      snapshot: {
        turnaroundUrl: CURRENT.turnaroundUrl,
        voiceProfileId: 'vp-2',
        anchorPhrase: ANCHOR,
      },
    })
  })

  it('⭐ 无改动时拒绝追加版本（不产生空版本噪音）', async () => {
    const w = await mountDialog('edit-voice')
    await w.find('[data-testid="cc-edit-submit"]').trigger('click')
    expect(w.emitted('submit')).toBeUndefined()
    expect(w.find('[data-testid="cc-edit-error"]').text()).toContain('没有检测到改动')
  })

  it('锚点短语不足 50 字时拒绝提交', async () => {
    const w = await mountDialog('create')
    await w.find('[data-testid="cc-edit-name"]').setValue('林晚')
    await w.find('[data-testid="cc-edit-turnaround-url"]').setValue('https://cdn.example.com/v1.png')
    await w.find('[data-testid="cc-edit-voice-select"]').setValue('vp-1')
    await w.find('[data-testid="cc-edit-anchor"]').setValue('太短')
    await w.find('[data-testid="cc-edit-submit"]').trigger('click')
    expect(w.find('[data-testid="cc-edit-error"]').text()).toContain('至少 50 字')
    expect(w.emitted('submit')).toBeUndefined()
  })
})
