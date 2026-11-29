<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { NButton, useMessage } from 'naive-ui'
import type { CarouselItem } from '@vamtidy/contracts'
import { api } from '../../api'

const { t } = useI18n()
const router = useRouter()
const message = useMessage()
const AUTOPLAY_DELAY = 7000
const items = ref<CarouselItem[]>([])
const active = ref(0)
const hovered = ref(false)
const focusWithin = ref(false)
const motionQuery = typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : null
const reducedMotion = ref(motionQuery?.matches ?? false)
let timer: ReturnType<typeof setInterval> | null = null

async function load(): Promise<void> {
  items.value = ((await api.app.carouselList()) as CarouselItem[]) ?? []
  active.value = 0
}

function clearTimer(): void {
  if (timer) clearInterval(timer)
  timer = null
}

function syncTimer(): void {
  clearTimer()
  if (items.value.length < 2 || hovered.value || focusWithin.value || reducedMotion.value) return
  timer = setInterval(() => {
    next()
    syncTimer()
  }, AUTOPLAY_DELAY)
}

function previous(): void {
  if (items.value.length) active.value = (active.value - 1 + items.value.length) % items.value.length
  syncTimer()
}

function next(): void {
  if (items.value.length) active.value = (active.value + 1) % items.value.length
}

function goTo(index: number): void {
  active.value = index
  syncTimer()
}

function onMotionChange(event: MediaQueryListEvent): void {
  reducedMotion.value = event.matches
}

function onFocusOut(event: FocusEvent): void {
  const current = event.currentTarget as HTMLElement | null
  if (!(event.relatedTarget instanceof Node) || !current?.contains(event.relatedTarget)) {
    focusWithin.value = false
  }
}

watch([items, hovered, focusWithin, reducedMotion], syncTimer, { immediate: true })

onMounted(() => motionQuery?.addEventListener('change', onMotionChange))

onBeforeUnmount(() => {
  clearTimer()
  motionQuery?.removeEventListener('change', onMotionChange)
})

void load().catch((error) => message.error(error instanceof Error ? error.message : String(error)))
</script>

<template>
  <section
    class="start__hero"
    :aria-label="t('pages.start.carousel.label')"
    @mouseenter="hovered = true"
    @mouseleave="hovered = false"
    @focusin="focusWithin = true"
    @focusout="onFocusOut"
  >
    <article
      v-for="(item, index) in items"
      :key="item.id"
      class="hero-slide"
      :class="[`hero-slide--${item.tone}`, { 'hero-slide--active': active === index }]"
      :aria-hidden="active !== index"
    >
      <div class="hero-slide__art" aria-hidden="true">
        <div class="hero-orbit hero-orbit--one"></div>
        <div class="hero-orbit hero-orbit--two"></div>
        <div class="hero-cube"><span></span><span></span><span></span></div>
      </div>
      <div class="hero-slide__copy">
        <h2>{{ t(item.titleKey) }}</h2>
        <p>{{ t(item.descriptionKey) }}</p>
        <NButton size="small" secondary :tabindex="active === index ? 0 : -1" @click="router.push(item.route)">
          {{ t(item.actionLabelKey) }}
        </NButton>
      </div>
    </article>

    <div class="hero-controls">
      <button type="button" :aria-label="t('pages.start.carousel.previous')" @click="previous">‹</button>
      <div class="hero-dots">
        <button
          v-for="(item, index) in items"
          :key="item.id"
          type="button"
          :class="{ 'hero-dot--active': active === index }"
          :aria-label="t('pages.start.carousel.goTo', { number: index + 1 })"
          :aria-current="active === index ? 'true' : undefined"
          @click="goTo(index)"
        ></button>
      </div>
      <button type="button" :aria-label="t('pages.start.carousel.next')" @click="next">›</button>
    </div>
  </section>
</template>

<style scoped>
.start__hero {
  position: relative;
  min-height: 280px;
  overflow: hidden;
  background: var(--vt-bg-card);
  border: 1px solid var(--vt-divider);
  border-radius: var(--vt-radius-lg);
}

.hero-slide {
  position: absolute;
  inset: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(220px, 0.9fr);
  align-items: center;
  padding: 32px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.35s ease;
}

.hero-slide--active {
  z-index: 1;
  opacity: 1;
  pointer-events: auto;
}

.hero-slide--rose {
  background: linear-gradient(125deg, color-mix(in srgb, var(--vt-primary) 18%, var(--vt-bg-card)), var(--vt-bg-card) 72%);
}

.hero-slide--violet,
.hero-slide--teal {
  background: linear-gradient(125deg, color-mix(in srgb, #8b7cf6 19%, var(--vt-bg-card)), var(--vt-bg-card) 72%);
}

.hero-slide__copy {
  position: relative;
  z-index: 2;
  max-width: 430px;
}

.hero-slide__copy h2 {
  margin: 0 0 var(--vt-space-3);
  font-size: 30px;
  line-height: 1.25;
  color: var(--vt-text-primary);
}

.hero-slide__copy p {
  margin: 0 0 var(--vt-space-5);
  font-size: var(--vt-font-size-md);
  line-height: 1.8;
  color: var(--vt-text-secondary);
}

.hero-slide__art {
  position: relative;
  width: 230px;
  height: 210px;
  justify-self: center;
}

.hero-orbit {
  position: absolute;
  border: 1px solid color-mix(in srgb, var(--vt-primary) 40%, transparent);
  border-radius: 50%;
}

.hero-orbit--one {
  inset: 10px 0;
  transform: rotate(-24deg);
}

.hero-orbit--two {
  inset: 36px 22px;
  transform: rotate(34deg);
}

.hero-cube {
  position: absolute;
  top: 62px;
  left: 78px;
  width: 76px;
  height: 76px;
  background: linear-gradient(145deg, color-mix(in srgb, var(--vt-primary) 72%, white), var(--vt-primary));
  border-radius: 18px;
  box-shadow: 0 20px 55px color-mix(in srgb, var(--vt-primary) 32%, transparent);
  transform: rotate(-12deg);
}

.hero-cube span {
  position: absolute;
  width: 8px;
  height: 8px;
  background: rgb(255 255 255 / 75%);
  border-radius: 50%;
}

.hero-cube span:nth-child(1) { top: 20px; left: 20px; }
.hero-cube span:nth-child(2) { top: 44px; left: 35px; }
.hero-cube span:nth-child(3) { top: 25px; right: 18px; }

.hero-controls {
  position: absolute;
  right: 20px;
  bottom: 16px;
  z-index: 3;
  display: flex;
  gap: 10px;
  align-items: center;
}

.hero-controls > button {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0 0 3px;
  font-size: 25px;
  line-height: 1;
  color: var(--vt-text-primary);
  cursor: pointer;
  background: color-mix(in srgb, var(--vt-bg-base) 75%, transparent);
  border: 1px solid var(--vt-divider);
  border-radius: 50%;
}

.hero-dots {
  display: flex;
  gap: 7px;
}

.hero-dots button {
  width: 7px;
  height: 7px;
  padding: 0;
  cursor: pointer;
  background: var(--vt-text-tertiary);
  border: 0;
  border-radius: 50%;
}

.hero-dots .hero-dot--active {
  width: 20px;
  background: var(--vt-primary);
  border-radius: 8px;
}

@media (max-width: 760px) {
  .hero-slide {
    grid-template-columns: 1fr;
    padding: 24px;
  }
  .hero-slide__art { display: none; }
  .hero-slide__copy h2 { font-size: 24px; }
}

@media (max-height: 760px) {
  .hero-slide { padding: 18px 24px; }
  .hero-slide__copy h2 { margin-bottom: 8px; font-size: 24px; }
  .hero-slide__copy p {
    display: -webkit-box;
    margin-bottom: 12px;
    overflow: hidden;
    font-size: var(--vt-font-size-sm);
    line-height: 1.55;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
  }
  .hero-slide__art { transform: scale(0.78); }
  .hero-controls { right: 14px; bottom: 10px; }
}

@media (prefers-reduced-motion: reduce) {
  .hero-slide { transition: none; }
}
</style>
