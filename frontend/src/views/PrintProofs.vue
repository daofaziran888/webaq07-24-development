<template>
  <section class="page">
    <header class="page-head">
      <div>
        <h2>印制校样</h2>
        <p class="page-desc">登记校样、核对印制范围并签发考生版。退回后的更正与领件在「退回通知」里接续。</p>
      </div>
      <div class="page-actions">
        <label class="inline-field">经手校对员
          <input v-model.trim="reviewer" aria-label="经手校对员" data-testid="reviewer-actor" />
        </label>
        <label class="inline-field">经手印务员
          <input v-model.trim="actor" aria-label="经手印务员" data-testid="printing-actor" />
        </label>
        <RouterLink class="btn" to="/return-notices" data-testid="open-notices">退回通知</RouterLink>
      </div>
    </header>

    <p v-if="errorText" class="error-text" role="alert" data-testid="desk-error">{{ errorText }}</p>

    <form class="filter-bar" @submit.prevent="register">
      <label class="filter-item">试卷号<input v-model.trim="draft.paper" required></label>
      <label class="filter-item">题号<input v-model.trim="draft.number" required></label>
      <label class="filter-item">用途
        <select v-model="draft.audience"><option>考生</option><option>内部</option></select>
      </label>
      <label class="filter-item">校样正文<textarea v-model="draft.body" required /></label>
      <label class="filter-item">内部备注<input v-model="draft.note"></label>
      <button class="btn primary" type="submit">登记校样</button>
    </form>

    <p v-if="message" role="status" data-testid="desk-message">{{ message }}</p>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr><th>试卷号</th><th>题号</th><th>用途</th><th>校样预览</th><th>当班已准印正文</th><th>内部备注</th><th>状态</th><th>轮次</th><th>办理</th></tr>
      </thead>
      <tbody>
        <tr v-for="proof in proofs" :key="proof.id" :data-testid="`proof-${proof.id}`" :data-status="proof.status">
          <td>{{ proof.paper }}</td><td>{{ proof.number }}</td><td>{{ proof.audience }}</td>
          <td><div aria-label="校样预览" v-html="proofHTML(proof.body)" /></td>
          <td>
            <div v-if="confirmedFor(proof)" :aria-label="`第 ${proof.number} 题当班准印正文`" v-html="proofHTML(confirmedFor(proof)!.body)" />
            <span v-else class="hint">尚无有效准印</span>
            <span v-if="confirmedFor(proof)" class="hint">第 {{ confirmedFor(proof)!.round }} 轮 · {{ confirmedFor(proof)!.approvedBy }}</span>
          </td>
          <td>{{ proof.note }}</td><td>{{ proof.status }}</td>
          <td>{{ proof.round ? `第 ${proof.round} 轮` : '—' }}</td>
          <td class="row-actions">
            <button type="button" class="link" @click="approve(proof.id)">准印</button>
            <button type="button" class="link" @click="openReturn(proof)">退回</button>
            <button type="button" class="link" @click="deliver(proof.id)">交出旧件</button>
            <button
              v-if="openCaseFor(proof)"
              type="button"
              class="link"
              :data-testid="`late-approval-${proof.id}`"
              @click="lateApproval(proof)"
            >旧页补交更正准印</button>
          </td>
        </tr>
        <tr v-if="!proofs.length"><td colspan="9">暂无校样</td></tr>
      </tbody>
    </table></div>

    <section v-if="lateProof" class="inline-panel" aria-label="旧页补交更正准印">
      <h3>旧页补交更正准印 · 第 {{ lateProof.number }} 题</h3>
      <label class="filter-item full">更正准印正文
        <textarea v-model="lateBody" data-testid="late-body" />
      </label>
      <button class="btn primary" type="button" data-testid="confirm-late" @click="confirmLate">提交更正准印</button>
      <button class="btn ghost" type="button" @click="lateProof = null">取消</button>
    </section>

    <section v-if="returning" class="inline-panel" aria-label="退回校样">
      <h3>退回第 {{ returning.number }} 题</h3>
      <label class="filter-item">接班审校员<input v-model.trim="successor" data-testid="successor-input" /></label>
      <label class="filter-item">退回原因<input v-model.trim="reason" /></label>
      <button class="btn primary" type="button" data-testid="confirm-return" @click="confirmReturn">生成退回通知</button>
      <button class="btn ghost" type="button" @click="returning = null">取消</button>
    </section>

    <form class="filter-bar" @submit.prevent="issue">
      <label class="filter-item">签发试卷号
        <select v-model="issuePaper" required><option disabled value="">选择试卷</option><option v-for="paper in papers" :key="paper">{{ paper }}</option></select>
      </label>
      <label class="filter-item">撤换回执号（可选）
        <input v-model.trim="receiptCode" placeholder="RCPT-…" data-testid="receipt-code" />
      </label>
      <button class="btn" type="submit" :disabled="!canIssue" data-testid="issue-button">下载考生校样</button>
      <p aria-live="polite" data-testid="issue-status">{{ available.length }} 题可签发<template v-if="receiptCode"> · 凭回执下载</template></p>
    </form>

    <p v-if="inspection" class="hint" data-testid="claim-inspection">{{ inspection.message }}</p>

    <section v-if="receipts.length" class="notice-strip" aria-label="撤换回执">
      <h3>已办结的撤换回执</h3>
      <ul>
        <li v-for="item in receipts" :key="item.id" :data-testid="`desk-receipt-${item.id}`">
          回执 {{ item.code }} · 第 {{ item.number }} 题 · 第 {{ item.round }} 轮 ·
          {{ item.mode }} · 签发人 {{ item.approvedBy }}
          <button class="link" type="button" @click="useReceipt(item.code, item.paper)">填入回执号并选定试卷</button>
        </li>
      </ul>
    </section>

    <section class="notice-strip" aria-label="跨窗口待办">
      <h3>跨窗口待办</h3>
      <ul>
        <li v-for="item in openCases" :key="item.id" :data-testid="`desk-case-${item.id}`">
          <strong>第 {{ item.number }} 题</strong>
          · {{ item.status }} · {{ item.successor }}（接办人）
          <span v-if="item.approvalIssuanceId"> · 已签发</span>
          <span v-if="item.takenAt"> · 已接办</span>
          <span v-if="item.credentialId"> · 已有核认凭据</span>
          <span v-if="credentialOfCase(item.id)"> · 凭据{{ credentialOfCase(item.id)!.status }}</span>
          <RouterLink to="/return-notices">去退回通知处理</RouterLink>
          <button class="link" type="button" :data-testid="`late-slip-${item.id}`" @click="lateSlip(item.id)">
            补登迟到的交件签条
          </button>
          <button
            v-if="credentialOfCase(item.id)?.status === '已交付' && !claimFor(item.id)"
            class="link"
            type="button"
            :data-testid="`apply-${item.id}`"
            @click="applyClaim(item.id)"
          >凭核认凭据申请撤换旧件</button>
          <button
            v-if="claimFor(item.id)"
            class="link"
            type="button"
            :data-testid="`inspect-${item.id}`"
            @click="inspect(item.id)"
          >核对原撤换申请</button>
          <button
            v-if="claimFor(item.id)?.status === '可领件'"
            class="link"
            type="button"
            :data-testid="`pickup-${item.id}`"
            @click="pickup(item.id)"
          >凭原申请领取更正件</button>
        </li>
        <li v-if="!openCases.length">当前没有未办结的退回待办</li>
      </ul>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'

import { proofHTML } from '@/proof/content'
import { downloadPrintDocument, printableIssuances } from '@/proof/printing'
import type { Proof, ProofInput } from '@/proof/model'
import {
  applyForReplacement,
  approveProof,
  attachLateDelivery,
  credentialOf,
  currentIssuance,
  inspectClaim,
  issueReceipt,
  loadProofState,
  pickUpReplacement,
  recordDelivery,
  registerProof,
  resolveIssue,
  returnProof,
  submitLateApproval,
  type ClaimInspection,
} from '@/proof/store'
import { PROOF_STATE_EVENT } from '@/proof/window'

const ACTOR_KEY = 'exam-proof-desk:printing-actor'

const REVIEWER_KEY = 'exam-proof-desk:reviewer-actor'
const reviewer = ref(localStorage.getItem(REVIEWER_KEY) || '校对员-甲')
const actor = ref(localStorage.getItem(ACTOR_KEY) || '印务员-丙')
const draft = reactive<ProofInput>({ paper: '', number: '', body: '', audience: '考生', note: '' })
const state = ref(loadProofState())
const message = ref('')
const errorText = ref('')
const issuePaper = ref('')
const receiptCode = ref('')
const returning = ref<Proof | null>(null)
const lateProof = ref<Proof | null>(null)
const lateBody = ref('')
const inspection = ref<ClaimInspection | null>(null)
const successor = ref('接班人-乙')
const reason = ref('')

const proofs = computed(() => state.value.proofs)
const papers = computed(() => Array.from(new Set([
  ...state.value.proofs.map((proof) => proof.paper),
  ...state.value.receipts.map((receipt) => receipt.paper),
])))
const available = computed(() => printableIssuances(state.value.issuances, issuePaper.value))
const openCases = computed(() =>
  state.value.cases.filter((item) => item.status !== '已办结'),
)
const receipts = computed(() => state.value.receipts)

function useReceipt(code: string, paper: string): void {
  receiptCode.value = code
  issuePaper.value = paper
  message.value = `已带上回执 ${code}，可直接下载第 ${paper} 卷考生校样`
}
const canIssue = computed(() => available.value.length > 0 || receiptCode.value.trim() !== '')

function reload(): void {
  state.value = loadProofState()
}
function onStorage(event: StorageEvent): void {
  if (event.key === 'exam-proof-desk:print-proof-v2' || event.key === null) reload()
}
function sync(): void {
  reload()
  window.dispatchEvent(new CustomEvent(PROOF_STATE_EVENT))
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
  localStorage.setItem(REVIEWER_KEY, reviewer.value)
})

function confirmedFor(proof: Proof) {
  return currentIssuance(state.value, proof.paper, proof.number)
}

function openCaseFor(proof: Proof) {
  return state.value.cases.find(
    (item) =>
      item.proofId === proof.id &&
      item.status !== '已办结' &&
      (item.status === '待接办' || item.status === '复核中'),
  )
}

function lateApproval(proof: Proof): void {
  lateProof.value = proof
  lateBody.value = proof.body
}

function confirmLate(): void {
  const proof = lateProof.value
  if (!proof) return
  const open = openCaseFor(proof)
  if (!open) {
    message.value = '这次退回没有可继续的待办'
    return
  }
  try {
    errorText.value = ''
    submitLateApproval(open.id, { actor: reviewer.value, body: lateBody.value })
    lateProof.value = null
    sync()
    message.value = '已从旧页补交更正准印，等待待办核对与签发'
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : String(error)
  }
}

function claimFor(caseId: string) {
  return state.value.claims.find((item) => item.caseId === caseId)
}

function credentialOfCase(caseId: string) {
  return credentialOf(state.value, caseId)
}

function lateSlip(caseId: string): void {
  try {
    errorText.value = ''
    attachLateDelivery(caseId, { deliveredBy: actor.value })
    sync()
    message.value = '已补登迟到的交件签条'
  } catch (error) {
    message.value = error instanceof Error ? error.message : String(error)
  }
}

function applyClaim(caseId: string): void {
  try {
    errorText.value = ''
    applyForReplacement(caseId, { appliedBy: actor.value })
    sync()
    message.value = '已凭核认凭据申请撤换旧件'
  } catch (error) {
    message.value = error instanceof Error ? error.message : String(error)
  }
}

function pickup(caseId: string): void {
  try {
    errorText.value = ''
    const result = pickUpReplacement(caseId, { pickedBy: actor.value })
    const receipt = issueReceipt(caseId)
    sync()
    receiptCode.value = receipt.code
    issuePaper.value = receipt.paper
    message.value = `已领取第 ${result.issuance.round} 轮更正件，撤换回执 ${receipt.code} 已出具`
  } catch (error) {
    message.value = error instanceof Error ? error.message : String(error)
  }
}

function inspect(caseId: string): void {
  try {
    errorText.value = ''
    inspection.value = inspectClaim(caseId)
    message.value = inspection.value.message
    reload()
  } catch (error) {
    message.value = error instanceof Error ? error.message : String(error)
  }
}

function register(): void {
  try {
    errorText.value = ''
    const proof = registerProof(draft, { registeredBy: reviewer.value })
    sync()
    issuePaper.value = proof.paper
    draft.number = ''
    draft.body = ''
    draft.note = ''
    message.value = '校样已登记'
  } catch (error) {
    message.value = error instanceof Error ? error.message : String(error)
  }
}

function approve(id: string): void {
  try {
    errorText.value = ''
    approveProof(id, { actor: reviewer.value })
    sync()
    message.value = '校样已准印'
  } catch (error) {
    message.value = error instanceof Error ? error.message : String(error)
  }
}

function openReturn(proof: Proof): void {
  returning.value = proof
  reason.value = ''
}

function confirmReturn(): void {
  const proof = returning.value
  if (!proof) return
  try {
    errorText.value = ''
    returnProof(proof.id, {
      returnedBy: reviewer.value,
      successor: successor.value,
      reason: reason.value || '印制校样退回',
    })
    returning.value = null
    sync()
    message.value = '已退回，退回通知已生成'
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : String(error)
  }
}

function deliver(id: string): void {
  try {
    errorText.value = ''
    recordDelivery(id, { deliveredBy: actor.value })
    sync()
    message.value = '已登记交出旧件'
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : String(error)
  }
}

function issue(): void {
  const resolution = resolveIssue({ paper: issuePaper.value, receiptCode: receiptCode.value })
  reload()
  if (!resolution.ok) {
    errorText.value = ''
    message.value = resolution.message
    return
  }
  errorText.value = ''
  if (resolution.receipt) {
    const issued = state.value.issuances.find((item) => item.id === resolution.receipt!.issuanceId)
    if (!issued) {
      message.value = '回执对应的签发件已不可用'
      return
    }
    downloadPrintDocument([issued], issuePaper.value)
    message.value = `已按回执 ${resolution.receipt.code} 下载第 ${resolution.receipt.round} 轮考生校样`
    return
  }
  downloadPrintDocument(state.value.issuances, issuePaper.value)
  message.value = '已下载考生校样'
}
</script>
