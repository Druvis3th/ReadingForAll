<script setup lang="ts">
import { ref, watch, nextTick } from 'vue'
import { X } from 'lucide-vue-next'
import { useStudy } from './study'

const app = useStudy()
const dlg = ref<HTMLDialogElement>()
const inputEl = ref<HTMLInputElement>()
const okBtn = ref<HTMLButtonElement>()
const cancelBtn = ref<HTMLButtonElement>()
const draft = ref('')
let active = false

watch(
  () => app.modalReq,
  async (req) => {
    if (!req) {
      if (dlg.value?.open) dlg.value.close()
      return
    }
    draft.value = req.kind === 'prompt' ? req.value ?? '' : ''
    active = true
    await nextTick()
    const el = dlg.value
    if (!el) return
    if (!el.open) el.showModal()
    await nextTick()
    if (req.kind === 'prompt') {
      inputEl.value?.focus()
      inputEl.value?.select()
    } else if (req.danger) {
      cancelBtn.value?.focus()
    } else {
      okBtn.value?.focus()
    }
  },
)

function submit() {
  const req = app.modalReq
  if (!req) return
  if (req.kind === 'prompt' && !draft.value.trim()) {
    inputEl.value?.focus()
    return
  }
  dlg.value?.close('ok')
}

function cancel() {
  dlg.value?.close('cancel')
}

function onClose() {
  const el = dlg.value
  const result = el?.returnValue || ''
  if (el) el.returnValue = ''
  if (!active) return
  active = false
  const req = app.modalReq
  if (!req) return
  if (result === 'ok') {
    app.finishModal(req.kind === 'prompt' ? draft.value : true)
  } else {
    app.finishModal(req.kind === 'prompt' ? null : false)
  }
}
</script>
<template>
  <dialog
    ref="dlg"
    id="confirmDialog"
    class="confirmDialog"
    closedby="any"
    aria-labelledby="confirmTitle"
    :aria-describedby="app.modalReq?.message ? 'confirmDesc' : undefined"
    @close="onClose"
  >
    <template v-if="app.modalReq">
      <div class="heading flex">
        <h2 id="confirmTitle">{{ app.modalReq.title }}</h2>
        <button
          type="button"
          class="push tool closeBtn"
          aria-label="关闭"
          title="关闭 (Esc)"
          @click="cancel"
        >
          <X />
        </button>
      </div>
      <p v-if="app.modalReq.message" id="confirmDesc" class="confirmDesc">
        {{ app.modalReq.message }}
      </p>
      <form class="confirmForm" @submit.prevent="submit">
        <input
          v-if="app.modalReq.kind === 'prompt'"
          ref="inputEl"
          id="confirmInput"
          v-model="draft"
          :placeholder="app.modalReq.placeholder || ''"
          :aria-label="app.modalReq.title"
          required
        />
        <div class="actions confirmActions">
          <button
            ref="cancelBtn"
            id="confirmCancel"
            type="button"
            @click="cancel"
          >
            {{ app.modalReq.cancelText || '取消' }}
          </button>
          <button
            ref="okBtn"
            id="confirmOk"
            type="submit"
            :class="app.modalReq.danger ? 'pill dangerPill' : 'pill'"
          >
            {{ app.modalReq.confirmText || '确认' }}
          </button>
        </div>
      </form>
    </template>
  </dialog>
</template>
