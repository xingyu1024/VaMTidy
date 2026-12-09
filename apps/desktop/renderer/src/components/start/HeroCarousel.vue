<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useMessage } from 'naive-ui'
import type { CarouselItem } from '@vamtidy/contracts'
import { api } from '../../api'

/**
 * 开始页轮播（原版 carousel）。
 *
 * 结构按 1.2.2 实测重做：
 * - 容器圆角 4px、黑底、高 320px（1200 宽下 740×320）；
 * - 底部渐变遮罩 `linear-gradient(0deg, rgba(0,0,0,.75), transparent)`；
 *   文案块 `bottom: 32px; left: 16px`，标题 40px、描述 16px / opacity .5；
 * - 右下角 28×28 圆形箭头（白色 20% 底）+ 左下角 8px 圆点；
 * - hover 时图片 scale(1.01)。
 *
 * 图片使用本仓自绘几何视觉（不复制原版美术，见 D-20）。
 */

const { t } = useI18n()
const router = useRouter()
const message = useMessage()
const AUTOPLAY_DELAY = 7000
const items = ref<CarouselItem[]>([])
const active = ref(0)
const hovered = ref(false)
const focusWithin = ref(false)
const motionQuery =
  typeof window.matchMedia === 'function'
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
  if (items.value.length)
    active.value = (active.value - 1 + items.value.length) % items.value.length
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
        <span class="hero-orbit hero-orbit--one"></span>
        <span class="hero-orbit hero-orbit--two"></span>
        <span class="hero-cube"></span>
      </div>
      <div class="hero-slide__mask" aria-hidden="true"></div>
      <div class="hero-slide__copy">
        <h2 class="hero-slide__title">{{ t(item.titleKey) }}</h2>
        <p class="hero-slide__desc">{{ t(item.descriptionKey) }}</p>
        <button
          type="button"
          class="hero-slide__cta"
          :tabindex="active === index ? 0 : -1"
          @click="router.push(item.route)"
        >
          {{ t(item.actionLabelKey) }}
        </button>
      </div>
    </article>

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

    <div class="hero-arrows">
      <button
        type="button"
        class="hero-arrow"
        :aria-label="t('pages.start.carousel.previous')"
        @click="previous"
      >
        ‹
      </button>
      <button
        type="button"
        class="hero-arrow"
        :aria-label="t('pages.start.carousel.next')"
        @click="next"
      >
        ›
      </button>
    </div>
  </section>
</template>

<style scoped>
/* 原版 n-carousel：圆角 4px、黑底、右下圆点、右下箭头组 */
.start__hero {
  position: relative;
  flex: 1 1 auto;
  min-height: 200px;
  overflow: hidden;
  background: #000;
  border-radius: var(--vt-radius-sm);
}

.hero-slide {
  position: absolute;
  inset: 0;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.5s ease;
}

.hero-slide--active {
  z-index: 1;
  opacity: 1;
  pointer-events: auto;
}

/* 自制主色渐变视觉（不复制原版美术资源） */
.hero-slide--rose {
  background:
    radial-gradient(
      120% 90% at 78% 18%,
      color-mix(in srgb, var(--vt-primary) 52%, transparent) 0%,
      transparent 62%
    ),
    linear-gradient(135deg, #1a1120 0%, #0d0d12 72%);
}

.hero-slide--violet,
.hero-slide--teal {
  background:
    radial-gradient(120% 90% at 76% 22%, rgb(139 124 246 / 48%) 0%, transparent 60%),
    linear-gradient(135deg, #121122 0%, #0d0d12 72%);
}

/* 原版 carouseItemMask：底部 75% → 透明的黑渐变 */
.hero-slide__mask {
  position: absolute;
  inset: 0;
  background: linear-gradient(0deg, rgb(0 0 0 / 75%), rgb(0 0 0 / 0%));
}

.hero-slide__art {
  position: absolute;
  top: 50%;
  right: 8%;
  width: 220px;
  height: 200px;
  transform: translateY(-50%);
  transition: transform 0.3s ease;
}

.start__hero:hover .hero-slide__art {
  transform: translateY(-50%) scale(1.01);
}

.hero-orbit {
  position: absolute;
  border: 1px solid color-mix(in srgb, var(--vt-primary) 42%, transparent);
  border-radius: 50%;
}

.hero-orbit--one {
  inset: 6px 0;
  transform: rotate(-22deg);
}

.hero-orbit--two {
  inset: 34px 24px;
  transform: rotate(32deg);
}

.hero-cube {
  position: absolute;
  top: 58px;
  left: 72px;
  width: 76px;
  height: 76px;
  background: linear-gradient(
    145deg,
    color-mix(in srgb, var(--vt-primary) 68%, white),
    var(--vt-primary)
  );
  border-radius: 16px;
  box-shadow: 0 22px 60px color-mix(in srgb, var(--vt-primary) 34%, transparent);
  transform: rotate(-12deg);
}

/* 原版 carouseItemTextArea：bottom 32px、left 16px、padding 8px、右侧留 100px */
.hero-slide__copy {
  position: absolute;
  bottom: 32px;
  left: 16px;
  z-index: 2;
  max-width: min(660px, calc(100% - 132px));
  padding: 8px 100px 8px 8px;
  color: #fff;
}

.hero-slide__title {
  margin: 0;
  font-size: 40px;
  font-weight: 400;
  line-height: 1.6;
  color: #fff;
}

.hero-slide__desc {
  margin: 0 0 0 4px;
  font-size: 16px;
  line-height: 1.6;
  color: #fff;
  opacity: 0.5;
}

.hero-slide__cta {
  margin: 8px 0 0 4px;
  padding: 4px 12px;
  font: inherit;
  font-size: 13px;
  color: #fff;
  cursor: pointer;
  background: rgb(255 255 255 / 12%);
  border: 1px solid rgb(255 255 255 / 28%);
  border-radius: var(--vt-radius-sm);
  transition: background-color 0.2s ease;
}

.hero-slide__cta:hover {
  background: rgb(255 255 255 / 22%);
}

/* 原版 n-carousel__dots：左下、8px 圆点、当前白色、其余 30% 白 */
.hero-dots {
  position: absolute;
  bottom: 16px;
  left: 16px;
  z-index: 3;
  display: flex;
  gap: 8px;
}

.hero-dots button {
  width: 8px;
  height: 8px;
  padding: 0;
  cursor: pointer;
  background: rgb(255 255 255 / 30%);
  border: 0;
  border-radius: 50%;
}

.hero-dots .hero-dot--active {
  background: #fff;
}

/* 原版 n-carousel__arrow：28×28、圆角 8px、白色 20% 底 */
.hero-arrows {
  position: absolute;
  right: 16px;
  bottom: 12px;
  z-index: 3;
  display: flex;
  gap: 12px;
}

.hero-arrow {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0 0 3px;
  font-size: 18px;
  color: #eee;
  cursor: pointer;
  background: rgb(255 255 255 / 20%);
  border: 0;
  border-radius: 8px;
}

.hero-arrow:hover {
  background: rgb(255 255 255 / 32%);
}

@media (max-height: 700px) {
  .hero-slide__title {
    font-size: 30px;
  }

  .hero-slide__copy {
    bottom: 24px;
  }

  .hero-slide__art {
    width: 180px;
    height: 160px;
  }

  .hero-cube {
    top: 44px;
    left: 56px;
    width: 62px;
    height: 62px;
  }
}
</style>
