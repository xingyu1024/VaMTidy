import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shutdownAndCleanup } from './helpers'

/**
 * 按需启动页（原版 demand）与 1.2.2 对齐后的验收：
 * - 版面几何（643:309 两栏、46×34 图标按钮、右侧空态 309×64）；
 * - 新建方案/分组（500 宽双标签弹窗、30/15 字计数）；
 * - 方案详情抽屉（592 宽、四个区块、24px 方案名）；
 * - VAR 选择弹窗（1066×646、已选计数、保存后回写方案）；
 * - 转移弹窗（592 宽三步说明）与环境检查 popover；
 * - 生成链接在资源未转移时阻断并引导。
 *
 * 数据写在临时 userData 的 IndexedDB 里（页面自己创建），不依赖真实库。
 */

interface Fixture {
  app: ElectronApplication
  page: Page
  root: string
  userDataDir: string
  cleanup: () => Promise<void>
}

const ZIP = (() => {
  const buffer = Buffer.alloc(22)
  buffer.writeUInt32LE(0x06054b50, 0)
  return buffer
})()

async function launch(options: { withVars?: boolean } = {}): Promise<Fixture> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-demand-e2e-'))
  const root = mkdtempSync(join(tmpdir(), 'vamtidy-demand-root-'))
  const addon = join(root, 'AddonPackages')
  mkdirSync(addon, { recursive: true })
  if (options.withVars) {
    mkdirSync(join(addon, 'Acme'), { recursive: true })
    writeFileSync(join(addon, 'Acme', 'A.B.1.var'), ZIP)
    writeFileSync(join(addon, 'Acme', 'C.D.2.var'), ZIP)
  }
  writeFileSync(
    join(userDataDir, 'config.json'),
    JSON.stringify({
      'app.gameRoots': [root],
      'app.activeGameRoot': root,
      'ui.theme': 'light',
      'ui.locale': 'zh-CN',
      'demand.autoSync': false,
      'demand.autoCheck': false,
      'demand.autoExecute': false
    })
  )
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...process.env, NODE_ENV: 'test' }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(900)
  await page.evaluate(() => {
    window.location.hash = '#/launch/demand'
  })
  await page.waitForTimeout(900)
  return {
    app,
    page,
    root,
    userDataDir,
    cleanup: () => shutdownAndCleanup(app, [userDataDir, root])
  }
}

test('版面：643:309 两栏、列头 18px、46×34 图标按钮、右侧空态 309×64', async () => {
  const f = await launch()
  try {
    const { page } = f
    await expect(page.locator('.demand__top .page-title__text')).toHaveText('按需启动')
    const layout = await page.evaluate(() => {
      const box = (el: Element | null): number[] => {
        if (!el) return []
        const r = el.getBoundingClientRect()
        return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]
      }
      const cols = [...document.querySelectorAll('.demand__body > section')]
      const iconBtn = document.querySelector('.demand__card-head .demand__icon-btn')
      const empty = document.querySelector('.demand__picked-empty')
      const title = document.querySelector('.demand__card-title')
      return {
        cols: cols.map(box),
        icon: box(iconBtn),
        empty: box(empty),
        titleSize: title ? getComputedStyle(title).fontSize : ''
      }
    })
    expect(layout.cols[0][2]).toBe(643)
    expect(layout.cols[1][2]).toBe(309)
    expect(layout.cols[0][2] + layout.cols[1][2] + 24).toBe(976)
    expect(layout.icon[2]).toBe(46)
    expect(layout.icon[3]).toBe(34)
    expect(layout.empty.slice(2)).toEqual([309, 64])
    expect(layout.titleSize).toBe('18px')
    await expect(page.locator('.demand-card__empty')).toHaveText('此分组下没有方案')
    await expect(page.locator('.demand__picked-empty')).toContainText('在左侧选择方案')
  } finally {
    await f.cleanup()
  }
})

test('新建分组/方案：500 宽弹窗、30 与 15 字计数、成功入列', async () => {
  const f = await launch()
  try {
    const { page } = f
    await page.getByRole('button', { name: '新建方案/分组' }).click()
    const modal = page.locator('.n-card.n-modal').first()
    await expect(modal).toBeVisible()
    // Naive 的 fade-in-scale 过渡里测宽会拿到缩放中的中间值
    await page.waitForTimeout(400)
    // 注意：`.n-modal` 在 DOM 里有多份（容器 + 卡片），测宽必须选卡片本身
    const width = await modal.evaluate((el) => Math.round(el.getBoundingClientRect().width))
    expect(width).toBe(500)
    await expect(modal.locator('.n-tabs-tab').first()).toHaveText('新建方案')
    await expect(modal.locator('.n-tabs-tab').last()).toHaveText('新建分组')
    await expect(modal).toContainText('0 / 30')

    // 空名称直接确认 -> 警告提示
    await page.getByRole('button', { name: '确认创建方案' }).click()
    await expect(page.locator('.n-message')).toContainText('请填写方案名称')

    // 建分组（15 字上限）
    await modal.locator('.n-tabs-tab').last().click()
    await expect(modal).toContainText('0 / 15')
    await modal.locator('input').fill('测试分组')
    await page.getByRole('button', { name: '确认创建分组' }).click()
    await expect(page.locator('.demand-card').nth(1)).toContainText('测试分组（0）')

    // 在分组内建方案
    await page
      .locator('.demand-card')
      .nth(1)
      .getByRole('button', { name: '方案', exact: true })
      .click()
    await page.locator('.n-card.n-modal').first().locator('input').fill('方案A')
    await page.getByRole('button', { name: '确认创建方案' }).click()

    // 新建后直接打开详情抽屉
    const drawer = page.locator('.n-drawer')
    await expect(drawer).toBeVisible()
    const drawerWidth = await drawer.evaluate((el) => Math.round(el.getBoundingClientRect().width))
    expect(drawerWidth).toBe(592)
    await expect(drawer).toContainText('方案详情')
    await expect(drawer.locator('.plan-detail__name')).toHaveText('方案A')
    await expect(drawer).toContainText('添加需要在启动游戏前自动启用的资源')
    for (const section of ['VAR包', '预设', '文件夹', '合集']) {
      await expect(drawer).toContainText(section)
    }
    // 面板里的方案行出现
    await expect(page.locator('.demand-plan')).toContainText('方案A')
  } finally {
    await f.cleanup()
  }
})

test('选择 VAR：1066×646、左树计数、保存后写回方案成员', async () => {
  const f = await launch({ withVars: true })
  try {
    const { page } = f
    await page.getByRole('button', { name: '新建方案/分组' }).click()
    await page.locator('.n-card.n-modal').first().locator('input').fill('方案A')
    await page.getByRole('button', { name: '确认创建方案' }).click()
    await page.locator('.n-drawer').getByRole('button', { name: '+ 添加VAR包' }).click()

    const picker = page.locator('.n-card.n-modal.demand-picker')
    await expect(picker).toBeVisible()
    await page.waitForTimeout(400)
    const box = await picker.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return [Math.round(r.width), Math.round(r.height)]
    })
    expect(box[0]).toBe(1066)
    expect(box[1]).toBe(646)
    await expect(picker).toContainText('已选择 0 个文件')
    await expect(picker.locator('.demand-picker__tree-item')).toHaveCount(2)
    await expect(picker.locator('.demand-picker__tree-item').last()).toContainText('Acme')

    await picker.locator('.demand-picker__card').nth(0).click()
    await expect(picker).toContainText('已选择 1 个文件')
    await picker.locator('.demand-picker__card').nth(1).click()
    await expect(picker).toContainText('已选择 2 个文件')
    await page.getByRole('button', { name: '保存选择' }).click()

    await expect(page.locator('.n-drawer')).toContainText('A.B.1.var')
    await expect(page.locator('.n-drawer')).toContainText('C.D.2.var')
    await expect(page.locator('.n-drawer .plan-detail__count').first()).toContainText('2')

    // 重新进页面后成员仍在（已落 IndexedDB）
    await page.evaluate(() => {
      window.location.hash = '#/launch/start'
    })
    await page.waitForTimeout(400)
    await page.evaluate(() => {
      window.location.hash = '#/launch/demand'
    })
    await page.waitForTimeout(900)
    await page.locator('.demand-plan').getByRole('button', { name: '详情' }).click()
    await expect(page.locator('.n-drawer')).toContainText('A.B.1.var')
  } finally {
    await f.cleanup()
  }
})

test('转移弹窗三步说明与环境检查 popover', async () => {
  const f = await launch()
  try {
    const { page } = f
    await page.getByRole('button', { name: '转移文件' }).click()
    const modal = page.locator('.n-card.n-modal').first()
    await expect(modal).toBeVisible()
    await page.waitForTimeout(400)
    expect(await modal.evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(592)
    for (const text of [
      '转移步骤',
      '包文件未转移',
      '打开 AddonPackages 文件夹',
      '选择路径',
      '未选择路径',
      '检查是否转移了文件'
    ]) {
      await expect(modal).toContainText(text)
    }
    await expect(modal).toContainText('1️⃣')
    await expect(modal).toContainText('2️⃣')
    await expect(modal).toContainText('3️⃣')
    await page.keyboard.press('Escape')

    await page.locator('.demand__env').click()
    const popover = page.locator('.n-popover').last()
    await expect(popover.locator('.env-item')).toHaveCount(3)
    await expect(popover).toContainText('管理员')
    await expect(popover).toContainText('NTFS')
    await expect(popover).toContainText('资源')
  } finally {
    await f.cleanup()
  }
})

test('生成链接：资源未转移时阻断并打开转移说明', async () => {
  const f = await launch({ withVars: true })
  try {
    const { page } = f
    await page.getByRole('button', { name: '新建方案/分组' }).click()
    await page.locator('.n-card.n-modal').first().locator('input').fill('方案A')
    // 新建后自动打开详情抽屉；先关掉它（Escape 关不掉，用头部关闭按钮）
    await page.getByRole('button', { name: '确认创建方案' }).click()
    await expect(page.locator('.n-drawer')).toBeVisible()
    await page.locator('.n-drawer .n-base-close').click()
    await expect(page.locator('.n-drawer')).toHaveCount(0)
    await page.locator('.demand-plan .n-checkbox').click()
    await page.waitForTimeout(600)
    await expect(page.locator('.demand__picked-list')).toContainText('方案A')
    await page.getByRole('button', { name: '生成链接' }).click()
    await expect(page.locator('.n-message', { hasText: '请先按说明转移游戏文件' })).toBeVisible()
    await expect(page.locator('.n-card.n-modal').first()).toContainText('转移步骤')
  } finally {
    await f.cleanup()
  }
})
