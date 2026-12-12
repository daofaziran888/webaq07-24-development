import { proofHTML } from './content'
import type { Issuance } from './model'

/**
 * 考生校样只取「当前有效的签发件」正文，不读刚登记、尚未准印的校样，
 * 也不读内部备注。同题后来重登的待校正文与内部用途由此都不会泄出。
 */
export function printableIssuances(issuances: Issuance[], paper: string): Issuance[] {
  return issuances.filter(
    (issuance) => issuance.paper === paper && issuance.audience === '考生' && issuance.status === '有效',
  )
}

export function buildPrintDocument(issuances: Issuance[], paper: string): string {
  const document = window.document.implementation.createHTMLDocument(`考生校样 ${paper}`)
  const heading = document.createElement('h1')
  heading.textContent = `考生校样 ${paper}`
  document.body.append(heading)
  for (const issuance of printableIssuances(issuances, paper)) {
    const section = document.createElement('section')
    section.dataset.issuance = issuance.id
    section.dataset.round = String(issuance.round)
    const number = document.createElement('h2')
    number.textContent = `第 ${issuance.number} 题`
    const body = document.createElement('div')
    body.className = 'proof-body'
    // proofHTML 只保留段落、强调和列表等允许标记，备注与其余标记不会进入考生件。
    body.innerHTML = proofHTML(issuance.body)
    section.append(number, body)
    document.body.append(section)
  }
  document.documentElement.lang = 'zh-CN'
  return '<!doctype html>\n' + document.documentElement.outerHTML
}

export function downloadPrintDocument(issuances: Issuance[], paper: string): void {
  const url = URL.createObjectURL(new Blob([buildPrintDocument(issuances, paper)], { type: 'text/html;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `proof-${paper}.html`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
