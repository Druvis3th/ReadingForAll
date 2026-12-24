<script setup lang="ts" generic="T extends string | number | boolean">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { Check, ChevronDown } from "lucide-vue-next";

export interface PickerOption<V = string | number | boolean> {
  value: V;
  label: string;
  disabled?: boolean;
  dot?: string;
  divider?: boolean;
  action?: () => void;
}

const props = withDefaults(
  defineProps<{
    modelValue: T;
    options: PickerOption<T>[];
    ariaLabel?: string;
    placeholder?: string;
    searchable?: boolean;
    disabled?: boolean;
    triggerClass?: string;
    dot?: string;
  }>(),
  {
    ariaLabel: "",
    placeholder: "请选择",
    searchable: false,
    disabled: false,
    triggerClass: "",
    dot: "",
  },
);

const emit = defineEmits<{
  (e: "update:modelValue", value: T): void;
  (e: "change", value: T): void;
}>();

const open = ref(false);
const query = ref("");
const trigger = ref<HTMLButtonElement>();
const menu = ref<HTMLElement>();
const menuHost = ref<HTMLElement | string>("body");
const searchInput = ref<HTMLInputElement>();
const posStyle = ref<Record<string, string>>({});

const selected = computed(() =>
  props.options.find(
    (o) => !o.action && String(o.value) === String(props.modelValue),
  ),
);
const currentDot = computed(() => props.dot || selected.value?.dot || "");
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return props.options;
  return props.options.filter(
    (o) => o.action || o.label.toLowerCase().includes(q),
  );
});

function positionMenu() {
  const btn = trigger.value;
  const box = menu.value;
  if (!btn || !box) return;
  const r = btn.getBoundingClientRect();
  const minW = Math.min(window.innerWidth - 20, Math.max(188, r.width));
  const spaceBelow = window.innerHeight - r.bottom - 10;
  const spaceAbove = r.top - 10;
  const down = spaceBelow >= Math.min(box.scrollHeight + 12, 320) || spaceBelow >= spaceAbove;
  const maxH = Math.max(96, Math.min(340, down ? spaceBelow : spaceAbove));
  const width = Math.max(minW, box.offsetWidth);
  const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
  const top = down
    ? r.bottom + 5
    : Math.max(8, r.top - Math.min(box.scrollHeight, maxH) - 5);
  posStyle.value = {
    minWidth: `${minW}px`,
    maxHeight: `${maxH}px`,
    left: `${left}px`,
    top: `${top}px`,
  };
}

function close(restoreFocus = false) {
  if (!open.value) return;
  open.value = false;
  query.value = "";
  if (restoreFocus) trigger.value?.focus({ preventScroll: true });
}

async function toggle() {
  if (props.disabled) return;
  if (open.value) {
    close(true);
    return;
  }
  // A modal makes controls outside its subtree inert, even at a higher z-index.
  menuHost.value = trigger.value?.closest("dialog") || "body";
  open.value = true;
  query.value = "";
  await nextTick();
  positionMenu();
  await nextTick();
  positionMenu();
  if (props.searchable && props.options.length > 7) {
    searchInput.value?.focus({ preventScroll: true });
  } else {
    const active =
      menu.value?.querySelector<HTMLButtonElement>(
        'button[aria-selected="true"]:not(:disabled)',
      ) ||
      menu.value?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    active?.focus({ preventScroll: true });
  }
}

function choose(opt: PickerOption<T>) {
  if (opt.disabled) return;
  close(true);
  if (opt.action) {
    opt.action();
    return;
  }
  emit("update:modelValue", opt.value);
  emit("change", opt.value);
}

function onMenuKey(e: KeyboardEvent) {
  if (e.key === "Tab") {
    close(false);
    return;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    close(true);
    return;
  }
  if (!["ArrowDown", "ArrowUp", "Enter"].includes(e.key)) return;
  const buttons = Array.from(
    menu.value?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ||
      [],
  );
  if (!buttons.length) return;
  const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
  if (e.key === "Enter" && document.activeElement !== searchInput.value) {
    e.preventDefault();
    e.stopPropagation();
    buttons[Math.max(0, idx)]?.click();
    return;
  }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    e.stopPropagation();
    const next =
      idx < 0
        ? e.key === "ArrowDown"
          ? 0
          : buttons.length - 1
        : (idx + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) %
          buttons.length;
    buttons[next]?.focus();
  }
}

function onOutside(e: Event) {
  if (!open.value) return;
  const t = e.target as Node;
  if (!trigger.value?.contains(t) && !menu.value?.contains(t)) close(false);
}

function onScroll(e: Event) {
  if (!open.value) return;
  const t = e.target as Node;
  if (!menu.value?.contains(t)) close(false);
}

onMounted(() => {
  document.addEventListener("pointerdown", onOutside, true);
  document.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", () => close(false));
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onOutside, true);
  document.removeEventListener("scroll", onScroll, true);
});
</script>

<template>
  <button
    ref="trigger"
    type="button"
    class="picker"
    :class="triggerClass"
    :aria-label="ariaLabel || selected?.label || placeholder"
    :aria-expanded="open"
    :disabled="disabled"
    @click="toggle"
  >
    <i v-if="currentDot" class="pickerDot" :style="{ background: currentDot }"></i>
    <span>{{ selected?.label || placeholder }}</span>
    <ChevronDown class="pickerChevron" />
  </button>
  <Teleport :to="menuHost">
    <div
      v-if="open"
      ref="menu"
      class="fly"
      role="listbox"
      :aria-label="ariaLabel || placeholder"
      :style="posStyle"
      @keydown="onMenuKey"
    >
      <input
        v-if="searchable && options.length > 7"
        ref="searchInput"
        v-model="query"
        placeholder="搜索选项"
        aria-label="搜索选项"
      />
      <template v-for="(opt, idx) in filtered" :key="String(opt.value) + '-' + idx">
        <hr v-if="opt.divider" class="flyDivider" />
        <button
          type="button"
          role="option"
          :data-value="String(opt.value)"
          :aria-selected="!opt.action && String(opt.value) === String(modelValue)"
          :disabled="opt.disabled"
          @click="choose(opt)"
        >
          <i v-if="opt.dot" :style="{ background: opt.dot }"></i>
          <span>{{ opt.label }}</span>
          <Check
            v-if="!opt.action && String(opt.value) === String(modelValue)"
            class="flyCheck"
          />
        </button>
      </template>
    </div>
  </Teleport>
</template>
