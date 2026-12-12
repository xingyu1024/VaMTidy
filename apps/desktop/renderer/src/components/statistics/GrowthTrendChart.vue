<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { use } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import { LineChart } from 'echarts/charts'
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  TooltipComponent
} from 'echarts/components'
import type { EChartsOption } from 'echarts'
import VChart from 'vue-echarts'
import { useAppStore } from '../../stores/app'
import type { GrowthTrendPoint } from '../../utils/statistics-model'

use([
  LineChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  CanvasRenderer
])

/**
 * 资源增长趋势（1.2.2 `GrowthTrend`，`assets__index-C7nX0lMw.pretty.js:105180`）。
 * 双 y 轴折线：月新增（左，蓝）+ 累计总量（右，绿 areaStyle .15）。
 * 超过 12 个月时 x 轴 45° 并启用 slider dataZoom。文字色随深浅主题。
 */
const props = defineProps<{ trend: GrowthTrendPoint[] }>()

const { t } = useI18n()
const appStore = useAppStore()

const option = computed<EChartsOption>(() => {
  const months = props.trend.map((row) => row.month)
  const dark = appStore.isDark
  const textColor = dark ? '#ffffffd1' : '#333333'
  const axisColor = dark ? '#ffffff33' : '#cccccc'
  const splitColor = dark ? '#ffffff1a' : '#e0e0e0'
  const manyMonths = months.length > 12
  const newName = t('pages.dataStatistics.trends.newPerMonth')
  const cumulativeName = t('pages.dataStatistics.trends.cumulative')

  return {
    backgroundColor: 'transparent',
    tooltip: { trigger: 'axis' },
    legend: {
      data: [newName, cumulativeName],
      textStyle: { color: textColor },
      itemGap: 16
    },
    grid: {
      left: 56,
      right: 52,
      top: 42,
      bottom: manyMonths ? 80 : 32
    },
    xAxis: {
      type: 'category',
      data: months,
      axisLabel: { color: textColor, rotate: manyMonths ? 45 : 0 },
      axisLine: { lineStyle: { color: axisColor } }
    },
    yAxis: [
      {
        type: 'value',
        name: newName,
        nameTextStyle: { color: textColor },
        axisLabel: { color: textColor },
        splitLine: { lineStyle: { color: splitColor } }
      },
      {
        type: 'value',
        name: cumulativeName,
        nameTextStyle: { color: textColor },
        axisLabel: { color: textColor },
        splitLine: { show: false }
      }
    ],
    dataZoom: manyMonths
      ? [
          {
            type: 'slider',
            start: Math.max(0, 100 - (12 / Math.max(months.length, 1)) * 100),
            end: 100
          }
        ]
      : [],
    series: [
      {
        name: newName,
        type: 'line',
        data: props.trend.map((row) => row.newCount),
        yAxisIndex: 0,
        smooth: true,
        itemStyle: { color: '#2080f0' }
      },
      {
        name: cumulativeName,
        type: 'line',
        data: props.trend.map((row) => row.cumulative),
        yAxisIndex: 1,
        smooth: true,
        areaStyle: { opacity: 0.15 },
        itemStyle: { color: '#18a058' }
      }
    ]
  }
})
</script>

<template>
  <VChart class="stats__chart" :option="option" autoresize />
</template>
