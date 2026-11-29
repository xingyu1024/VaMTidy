<script setup lang="ts">
/**
 * 应用根组件。
 *
 * 路由结构（见 router/index.ts）：
 *   - 5 条 shell 路由：组件为整页布局，自带全屏容器；
 *   - 3 个业务分区：组件为 ShellLayout，内部再渲染具体页面。
 * 因此根组件只需一层 RouterView，不需要额外包裹。
 */
</script>

<template>
  <RouterView />
</template>
