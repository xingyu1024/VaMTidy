import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shutdownAndCleanup } from './helpers'
import { makeZip } from './zip-fixture'

async function launch(): Promise<{
  app: ElectronApplication
  page: Page
  userDataDir: string
  root: string
  cleanup: () => Promise<void>
}> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-cloth-e2e-'))
  const root = mkdtempSync(join(tmpdir(), 'vamtidy-cloth-root-'))
  mkdirSync(join(root, 'AddonPackages'), { recursive: true })
  writeFileSync(
    join(userDataDir, 'config.json'),
    JSON.stringify({
      'app.gameRoots': [root],
      'app.activeGameRoot': root,
      'ui.theme': 'dark',
      'ui.locale': 'zh-CN'
    })
  )
  // 含服饰的 VAR（两个物品目录）+ 一个不含服饰的 VAR
  writeFileSync(
    join(root, 'AddonPackages', 'Acme.ClothingPack.2.var'),
    makeZip([
      { name: 'meta.json', content: '{}' },
      { name: 'Custom/Clothing/Female/Acme/DressA/tex.png', content: 'png' },
      { name: 'Custom/Clothing/Female/Acme/DressA/thumb.png', content: 'png' },
      { name: 'Custom/Clothing/Male/Acme/JacketB/item.jpg', content: 'jpg' }
    ])
  )
  writeFileSync(
    join(root, 'AddonPackages', 'Acme.Plugin.1.var'),
    makeZip([{ name: 'meta.json', content: '{}' }])
  )
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...process.env, NODE_ENV: 'test' }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(700)
  return {
    app,
    page,
    userDataDir,
    root,
    cleanup: async () => {
      await shutdownAndCleanup(app, [userDataDir, root])
    }
  }
}

async function openRoute(page: Page, route: string): Promise<void> {
  await page.evaluate((next) => {
    window.location.hash = `#/${next}`
  }, route)
  await expect(page).toHaveURL(new RegExp(`#/${route}$`))
}

test('服饰索引：未索引弹窗→开始索引→落盘持久化→搜索与标签', async () => {
  const { page, cleanup } = await launch()
  try {
    await openRoute(page, 'resources/clothing')

    // 弹窗列出含服饰的 VAR，不含纯插件包
    const modal = page.locator('.n-modal').filter({ hasText: '扫描到未索引的服饰 VAR' })
    await expect(modal).toBeVisible()
    await expect(modal.locator('.idx-modal__row')).toHaveCount(1)
    await expect(modal).toContainText('Acme.ClothingPack.2.var')
    await expect(modal).not.toContainText('Acme.Plugin.1.var')

    await modal.getByRole('button', { name: '开始索引' }).click()
    await expect(modal).toBeHidden()

    // 索引完成后网格出现两件服饰
    const cards = page.locator('.clothing__card')
    await expect(cards).toHaveCount(2)
    await expect(page.locator('.clothing__footer')).toContainText('已扫描 2 个服饰')

    // 重启（reload）后索引已落盘：不再弹窗，数据仍在
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await openRoute(page, 'resources/clothing')
    await expect(page.locator('.n-modal').filter({ hasText: '扫描到未索引的服饰 VAR' })).toBeHidden()
    await expect(cards).toHaveCount(2)

    // 搜索过滤
    await page.locator('.clothing__search input').fill('Dress')
    await expect(cards).toHaveCount(1)
    await expect(cards.first()).toContainText('DressA')
    await page.locator('.clothing__search input').fill('')
    await expect(cards).toHaveCount(2)

    // 列表视图 + 勾选 + 编辑标签
    await page.locator('.clothing__toolbar button').filter({ hasText: '列表视图' }).click()
    const table = page.locator('.clothing__body .n-data-table')
    await expect(table).toBeVisible()
    await table.locator('.n-checkbox').first().click()
    await page.getByRole('button', { name: '编辑标签' }).click()
    const tagModal = page.locator('.n-modal').filter({ hasText: '编辑用户标签' })
    await tagModal.locator('input').fill('夏季, 连衣裙')
    await tagModal.getByRole('button', { name: '应用' }).click()
    await expect(table).toContainText('夏季')
  } finally {
    await cleanup()
  }
})

test('服饰索引：跳过不写索引，下次进入仍提示', async () => {
  const { page, cleanup } = await launch()
  try {
    await openRoute(page, 'resources/clothing')
    const modal = page.locator('.n-modal').filter({ hasText: '扫描到未索引的服饰 VAR' })
    await expect(modal).toBeVisible()
    await modal.getByRole('button', { name: '跳过' }).click()
    await expect(modal).toBeHidden()
    await expect(page.locator('.clothing__card')).toHaveCount(0)

    await openRoute(page, 'resources/libraryDir')
    await openRoute(page, 'resources/clothing')
    await expect(page.locator('.n-modal').filter({ hasText: '扫描到未索引的服饰 VAR' })).toBeVisible()
  } finally {
    await cleanup()
  }
})
test('服饰索引：一份 .vam 一条 + 原文抽屉 + 显示名回退（A7）', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-cloth-vam-'))
  const root = mkdtempSync(join(tmpdir(), 'vamtidy-cloth-vam-root-'))
  mkdirSync(join(root, 'AddonPackages'), { recursive: true })
  writeFileSync(
    join(userDataDir, 'config.json'),
    JSON.stringify({
      'app.gameRoots': [root],
      'app.activeGameRoot': root,
      'ui.theme': 'dark',
      'ui.locale': 'zh-CN'
    })
  )
  // 同一个物品目录里两份 .vam（实测 Shoe_KIT 有 69 份）+ 一个 displayName 为空的
  writeFileSync(
    join(root, 'AddonPackages', 'Acme.Kit.1.var'),
    makeZip([
      { name: 'meta.json', content: '{}' },
      {
        name: 'Custom/Clothing/Female/Acme/Sh_KIT/Shoe_Heel.vam',
        content: JSON.stringify({
          itemType: 'ClothingFemale',
          uid: 'Acme:Shoe Heel',
          displayName: '鞋跟',
          creatorName: 'Acme',
          tags: 'shoes,feet'
        })
      },
      { name: 'Custom/Clothing/Female/Acme/Sh_KIT/Shoe_Heel.jpg', content: 'jpg' },
      {
        name: 'Custom/Clothing/Female/Acme/Sh_KIT/Shoe_Sole.vam',
        content: JSON.stringify({
          itemType: 'ClothingFemale',
          uid: 'Acme:Shoe Sole',
          displayName: '',
          creatorName: '',
          tags: ''
        })
      },
      { name: 'Custom/Clothing/Female/Acme/Sh_KIT/Shoe_Sole.jpg', content: 'jpg' },
      { name: 'Custom/Clothing/Female/Acme/Sh_KIT/Shoe_Sole_Red.vap', content: '{}' }
    ])
  )

  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...process.env, NODE_ENV: 'test' }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(700)
  try {
    await openRoute(page, 'resources/clothing')
    const modal = page.locator('.n-modal').filter({ hasText: '扫描到未索引的服饰 VAR' })
    await expect(modal).toBeVisible()
    await modal.getByRole('button', { name: '开始索引' }).click()
    await expect(modal).toBeHidden()

    // 同一目录的两份 .vam 各自成条（按目录合并会只剩 1 条）
    const cards = page.locator('.clothing__card')
    await expect(cards).toHaveCount(2)
    // displayName 有值时用它；为空时回落到 .vam 文件名（多件目录）
    await expect(cards.filter({ hasText: '鞋跟' })).toHaveCount(1)
    await expect(cards.filter({ hasText: 'Shoe_Sole' })).toHaveCount(1)

    // 原文抽屉展示包内 .vam 文本
    await cards.filter({ hasText: '鞋跟' }).locator('.clothing__raw').click()
    const drawer = page.locator('.n-drawer')
    await expect(drawer).toBeVisible()
    await expect(drawer.locator('.clothing__raw-pre')).toContainText('Acme:Shoe Heel')
    await expect(drawer.locator('.clothing__raw-pre')).toContainText('ClothingFemale')
    // 变体（C-2）：Shoe_Sole 有一条 `Shoe_Sole_Red.vap`，归属到 Shoe_Sole 而不是鞋跟
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()
    await cards.filter({ hasText: 'Shoe_Sole' }).locator('.clothing__raw').click()
    await expect(drawer.locator('.clothing__raw-variants')).toBeVisible()
    await expect(drawer.locator('.clothing__raw-variants')).toContainText('1 个变体')
    await expect(drawer.locator('.clothing__raw-variants')).toContainText('Red')
  } finally {
    await shutdownAndCleanup(app, [userDataDir, root])
  }
})
