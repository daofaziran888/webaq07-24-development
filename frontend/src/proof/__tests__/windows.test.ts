// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, type Component } from 'vue'

import PrintProofs from '@/views/PrintProofs.vue'
import ReturnNotices from '@/views/ReturnNotices.vue'

/**
 * 用真实的两个视图组件模拟两位经手人的窗口：
 * - 印制校样窗口（校对员 + 印务员）
 * - 退回通知窗口（接班人）
 * 两个窗口各自从 localStorage 读盘，交错点击后核对结果。
 */

const RouterLinkStub = defineComponent({
  props: { to: { type: String, default: '' } },
  setup(props, { slots }) {
    return () => h('a', { href: props.to }, slots.default?.())
  },
})

interface Mounted {
  root: HTMLElement
  unmount: () => void
}

function mount(component: Component): Mounted {
  const root = document.createElement('div')
  document.body.append(root)
  const app = createApp(component)
  app.component('RouterLink', RouterLinkStub)
  app.mount(root)
  return {
    root,
    unmount: () => {
      app.unmount()
      root.remove()
    },
  }
}

function testId(root: HTMLElement, id: string): HTMLElement {
  const found = root.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  if (!found) throw new Error(`找不到 ${id}`)
  return found
}

function byText(root: HTMLElement, selector: string, text: string): HTMLElement {
  const found = [...root.querySelectorAll<HTMLElement>(selector)].find(
    (element) => element.textContent?.trim() === text,
  )
  if (!found) throw new Error(`找不到「${text}」`)
  return found
}

function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(blob)
  })
}

function setInput(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function fill(form: HTMLElement, values: Record<string, string>): void {
  const fields = form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')
  const ordered = ['paper', 'number', 'body', 'note']
  ordered.forEach((key, index) => {
    if (values[key] !== undefined && fields[index]) setInput(fields[index], values[key])
  })
}

describe('两位经手人的窗口实际执行准印与下载', () => {
  let blobs: Blob[] = []

  beforeEach(() => {
    localStorage.clear()
    blobs = []
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: (blob: Blob) => {
        blobs.push(blob)
        return 'blob:mock'
      },
    })
    URL.revokeObjectURL = () => {}
    HTMLAnchorElement.prototype.click = function click() {}
  })

  it('印制校样登记旧件并准印后，退回通知里能接办并出具回执', async () => {
    const desk = mount(PrintProofs)
    await nextTick()
    const form = desk.root.querySelector('form') as HTMLElement
    fill(form, {
      paper: 'EDITION-01',
      number: 'Q-07',
      body: '<p>旧正文</p>',
      note: '内部备注不可外泄',
    })
    await nextTick()
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await nextTick()

    // 新登记的校样出现在列表中，状态待校。
    expect(desk.root.querySelector('tbody')!.textContent).toContain('Q-07')
    const approve = byText(desk.root, 'tbody button', '准印')
    approve.click()
    await nextTick()
    expect(desk.root.textContent).toContain('校样已准印')

    // 退回并生成带接班人的通知。
    byText(desk.root, 'tbody button', '退回').click()
    await nextTick()
    setInput(testId(desk.root, 'successor-input') as HTMLInputElement, '接班人-乙')
    testId(desk.root, 'confirm-return').click()
    await nextTick()
    expect(desk.root.textContent).toContain('退回通知已生成')

    const notice = mount(ReturnNotices)
    await nextTick()
    expect(notice.root.textContent).toContain('Q-07')
    expect(notice.root.textContent).toContain('待接办')
    testId(notice.root, 'takeover').click()
    await nextTick()
    expect(testId(notice.root, 'takeover-result').textContent).toContain('接班人-乙')

    // 原校对员从旧页补交更正准印单，接班人核认。
    byText(desk.root, 'tbody button', '旧页补交更正准印').click()
    await nextTick()
    setInput(testId(desk.root, 'late-body') as HTMLTextAreaElement, '<p>当班更正正文</p>')
    testId(desk.root, 'confirm-late').click()
    await nextTick()
    testId(notice.root, 'verify').click()
    await nextTick()
    expect(notice.root.textContent).toContain('已核认原签字')
    expect(testId(notice.root, 'credential').textContent).toContain('原轮撤换')

    desk.unmount()
    notice.unmount()
  })

  it('下载只含准印正文，不泄内部备注与未准印重登内容', async () => {
    const desk = mount(PrintProofs)
    await nextTick()
    const form = desk.root.querySelector('form') as HTMLElement
    fill(form, { paper: 'P-1', number: 'Q-1', body: '<p>准印正文</p>', note: '绝密备注' })
    await nextTick()
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await nextTick()
    byText(desk.root, 'tbody button', '准印').click()
    await nextTick()

    const issueForm = desk.root.querySelectorAll('form')[1] as HTMLElement
    issueForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await nextTick()
    expect(blobs).toHaveLength(1)

    const html = await blobText(blobs[0])
    expect(html).toContain('准印正文')
    expect(html).not.toContain('绝密备注')

    // 同题后来重登但未准印，不会进入下载结果。
    fill(form, { paper: 'P-1', number: 'Q-1', body: '<p>重登未准印</p>', note: '' })
    await nextTick()
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await nextTick()
    blobs = []
    const issueForm2 = desk.root.querySelectorAll('form')[1] as HTMLElement
    issueForm2.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await nextTick()
    const second = await blobText(blobs[0])
    expect(second).not.toContain('重登未准印')
    expect(second).toContain('准印正文')

    desk.unmount()
  })
})

describe('接班窗口办结后，印务回到仍开着的印制校样下载', () => {
  let blobs: Blob[] = []

  beforeEach(() => {
    localStorage.clear()
    blobs = []
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: (blob: Blob) => {
        blobs.push(blob)
        return 'blob:mock'
      },
    })
    URL.revokeObjectURL = () => {}
    HTMLAnchorElement.prototype.click = function click() {}
  })

  function blobText(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsText(blob)
    })
  }

  it('凭回执号在两个入口读到同次办结结果，下载正文与准印一致', async () => {
    const desk = mount(PrintProofs)
    await nextTick()
    const form = desk.root.querySelector('form') as HTMLElement
    fill(form, {
      paper: 'EDITION-01',
      number: 'Q-07',
      body: '<p>原来正文</p>',
      note: '内部备注：不外泄',
    })
    await nextTick()
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await nextTick()
    byText(desk.root, 'tbody button', '准印').click()
    await nextTick()

    // 印务实际下载旧件，但还没报给校对时同题被退回。
    const issueForm = desk.root.querySelectorAll('form')[1] as HTMLElement
    issueForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await nextTick()
    expect(blobs).toHaveLength(1)

    byText(desk.root, 'tbody button', '退回').click()
    await nextTick()
    setInput(testId(desk.root, 'successor-input') as HTMLInputElement, '接班人-乙')
    testId(desk.root, 'confirm-return').click()
    await nextTick()

    const notice = mount(ReturnNotices)
    await nextTick()
    testId(notice.root, 'takeover').click()
    await nextTick()

    // 迟来的印务签条补登，证明旧件已经交出。
    const late = desk.root.querySelector<HTMLElement>('button[data-testid^="late-slip-"]')!
    late.click()
    await nextTick()

    // 原校对员从旧页补交更正准印单。
    byText(desk.root, 'tbody button', '旧页补交更正准印').click()
    await nextTick()
    setInput(testId(desk.root, 'late-body') as HTMLTextAreaElement, '<p>当班获准正文</p>')
    testId(desk.root, 'confirm-late').click()
    await nextTick()

    // 接班人核认原签字并把凭据交给印务。
    testId(notice.root, 'verify').click()
    await nextTick()
    const caseId = [...notice.root.querySelectorAll<HTMLElement>('[data-testid^="case-"]')]
      .map((element) => element.dataset.testid!.replace('case-', ''))[0]
    setInput(testId(notice.root, `hand-target-${caseId}`) as HTMLInputElement, '印务员-丙')
    testId(notice.root, 'hand-credential').click()
    await nextTick()

    // 印务凭凭据申请撤换。
    testId(desk.root, `apply-${caseId}`).click()
    await nextTick()
    const before = testId(desk.root, `inspect-${caseId}`)
    expect(before).toBeTruthy()
    testId(desk.root, `inspect-${caseId}`).click()
    await nextTick()
    expect(testId(desk.root, 'claim-inspection').textContent).toContain('原轮撤换')

    // 接班人转入本轮独立复核并签发。
    setInput(testId(notice.root, 'corrected-body') as HTMLTextAreaElement, '<p>当班获准正文</p>')
    testId(notice.root, 'approve-independent').click()
    await nextTick()
    expect(notice.root.textContent).toContain('第 2 轮')

    // 印务持原申请领取本轮新件，回执号自动带入。
    testId(desk.root, `pickup-${caseId}`).click()
    await nextTick()
    const receiptCodeInput = testId(desk.root, 'receipt-code') as HTMLInputElement
    expect(receiptCodeInput.value).toMatch(/^RCPT-/)
    const receiptCode = receiptCodeInput.value

    // 实际下载，正文对得上。
    blobs = []
    const currentIssueForm = desk.root.querySelectorAll('form')[1] as HTMLElement
    currentIssueForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await nextTick()
    const html = await blobText(blobs[0])
    expect(html).toContain('当班获准正文')
    expect(html).not.toContain('原来正文')
    expect(html).not.toContain('内部备注')

    // 两个入口读到同一次办结结果。
    const receiptPanel = decodeURIComponent(desk.root.textContent ?? '')
    expect(receiptPanel).toContain(receiptCode)
    expect(testId(notice.root, 'receipt').textContent).toContain(receiptCode)
    expect(testId(notice.root, 'receipt').textContent).toContain('当班获准正文')

    desk.unmount()
    notice.unmount()
  })
})
