<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChevronRight } from 'lucide-vue-next'
import type { Book } from './bridge'
import type { EpubEntry } from './epub'

const props = defineProps<{ book: Book; current?: string }>()
const emit = defineEmits<{ select: [chapter: string, anchor: string] }>()
const rows = computed(() => {
  const stack: number[] = []
  return (props.book.epub?.toc || []).flatMap((entry: EpubEntry, index) => {
    const id = props.book.chapters[entry.chapter]?.id
    if (!id) return []
    const toc = props.book.epub!.toc
    while (stack.length && toc[stack.at(-1)!].depth >= entry.depth) stack.pop()
    const parents = [...stack]
    stack.push(index)
    return [{ ...entry, id, index, parents, branch: (toc[index + 1]?.depth ?? -1) > entry.depth }]
  })
})
const expanded = ref<Record<number, boolean>>({})
watch(() => props.current, id => {
  for (const row of rows.value)
    if (row.id === id) row.parents.forEach(index => { expanded.value[index] = true })
}, { immediate: true })
</script>

<template>
  <ol class="epub-toc">
    <li v-for="row of rows" v-show="row.parents.every(index => expanded[index])" :key="row.index"
        :data-depth="Math.min(5, row.parents.length)">
      <button v-if="row.branch" type="button" class="twist" aria-label="展开或收起" :aria-expanded="!!expanded[row.index]"
              @click="expanded[row.index] = !expanded[row.index]"><ChevronRight /></button>
      <span v-else class="epubLeaf" aria-hidden="true"></span>
      <a :href="'#' + row.id" :class="{ here: row.id === current }"
         @click.prevent="emit('select', row.id, row.anchor)">{{ row.title }}</a>
    </li>
  </ol>
</template>
