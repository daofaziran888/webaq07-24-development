<template>
  <section class="page">
    <header class="page-head">
      <div>
        <h2>退回通知</h2>
        <p class="page-desc">接班人在本窗口接办退回、核认原签字、完成更正准印并出具撤换回执。</p>
      </div>
      <div class="page-actions">
        <label class="inline-field">当班接班人
          <input v-model.trim="actor" aria-label="当班接班人" data-testid="successor-actor" />
        </label>
        <RouterLink class="btn" to="/print-proofs" data-testid="open-desk">印制校样</RouterLink>
      </div>
    </header>

    <p v-if="error" class="error-text" role="alert" data-testid="notice-error">{{ error }}</p>
    <p v-if="message" role="status" data-testid="notice-message">{{ message }}</p>

    <div v-if="!cases.length" class="empty-state">暂无退回通知</div>

    <article
      v-for="item in cases"
      :key="item.id"
      class="case-card"
      :data-testid="`case-${item.id}`"
      :data-status="item.status"
    >
      <header class="case-head">
        <div>
          <h3>第 {{ item.number }} 题 · 试卷 {{ item.paper }}</h3>
          <p class="case-meta">
            退回人 {{ item.returnedBy }} · 原校对员 {{ item.originalReviewer }} ·
            接班 {{ item.successor }} · 办件状态 {{ item.status }} · 轮次 第 {{ item.baseRound }} 轮
          </p>
        </div>
        <span class="badge" :data-status="item.status">{{ item.status }}</span>
      </header>

      <ol class="progress-list" data-testid="progress">
        <li
          v-for="step in progressOf(item)"
          :key="step.key"
          :class="{ done: step.done }"
          :data-step="step.key"
        >
          {{ step.label }}<span v-if="step.by"> · {{ step.by }}</span><span v-if="step.done"> ✓</span>
        </li>
      </ol>

      <div class="case-grid">
        <section>
          <h4>当班确认过的正文</h4>
          <div class="proof-preview" aria-label="当班确认正文" v-html="proofHTML(confirmedBody(item))" />
          <p class="hint">
            旧件正文：<span v-html="proofHTML(item.slip.before)" />
          </p>
          <p v-if="item.slip.signedBy" class="hint" data-testid="slip-signature">
            原校对员签字：{{ item.slip.signedBy }} · 更正准印单
          </p>
          <p class="hint" data-testid="qualification">
            当前办理资格：{{ qualification(item) }}
          </p>
        </section>

        <section>
          <h4>交件与凭据</h4>
          <p v-if="deliveries(item).length" class="hint" data-testid="delivery-proof">
            印务已交出旧件：{{ deliveries(item).map((slip) => slip.deliveredBy).join('、') }}
            （{{ deliveries(item).length }} 张签条）
          </p>
          <p v-else class="hint">还没有印务交件签条</p>

          <template v-if="!item.takenAt">
            <p class="hint">这次退回仍待处理，只有接班人接办后才会生成接办结果。</p>
            <button class="btn primary" type="button" data-testid="takeover" @click="takeover(item.id)">
              接办这次退回
            </button>
          </template>
          <template v-else>
            <p class="hint" data-testid="takeover-result">
              接办结果：{{ resultOf(item)?.takenBy }} 于 {{ format(resultOf(item)?.takenAt) }} 接办（来自 {{ resultOf(item)?.from }}）
            </p>
          </template>

          <template v-if="item.takenAt && !credential(item)">
            <button class="btn" type="button" data-testid="verify" @click="verify(item.id)">
              核认原签字对应本次更正文
            </button>
          </template>

          <template v-if="credential(item)">
            <p class="hint" data-testid="credential">
              核认凭据 {{ credential(item)!.code }} · {{ credential(item)!.status }} ·
              效力：{{ credential(item)!.effect }}
              <template v-if="credential(item)!.handedTo"> · 已交 {{ credential(item)!.handedTo }}</template>
            </p>
            <template v-if="credential(item)!.status !== '已交付'">
              <label class="filter-item">交给持旧件的印务员
                <input v-model.trim="handTargets[item.id]" :data-testid="`hand-target-${item.id}`" />
              </label>
              <button
                class="btn"
                type="button"
                data-testid="hand-credential"
                @click="hand(item.id)"
              >
                把核认凭据交给持旧件的印务员
              </button>
            </template>
          </template>
        </section>

        <section>
          <h4>更正办理</h4>
          <p class="hint" v-if="claimOf(item)">
            撤换申请 {{ claimOf(item)!.id }} · {{ claimOf(item)!.status }} ·
            领件轮次：{{ claimOf(item)!.boundRound ? `第 ${claimOf(item)!.boundRound} 轮` : '待签发' }}
          </p>
          <p class="hint" v-else>印务尚未凭凭据申请撤换</p>

          <label class="filter-item full">更正准印正文
            <textarea v-model="bodies[item.id]" data-testid="corrected-body" />
          </label>

          <div class="row-actions">
            <button
              class="btn"
              type="button"
              data-testid="approve-original"
              @click="approveOriginal(item.id)"
            >原轮更正准印</button>
            <button
              class="btn primary"
              type="button"
              data-testid="approve-independent"
              @click="approveIndependent(item.id)"
            >转入本轮独立复核并签发</button>
          </div>

          <div v-if="claimOf(item)" class="row-actions">
            <button class="btn" type="button" data-testid="inspect-claim" @click="inspect(item.id)">核对原撤换申请</button>
            <button class="btn" type="button" data-testid="issue-receipt" @click="issueReceiptFor(item.id)">出具撤换回执</button>
          </div>
          <p v-if="claimOf(item)?.status === '可领件'" class="hint" data-testid="await-pickup">
            更正件已签发，等待印务持原申请在印制校样领取后办结。
          </p>

          <div v-if="inspection && inspectedCase === item.id" class="inspection" data-testid="inspection">
            <p>{{ inspection.message }}</p>
            <p class="hint">
              凭据状态 {{ inspection.credentialStatus }} · 效力 {{ inspection.credentialEffect }} ·
              可用于原轮撤换：{{ inspection.usableForOriginalRound ? '是' : '否' }}
            </p>
          </div>
        </section>
      </div>

      <footer v-if="receipt(item)" class="receipt" data-testid="receipt">
        <h4>撤换回执 {{ receipt(item)!.code }}</h4>
        <p>当班获准正文：<span v-html="proofHTML(receipt(item)!.body)" /></p>
        <p>签发轮次：第 {{ receipt(item)!.round }} 轮 · 办理方式：{{ receipt(item)!.mode }} · 签发人：{{ receipt(item)!.approvedBy }}</p>
        <p>状态：{{ receipt(item)!.status }}</p>
        <button class="link" type="button" @click="copyReceipt(receipt(item)!.code)">复制回执号</button>
      </footer>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'

import { proofHTML } from '@/proof/content'
import type { Credential, RejectionCase, ReplacementClaim, ReplacementReceipt } from '@/proof/model'
import { PROOF_STATE_EVENT } from '@/proof/window'
import {
  approveIndependentRound,
  approveOriginalRound,
  credentialOf,
  deliveriesFor,
  handCredential,
  inspectClaim,
  issueReceipt,
  loadProofState,
  progressOf,
  receiptOf,
  takeOver,
  verifyOriginalSignature,
  type ClaimInspection,
} from '@/proof/store'

const ACTOR_KEY = 'exam-proof-desk:successor-actor'
const actor = ref(localStorage.getItem(ACTOR_KEY) || '接班人-乙')
const state = ref(loadProofState())
const error = ref('')
const message = ref('')
const bodies = reactive<Record<string, string>>({})
const handTargets = reactive<Record<string, string>>({})
const inspection = ref<ClaimInspection | null>(null)
const inspectedCase = ref('')
const copied = ref('')

const cases = computed(() => state.value.cases)

function reload(): void {
  state.value = loadProofState()
}
function onStorage(event: StorageEvent): void {
  if (event.key === 'exam-proof-desk:print-proof-v2' || event.key === null) reload()
}

onMounted(() => {
  reload()
  window.addEventListener('storage', onStorage)
  window.addEventListener(PROOF_STATE_EVENT, reload)
})
onBeforeUnmount(() => {
  window.removeEventListener('storage', onStorage)
  window.removeEventListener(PROOF_STATE_EVENT, reload)
  localStorage.setItem(ACTOR_KEY, actor.value)
})

function run<T>(operation: () => T, success?: (result: T) => string): T | undefined {
  error.value = ''
  try {
    const result = operation()
    reload()
    window.dispatchEvent(new CustomEvent(PROOF_STATE_EVENT))
    message.value = success?.(result) ?? '已办理'
    return result
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
    reload()
    return undefined
  }
}

function takeover(caseId: string): void {
  run(() => takeOver(caseId, { takenBy: actor.value }), (result) =>
    result.created ? `已接办，接办结果 ${result.id}` : `这次退回收已有接办结果 ${result.id}`,
  )
}

function verify(caseId: string): void {
  run(
    () => verifyOriginalSignature(caseId, { verifier: actor.value, matches: true }),
    (result) => `已核认原签字，核认凭据 ${result.code}`,
  )
}

function hand(caseId: string): void {
  const target = handTargets[caseId]?.trim() || '印务员-丙'
  run(
    () => handCredential(caseId, { handedTo: target, by: actor.value }),
    (result) => `核认凭据已交给 ${result.handedTo}`,
  )
}

function approveOriginal(caseId: string): void {
  run(
    () => approveOriginalRound(caseId, { actor: originalReviewerOf(caseId), body: bodies[caseId] ?? '' }),
    (result) => `原轮更正准印完成，第 ${result.round} 轮`,
  )
}

function originalReviewerOf(caseId: string): string {
  return state.value.cases.find((item) => item.id === caseId)?.originalReviewer ?? ''
}

function approveIndependent(caseId: string): void {
  run(
    () => approveIndependentRound(caseId, { actor: actor.value, body: bodies[caseId] ?? '' }),
    (result) => `本轮独立复核已签发，第 ${result.round} 轮`,
  )
}

function issueReceiptFor(caseId: string): void {
  run(() => issueReceipt(caseId), (result) => `已出具撤换回执 ${result.code}`)
}

function inspect(caseId: string): void {
  run(
    () => inspectClaim(caseId),
    (result) => {
      inspectedCase.value = caseId
      inspection.value = result
      return result.message
    },
  )
}

function copyReceipt(code: string): void {
  copied.value = code
  void navigator.clipboard?.writeText(code)
  message.value = `回执号 ${code} 已复制，可回到印制校样下载`
}

function confirmedBody(row: RejectionCase): string {
  const approved = row.approvalIssuanceId
    ? state.value.issuances.find((item) => item.id === row.approvalIssuanceId)
    : undefined
  return approved?.body ?? row.slip.after ?? row.slip.before
}

function resultOf(row: RejectionCase) {
  return state.value.takeovers.find((item) => item.caseId === row.id)
}
function qualification(row: RejectionCase): string {
  if (row.status === '已办结') return '本次退回已办结，不能再签发'
  const credential = credentialOf(state.value, row.id)
  if (!credential) {
    return row.takenAt ? '待核认原签字' : '待接班人接办'
  }
  if (credential.effect === '已收回归本轮') {
    return `本轮独立复核（第 ${row.baseRound + 1} 轮起），原轮领件效力已收回`
  }
  if (state.value.claims.some((item) => item.caseId === row.id && item.status === '已领件')) {
    return '已领件办结'
  }
  return row.originalReviewer === actor.value
    ? `原轮更正（第 ${row.baseRound} 轮），可从旧页签发`
    : `原轮更正（第 ${row.baseRound} 轮），由 ${row.originalReviewer} 从旧页签发`
}

function credential(row: RejectionCase): Credential | undefined {
  return credentialOf(state.value, row.id)
}
function claimOf(row: RejectionCase): ReplacementClaim | undefined {
  return state.value.claims.find((item) => item.caseId === row.id)
}
function receipt(row: RejectionCase): ReplacementReceipt | undefined {
  return receiptOf(state.value, row.id)
}
function deliveries(row: RejectionCase) {
  return deliveriesFor(state.value, row.paper, row.number)
}
function format(value?: string): string {
  return value ? new Date(value).toLocaleString('zh-CN') : '—'
}

</script>
