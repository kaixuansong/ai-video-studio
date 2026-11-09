<script setup lang="ts">
import { computed } from 'vue'
import { marked } from 'marked'
import DOMPurify from 'dompurify'

const props = defineProps<{ content: string }>()

// 模型正文仍是字符串：先解析Markdown，再净化HTML，最后才交给v-html。
// 只开放文字排版，不允许图片、表单、脚本或模型自带的样式／事件。
const html = computed(() => DOMPurify.sanitize(marked.parse(props.content, { async: false, breaks: true }), {
  ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'ul', 'ol', 'li', 'blockquote',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td'],
  ALLOWED_ATTR: ['href', 'title', 'start'],
  ALLOW_DATA_ATTR: false,
}))
</script>

<template>
  <div class="markdown-text" v-html="html"></div>
</template>

<style scoped>
.markdown-text { white-space: normal; line-height: 1.85; overflow-wrap: anywhere; }
.markdown-text :deep(p) { margin: .65em 0; }
.markdown-text :deep(p:first-child) { margin-top: 0; }
.markdown-text :deep(p:last-child) { margin-bottom: 0; }
.markdown-text :deep(h1), .markdown-text :deep(h2), .markdown-text :deep(h3),
.markdown-text :deep(h4), .markdown-text :deep(h5), .markdown-text :deep(h6) { font-size: 1.08em; margin: 1em 0 .4em; color: #29465c; }
.markdown-text :deep(ul), .markdown-text :deep(ol) { margin: .6em 0; padding-left: 1.5em; }
.markdown-text :deep(li) { margin: .2em 0; }
.markdown-text :deep(code) { padding: .1em .35em; border-radius: 4px; background: #edf2f6; font-size: .92em; }
.markdown-text :deep(pre) { margin: .7em 0; padding: 10px 12px; overflow-x: auto; border-radius: 7px; background: #f2f5f8; white-space: pre; }
.markdown-text :deep(pre code) { padding: 0; background: none; }
.markdown-text :deep(blockquote) { margin: .7em 0; padding-left: 12px; border-left: 3px solid #b6dce5; color: #75879a; }
.markdown-text :deep(a) { color: #1583a6; text-decoration: underline; }
.markdown-text :deep(table) { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; margin: .7em 0; }
.markdown-text :deep(th), .markdown-text :deep(td) { border: 1px solid #dde6ec; padding: 5px 9px; text-align: left; }
.markdown-text :deep(th) { background: #f5f8fa; }
.markdown-text :deep(hr) { margin: 1em 0; border: 0; border-top: 1px solid #e5edf2; }
</style>
