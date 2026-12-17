<script setup lang="ts">
/**
 * 自绘图标集（内联 SVG，currentColor 描边）。
 * 全部为本仓自制几何图形，不使用第三方图标库资源。
 */
defineProps<{ name: string; size?: number }>()
</script>

<template>
  <svg
    class="app-icon"
    :width="size ?? 18"
    :height="size ?? 18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <template v-if="name === 'rocket'">
      <path d="M12 3c3.5 2 5.5 5.5 5.5 9.5L12 18l-5.5-5.5C6.5 8.5 8.5 5 12 3Z" />
      <circle cx="12" cy="9.5" r="1.6" />
      <path d="M8.5 17.5 7 21l3-1.2M15.5 17.5 17 21l-3-1.2" />
    </template>
    <template v-else-if="name === 'cube'">
      <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" />
      <path d="M4 7.5 12 12l8-4.5M12 12v9" />
    </template>
    <template v-else-if="name === 'symlink'">
      <path d="M9 15 15 9" />
      <path d="M11 6.5 13 4.5a3.5 3.5 0 0 1 5 5L16 11.5" />
      <path d="M13 17.5 11 19.5a3.5 3.5 0 0 1-5-5L8 12.5" />
    </template>
    <template v-else-if="name === 'globe'">
      <circle cx="12" cy="12" r="8.5" />
      <path
        d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.3 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.3-3.6-8.5S9.6 5.8 12 3.5Z"
      />
    </template>
    <template v-else-if="name === 'chart'">
      <path d="M4 20V10M10 20V5M16 20v-7M22 20H2" />
    </template>
    <template v-else-if="name === 'refresh'">
      <path d="M20 12a8 8 0 1 1-2.4-5.7" />
      <path d="M20 4v4h-4" />
    </template>
    <template v-else-if="name === 'folder'">
      <path
        d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2.5h8.5A1.5 1.5 0 0 1 21 10v7.5A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5v-10Z"
      />
    </template>
    <template v-else-if="name === 'file'">
      <path d="M6 3h8l4 4v14H6V3Z" />
      <path d="M14 3v4h4M9 12h6M9 16h6" />
    </template>
    <template v-else-if="name === 'folderOpen'">
      <path d="M3 8.5A1.5 1.5 0 0 1 4.5 7H9l2 2.5h8.5A1.5 1.5 0 0 1 21 11v2" />
      <path d="M3 10.5h18l-2.2 8.2A1.5 1.5 0 0 1 17.4 20H5.3a1.5 1.5 0 0 1-1.5-1.2L3 10.5Z" />
    </template>
    <template v-else-if="name === 'library'">
      <rect x="3" y="5" width="4" height="15" rx="1" />
      <rect x="8.5" y="3.5" width="4" height="16.5" rx="1" />
      <path d="M15 6.2 18.6 5l3 14.2-3.6 1.2L15 6.2Z" />
    </template>
    <template v-else-if="name === 'collection'">
      <rect x="3.5" y="8.5" width="17" height="12" rx="1.5" />
      <path d="M5.5 5.5h13M7 2.5h10" />
    </template>
    <template v-else-if="name === 'download'">
      <path d="M12 3v11M8 10.5l4 4 4-4" />
      <path d="M4 17.5v2A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5v-2" />
    </template>
    <template v-else-if="name === 'shirt'">
      <path d="M9 3.5 5 6l1.5 4 2-1V21h7V9l2 1L19 6l-4-2.5a3 3 0 0 1-6 0Z" />
    </template>
    <template v-else-if="name === 'sweep'">
      <path d="M4 20h16M7 20V9l2-5h6l2 5v11" />
      <path d="M9.5 12h5" />
    </template>
    <template v-else-if="name === 'preset'">
      <path d="m12 3 8 4.5-8 4.5-8-4.5L12 3Z" />
      <path d="m4 12 8 4.5 8-4.5M4 16.5 12 21l8-4.5" />
    </template>
    <template v-else-if="name === 'star'">
      <path
        d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1.1 5.8L12 16.9l-5.3 2.7 1.1-5.8L3.5 9.7l5.9-.8L12 3.5Z"
      />
    </template>
    <template v-else-if="name === 'settings'">
      <circle cx="12" cy="12" r="3" />
      <path
        d="M12 2.5v2.6M12 18.9v2.6M21.5 12h-2.6M5.1 12H2.5M18.7 5.3l-1.8 1.8M7.1 16.9l-1.8 1.8M18.7 18.7l-1.8-1.8M7.1 7.1 5.3 5.3"
      />
    </template>
    <template v-else-if="name === 'palette'">
      <path
        d="M12 3a9 9 0 1 0 0 18h1.5a2 2 0 0 0 0-4H13a2 2 0 0 1 0-4h4a4 4 0 0 0 4-4c0-3.3-4-6-9-6Z"
      />
      <circle cx="8" cy="9" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="12" cy="7" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="7.5" cy="13" r="1.1" fill="currentColor" stroke="none" />
    </template>
    <template v-else-if="name === 'search'">
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </template>
    <template v-else-if="name === 'lock'">
      <rect x="5.5" y="10.5" width="13" height="9.5" rx="2" />
      <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
    </template>
    <template v-else-if="name === 'info'">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v6M12 7.8v.1" />
    </template>
    <template v-else-if="name === 'grid'">
      <rect x="4" y="4" width="6.5" height="6.5" rx="1" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1" />
    </template>
    <template v-else-if="name === 'list'">
      <path d="M4 6h16M4 12h16M4 18h16" />
    </template>
    <template v-else-if="name === 'link'">
      <path d="M9.5 14.5 14.5 9.5" />
      <path d="M11 6.5 12.8 4.7a3.4 3.4 0 0 1 4.8 4.8L15.8 11" />
      <path d="M13 17.5 11.2 19.3a3.4 3.4 0 0 1-4.8-4.8L8.2 13" />
    </template>
    <template v-else-if="name === 'sliders'">
      <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="10" cy="17" r="2" />
    </template>
    <template v-else-if="name === 'trash'">
      <path d="M4 7h16M9.5 7V4.5h5V7" />
      <path d="M6.5 7l1 13h9l1-13" />
      <path d="M10 11v5M14 11v5" />
    </template>
    <template v-else-if="name === 'close'">
      <path d="M6 6l12 12M18 6 6 18" />
    </template>
    <template v-else-if="name === 'more'">
      <circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none" />
    </template>
    <template v-else-if="name === 'add'">
      <path d="M12 5v14M5 12h14" />
    </template>
    <template v-else-if="name === 'sortDesc'">
      <path d="M15 4v13.5" />
      <path d="m12.4 15 2.6 2.6 2.6-2.6" />
      <rect x="4.5" y="10.5" width="6.5" height="7.5" rx="1.4" />
    </template>
    <template v-else-if="name === 'sortAsc'">
      <path d="M15 17V3.5" />
      <path d="m12.4 6 2.6-2.6L17.6 6" />
      <rect x="4.5" y="10.5" width="6.5" height="7.5" rx="1.4" />
    </template>
    <template v-else-if="name === 'deps'">
      <path d="M4.5 5.5h5.5v5.5H4.5zM4.5 13h5.5v5.5H4.5zM13 13h5.5v5.5H13z" />
      <path d="M15.7 3.2v4.4M13.5 5.4h4.4" />
    </template>
    <template v-else-if="name === 'export'">
      <path
        d="M13.5 4.5H6.2A1.7 1.7 0 0 0 4.5 6.2v11.6a1.7 1.7 0 0 0 1.7 1.7h11.6a1.7 1.7 0 0 0 1.7-1.7v-7.3"
      />
      <path d="M14.6 6.5h4.9v4.9" />
      <path d="m8.6 15.4 10.6-10.6" />
    </template>
    <template v-else-if="name === 'person'">
      <circle cx="12" cy="8" r="3.6" />
      <path d="M4.8 20.2c.6-4 3.6-6.2 7.2-6.2s6.6 2.2 7.2 6.2" />
    </template>
    <template v-else-if="name === 'hair'">
      <path
        d="M5 13c0-4.4 3.1-8 7-8s7 3.6 7 8c0 1.6-.5 2.6-1.4 3.4-.6-3-2.6-4.6-5.6-4.6S7 13.4 6.4 16.4C5.5 15.6 5 14.6 5 13Z"
      />
      <path d="M6.5 16.5c1.6 1.6 3.4 2.4 5.5 2.4s3.9-.8 5.5-2.4" />
    </template>
    <template v-else-if="name === 'pose'">
      <circle cx="12" cy="4.6" r="2.1" />
      <path d="M12 7v6M12 9.5 8 12M12 9.5 16 12M12 13l-3 6M12 13l3 6" />
    </template>
    <template v-else-if="name === 'morph'">
      <path d="M4 18c2.5-1.5 4-4 4-7s1.5-5.5 4-7" />
      <path d="M4 6c2.5 1.5 4 4 4 7s1.5 5.5 4 7" />
      <path d="M13 12h7" />
    </template>
    <template v-else-if="name === 'skin'">
      <path d="M12 3.5c4.7 0 8.5 3.8 8.5 8.5s-3.8 8.5-8.5 8.5S3.5 16.7 3.5 12 7.3 3.5 12 3.5Z" />
      <path d="M8.5 10.5v.1M15.5 10.5v.1M8.5 15c1 1.2 2.2 1.8 3.5 1.8s2.5-.6 3.5-1.8" />
    </template>
    <template v-else-if="name === 'plugin'">
      <circle cx="12" cy="12" r="2.6" />
      <path
        d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3M6 6l2.1 2.1M15.9 15.9 18 18M18 6l-2.1 2.1M8.1 15.9 6 18"
      />
    </template>
    <template v-else-if="name === 'scene'">
      <rect x="3.5" y="5.5" width="17" height="13" rx="1.6" />
      <path d="M8 5.5V3M16 5.5V3M3.5 10h17" />
    </template>
    <template v-else-if="name === 'bolt'">
      <path d="M13 3 5.5 13.5H11L10 21l7.5-10.5H12L13 3Z" />
    </template>
    <template v-else-if="name === 'copy'">
      <rect x="8.5" y="8.5" width="11.5" height="11.5" rx="1.6" />
      <path
        d="M15.5 8.5V5.6A1.6 1.6 0 0 0 13.9 4H5.6A1.6 1.6 0 0 0 4 5.6v8.3a1.6 1.6 0 0 0 1.6 1.6h2.9"
      />
    </template>
    <template v-else-if="name === 'leaf'">
      <path d="M5 19c0-8 6-14 14-14 0 8-6 14-14 14Z" />
      <path d="M5 19 15 9" />
    </template>
    <template v-else-if="name === 'back'">
      <path d="M19 12H5" />
      <path d="m11 6-6 6 6 6" />
    </template>
    <template v-else-if="name === 'edit'">
      <path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3Z" />
      <path d="m14 6 3 3" />
    </template>
    <template v-else-if="name === 'cloud'">
      <path d="M7 18a4 4 0 0 1-.6-7.96 5.5 5.5 0 0 1 10.7-.9A3.5 3.5 0 0 1 17.5 18H7Z" />
    </template>
    <template v-else-if="name === 'presetDots'">
      <circle cx="6" cy="6" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="12" cy="6" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="18" cy="6" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="6" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="18" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="6" cy="18" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="12" cy="18" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="18" cy="18" r="1.5" fill="currentColor" stroke="none" />
    </template>
    <template v-else-if="name === 'addCircle'">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 8v8M8 12h8" />
    </template>
    <template v-else-if="name === 'selectCircle'">
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="6.6" />
    </template>
    <template v-else-if="name === 'invert'">
      <path
        d="M6 5.5h7.2c2.2 0 3.6.9 4.5 2.2.8 1.2 1.1 2.8 1.1 4.3s-.3 3.1-1.1 4.3c-.9 1.3-2.3 2.2-4.5 2.2H8.4"
      />
      <path d="m10.6 15 -3 3 3 3" transform="translate(0 -1.5)" />
    </template>
    <template v-else-if="name === 'checkCircle'">
      <circle cx="12" cy="12" r="8.5" />
      <path d="m8.2 12.3 2.5 2.6 5.1-5.5" />
    </template>
    <template v-else-if="name === 'closeCircle'">
      <circle cx="12" cy="12" r="8.5" />
      <path d="m9.4 9.4 5.2 5.2M14.6 9.4l-5.2 5.2" />
    </template>
    <template v-else-if="name === 'controller'">
      <path
        d="M7.6 7.5h8.8c2.8 0 4.4 2.1 4.9 5.2.4 2.5.2 4.3-1.4 4.9-1.3.5-2.5-.5-3.5-2-.6-.9-1.3-1.3-2.4-1.3h-4c-1.1 0-1.8.4-2.4 1.3-1 1.5-2.2 2.5-3.5 2-1.6-.6-1.8-2.4-1.4-4.9.5-3.1 2.1-5.2 4.9-5.2Z"
      />
      <path d="M8 10.4v3.2M6.4 12h3.2" />
      <circle cx="15.2" cy="11" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="16.9" cy="12.8" r="0.9" fill="currentColor" stroke="none" />
    </template>
    <template v-else-if="name === 'caret'">
      <path d="m9 6 6 6-6 6" />
    </template>
    <template v-else-if="name === 'chevron-down'">
      <path d="m6 9 6 6 6-6" />
    </template>
    <template v-else-if="name === 'check'">
      <path d="m5 12.5 4.5 4.5L19 7" />
    </template>
    <template v-else-if="name === 'stop'">
      <rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none" />
    </template>
    <template v-else>
      <circle cx="12" cy="12" r="3" />
    </template>
  </svg>
</template>

<style scoped>
.app-icon {
  display: block;
  flex: none;
}
</style>
