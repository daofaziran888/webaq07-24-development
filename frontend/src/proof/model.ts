export type Audience = '考生' | '内部'
export type ProofStatus = '待校' | '准印' | '退回'
export type RoundMode = '原轮更正' | '本轮独立复核'
export type CaseStatus = '待接办' | '复核中' | '已办结'
export type IssuanceStatus = '有效' | '已撤换'
export type CredentialStatus = '已核认' | '已交付'
export type CredentialEffect = '原轮撤换' | '已收回归本轮'
export type ClaimStatus = '待签发' | '可领件' | '已领件'
export type ProgressKey = '退回' | '接办' | '核认原签字' | '签发更正准印' | '办结'

export const PROGRESS_KEYS: ProgressKey[] = ['退回', '接办', '核认原签字', '签发更正准印', '办结']

export interface ProofInput {
  paper: string
  number: string
  body: string
  audience: Audience
  note: string
}

/** 一次登记进印制校样的题稿。正文只有被签发为 Issuance 后才能进入考生件。 */
export interface Proof extends ProofInput {
  id: string
  status: ProofStatus
  enteredAt: string
  registeredBy: string
  issuanceId?: string
  round?: number
  revision?: number
}

/** 一次有权的准印。考生校样只从这里取正文，不直接读 Proof.body。 */
export interface Issuance {
  id: string
  paper: string
  number: string
  round: number
  revision: number
  body: string
  audience: Audience
  proofId: string
  approvedBy: string
  approvedAt: string
  status: IssuanceStatus
  mode?: RoundMode
  caseId?: string
  revokedAt?: string
  revokedReason?: string
}

export interface ProgressStep {
  key: ProgressKey
  label: string
  at?: string
  by?: string
}

/** 原校对员签过但未必送到的更正准印单。 */
export interface CorrectionSlip {
  id: string
  before: string
  after: string
  signedBy: string
  signedAt: string
  delivered: boolean
}

/** 一次退回产生的待办。关闭窗口后仍可从本地待办继续。 */
export interface RejectionCase {
  id: string
  proofId: string
  paper: string
  number: string
  returnedAt: string
  returnedBy: string
  originalReviewer: string
  reason: string
  successor: string
  status: CaseStatus
  mode: RoundMode
  /** 被退回的旧准印件，退回即失效。 */
  revokedIssuanceId?: string
  baseRound: number
  baseRevision: number
  slip: CorrectionSlip
  takenAt?: string
  takenBy?: string
  takeoverId?: string
  credentialId?: string
  claimId?: string
  approvalIssuanceId?: string
  receiptId?: string
  progress: ProgressStep[]
}

export interface TakeoverResult {
  id: string
  caseId: string
  takenBy: string
  takenAt: string
  from: string
  /** false 表示这次只是读到已有的接办结果，没有重复生成。 */
  created: boolean
}

export interface Credential {
  id: string
  code: string
  caseId: string
  verifier: string
  verifiedAt: string
  status: CredentialStatus
  handedAt?: string
  handedTo?: string
  effect: CredentialEffect
  signature: {
    signer: string
    before: string
    after: string
    matches: boolean
  }
}

export interface CorrectionSubmission {
  id: string
  caseId: string
  issuanceId?: string
  mode: RoundMode
  actor: string
  body: string
  signedAt: string
  applied: boolean
  superseded: boolean
  note: string
}

/** 印务凭核认凭据提出的撤换申请；同一待办只保留一份申请。 */
export interface ReplacementClaim {
  id: string
  caseId: string
  credentialId: string
  appliedBy: string
  appliedAt: string
  status: ClaimStatus
  boundIssuanceId?: string
  boundRound?: number
  effectWithdrawnAt?: string
  pickedAt?: string
  pickedBy?: string
  pickedIssuanceId?: string
}

/** 印务实际交出旧件时留下的签条，可晚于退回送达。 */
export interface DeliverySlip {
  id: string
  proofId: string
  issuanceId: string
  deliveredAt: string
  deliveredBy: string
  reportedToReviewer: boolean
  note: string
}

/** 办结后的撤换回执：凭它回到任一窗口都读到同一次签发。 */
export interface ReplacementReceipt {
  id: string
  code: string
  caseId: string
  paper: string
  number: string
  body: string
  round: number
  revision: number
  mode: RoundMode
  approvedBy: string
  issuedAt: string
  status: '已办结'
  issuanceId: string
}

export interface ProofState {
  version: 2
  proofs: Proof[]
  issuances: Issuance[]
  cases: RejectionCase[]
  credentials: Credential[]
  submissions: CorrectionSubmission[]
  claims: ReplacementClaim[]
  deliveries: DeliverySlip[]
  receipts: ReplacementReceipt[]
  takeovers: TakeoverResult[]
}

export function emptyProofState(): ProofState {
  return {
    version: 2,
    proofs: [],
    issuances: [],
    cases: [],
    credentials: [],
    submissions: [],
    claims: [],
    deliveries: [],
    receipts: [],
    takeovers: [],
  }
}

export function cloneState<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function newId(prefix: string): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
    : Math.random().toString(36).slice(2, 14)
  return `${prefix}-${random}`
}

export function nowIso(): string {
  return new Date().toISOString()
}

/** 从旧版只存校样的数据升级为带轮次、凭据与待办的状态。 */
export function normalizeProofState(raw: unknown): ProofState {
  const base = emptyProofState()
  if (!raw || typeof raw !== 'object') return base
  if (Array.isArray(raw)) return migrateLegacyProofs(raw as Proof[])

  const value = raw as Partial<ProofState>
  if (value.version === 2) {
    return {
      ...base,
      ...value,
      proofs: Array.isArray(value.proofs) ? value.proofs : [],
      issuances: Array.isArray(value.issuances) ? value.issuances : [],
      cases: Array.isArray(value.cases) ? value.cases : [],
      credentials: Array.isArray(value.credentials) ? value.credentials : [],
      submissions: Array.isArray(value.submissions) ? value.submissions : [],
      claims: Array.isArray(value.claims) ? value.claims : [],
      deliveries: Array.isArray(value.deliveries) ? value.deliveries : [],
      receipts: Array.isArray(value.receipts) ? value.receipts : [],
      takeovers: Array.isArray(value.takeovers) ? value.takeovers : [],
    }
  }
  return migrateLegacyProofs(Array.isArray((raw as { proofs?: Proof[] }).proofs) ? (raw as { proofs: Proof[] }).proofs : [])
}

function migrateLegacyProofs(legacy: Proof[]): ProofState {
  const state = emptyProofState()
  const approved = legacy.filter((proof) => proof.status === '准印')
  state.proofs = legacy.map((proof) => ({
    ...proof,
    registeredBy: proof.registeredBy ?? '原校对员',
  }))
  approved.forEach((proof, index) => {
    const issuance: Issuance = {
      id: newId('issuance'),
      paper: proof.paper,
      number: proof.number,
      round: 1,
      revision: index + 1,
      body: proof.body,
      audience: proof.audience,
      proofId: proof.id,
      approvedBy: proof.registeredBy,
      approvedAt: proof.enteredAt,
      status: '有效',
    }
    state.issuances.push(issuance)
    const stored = state.proofs.find((entry) => entry.id === proof.id)
    if (stored) {
      stored.issuanceId = issuance.id
      stored.round = issuance.round
      stored.revision = issuance.revision
    }
  })
  return state
}
