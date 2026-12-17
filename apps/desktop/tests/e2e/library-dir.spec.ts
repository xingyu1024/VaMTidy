import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shutdownAndCleanup } from './helpers'

/**
 * 库目录页与 1.2.2 对拍（D-74，CDP 实测基线）：
 * 卡片 480×155、图标 32 圆角 8、名称 16px、右上两枚 28 圆按钮、
 * 路径条 6/10 圆角 6（12px Consolas，点击打开目录）、计数 20px/700 + `VARs` 12px、
 * round 状态标签（有效/失效）+「打开」76×28；弹窗 600 宽；删除走确认对话框。
 *
 * 计数来自 `packagePathTable`（已索引行），不是磁盘顶层 `.var` 数。
 */

const EMPTY_ZIP = (() => {
  const b = Buffer.alloc(22)
  b.writeUInt32LE(0x06054b50, 0)
  return b
})()

interface Fixture {
  app: ElectronApplication
  page: Page
  rootA: string
  rootB: string
  cleanup: () => Promise<void>
}

async function launch(): Promise<Fixture> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-libdir-e2e-'))
  const fixtureDir = mkdtempSync(join(tmpdir(), 'vamtidy-libdir-root-'))
  const rootA = join(fixtureDir, 'VaM A')
  const rootB = join(fixtureDir, 'VaM B')
  for (const [root, count] of [
    [rootA, 3],
    [rootB, 2]
  ] as const) {
    mkdirSync(join(root, 'AddonPackages', 'Acme'), { recursive: true })
    for (let index = 0; index < count; index += 1) {
      writeFileSync(join(root, 'AddonPackages', 'Acme', `Acme.Pkg${index}.1.var`), EMPTY_ZIP)
    }
  }
  writeFileSync(
    join(userDataDir, 'config.json'),
    JSON.stringify({
      'app.gameRoots': [rootA, rootB],
      'app.activeGameRoot': rootA,
      'ui.theme': 'light',
      'ui.locale': 'zh-CN'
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
    window.location.hash = '#/resources/libraryDir'
  })
  await expect(page.locator('.library-page')).toBeVisible()
  return {
    app,
    page,
    rootA,
    rootB,
    cleanup: () => shutdownAndCleanup(app, [userDataDir, fixtureDir])
  }
}

function stubFolderDialog(fixture: Fixture, picked: string): Promise<void> {
  return fixture.app.evaluate(({ dialog }, path) => {
    const target = dialog as unknown as {
      showOpenDialog: () => Promise<{ canceled: boolean; filePaths: string[] }>
    }
    target.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, picked)
}

test('卡片版式与计数：480×155、20px/700 计数、round 有效标签、打开 76×28', async () => {
  const fixture = await launch()
  const { page } = fixture
  try {
    await expect(page.locator('.library-card')).toHaveCount(2, { timeout: 20000 })
    // 计数取已索引行数（3 / 2），随同步完成出现
    await expect(
      page.locator('.library-card').first().locator('.library-card__count-number')
    ).toHaveText('3', { timeout: 30000 })
    await expect(
      page.locator('.library-card').nth(1).locator('.library-card__count-number')
    ).toHaveText('2', { timeout: 30000 })

    const card = page.locator('.library-card').first()
    expect(
      await card.evaluate((element) => {
        const box = element.getBoundingClientRect()
        const style = getComputedStyle(element)
        return {
          w: Math.round(box.width),
          h: Math.round(box.height),
          radius: style.borderRadius
        }
      })
    ).toMatchObject({ w: 480, h: 155, radius: '3px' })

    expect(
      await card.locator('.library-card__icon').evaluate((element) => {
        const box = element.getBoundingClientRect()
        const style = getComputedStyle(element)
        return {
          w: Math.round(box.width),
          h: Math.round(box.height),
          radius: style.borderRadius,
          color: style.color
        }
      })
    ).toMatchObject({ w: 32, h: 32, radius: '8px', color: 'rgb(24, 160, 88)' })

    expect(
      await card
        .locator('.library-card__name')
        .evaluate((element) => getComputedStyle(element).fontSize)
    ).toBe('16px')
    expect(
      await card.locator('.library-card__count-number').evaluate((element) => {
        const style = getComputedStyle(element)
        return `${style.fontSize}/${style.fontWeight}`
      })
    ).toBe('20px/700')

    const pathBar = card.locator('.library-card__path')
    expect(
      await pathBar.evaluate((element) => {
        const style = getComputedStyle(element)
        return { pad: style.padding, radius: style.borderRadius }
      })
    ).toMatchObject({ pad: '6px 10px', radius: '6px' })
    expect(
      await card
        .locator('.library-card__path-text')
        .evaluate((element) => getComputedStyle(element).fontSize)
    ).toBe('12px')

    const tag = card.locator('.n-tag').first()
    await expect(tag).toHaveText('有效')
    // 状态标签的颜色有 .3s 过渡：用会重试的 toHaveCSS，别在过渡中间取计算值
    await expect(tag).toHaveCSS('border-radius', '14px')
    await expect(tag).toHaveCSS('color', 'rgb(24, 160, 88)')

    expect(
      await card.locator('.library-card__open').evaluate((element) => {
        const box = element.getBoundingClientRect()
        const style = getComputedStyle(element)
        return { w: Math.round(box.width), h: Math.round(box.height), weight: style.fontWeight }
      })
    ).toMatchObject({ w: 76, h: 28, weight: '500' })

    // 右上两枚 28 圆按钮 + tooltip 文案
    const actions = card.locator('.library-card__actions button')
    await expect(actions).toHaveCount(2)
    expect(
      await actions.first().evaluate((element) => {
        const box = element.getBoundingClientRect()
        return { w: Math.round(box.width), h: Math.round(box.height) }
      })
    ).toMatchObject({ w: 28, h: 28 })
    await actions.first().hover()
    await expect(page.locator('.n-tooltip').filter({ hasText: '编辑信息' })).toBeVisible()
  } finally {
    await fixture.cleanup()
  }
})

test('添加资源库：600 弹窗、名称/路径校验、判重、成功后卡片 +1', async () => {
  const fixture = await launch()
  const { page } = fixture
  try {
    await expect(page.locator('.library-card')).toHaveCount(2, { timeout: 20000 })
    await page.getByRole('button', { name: '添加库目录' }).click()
    const modal = page.locator('.n-modal').filter({ hasText: '添加资源库' })
    await expect(modal).toBeVisible()
    // 入场缩放动画（0.66→1）结束前量到的是中间宽度
    await page.waitForTimeout(600)
    expect(
      await modal.evaluate((element) => Math.round(element.getBoundingClientRect().width))
    ).toBe(600)
    await expect(modal.locator('.library-form__label').first()).toHaveText('资源库命名')
    await expect(modal.locator('input')).toHaveAttribute('maxlength', '15')
    await expect(modal).toContainText('未选择路径')

    await modal.getByRole('button', { name: '确认添加' }).click()
    await expect(page.locator('.n-message').filter({ hasText: '请填写资源库名称' })).toBeVisible()

    await modal.locator('input').fill('测试库')
    await modal.getByRole('button', { name: '确认添加' }).click()
    await expect(page.locator('.n-message').filter({ hasText: '请设置资源库路径' })).toBeVisible()

    // 与已有库重复
    await stubFolderDialog(fixture, join(fixture.rootB, 'AddonPackages'))
    await modal.getByRole('button', { name: '选择路径' }).click()
    await expect(modal).toContainText(join(fixture.rootB, 'AddonPackages'))
    await modal.getByRole('button', { name: '确认添加' }).click()
    await expect(
      page.locator('.n-message').filter({ hasText: '这个路径已经被设置过了' })
    ).toBeVisible()

    // 新目录：添加成功、卡片出现且名称保留
    const rootC = join(fixture.rootA, '..', 'VaM C')
    mkdirSync(join(rootC, 'AddonPackages'), { recursive: true })
    await stubFolderDialog(fixture, rootC)
    await modal.getByRole('button', { name: '选择路径' }).click()
    await modal.getByRole('button', { name: '确认添加' }).click()
    await expect(modal).toBeHidden()
    await expect(page.locator('.n-message').filter({ hasText: '添加成功' })).toBeVisible()
    await expect(page.locator('.library-card')).toHaveCount(3)
    await expect(page.locator('.library-card__name').last()).toHaveText('测试库')
  } finally {
    await fixture.cleanup()
  }
})

test('编辑资源库：改名保存后卡片跟随；删除走确认对话框，仅剩一条时拒绝', async () => {
  const fixture = await launch()
  const { page } = fixture
  try {
    await expect(page.locator('.library-card')).toHaveCount(2, { timeout: 20000 })
    await page
      .locator('.library-card')
      .first()
      .locator('.library-card__actions button')
      .first()
      .click()
    const editor = page.locator('.n-modal').filter({ hasText: '编辑资源库' })
    await expect(editor).toBeVisible()
    await expect(editor.locator('.library-form__label').nth(1)).toHaveText('库路径')
    await editor.locator('input').fill('主库')
    await editor.getByRole('button', { name: '保存修改' }).click()
    await expect(editor).toBeHidden()
    await expect(page.locator('.n-message').filter({ hasText: '保存成功' })).toBeVisible()
    await expect(page.locator('.library-card__name').first()).toHaveText('主库')

    // 删除第二条：确认对话框（标题/内容/按钮）
    await page
      .locator('.library-card')
      .nth(1)
      .locator('.library-card__actions button')
      .nth(1)
      .click()
    const dialog = page.locator('.n-dialog').filter({ hasText: '删除确认' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('确定要删除「AddonPackages」吗？')
    await dialog.getByRole('button', { name: '删除' }).click()
    await expect(page.locator('.library-card')).toHaveCount(1)
    await expect(page.locator('.n-message').filter({ hasText: '删除成功' })).toBeVisible()

    // 只剩一条：按钮直接提示，不弹确认
    await page.locator('.library-card .library-card__actions button').nth(1).click()
    await expect(
      page.locator('.n-message').filter({ hasText: '至少保留一个资源库目录' })
    ).toBeVisible()
    await expect(page.locator('.n-dialog')).toHaveCount(0)
  } finally {
    await fixture.cleanup()
  }
})
