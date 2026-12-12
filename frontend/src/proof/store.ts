import {
  cloneState,
  emptyProofState,
  nowIso,
  newId,
  normalizeProofState,
  PROGRESS_KEYS,
  type CorrectionSubmission,
  type Credential,
  type DeliverySlip,
  type Issuance,
  type Proof,
  type ProofInput,
  type ProofState,
  type RejectionCase,
  type ReplacementClaim,
  type ReplacementReceipt,
  type RoundMode,
  type TakeoverResult,
} from './model'

/**
 * 印制校样的本地数据层。
 *
 * 一次退回被建模成待办 RejectionCase，并在其上串起：
 * - Issuance：真正有权签发的正文，考生下载只读它；
 * - Credential：接班人核认原签字后交给印务的凭据；
 * - ReplacementClaim：印务凭凭据申请撤换旧件，同一待办只有一份；
 * - DeliverySlip：印务已实际交出旧件的签条；
 * - CorrectionSubmission：原轮更正 / 本轮独立复核两种办理资格；
 * - ReplacementReceipt：办结回执，两个入口都读同一份。
 *
 * 所有读写都显式落到 localStorage。每个窗口自己 load 一份快照，
 * 再 reload 重读，即可复现真实的多窗口交错操作。
 */

const KEY = 'exam-proof-desk:print-proof-v2'
const LEGACY_KEY = 'exam-proof-desk:print-proof-v1'

export { KEY as PROOF_STORAGE_KEY }

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function loadProofState(): ProofState {
  const store = storage()
  if (!store) return emptyProofState()
  const raw = store.getItem(KEY)
  if (raw) {
    try {
      return normalizeProofState(JSON.parse(raw))
    } catch {
      return emptyProofState()
    }
  }
  // 旧版只存 Proof[]：首次读取时升级，已准印的正文继续可签发。
  const legacy = store.getItem(LEGACY_KEY)
  if (legacy) {
    try {
      const migrated = normalizeProofState(JSON.parse(legacy))
      store.setItem(KEY, JSON.stringify(migrated))
      return migrated
    } catch {
      return emptyProofState()
    }
  }
  return emptyProofState()
}

export function saveProofState(state: ProofState): ProofState {
  const store = storage()
  if (store) store.setItem(KEY, JSON.stringify(state))
  return state
}

export function updateProofState<T>(mutate: (state: ProofState) => T): T {
  const state = loadProofState()
  const result = mutate(state)
  saveProofState(state)
  return result
}

export function resetProofState(): ProofState {
  const state = emptyProofState()
  saveProofState(state)
  return state
}

function fail(message: string): never {
  throw new Error(message)
}

// ---------------------------------------------------------------- 查询辅助

export function generationOf(state: ProofState, paper: string, number: string): Issuance[] {
  return state.issuances
    .filter((item) => item.paper === paper && item.number === number)
    .sort((left, right) => left.round - right.round || left.revision - right.revision)
}

/** 当前有效的准印件：每道题同时最多一份。 */
export function currentIssuance(state: ProofState, paper: string, number: string): Issuance | undefined {
  const valid = generationOf(state, paper, number).filter((item) => item.status === '有效')
  return valid[valid.length - 1]
}

export function latestRound(state: ProofState, paper: string, number: string): number {
  return generationOf(state, paper, number).reduce((max, item) => Math.max(max, item.round), 0)
}

export function caseById(state: ProofState, caseId: string): RejectionCase {
  const found = state.cases.find((item) => item.id === caseId)
  if (!found) fail('找不到这次退回的待办')
  return found
}

export function openCasesFor(state: ProofState, paper: string, number: string): RejectionCase[] {
  return state.cases.filter(
    (item) => item.paper === paper && item.number === number && item.status !== '已办结',
  )
}

export function credentialOf(state: ProofState, caseId: string): Credential | undefined {
  return state.credentials.find((item) => item.caseId === caseId)
}

export function claimOf(state: ProofState, caseId: string): ReplacementClaim | undefined {
  return state.claims.find((item) => item.caseId === caseId)
}

export function receiptOf(state: ProofState, caseId: string): ReplacementReceipt | undefined {
  return state.receipts.find((item) => item.caseId === caseId)
}

export function receiptByCode(state: ProofState, code: string): ReplacementReceipt | undefined {
  return state.receipts.find((item) => item.code === code)
}

/** 把待办进度补齐成整条链，便于窗口直接渲染。 */
export function progressOf(caseRow: RejectionCase): { key: string; label: string; done: boolean; at?: string; by?: string }[] {
  return PROGRESS_KEYS.map((key) => {
    const step = caseRow.progress.find((item) => item.key === key)
    return { key, label: step?.label ?? key, done: Boolean(step?.at), at: step?.at, by: step?.by }
  })
}

function pushProgress(caseRow: RejectionCase, key: (typeof PROGRESS_KEYS)[number], by: string, label?: string): void {
  if (caseRow.progress.some((item) => item.key === key)) return
  caseRow.progress.push({ key, label: label ?? key, at: nowIso(), by })
}

export function deliveriesFor(state: ProofState, paper: string, number: string): DeliverySlip[] {
  return state.deliveries.filter((item) => {
    const issuance = state.issuances.find((entry) => entry.id === item.issuanceId)
    return issuance ? issuance.paper === paper && issuance.number === number : false
  })
}

// ---------------------------------------------------------------- 登记与旧件

export interface RegisterOptions {
  registeredBy?: string
}

export function registerProof(input: ProofInput, options: RegisterOptions = {}): Proof {
  const clean: ProofInput = {
    ...input,
    paper: input.paper.trim(),
    number: input.number.trim(),
    body: input.body,
  }
  if (!clean.paper || !clean.number || !clean.body.trim()) {
    fail('请输入试卷号、题号和校样正文')
  }
  return updateProofState((state) => {
    const current = currentIssuance(state, clean.paper, clean.number)
    const revision = state.proofs.filter(
      (item) => item.paper === clean.paper && item.number === clean.number,
    ).length + 1
    const proof: Proof = {
      ...clean,
      id: newId('proof'),
      status: '待校',
      enteredAt: nowIso(),
      registeredBy: options.registeredBy ?? '审校员',
      revision,
      round: current?.round,
    }
    state.proofs.push(proof)
    return cloneState(proof)
  })
}

/** 印务交出旧件时留下的签条；只证明「已交出」，不改变准印状态。 */
export function recordDelivery(
  proofId: string,
  options: { deliveredBy: string; issuanceId?: string; reportedToReviewer?: boolean; note?: string; deliveredAt?: string },
): DeliverySlip {
  return updateProofState((state) => {
    const proof = state.proofs.find((entry) => entry.id === proofId)
    if (!proof) fail('找不到该份校样')
    const issuanceId = options.issuanceId
      ?? proof.issuanceId
      ?? currentIssuance(state, proof.paper, proof.number)?.id
    if (!issuanceId) fail('该份校样还没有可交出的准印件')
    const slip: DeliverySlip = {
      id: newId('delivery'),
      proofId,
      issuanceId,
      deliveredAt: options.deliveredAt ?? nowIso(),
      deliveredBy: options.deliveredBy,
      reportedToReviewer: options.reportedToReviewer ?? false,
      note: options.note ?? '',
    }
    state.deliveries.push(slip)
    return cloneState(slip)
  })
}

// ---------------------------------------------------------------- 校对员准印

export interface ApproveOptions {
  actor: string
  body?: string
  mode?: RoundMode
}

function revokeActive(state: ProofState, paper: string, number: string, reason: string, keepId?: string): void {
  for (const issuance of state.issuances) {
    if (issuance.paper !== paper || issuance.number !== number) continue
    if (issuance.status !== '有效') continue
    if (issuance.id === keepId) continue
    issuance.status = '已撤换'
    issuance.revokedAt = nowIso()
    issuance.revokedReason = reason
  }
}

function nextRevision(state: ProofState, paper: string, number: string, round: number): number {
  return generationOf(state, paper, number)
    .filter((item) => item.round === round)
    .reduce((max, item) => Math.max(max, item.revision), 0) + 1
}

function createIssuance(
  state: ProofState,
  input: {
    proof: Pick<Proof, 'id' | 'paper' | 'number' | 'audience'>
    body: string
    actor: string
    round: number
    mode?: RoundMode
    caseId?: string
  },
): Issuance {
  revokeActive(state, input.proof.paper, input.proof.number, input.mode ?? '准印更新')
  const issuance: Issuance = {
    id: newId('issuance'),
    paper: input.proof.paper,
    number: input.proof.number,
    round: input.round,
    revision: nextRevision(state, input.proof.paper, input.proof.number, input.round),
    body: input.body,
    audience: input.proof.audience,
    proofId: input.proof.id,
    approvedBy: input.actor,
    approvedAt: nowIso(),
    status: '有效',
    mode: input.mode,
    caseId: input.caseId,
  }
  state.issuances.push(issuance)
  return issuance
}

/**
 * 校对员在印制校样上直接准印。若该题正在退回待办中，旧页的「再次准印」
 * 不能另起一份签发，必须走更正流程，避免绕过接班人。
 */
export function approveProof(proofId: string, options: ApproveOptions): Proof {
  return updateProofState((state) => {
    const proof = state.proofs.find((entry) => entry.id === proofId)
    if (!proof) fail('找不到该份校样')
    const open = openCasesFor(state, proof.paper, proof.number)
    if (open.length) {
      const latest = open.sort((left, right) => right.returnedAt.localeCompare(left.returnedAt))[0]
      fail(`该题已退回，待办 ${latest.id} 尚未办结；请走更正准印流程，不能直接再次准印`)
    }
    // 已办结的退回更正只能经回执生效，旧校样不能再签出第二份更正件。
    const closed = state.cases.find(
      (item) => item.proofId === proof.id && item.status === '已办结',
    )
    if (closed) {
      fail(`该份校样已经走完退回更正并办结（回执见待办 ${closed.id}），请重新登记后再准印`)
    }
    const round = latestRound(state, proof.paper, proof.number) + 1
    const issuance = createIssuance(state, {
      proof,
      body: options.body ?? proof.body,
      actor: options.actor,
      round,
    })
    proof.status = '准印'
    proof.issuanceId = issuance.id
    proof.round = issuance.round
    proof.revision = issuance.revision
    return cloneState(proof)
  })
}

// ---------------------------------------------------------------- 退回待办

export interface ReturnOptions {
  returnedBy: string
  successor: string
  reason?: string
  /** 原校对员已签、可能尚未送达的更正准印单正文。 */
  correction?: { body: string; signedBy: string }
}

export function returnProof(proofId: string, options: ReturnOptions): RejectionCase {
  return updateProofState((state) => {
    const proof = state.proofs.find((entry) => entry.id === proofId)
    if (!proof) fail('找不到该份校样')
    if (proof.status === '退回') fail('该份校样已经退回')
    if (!options.successor.trim()) fail('退回必须指定接班审校员')

    const revoked = proof.issuanceId
      ? state.issuances.find((item) => item.id === proof.issuanceId)
      : currentIssuance(state, proof.paper, proof.number)
    if (revoked && revoked.status === '有效') {
      revoked.status = '已撤换'
      revoked.revokedAt = nowIso()
      revoked.revokedReason = '题目被退回'
    }

    const caseId = newId('case')
    const caseRow: RejectionCase = {
      id: caseId,
      proofId: proof.id,
      paper: proof.paper,
      number: proof.number,
      returnedAt: nowIso(),
      returnedBy: options.returnedBy,
      originalReviewer: proof.registeredBy,
      reason: options.reason ?? '',
      successor: options.successor,
      status: '待接办',
      mode: '原轮更正',
      revokedIssuanceId: revoked?.id,
      baseRound: revoked?.round ?? proof.round ?? 0,
      baseRevision: revoked?.revision ?? proof.revision ?? 0,
      slip: {
        id: newId('slip'),
        before: revoked?.body ?? proof.body,
        after: options.correction?.body ?? '',
        signedBy: options.correction?.signedBy ?? '',
        signedAt: options.correction ? nowIso() : '',
        delivered: false,
      },
      progress: [{ key: '退回', label: '退回', at: nowIso(), by: options.returnedBy }],
    }
    state.cases.push(caseRow)
    proof.status = '退回'
    return cloneState(caseRow)
  })
}

/**
 * 接班人从退回通知接办。只会为仍待处理的一次退回生成接办结果；
 * 已接办则返回原结果（created=false），已办结则拒绝再生成。
 */
export function takeOver(caseId: string, options: { takenBy: string }): TakeoverResult {
  return updateProofState((state) => {
    const caseRow = caseById(state, caseId)
    const existing = state.takeovers.find((item) => item.caseId === caseId)
    if (caseRow.status === '已办结') {
      fail('这次退回已经办结，不能再生成接办结果')
    }
    if (existing) return { ...cloneState(existing), created: false }
    if (caseRow.status !== '待接办') {
      fail('这次退回归属状态异常，无法接办')
    }
    if (options.takenBy !== caseRow.successor) {
      fail(`这次退回指定由 ${caseRow.successor} 接办`)
    }
    const takeover: TakeoverResult = {
      id: newId('takeover'),
      caseId,
      takenBy: options.takenBy,
      takenAt: nowIso(),
      from: caseRow.originalReviewer,
      created: true,
    }
    state.takeovers.push(takeover)
    caseRow.status = '复核中'
    caseRow.takenAt = takeover.takenAt
    caseRow.takenBy = takeover.takenBy
    caseRow.takeoverId = takeover.id
    pushProgress(caseRow, '接办', takeover.takenBy)
    return cloneState(takeover)
  })
}

export function takeoverOf(state: ProofState, caseId: string): TakeoverResult | undefined {
  return state.takeovers.find((item) => item.caseId === caseId)
}

/** 迟到的印务签条：证明旧件已经交出，回填到待办的凭据核对里。 */
export function attachLateDelivery(
  caseId: string,
  options: { deliveredBy: string; issuedAt?: string; note?: string },
): DeliverySlip {
  return updateProofState((state) => {
    const caseRow = caseById(state, caseId)
    if (!caseRow.revokedIssuanceId) fail('这次退回没有可核对的旧准印件')
    const slip: DeliverySlip = {
      id: newId('delivery'),
      proofId: caseRow.proofId,
      issuanceId: caseRow.revokedIssuanceId,
      deliveredAt: options.issuedAt ?? nowIso(),
      deliveredBy: options.deliveredBy,
      reportedToReviewer: false,
      note: options.note ?? '迟到的交件签条',
    }
    state.deliveries.push(slip)
    return cloneState(slip)
  })
}

/**
 * 接班人核认原校对员签字确实对应本次更正文，生成核认凭据。
 * 凭据初始可用于「原轮撤换」，交给印务后即可申请换件。
 */
export function verifyOriginalSignature(
  caseId: string,
  options: { verifier: string; matches: boolean; note?: string },
): Credential {
  return updateProofState((state) => {
    const caseRow = caseById(state, caseId)
    if (caseRow.status === '已办结') fail('这次退回已经办结')
    if (!caseRow.takenBy) fail('接班人尚未接办，不能核认原签字')
    if (options.verifier !== caseRow.takenBy) fail(`只有接办人 ${caseRow.takenBy} 能核认原签字`)
    if (!options.matches) fail('原签字与本次更正文不符，不能出具核认凭据')
    const slip = caseRow.slip
    if (!slip.after.trim()) fail('缺少原校对员签过的更正准印单')
    if (slip.signedBy !== caseRow.originalReviewer) {
      fail('更正准印单的签字人不是本次退回的原校对员')
    }
    const existing = credentialOf(state, caseId)
    if (existing) return cloneState(existing)

    const credential: Credential = {
      id: newId('credential'),
      code: `CRED-${caseRow.number}-${newId('n').slice(-6).toUpperCase()}`,
      caseId,
      verifier: options.verifier,
      verifiedAt: nowIso(),
      status: '已核认',
      effect: '原轮撤换',
      signature: {
        signer: slip.signedBy,
        before: slip.before,
        after: slip.after,
        matches: true,
      },
    }
    state.credentials.push(credential)
    caseRow.credentialId = credential.id
    pushProgress(caseRow, '核认原签字', options.verifier)
    return cloneState(credential)
  })
}

/** 接班人从接班窗口把核认凭据交给持旧件的印务员。 */
export function handCredential(
  caseId: string,
  options: { handedTo: string; by?: string },
): Credential {
  return updateProofState((state) => {
    const caseRow = caseById(state, caseId)
    const credential = credentialOf(state, caseId)
    if (!credential) fail('还没有核认凭据可以交付')
    if (caseRow.takenBy && options.by && options.by !== caseRow.takenBy) {
      fail(`只有接办人 ${caseRow.takenBy} 能交付核认凭据`)
    }
    if (credential.status === '已交付' && credential.handedTo === options.handedTo) {
      return cloneState(credential)
    }
    credential.status = '已交付'
    credential.handedAt = nowIso()
    credential.handedTo = options.handedTo
    return cloneState(credential)
  })
}

// ---------------------------------------------------------------- 印务申请撤换

/**
 * 印务凭已交付的核认凭据申请撤换旧件。同一待办只保留一份申请；
 * 重复申请回到原申请，避免印务领到第二份更正件。
 */
export function applyForReplacement(
  caseId: string,
  options: { appliedBy: string },
): ReplacementClaim {
  return updateProofState((state) => {
    const caseRow = caseById(state, caseId)
    if (caseRow.status === '已办结') fail('这次退回已经办结')
    const credential = credentialOf(state, caseId)
    if (!credential) fail('没有核认凭据，不能申请撤换')
    if (credential.status !== '已交付') fail('核认凭据尚未交付给印务员')
    if (credential.handedTo && credential.handedTo !== options.appliedBy) {
      fail(`核认凭据已交给 ${credential.handedTo}，不能由他人申请`)
    }
    const existing = claimOf(state, caseId)
    if (existing) return { ...cloneState(existing), status: existing.status }
    if (credential.effect !== '原轮撤换') fail('核认凭据用于原轮撤换的效力已经被收回')

    const claim: ReplacementClaim = {
      id: newId('claim'),
      caseId,
      credentialId: credential.id,
      appliedBy: options.appliedBy,
      appliedAt: nowIso(),
      status: '待签发',
      boundRound: caseRow.baseRound,
    }
    state.claims.push(claim)
    caseRow.claimId = claim.id
    return cloneState(claim)
  })
}

/** 印务重开原申请时，核对凭据还能否用于原轮撤换，或已改由哪次待办接续。 */
export interface ClaimInspection {
  claimId: string
  caseId: string
  claimStatus: ReplacementClaim['status']
  credentialStatus: Credential['status']
  credentialEffect: Credential['effect']
  usableForOriginalRound: boolean
  boundRound?: number
  boundIssuanceId?: string
  successor: string
  caseStatus: RejectionCase['status']
  message: string
}

export function inspectClaim(caseId: string): ClaimInspection {
  const state = loadProofState()
  const caseRow = caseById(state, caseId)
  const claim = claimOf(state, caseId)
  if (!claim) fail('该待办还没有撤换申请')
  const credential = state.credentials.find((item) => item.id === claim.credentialId)
  if (!credential) fail('撤换申请缺少核认凭据')
  const effective = credential.effect === '原轮撤换' && credential.status === '已交付'
  const usableForOriginalRound = effective && claim.status !== '已领件'
  const bound = claim.boundIssuanceId
    ? state.issuances.find((item) => item.id === claim.boundIssuanceId)
    : undefined
  const message = claim.status === '已领件'
    ? `该申请已经实际领取第 ${claim.boundRound ?? caseRow.baseRound} 轮更正件，不能重复领件`
    : effective
      ? `凭据仍可用于原轮撤换，等待${caseRow.originalReviewer}在原轮完成更正准印`
      : `凭据用于原轮的领件效力已收回，改由待办 ${caseRow.id} 的本轮独立复核接续（第 ${claim.boundRound ?? caseRow.baseRound + 1} 轮）`
  return {
    claimId: claim.id,
    caseId,
    claimStatus: claim.status,
    credentialStatus: credential.status,
    credentialEffect: credential.effect,
    usableForOriginalRound,
    boundRound: claim.boundRound,
    boundIssuanceId: bound?.id,
    successor: caseRow.successor,
    caseStatus: caseRow.status,
    message,
  }
}

// ---------------------------------------------------------------- 更正准印

function recordSubmission(
  state: ProofState,
  caseRow: RejectionCase,
  input: { mode: RoundMode; actor: string; body: string; issuanceId?: string; note: string },
): CorrectionSubmission {
  const submission: CorrectionSubmission = {
    id: newId('submission'),
    caseId: caseRow.id,
    issuanceId: input.issuanceId,
    mode: input.mode,
    actor: input.actor,
    body: input.body,
    signedAt: nowIso(),
    applied: false,
    superseded: false,
    note: input.note,
  }
  state.submissions.push(submission)
  return submission
}

function supersedeSubmissions(state: ProofState, caseId: string): void {
  for (const submission of state.submissions) {
    if (submission.caseId === caseId && submission.applied) submission.superseded = true
  }
}

/**
 * 原校对员从旧页完成更正准印（沿用原轮）。
 * 必须有已交出的核认凭据 + 印务的原轮撤换申请。
 */
export function approveOriginalRound(
  caseId: string,
  options: { actor: string; body: string },
): Issuance {
  return updateProofState((state) => {
    const caseRow = caseById(state, caseId)
    if (caseRow.approvalIssuanceId) {
      const already = state.issuances.find((item) => item.id === caseRow.approvalIssuanceId)
      if (already && already.mode === '原轮更正') {
        if (options.actor !== caseRow.originalReviewer) {
          fail('只有原校对员能重申这次原轮更正准印')
        }
        return cloneState(already)
      }
      if (already) fail('这次退回已转入本轮独立复核，不能再从原轮签发')
    }
    if (caseRow.status === '已办结') fail('这次退回已经办结')
    if (options.actor !== caseRow.originalReviewer) fail('只有原校对员能从旧页完成原轮更正准印')
    if (!caseRow.takenBy) fail('接班人尚未接办')
    const credential = credentialOf(state, caseId)
    if (!credential) fail('缺少接班人核认凭据')
    if (credential.effect !== '原轮撤换') fail('核认凭据已收回，原轮更正资格失效')
    const claim = claimOf(state, caseId)
    if (!claim) fail('印务尚未申请撤换，不能从原轮领新件')
    if (!options.body.trim()) fail('更正准印必须有正文')

    const proof = state.proofs.find((item) => item.id === caseRow.proofId)
    if (!proof) fail('找不到原校样')
    const issuance = createIssuance(state, {
      proof,
      body: options.body,
      actor: options.actor,
      round: caseRow.baseRound,
      mode: '原轮更正',
      caseId,
    })
    caseRow.mode = '原轮更正'
    caseRow.approvalIssuanceId = issuance.id
    claim.boundIssuanceId = issuance.id
    claim.boundRound = issuance.round
    claim.status = '可领件'
    supersedeSubmissions(state, caseId)

    const submission = recordSubmission(state, caseRow, {
      mode: '原轮更正',
      actor: options.actor,
      body: options.body,
      issuanceId: issuance.id,
      note: '原校对员旧页更正准印',
    })
    submission.applied = true
    if (proof) {
      proof.status = '准印'
      proof.issuanceId = issuance.id
      proof.round = issuance.round
      proof.revision = issuance.revision
    }
    return cloneState(issuance)
  })
}

/**
 * 接班人转入本轮独立复核。
 *
 * 必须用同一份印务申请收回已交出凭据的「原轮领件」效力，再在第 baseRound+1
 * 轮签发；印务之后仍持原申请领取本轮新件。
 */
export function approveIndependentRound(
  caseId: string,
  options: { actor: string; body: string },
): Issuance {
  return updateProofState((state) => {
    const caseRow = caseById(state, caseId)
    if (caseRow.approvalIssuanceId) {
      const already = state.issuances.find((item) => item.id === caseRow.approvalIssuanceId)
      if (already) {
        if (options.actor !== caseRow.takenBy) {
          fail(`只有接办人 ${caseRow.successor} 能处理这次退回的更正`)
        }
        if (already.mode === '本轮独立复核') return cloneState(already)
        supersedeSubmissions(state, caseId)
        const late = recordSubmission(state, caseRow, {
          mode: '本轮独立复核',
          actor: options.actor,
          body: options.body,
          issuanceId: already.id,
          note: '本轮独立复核提交晚于原轮签发，作为同一更正单的后续签认，不另发新件',
        })
        late.superseded = true
        return cloneState(already)
      }
    }
    if (caseRow.status === '已办结') fail('这次退回已经办结')
    if (options.actor !== caseRow.takenBy) fail(`只有接办人 ${caseRow.successor} 能完成本轮独立复核`)
    const credential = credentialOf(state, caseId)
    if (!credential) fail('缺少接班人核认凭据')
    const claim = claimOf(state, caseId)
    if (!claim) fail('印务尚未申请撤换，不能领取本轮新件')
    if (!options.body.trim()) fail('更正准印必须有正文')

    // 同一申请收回已交出凭据原有的原轮领件效力。
    credential.effect = '已收回归本轮'
    claim.status = '待签发'
    claim.effectWithdrawnAt = nowIso()

    const proof = state.proofs.find((item) => item.id === caseRow.proofId)
    if (!proof) fail('找不到原校样')
    const round = Math.max(
      latestRound(state, caseRow.paper, caseRow.number),
      caseRow.baseRound + 1,
    )
    const issuance = createIssuance(state, {
      proof,
      body: options.body,
      actor: options.actor,
      round,
      mode: '本轮独立复核',
      caseId,
    })
    caseRow.mode = '本轮独立复核'
    caseRow.approvalIssuanceId = issuance.id
    claim.boundIssuanceId = issuance.id
    claim.boundRound = issuance.round
    claim.status = '可领件'

    supersedeSubmissions(state, caseId)
    const submission = recordSubmission(state, caseRow, {
      mode: '本轮独立复核',
      actor: options.actor,
      body: options.body,
      issuanceId: issuance.id,
      note: '接班人本轮独立复核',
    })
    submission.applied = true
    proof.status = '准印'
    proof.issuanceId = issuance.id
    proof.round = issuance.round
    proof.revision = issuance.revision
    return cloneState(issuance)
  })
}

/**
 * 旧页的「再次准印」：在待办未办结时不能直接签发，只登记成一份待处理的更正提交；
 * 只有走 approveOriginalRound / approveIndependentRound 才真正生成签发。
 */
export function submitLateApproval(
  caseId: string,
  options: { actor: string; body: string },
): CorrectionSubmission {
  return updateProofState((state) => {
    const caseRow = caseById(state, caseId)
    if (caseRow.status === '已办结') fail('这次退回已经办结')
    if (options.actor !== caseRow.originalReviewer) fail('只有原校对员能从旧页补交更正准印')
    if (caseRow.approvalIssuanceId) fail('这次退回已经有更正准印件')
    const submission = recordSubmission(state, caseRow, {
      mode: '原轮更正',
      actor: options.actor,
      body: options.body,
      note: '旧页提交的再次准印，等待更正流程',
    })
    if (!caseRow.credentialId) {
      caseRow.slip.after = options.body
      caseRow.slip.signedBy = options.actor
      caseRow.slip.signedAt = submission.signedAt
      caseRow.slip.delivered = false
    }
    return cloneState(submission)
  })
}

/** 印务持原申请实际领取更正件。只会领到一份。 */
export function pickUpReplacement(
  caseId: string,
  options: { pickedBy: string },
): { claim: ReplacementClaim; issuance: Issuance } {
  return updateProofState((state) => {
    const caseRow = caseById(state, caseId)
    const claim = claimOf(state, caseId)
    if (!claim) fail('没有可领取的撤换申请')
    if (claim.status === '已领件') {
      const picked = state.issuances.find((item) => item.id === claim.pickedIssuanceId)
      if (!picked) fail('领取记录与签发件不符')
      return { claim: cloneState(claim), issuance: cloneState(picked) }
    }
    if (caseRow.status === '已办结') fail('这次退回已经办结，不能重复领件')
    if (claim.status !== '可领件' || !claim.boundIssuanceId) {
      fail(`更正件尚未签发，当前凭据${claim.effectWithdrawnAt ? '已转入本轮复核' : '仍待原轮签发'}`)
    }
    if (claim.appliedBy !== options.pickedBy) {
      fail(`该申请由 ${claim.appliedBy} 提出，应由本人领件`)
    }
    const issuance = state.issuances.find((item) => item.id === claim.boundIssuanceId)
    if (!issuance || issuance.status !== '有效') fail('绑定的更正件已失效，不能领件')
    claim.status = '已领件'
    claim.pickedAt = nowIso()
    claim.pickedBy = options.pickedBy
    claim.pickedIssuanceId = issuance.id
    caseRow.status = '已办结'
    pushProgress(caseRow, '签发更正准印', issuance.approvedBy)
    pushProgress(caseRow, '办结', options.pickedBy)
    return { claim: cloneState(claim), issuance: cloneState(issuance) }
  })
}

/**
 * 办结并出具撤换回执。回执写明当班获准正文、签发轮次与签发人；
 * 同一个待办只生成一张，两个入口读到同一份。
 */
export function issueReceipt(caseId: string, options: { issuedBy?: string } = {}): ReplacementReceipt {
  return updateProofState((state) => {
    const caseRow = caseById(state, caseId)
    if (caseRow.status !== '已办结') fail('这次退回尚未办结，不能出具撤换回执')
    const existing = receiptOf(state, caseId)
    if (existing) return cloneState(existing)
    const claim = claimOf(state, caseId)
    const issuance = claim?.pickedIssuanceId
      ? state.issuances.find((item) => item.id === claim.pickedIssuanceId)
      : undefined
    if (!issuance) fail('办结记录缺少实际领取的更正件')
    const receipt: ReplacementReceipt = {
      id: newId('receipt'),
      code: `RCPT-${caseRow.number}-${newId('n').slice(-6).toUpperCase()}`,
      caseId,
      paper: caseRow.paper,
      number: caseRow.number,
      body: issuance.body,
      round: issuance.round,
      revision: issuance.revision,
      mode: caseRow.mode,
      approvedBy: issuance.approvedBy,
      issuedAt: nowIso(),
      status: '已办结',
      issuanceId: issuance.id,
    }
    state.receipts.push(receipt)
    caseRow.receiptId = receipt.id
    return cloneState(receipt)
  })
}

/** 一个入口：按待办读办结回执。 */
export function receiptForCase(caseId: string): ReplacementReceipt | undefined {
  const state = loadProofState()
  return receiptOf(state, caseId)
}

/** 另一个入口：印制校样按回执号重读同一结果。 */
export function receiptByCodeFromDesk(code: string): ReplacementReceipt | undefined {
  return receiptByCode(loadProofState(), code.trim())
}

/**
 * 印制校样下载前核对回执。承认回执时返回该次签发的正文与轮次，
 * 不再提示「不可签发」。
 */
export interface IssueResolution {
  ok: boolean
  message: string
  receipt?: ReplacementReceipt
  issuance?: Issuance
}

export function resolveIssue(input: { paper: string; receiptCode?: string }): IssueResolution {
  const state = loadProofState()
  if (input.receiptCode?.trim()) {
    const receipt = receiptByCode(state, input.receiptCode.trim())
    if (!receipt) return { ok: false, message: '未找到该撤换回执，不能据此下载' }
    const issuance = state.issuances.find((item) => item.id === receipt.issuanceId)
    if (!issuance || issuance.status !== '有效') {
      return { ok: false, message: '该回执对应的签发件已失效' }
    }
    if (issuance.paper !== input.paper) {
      return { ok: false, message: `该回执属于试卷 ${issuance.paper}，与当前选择不符` }
    }
    return { ok: true, message: `已按回执 ${receipt.code} 识别第 ${receipt.round} 轮签发`, receipt, issuance }
  }
  const list = printableProofs(state, input.paper)
  if (!list.length) return { ok: false, message: '当前试卷没有可签发考生校样' }
  return { ok: true, message: `${list.length} 题可签发` }
}

export function printableProofs(state: ProofState, paper: string): Issuance[] {
  return state.issuances.filter(
    (item) => item.paper === paper && item.audience === '考生' && item.status === '有效',
  )
}
