import { test, expect, _electron as electron } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shutdownAndCleanup } from './helpers'

/**
 * 游戏本体页与 1.2.2 的版式对拍基线（CDP 实测值，1200×800 / 浅色）：
 * 卡片 20px 24px 内边距 + 3px 圆角 + 1px 边；头像 32×32 圆角 8、green；
 * 名称 18/700；路径条 padding 8 12、圆角 8、40px 高（路径文本实测 14px）；
 * 状态标签 round、图标 20px；头行三颗 medium 按钮 34px 高；录入按钮 34px。
 */
async function launch(theme: 'light' | 'dark' = 'light') {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-body-e2e-'))
  const fixtureDir = mkdtempSync(join(tmpdir(), 'vamtidy-body-fixture-'))
  const root = join(fixtureDir, 'VaM Library One')
  const second = join(fixtureDir, 'VaM Library Two')
  for (const dir of [root, second]) mkdirSync(join(dir, 'AddonPackages'), { recursive: true })
  writeFileSync(join(root, 'VaM.exe'), '')
  writeFileSync(join(second, 'VaM.exe'), '')

  writeFileSync(
    join(userDataDir, 'config.json'),
    JSON.stringify({
      'app.gameRoots': [root, second],
      'app.activeGameRoot': root,
      'ui.theme': theme,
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
    window.location.hash = '#/launch/gameBody'
  })
  await expect(page.locator('.body-page')).toBeVisible()
  return {
    app,
    page,
    root,
    second,
    cleanup: () => shutdownAndCleanup(app, [userDataDir, fixtureDir])
  }
}

test('游戏本体页：卡片/路径条/状态标签/三颗按钮按实测版式渲染', async () => {
  const f = await launch()
  try {
    const { page } = f
    await expect(page.locator('.body-card')).toHaveCount(2)
    const card = page.locator('.body-card').first()

    const cardStyle = await card.evaluate((el) => {
      const cs = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      return {
        pad: cs.padding,
        border: cs.borderTopWidth,
        radius: cs.borderRadius,
        gap: cs.rowGap,
        height: Math.round(r.height)
      }
    })
    expect(cardStyle).toMatchObject({ pad: '20px 24px', border: '1px', radius: '3px', gap: '14px' })
    expect(cardStyle.height).toBe(172)

    const avatar = await card.locator('.body-card__avatar').evaluate((el) => {
      const cs = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      return {
        w: Math.round(r.width),
        h: Math.round(r.height),
        radius: cs.borderRadius,
        color: cs.color
      }
    })
    expect(avatar).toMatchObject({ w: 32, h: 32, radius: '8px', color: 'rgb(24, 160, 88)' })

    expect(
      await card.locator('.body-card__name').evaluate((el) => {
        const cs = getComputedStyle(el)
        return `${cs.fontSize}/${cs.fontWeight}`
      })
    ).toBe('18px/700')

    // 路径条 40px 高：原版 12px/Consolas 的 scoped 规则未命中，实测继承 14px
    const pathBar = card.locator('.body-card__path')
    expect(await pathBar.evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBe(40)
    expect(
      await pathBar.evaluate((el) => {
        const cs = getComputedStyle(el)
        return { pad: cs.padding, radius: cs.borderRadius, gap: cs.gap }
      })
    ).toMatchObject({ pad: '8px 12px', radius: '8px', gap: '8px' })
    expect(
      await card.locator('.body-card__path-text').evaluate((el) => getComputedStyle(el).fontSize)
    ).toBe('14px')

    // 状态标签：round + 20px 图标 + success/error 语义色
    await expect(card.locator('.n-tag')).toHaveCount(2)
    await expect(card.locator('.n-tag').first()).toHaveText('路径有效')
    const tag = await card
      .locator('.n-tag')
      .first()
      .evaluate((el) => {
        const cs = getComputedStyle(el)
        const icon = el.querySelector('.n-icon')
        const r = icon?.getBoundingClientRect()
        return { radius: cs.borderRadius, color: cs.color, icon: r ? Math.round(r.width) : 0 }
      })
    expect(tag).toMatchObject({ radius: '14px', color: 'rgb(24, 160, 88)', icon: 20 })

    const buttons = card.locator('.body-card__actions button')
    await expect(buttons).toHaveCount(3)
    await expect(buttons.nth(0)).toHaveText('打开位置')
    await expect(buttons.nth(1)).toHaveText('修改')
    await expect(buttons.nth(2)).toHaveText('删除')
    for (let i = 0; i < 3; i += 1) {
      expect(await buttons.nth(i).locator('svg').count()).toBe(1)
      expect(
        await buttons.nth(i).evaluate((el) => Math.round(el.getBoundingClientRect().height))
      ).toBe(34)
    }

    const add = page.getByRole('button', { name: '录入游戏本体' })
    expect(await add.evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBe(34)
    expect(await add.locator('svg').count()).toBe(1)
  } finally {
    await f.cleanup()
  }
})

test('录入/编辑弹窗：600 宽、top 标签、15 字计数、路径行、footer 顺序', async () => {
  const f = await launch()
  try {
    const { page } = f
    await page.getByRole('button', { name: '录入游戏本体' }).click()
    const modal = page.locator('.game-body-editor')
    await expect(modal).toBeVisible()
    // 等入场缩放动画结束，否则尺寸取到过渡中的中间值
    await page.waitForTimeout(600)

    expect(await modal.locator('.n-card-header__main').innerText()).toBe('添加游戏本体')
    expect(await modal.evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(600)
    expect(
      await modal.evaluate((el) => {
        const cs = getComputedStyle(el)
        return { border: cs.borderTopWidth, radius: cs.borderRadius }
      })
    ).toMatchObject({ border: '1px', radius: '3px' })
    expect(
      await modal.locator('.n-card-header__main').evaluate((el) => {
        const cs = getComputedStyle(el)
        return `${cs.fontSize}/${cs.fontWeight}`
      })
    ).toBe('18px/500')

    const labels = modal.locator('.n-form-item-label')
    await expect(labels).toHaveCount(2)
    await expect(labels.nth(0)).toHaveText('游戏命名')
    await expect(labels.nth(1)).toHaveText('VaM.exe 路径')
    expect(
      await modal
        .locator('.n-form-item')
        .first()
        .evaluate((el) => el.className)
    ).toContain('n-form-item--top-labelled')

    expect(await modal.locator('input').getAttribute('maxlength')).toBe('15')
    await expect(modal.locator('.n-input-word-count')).toHaveText('0 / 15')
    await expect(modal.locator('input')).toBeFocused()
    expect(await modal.locator('.game-body-editor__path').innerText()).toBe('')

    const pick = modal.getByRole('button', { name: '选择路径' })
    expect(await pick.evaluate((el) => el.className)).toContain('n-button--secondary')

    // footer 是 n-space reverse：主按钮在右、取消在左
    const footer = modal.locator('.n-card__footer')
    const primary = footer.getByRole('button', { name: '确认添加' })
    const cancel = footer.getByRole('button', { name: '取消' })
    expect((await primary.boundingBox())!.x).toBeGreaterThan((await cancel.boundingBox())!.x)
    expect(await primary.evaluate((el) => el.className)).toContain('n-button--primary-type')
    expect(await cancel.evaluate((el) => el.className)).toContain('n-button--secondary')
  } finally {
    await f.cleanup()
  }
})

test('新增：名称/路径必填、同目录判重、保存后卡片出现', async () => {
  const f = await launch()
  try {
    const { page, root, second, app } = f
    await page.getByRole('button', { name: '录入游戏本体' }).click()
    const modal = page.locator('.game-body-editor')
    const confirmBtn = modal.getByRole('button', { name: '确认添加' })

    await confirmBtn.click()
    await expect(page.locator('.n-message').filter({ hasText: '请填写本体名称' })).toBeVisible()

    await modal.locator('input').fill('新本体')
    await confirmBtn.click()
    await expect(page.locator('.n-message').filter({ hasText: '请设置本体路径' })).toBeVisible()

    // 原生对话框在 E2E 里无法点击：只替换主进程的 showOpenDialog
    const stubDialog = (filePath: string) =>
      app.evaluate(({ dialog }, picked) => {
        const target = dialog as unknown as {
          showOpenDialog: () => Promise<{ canceled: boolean; filePaths: string[] }>
        }
        target.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] })
      }, filePath)

    await stubDialog(join(second, 'VaM.exe'))
    await modal.getByRole('button', { name: '选择路径' }).click()
    await expect(modal.locator('.game-body-editor__path')).toHaveText(join(second, 'VaM.exe'))
    await confirmBtn.click()
    await expect(
      page.locator('.n-message').filter({ hasText: '这个游戏目录已经添加过了' })
    ).toBeVisible()

    // 未录入的新目录：保存成功、卡片 +1、路径有效
    const third = join(root, '..', 'VaM Library Three')
    mkdirSync(join(third, 'AddonPackages'), { recursive: true })
    writeFileSync(join(third, 'VaM.exe'), '')
    await stubDialog(join(third, 'VaM.exe'))
    await modal.getByRole('button', { name: '选择路径' }).click()
    await confirmBtn.click()
    await expect(modal).toBeHidden()
    await expect(page.locator('.body-card')).toHaveCount(3)
    const last = page.locator('.body-card').last()
    await expect(last).toContainText('新本体')
    await expect(last).toContainText(join(third, 'VaM.exe'))
    await expect(last.locator('.n-tag').first()).toHaveText('路径有效')
  } finally {
    await f.cleanup()
  }
})

test('删除：确认文案与原版一致，取消保留、确认后移除，只剩一条时拒绝', async () => {
  const f = await launch()
  try {
    const { page } = f
    await page.locator('.body-card').nth(1).getByRole('button', { name: '删除' }).click()
    const confirm = page.locator('.n-dialog').filter({ hasText: '删除确认' })
    await expect(confirm).toBeVisible()
    await expect(confirm).toContainText('确定要删除「VaM Library Two」吗？')

    await confirm.getByRole('button', { name: '取消' }).click()
    await expect(page.locator('.body-card')).toHaveCount(2)

    await page.locator('.body-card').nth(1).getByRole('button', { name: '删除' }).click()
    await page
      .locator('.n-dialog')
      .filter({ hasText: '删除确认' })
      .getByRole('button', { name: '删除' })
      .click()
    await expect(page.locator('.body-card')).toHaveCount(1)
    await expect(page.locator('.n-message').filter({ hasText: '删除成功' })).toBeVisible()

    await page.locator('.body-card').first().getByRole('button', { name: '删除' }).click()
    await expect(
      page.locator('.n-message').filter({ hasText: '至少保留一个游戏本体' })
    ).toBeVisible()
    await expect(page.locator('.n-dialog').filter({ hasText: '删除确认' })).toHaveCount(0)
  } finally {
    await f.cleanup()
  }
})

test('开始页管理弹窗与游戏本体页共用同一编辑器，标题按入口切换', async () => {
  const f = await launch()
  try {
    const { page } = f
    await page.evaluate(() => {
      window.location.hash = '#/launch/start'
    })
    await page.getByRole('button', { name: '管理', exact: true }).click()
    const manage = page.locator('.game-manage')
    await expect(manage).toBeVisible()
    await page.waitForTimeout(600)
    // 原版管理弹窗：888 宽 + 1px 边框，表头 500 权重、12px 单元格内边距
    expect(
      await manage.evaluate((el) => {
        const cs = getComputedStyle(el)
        return { width: Math.round(el.getBoundingClientRect().width), border: cs.borderTopWidth }
      })
    ).toMatchObject({ width: 888, border: '1px' })
    expect(
      await manage
        .locator('th')
        .first()
        .evaluate((el) => getComputedStyle(el).fontWeight)
    ).toBe('500')
    expect(
      await manage
        .locator('td')
        .first()
        .evaluate((el) => getComputedStyle(el).padding)
    ).toBe('12px')

    await manage.getByRole('button', { name: '添加游戏本体' }).click()
    const modal = page.locator('.game-body-editor')
    await expect(modal).toBeVisible()
    await expect(modal.locator('.n-card-header__main')).toHaveText('添加信息')
    await expect(modal.getByRole('button', { name: '确认添加' })).toBeVisible()
    await expect(modal.locator('.n-input-word-count')).toHaveText('0 / 15')

    await modal.getByRole('button', { name: '取消' }).click()
    await manage.getByRole('button', { name: '修改' }).first().click()
    await expect(modal.locator('.n-card-header__main')).toHaveText('编辑信息')
    await expect(modal.getByRole('button', { name: '保存修改' })).toBeVisible()
  } finally {
    await f.cleanup()
  }
})

test('管理弹窗删除与 vambox 一致：直接执行、只剩一条时 message 拒绝', async () => {
  const f = await launch()
  try {
    const { page } = f
    await page.evaluate(() => {
      window.location.hash = '#/launch/start'
    })
    await page.getByRole('button', { name: '管理', exact: true }).click()
    const manage = page.locator('.game-manage')
    await expect(manage.locator('tbody tr')).toHaveCount(2)

    // 原版无确认对话框，点删除直接执行
    await manage.locator('tbody tr').nth(1).getByRole('button', { name: '删除' }).click()
    await expect(page.locator('.n-dialog')).toHaveCount(0)
    await expect(manage.locator('tbody tr')).toHaveCount(1)
    await expect(page.locator('.n-message').filter({ hasText: '删除成功' })).toBeVisible()

    await manage.getByRole('button', { name: '删除' }).click()
    await expect(
      page.locator('.n-message').filter({ hasText: '至少保留一个游戏本体' })
    ).toBeVisible()
    await expect(manage.locator('tbody tr')).toHaveCount(1)
  } finally {
    await f.cleanup()
  }
})
