// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'

import {
  applyForReplacement,
  approveIndependentRound,
  approveOriginalRound,
  approveProof,
  attachLateDelivery,
  claimOf,
  currentIssuance,
  deliveriesFor,
  generationOf,
  handCredential,
  inspectClaim,
  issueReceipt,
  loadProofState,
  pickUpReplacement,
  printableProofs,
  receiptByCodeFromDesk,
  receiptForCase,
  recordDelivery,
  registerProof,
  resolveIssue,
  submitLateApproval,
  returnProof,
  takeOver,
  takeoverOf,
  verifyOriginalSignature,
  PROOF_STORAGE_KEY,
} from '@/proof/store'
import { buildPrintDocument } from '@/proof/printing'
import type { Proof } from '@/proof/model'

const PAPER = 'EDITION-01'
const NUMBER = 'Q-07'
const OLD_BODY = '<p>原稿<em>旧正文</em></p>'
const NEW_BODY = '<p>当班<b>获准</b>正文，勿夹带备注</p><script>alert(1)</script>'

function reset(): void {
  localStorage.clear()
}

/** 旧窗口与另一窗口各自读一份快照，用来交错模拟。 */
function seed(): { desk: () => Proof; proofWindow: () => Proof } {
  const proof = registerProof(
    { paper: PAPER, number: NUMBER, body: OLD_BODY, audience: '考生', note: '内部备注：不可外泄' },
    { registeredBy: '校对员-甲' },
  )
  approveProof(proof.id, { actor: '校对员-甲' })
  return {
    desk: () => loadProofState().proofs.find((item) => item.id === proof.id)!,
    proofWindow: () => loadProofState().proofs.find((item) => item.id === proof.id)!,
  }
}

describe('退回通知与可接续的复核进度', () => {
  beforeEach(reset)

  it('关闭旧窗口再打开待办，只为仍待处理的一次退回生成接办结果', () => {
    const { desk } = seed()
    const oldProof = desk()
    const oldIssuance = currentIssuance(loadProofState(), PAPER, NUMBER)!
    const caseRow = returnProof(oldProof.id, {
      returnedBy: '校对员-甲',
      successor: '接班人-乙',
      reason: '印务下载后同题退回',
    })

    // 旧窗口持的是退回前的快照。
    const stale = oldProof

    const first = takeOver(caseRow.id, { takenBy: '接班人-乙' })
    expect(first.created).toBe(true)
    const second = takeOver(caseRow.id, { takenBy: '接班人-乙' })
    expect(second.created).toBe(false)
    expect(second.id).toBe(first.id)
    expect(loadProofState().takeovers).toHaveLength(1)

    // 旧窗口的准印件在退回时已失效。
    const revoked = loadProofState().issuances.find((item) => item.id === oldIssuance.id)!
    expect(revoked.status).toBe('已撤换')
    // 旧窗口持的是退回前的快照，仍显示上一眼的准印状态。
    expect(stale.status).toBe('准印')
  })

  it('办结后不能再为同一次退回生成接办结果', () => {
    const { desk } = seed()
    const proof = desk()
    const caseRow = returnProof(proof.id, { returnedBy: '校对员-甲', successor: '接班人-乙' })
    takeOver(caseRow.id, { takenBy: '接班人-乙' })
    attachLateDelivery(caseRow.id, { deliveredBy: '印务员-丙' })
    submitLateApproval(caseRow.id, { actor: '校对员-甲', body: NEW_BODY })
    const credential = verifyOriginalSignature(caseRow.id, { verifier: '接班人-乙', matches: true })
    handCredential(caseRow.id, { handedTo: '印务员-丙' })
    applyForReplacement(caseRow.id, { appliedBy: '印务员-丙' })
    approveOriginalRound(caseRow.id, { actor: '校对员-甲', body: NEW_BODY })
    pickUpReplacement(caseRow.id, { pickedBy: '印务员-丙' })
    issueReceipt(caseRow.id)

    expect(() => takeOver(caseRow.id, { takenBy: '接班人-乙' })).toThrow(/已经办结/)
  })

  it('迟来签条 + 未送达更正单：核认后按原轮更正，印务领到唯一更正件', () => {
    const { desk } = seed()
    const oldIssuance = currentIssuance(loadProofState(), PAPER, NUMBER)!
    const proof = desk()

    // 印务确实下载了旧件，但还没把保存结果报给校对时，同题被退回。
    const download = recordDelivery(proof.id, { deliveredBy: '印务员-丙' })
    expect(download.issuanceId).toBe(oldIssuance.id)

    const caseRow = returnProof(proof.id, {
      returnedBy: '校对员-甲',
      successor: '接班人-乙',
      reason: '同题重登',
    })

    // 接班人从通知实际接办一次。
    const takeover = takeOver(caseRow.id, { takenBy: '接班人-乙' })
    expect(takeover.created).toBe(true)

    // 原校对员随后也从旧页提交再次准印（迟来的更正准印单）。
    const late = submitLateApproval(caseRow.id, { actor: '校对员-甲', body: NEW_BODY })
    expect(late.applied).toBe(false)

    // 迟来的印务签条证明旧件已经交出。
    attachLateDelivery(caseRow.id, { deliveredBy: '印务员-丙' })
    const slips = deliveriesFor(loadProofState(), PAPER, NUMBER)
    expect(slips.length).toBe(2)
    expect(slips.some((slip) => slip.issuanceId === oldIssuance.id)).toBe(true)

    // 接班人核认原签字确实对应这次更正文，并把核认凭据交给持旧件的印务员。
    const credential = verifyOriginalSignature(caseRow.id, {
      verifier: '接班人-乙',
      matches: true,
    })
    expect(credential.signature.after).toBe(NEW_BODY)
    handCredential(caseRow.id, { handedTo: '印务员-丙' })

    // 印务凭凭据申请撤换旧件。
    const claim = applyForReplacement(caseRow.id, { appliedBy: '印务员-丙' })
    expect(claim.caseId).toBe(caseRow.id)

    // 同一张更正单上两人都在办：原校对员从旧页完成原轮更正准印。
    const issuance = approveOriginalRound(caseRow.id, { actor: '校对员-甲', body: NEW_BODY })
    expect(issuance.round).toBe(1)
    expect(issuance.mode).toBe('原轮更正')

    // 印务凭这次已交出的核认凭据从原轮领新件。
    const picked = pickUpReplacement(caseRow.id, { pickedBy: '印务员-丙' })
    expect(picked.issuance.id).toBe(issuance.id)
    expect(picked.claim.status).toBe('已领件')

    // 两人先后提交同一更正单，印务仍只领到一份有权签发的更正件。
    expect(generationOf(loadProofState(), PAPER, NUMBER).filter((item) => item.status === '有效')).toHaveLength(1)
    expect(printableProofs(loadProofState(), PAPER).filter((item) => item.number === NUMBER)).toHaveLength(1)
    expect(() => pickUpReplacement(caseRow.id, { pickedBy: '印务员-丙' })).not.toThrow()
    expect(pickUpReplacement(caseRow.id, { pickedBy: '印务员-丙' }).issuance.id).toBe(issuance.id)
  })

  it('原校对员的旧页再次准印不能绕过待办直接签发', () => {
    const { desk } = seed()
    const proof = desk()
    const caseRow = returnProof(proof.id, { returnedBy: '校对员-甲', successor: '接班人-乙' })
    expect(() => approveProof(proof.id, { actor: '校对员-甲' })).toThrow(/不能直接再次准印/)
    // 旧页只能登记待处理提交，不会生成新的有效签发。
    submitLateApproval(caseRow.id, { actor: '校对员-甲', body: NEW_BODY })
    expect(currentIssuance(loadProofState(), PAPER, NUMBER)).toBeUndefined()
  })

  it('转本轮独立复核：同一申请收回凭据原轮效力，印务持原申请领本轮新件', () => {
    const { desk } = seed()
    const proof = desk()
    const caseRow = returnProof(proof.id, { returnedBy: '校对员-甲', successor: '接班人-乙' })
    takeOver(caseRow.id, { takenBy: '接班人-乙' })
    attachLateDelivery(caseRow.id, { deliveredBy: '印务员-丙' })
    submitLateApproval(caseRow.id, { actor: '校对员-甲', body: NEW_BODY })
    verifyOriginalSignature(caseRow.id, { verifier: '接班人-乙', matches: true })
    handCredential(caseRow.id, { handedTo: '印务员-丙' })
    const claim = applyForReplacement(caseRow.id, { appliedBy: '印务员-丙' })

    // 印务在接班人尚未独立准印时重开原申请，应能核对凭据还能否用于原轮撤换。
    const before = inspectClaim(caseRow.id)
    expect(before.usableForOriginalRound).toBe(true)
    expect(before.claimId).toBe(claim.id)
    expect(before.boundRound).toBe(1)

    const issuance = approveIndependentRound(caseRow.id, { actor: '接班人-乙', body: NEW_BODY })
    expect(issuance.round).toBe(2)
    expect(issuance.mode).toBe('本轮独立复核')

    // 凭据原轮效力被同一申请收回。
    const after = inspectClaim(caseRow.id)
    expect(after.usableForOriginalRound).toBe(false)
    expect(after.credentialEffect).toBe('已收回归本轮')
    expect(after.caseId).toBe(caseRow.id)
    expect(after.boundRound).toBe(2)
    expect(after.message).toContain('本轮独立复核')

    // 原校对员此时不能再走原轮更正签发。
    expect(() => approveOriginalRound(caseRow.id, { actor: '校对员-甲', body: NEW_BODY })).toThrow()

    // 印务持原申请实际领取本轮的新件。
    const picked = pickUpReplacement(caseRow.id, { pickedBy: '印务员-丙' })
    expect(picked.claim.id).toBe(claim.id)
    expect(picked.issuance.id).toBe(issuance.id)
    expect(picked.issuance.round).toBe(2)
  })

  it('两人先后提交同一更正单也只产生一份有效签发', () => {
    const { desk } = seed()
    const proof = desk()
    const caseRow = returnProof(proof.id, { returnedBy: '校对员-甲', successor: '接班人-乙' })
    takeOver(caseRow.id, { takenBy: '接班人-乙' })
    submitLateApproval(caseRow.id, { actor: '校对员-甲', body: NEW_BODY })
    verifyOriginalSignature(caseRow.id, { verifier: '接班人-乙', matches: true })
    handCredential(caseRow.id, { handedTo: '印务员-丙' })
    applyForReplacement(caseRow.id, { appliedBy: '印务员-丙' })

    const original = approveOriginalRound(caseRow.id, { actor: '校对员-甲', body: NEW_BODY })
    const independent = approveIndependentRound(caseRow.id, { actor: '接班人-乙', body: NEW_BODY })
    expect(independent.id).toBe(original.id)
    expect(generationOf(loadProofState(), PAPER, NUMBER).filter((item) => item.status === '有效')).toHaveLength(1)
  })

  it('同题重登未获准印的正文不替换已确认内容，考生件不泄备注/危险标记', () => {
    const { desk } = seed()
    const proof = desk()
    const caseRow = returnProof(proof.id, { returnedBy: '校对员-甲', successor: '接班人-乙' })
    takeOver(caseRow.id, { takenBy: '接班人-乙' })
    submitLateApproval(caseRow.id, { actor: '校对员-甲', body: NEW_BODY })
    verifyOriginalSignature(caseRow.id, { verifier: '接班人-乙', matches: true })
    handCredential(caseRow.id, { handedTo: '印务员-丙' })
    applyForReplacement(caseRow.id, { appliedBy: '印务员-丙' })
    approveOriginalRound(caseRow.id, { actor: '校对员-甲', body: NEW_BODY })
    pickUpReplacement(caseRow.id, { pickedBy: '印务员-丙' })

    // 同题后来重登：未获准印，不能替换本轮已确认正文。
    const reprint = registerProof(
      { paper: PAPER, number: NUMBER, body: '<p>重登但未准印的正文</p>', audience: '考生', note: '新备注' },
      { registeredBy: '校对员-甲' },
    )
    expect(reprint.status).toBe('待校')

    const state = loadProofState()
    const valid = currentIssuance(state, PAPER, NUMBER)!
    expect(valid.body).toBe(NEW_BODY)

    const doc = buildPrintDocument(state.issuances, PAPER)
    expect(doc).toContain('当班')
    expect(doc).not.toContain('重登但未准印的正文')
    expect(doc).not.toContain('内部备注')
    expect(doc).not.toContain('<script')
    expect(doc).not.toContain('alert(1)')

    // 内部用途不会进入考生件。
    registerProof(
      { paper: PAPER, number: 'Q-INTERNAL', body: '<p>内部版</p>', audience: '内部', note: '内部' },
      { registeredBy: '校对员-甲' },
    )
    approveProof(
      loadProofState().proofs.find((item) => item.number === 'Q-INTERNAL')!.id,
      { actor: '校对员-甲' },
    )
    const doc2 = buildPrintDocument(loadProofState().issuances, PAPER)
    expect(doc2).not.toContain('内部版')
  })

  it('办结回执在两个入口读到同一次办理，下载正文与准印一致', () => {
    const { desk } = seed()
    const proof = desk()
    const caseRow = returnProof(proof.id, { returnedBy: '校对员-甲', successor: '接班人-乙' })
    takeOver(caseRow.id, { takenBy: '接班人-乙' })
    attachLateDelivery(caseRow.id, { deliveredBy: '印务员-丙' })
    submitLateApproval(caseRow.id, { actor: '校对员-甲', body: NEW_BODY })
    verifyOriginalSignature(caseRow.id, { verifier: '接班人-乙', matches: true })
    handCredential(caseRow.id, { handedTo: '印务员-丙' })
    applyForReplacement(caseRow.id, { appliedBy: '印务员-丙' })

    // 接班窗口完成签发与办结，出具写明正文和轮次的撤换回执。
    const signed = approveIndependentRound(caseRow.id, { actor: '接班人-乙', body: NEW_BODY })
    pickUpReplacement(caseRow.id, { pickedBy: '印务员-丙' })
    const receipt = issueReceipt(caseRow.id)
    expect(receipt.body).toBe(signed.body)
    expect(receipt.round).toBe(signed.round)
    expect(receipt.approvedBy).toBe('接班人-乙')
    expect(receipt.status).toBe('已办结')

    // 两个入口：待办回执 与 印制校样按回执号。
    expect(receiptForCase(caseRow.id)!.id).toBe(receipt.id)
    expect(receiptByCodeFromDesk(receipt.code)!.id).toBe(receipt.id)

    // 印制校样不认回执时，会在已有权领取时仍收到不可签发提示 —— 这里必须先认出。
    const resolution = resolveIssue({ paper: PAPER, receiptCode: receipt.code })
    expect(resolution.ok).toBe(true)
    expect(resolution.issuance!.id).toBe(signed.id)
    expect(resolution.message).toContain(`第 ${receipt.round} 轮`)

    // 实际下载的当前考生件与这次准印正文对得上。
    const doc = buildPrintDocument(loadProofState().issuances, PAPER)
    expect(doc).toContain('当班')
    expect(doc).not.toContain('旧正文')
    expect(doc).toContain(`第 ${NUMBER} 题`)
  })

  it('原签字与更正文不符或签字人不对，不能核认', () => {
    const { desk } = seed()
    const proof = desk()
    const caseRow = returnProof(proof.id, { returnedBy: '校对员-甲', successor: '接班人-乙' })
    takeOver(caseRow.id, { takenBy: '接班人-乙' })
    submitLateApproval(caseRow.id, { actor: '校对员-甲', body: NEW_BODY })
    expect(() => verifyOriginalSignature(caseRow.id, { verifier: '接班人-乙', matches: false }))
      .toThrow(/不符/)
    expect(() => verifyOriginalSignature(caseRow.id, { verifier: '别的审校员', matches: true }))
      .toThrow(/只有接办人/)
    expect(() => verifyOriginalSignature(caseRow.id, { verifier: '接班人-乙', matches: true }))
      .not.toThrow()
  })

  it('核认前没有原校对员签过的更正准印单会被拒绝', () => {
    const { desk } = seed()
    const proof = desk()
    const caseRow = returnProof(proof.id, { returnedBy: '校对员-甲', successor: '接班人-乙' })
    takeOver(caseRow.id, { takenBy: '接班人-乙' })
    expect(() => verifyOriginalSignature(caseRow.id, { verifier: '接班人-乙', matches: true }))
      .toThrow(/更正准印单/)
  })

  it('办结后旧校样不能再直接签出第二份更正件', () => {
    const { desk } = seed()
    const proof = desk()
    const caseRow = returnProof(proof.id, { returnedBy: '校对员-甲', successor: '接班人-乙' })
    takeOver(caseRow.id, { takenBy: '接班人-乙' })
    submitLateApproval(caseRow.id, { actor: '校对员-甲', body: NEW_BODY })
    verifyOriginalSignature(caseRow.id, { verifier: '接班人-乙', matches: true })
    handCredential(caseRow.id, { handedTo: '印务员-丙' })
    applyForReplacement(caseRow.id, { appliedBy: '印务员-丙' })
    approveOriginalRound(caseRow.id, { actor: '校对员-甲', body: NEW_BODY })
    pickUpReplacement(caseRow.id, { pickedBy: '印务员-丙' })
    expect(() => approveProof(proof.id, { actor: '校对员-甲' })).toThrow(/已经走完退回更正/)
  })

  it('旧窗口下载时若旧件已退回失效，不会被当作可签发件', () => {
    const { desk } = seed()
    const proof = desk()
    returnProof(proof.id, { returnedBy: '校对员-甲', successor: '接班人-乙' })
    // 旧窗口仍持有退回前的快照，但实际下载读盘后没有有效签发件。
    expect(printableProofs(loadProofState(), PAPER)).toHaveLength(0)
    expect(resolveIssue({ paper: PAPER }).ok).toBe(false)
    expect(resolveIssue({ paper: PAPER }).message).toContain('没有可签发')
  })

  it('旧版校样数据升级后仍保留已准印正文，并被当作可签发件', () => {
    localStorage.removeItem(PROOF_STORAGE_KEY)
    localStorage.setItem(
      'exam-proof-desk:print-proof-v1',
      JSON.stringify([
        { id: 'legacy-1', paper: 'P-LEGACY', number: 'Q-1', body: '<p>旧版正文</p>', audience: '考生', note: '', status: '准印', enteredAt: '2026-01-01T00:00:00Z' },
      ]),
    )
    const state = loadProofState()
    expect(state.proofs).toHaveLength(1)
    expect(state.issuances).toHaveLength(1)
    expect(currentIssuance(state, 'P-LEGACY', 'Q-1')!.body).toBe('<p>旧版正文</p>')
    expect(buildPrintDocument(state.issuances, 'P-LEGACY')).toContain('旧版正文')
    // 升级结果已落到新键，下次不会重复迁移。
    expect(localStorage.getItem(PROOF_STORAGE_KEY)).toBeTruthy()
  })
})
