import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
      {
        name: 'Custom/Clothing/Female/Acme/DressA/Dress.vam',
        content: JSON.stringify({
          itemType: 'ClothingFemale',
          uid: 'Acme:DressA',
          displayName: 'DressA',
          creatorName: 'Acme'
        })
      },
      { name: 'Custom/Clothing/Female/Acme/DressA/item.vaj', content: '{}' },
      { name: 'Custom/Clothing/Male/Acme/JacketB/item.jpg', content: 'jpg' },
      { name: 'Custom/Clothing/Male/Acme/JacketB/item.vaj', content: '{}' }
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

/**
 * 服装页不再在 onMounted 扫盘（对齐原版）：先等启动库同步把包路径写进
 * `packagePathTable`，否则「扫描全部服装」没有候选。
 */
async function waitLibraryIndexed(page: Page): Promise<void> {
  await expect(page.locator('.app-bottom__count')).not.toHaveText('0', { timeout: 30000 })
}

/** 「扫描全部服装」：候选来自 VAR 索引，直接开始批量扫描。 */
async function scanAllClothing(page: Page): Promise<void> {
  await page.locator('.clothing__scan-all').click()
}

/** 「更多 → 检查索引」：打开未索引弹窗（保留原有交互的测试路径）。 */
async function openIndexCheck(page: Page): Promise<void> {
  await page.locator('.clothing__toolbar button').filter({ hasText: '更多' }).click()
  await page.locator('.n-dropdown-option').filter({ hasText: '检查索引' }).click()
}

async function openRoute(page: Page, route: string): Promise<void> {
  await page.evaluate((next) => {
    window.location.hash = `#/${next}`
  }, route)
  await expect(page).toHaveURL(new RegExp(`#/${route}$`))
}

test('场景引用：按 internalId 分为库内存在 / 缺失 / 场景内已关闭', async () => {
  const { app, page, root, cleanup } = await launch()
  try {
    await openRoute(page, 'resources/clothing')
    await waitLibraryIndexed(page)
    await scanAllClothing(page)
    await expect(page.locator('.clothing__card')).toHaveCount(1)

    const sceneDir = join(root, 'Saves', 'scene')
    mkdirSync(sceneDir, { recursive: true })
    const scenePath = join(sceneDir, 'refs.json')
    writeFileSync(
      scenePath,
      JSON.stringify({
        atoms: [
          {
            storables: [
              {
                id: 'geometry',
                clothing: [
                  {
                    id: 'Acme.ClothingPack.2:/Custom/Clothing/Female/Acme/DressA/Dress.vam',
                    internalId: 'Acme:DressA',
                    enabled: 'true'
                  },
                  { id: 'Ghost.1:/x', internalId: 'Acme:Ghost', enabled: 'true' },
                  { id: 'Lost.1:/y', internalId: 'Acme:Lost', enabled: 'false' }
                ]
              }
            ]
          }
        ]
      })
    )

    // 原生文件对话框在 E2E 里无法点击；只替换主进程的这一个方法。
    await app.evaluate(({ dialog }, filePath) => {
      const target = dialog as unknown as {
        showOpenDialog: () => Promise<{ canceled: boolean; filePaths: string[] }>
      }
      target.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] })
    }, scenePath)

    // 自研动作收进「更多」下拉（U28）
    await page.locator('.clothing__toolbar button').filter({ hasText: '更多' }).click()
    await page.locator('.n-dropdown-option').filter({ hasText: '场景引用' }).click()
    const modal = page.locator('.n-modal').filter({ hasText: '场景引用检查' })
    await expect(modal).toBeVisible()
    await modal.getByRole('button', { name: '选择场景文件' }).click()

    await expect(modal).toContainText('库内存在 1')
    await expect(modal).toContainText('缺失 1')
    await expect(modal).toContainText('场景内已关闭 1')
    await expect(modal.locator('.scene-modal__group--matched')).toContainText('Acme:DressA')
    await expect(modal.locator('.scene-modal__group--missing')).toContainText('Acme:Ghost')
    await expect(modal.locator('.scene-modal__group--disabled')).toContainText('Acme:Lost')
  } finally {
    await cleanup()
  }
})

test('服饰索引：未索引弹窗→开始索引→落盘持久化→搜索与标签', async () => {
  const { page, root, cleanup } = await launch()
  try {
    await openRoute(page, 'resources/clothing')
    await waitLibraryIndexed(page)
    await openIndexCheck(page)

    // 弹窗列出含服饰的 VAR，不含纯插件包
    const modal = page.locator('.n-modal').filter({ hasText: '扫描到未索引的服饰 VAR' })
    await expect(modal).toBeVisible()
    await expect(modal.locator('.idx-modal__row')).toHaveCount(1)
    await expect(modal).toContainText('Acme.ClothingPack.2.var')
    await expect(modal).not.toContainText('Acme.Plugin.1.var')

    await modal.getByRole('button', { name: '开始索引' }).click()
    await expect(modal).toBeHidden()

    // 索引完成：默认筛「女性服装」（原版默认）只显示女装 1 件，切「全部」才是 2 件
    const cards = page.locator('.clothing__card')
    await expect(cards).toHaveCount(1)
    await expect(cards.first()).toContainText('DressA')
    await page.locator('.clothing__filter-select--gender .n-base-selection').click()
    await page
      .locator('.n-base-select-option')
      .filter({ hasText: /^全部$/ })
      .click()
    await expect(cards).toHaveCount(2)
    await expect(page.locator('.clothing__footer')).toContainText('已扫描 2 个服饰')

    // 重启（reload）后索引已落盘：不再弹窗，数据仍在
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await openRoute(page, 'resources/clothing')
    await expect(cards).toHaveCount(1)
    await openIndexCheck(page)
    await expect(
      page.locator('.n-modal').filter({ hasText: '扫描到未索引的服饰 VAR' })
    ).toBeHidden()
    await page.locator('.clothing__filter-select--gender .n-base-selection').click()
    await page
      .locator('.n-base-select-option')
      .filter({ hasText: /^全部$/ })
      .click()
    await expect(cards).toHaveCount(2)

    // 搜索过滤
    await page.locator('.clothing__search input').fill('Dress')
    await expect(cards).toHaveCount(1)
    await expect(cards.first()).toContainText('DressA')
    await page.locator('.clothing__search input').fill('')
    await expect(cards).toHaveCount(2)

    // 列表视图 + 勾选 + 编辑标签
    // 列表视图收在「更多」下拉里（U28）
    await page.locator('.clothing__toolbar button').filter({ hasText: '更多' }).click()
    await page.locator('.n-dropdown-option').filter({ hasText: '列表视图' }).click()
    const table = page.locator('.clothing__body .n-data-table')
    await expect(table).toBeVisible()
    await table.locator('.n-checkbox').first().click()
    await page.getByRole('button', { name: '编辑标签' }).click()
    const tagModal = page.locator('.n-modal').filter({ hasText: '编辑用户标签' })
    await tagModal.locator('.n-input input').fill('夏季, 连衣裙')
    await tagModal.getByText('替换内置标签').click()
    await tagModal.getByRole('button', { name: '应用' }).click()
    await expect(table).toContainText('夏季')

    // P8：标签写 <gameRoot>/Custom/Clothing/... 的 .prefs 旁车，不修改 VAR
    const prefsPath = join(root, 'Custom', 'Clothing', 'Female', 'Acme', 'DressA', 'Dress.prefs')
    expect(existsSync(prefsPath)).toBe(true)
    expect(JSON.parse(readFileSync(prefsPath, 'utf8'))).toEqual({
      replaceBuiltInTags: 'true',
      userTags: '夏季,连衣裙'
    })
  } finally {
    await cleanup()
  }
})

test('服饰索引：跳过不写索引，下次进入仍提示', async () => {
  const { page, cleanup } = await launch()
  try {
    await openRoute(page, 'resources/clothing')
    await waitLibraryIndexed(page)
    await openIndexCheck(page)
    const modal = page.locator('.n-modal').filter({ hasText: '扫描到未索引的服饰 VAR' })
    await expect(modal).toBeVisible()
    await modal.getByRole('button', { name: '跳过' }).click()
    await expect(modal).toBeHidden()
    await expect(page.locator('.clothing__card')).toHaveCount(0)

    await openRoute(page, 'resources/libraryDir')
    await openRoute(page, 'resources/clothing')
    await openIndexCheck(page)
    await expect(
      page.locator('.n-modal').filter({ hasText: '扫描到未索引的服饰 VAR' })
    ).toBeVisible()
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
    await waitLibraryIndexed(page)
    await scanAllClothing(page)

    // 同一目录的两份 .vam 各自成条（按目录合并会只剩 1 条）
    const cards = page.locator('.clothing__card')
    await expect(cards).toHaveCount(2)
    // displayName 有值时用它；为空时回落到 .vam 文件名（多件目录）
    await expect(cards.filter({ hasText: '鞋跟' })).toHaveCount(1)
    await expect(cards.filter({ hasText: 'Shoe_Sole' })).toHaveCount(1)

    // 原文抽屉展示包内 .vam 文本
    await cards
      .filter({ hasText: '鞋跟' })
      .locator('.clothing__action')
      .filter({ hasText: '原文' })
      .click()
    const drawer = page.locator('.n-drawer')
    await expect(drawer).toBeVisible()
    await expect(drawer.locator('.clothing__raw-pre')).toContainText('Acme:Shoe Heel')
    await expect(drawer.locator('.clothing__raw-pre')).toContainText('ClothingFemale')
    // 变体（C-2）：Shoe_Sole 有一条 `Shoe_Sole_Red.vap`，归属到 Shoe_Sole 而不是鞋跟
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()
    await cards
      .filter({ hasText: 'Shoe_Sole' })
      .locator('.clothing__action')
      .filter({ hasText: '原文' })
      .click()
    await expect(drawer.locator('.clothing__raw-variants')).toBeVisible()
    await expect(drawer.locator('.clothing__raw-variants')).toContainText('1 个变体')
    await expect(drawer.locator('.clothing__raw-variants')).toContainText('Red')
  } finally {
    await shutdownAndCleanup(app, [userDataDir, root])
  }
})

test('服饰深水区：重复 uid / 预设引用 / 材质替换 / 体积归因 / 变体缩略图（C-2…C-7）', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-cloth-deep-'))
  const root = mkdtempSync(join(tmpdir(), 'vamtidy-cloth-deep-root-'))
  const addonDir = join(root, 'AddonPackages')
  mkdirSync(addonDir, { recursive: true })
  const presetDir = join(root, 'Custom', 'Atom', 'Person', 'Clothing')
  mkdirSync(presetDir, { recursive: true })

  const vam = (uid: string, displayName: string): string =>
    JSON.stringify({ itemType: 'ClothingFemale', uid, displayName, creatorName: 'Acme' })

  writeFileSync(
    join(addonDir, 'Acme.Dress.1.var'),
    makeZip([
      { name: 'meta.json', content: '{}' },
      {
        name: 'Custom/Clothing/Female/Acme/DressA/Dress.vam',
        content: vam('Acme:DressA', 'Dress A')
      },
      { name: 'Custom/Clothing/Female/Acme/DressA/Dress.vaj', content: '{}' },
      { name: 'Custom/Clothing/Female/Acme/DressA/Dress.vab', content: 'x'.repeat(1200) },
      { name: 'Custom/Clothing/Female/Acme/DressA/Dress_Red.vap', content: '{}' },
      { name: 'Custom/Clothing/Female/Acme/DressA/Dress_Red.jpg', content: 'red-jpg' },
      { name: 'Custom/Clothing/Female/Acme/DressA/Dress.jpg', content: 'jpg' }
    ])
  )
  writeFileSync(
    join(addonDir, 'Other.Dress.1.var'),
    makeZip([
      { name: 'meta.json', content: '{}' },
      {
        name: 'Custom/Clothing/Female/Other/DressA/Dress.vam',
        content: vam('Acme:DressA', 'Dress A copy')
      },
      { name: 'Custom/Clothing/Female/Other/DressA/Dress.vaj', content: '{}' },
      { name: 'Custom/Clothing/Female/Other/DressA/Dress.vab', content: 'x'.repeat(600) }
    ])
  )
  writeFileSync(
    join(addonDir, 'Acme.Texture.1.var'),
    makeZip([
      { name: 'meta.json', content: '{}' },
      { name: 'Custom/Clothing/Female/Acme/DressA/tex.png', content: 'tex' }
    ])
  )
  writeFileSync(
    join(presetDir, 'P1.vap'),
    JSON.stringify({
      storables: [
        {
          id: 'geometry',
          clothing: [
            {
              id: 'Acme.Dress.1:/Custom/Clothing/Female/Acme/DressA/Dress.vam',
              internalId: 'Acme:DressA',
              enabled: 'true'
            },
            { id: 'ghost', internalId: 'Acme:Missing', enabled: 'true' }
          ]
        }
      ]
    })
  )
  writeFileSync(
    join(userDataDir, 'config.json'),
    JSON.stringify({
      'app.gameRoots': [root],
      'app.activeGameRoot': root,
      'ui.theme': 'dark',
      'ui.locale': 'zh-CN'
    })
  )

  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...process.env, NODE_ENV: 'test' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.waitForTimeout(700)
    await openRoute(page, 'resources/clothing')
    await waitLibraryIndexed(page)
    await openIndexCheck(page)
    const modal = page.locator('.n-modal').filter({ hasText: '扫描到未索引的服饰 VAR' })
    await expect(modal).toBeVisible()
    await expect(modal.locator('.idx-modal__row')).toHaveCount(3)
    await modal.getByRole('button', { name: '开始索引' }).click()
    await expect(modal).toBeHidden()
    // D-25：`Acme:DressA` 同时出现在 Acme.Dress 与 Other.Dress 两个包里，
    // 展示层跨包聚合为一条（索引层仍是 2 条，见下面的「重复服饰」标签）。
    await expect(page.locator('.clothing__card')).toHaveCount(1)
    await expect(page.locator('.clothing__usage-badge').first()).toContainText('被 1 个预设使用')
    await expect(page.locator('.clothing__dup-badge')).toContainText('另有 2 个包')

    await page.getByRole('tab', { name: '重复服饰' }).click()
    await expect(page.locator('.ci__summary')).toContainText('跨包重复 1 组')
    await page.locator('.ci__group-head').filter({ hasText: 'Acme:DressA' }).click()
    await expect(page.locator('.ci__row')).toHaveCount(2)
    await expect(page.locator('.ci__row').first()).toContainText('Acme.Dress.1.var')

    await page.getByRole('tab', { name: '预设引用' }).click()
    await expect(page.locator('.ci__summary')).toContainText('本地服装预设 1 个')
    await expect(page.locator('.ci__summary')).toContainText('引用 2 条')
    await expect(page.locator('.ci__summary')).toContainText('缺失引用 1')
    await page.locator('.ci__group-head').filter({ hasText: 'P1' }).click()
    await expect(page.locator('.ci__row').filter({ hasText: 'Acme:Missing' })).toContainText(
      '库内缺失'
    )

    await page.getByRole('tab', { name: '材质替换' }).click()
    await expect(page.locator('.ci__summary')).toContainText('纯贴图目录 1 处')
    await page.getByRole('button', { name: /查看同名/ }).click()
    await expect(page.locator('.clothing__search input')).toHaveValue('DressA')
    // D-25：同名（同 uid）的两个副本已跨包聚合为 1 张卡，徽章提示另有 2 个包
    await expect(page.locator('.clothing__card')).toHaveCount(1)
    await expect(page.locator('.clothing__dup-badge')).toContainText('另有 2 个包')

    await page.getByRole('tab', { name: '体积归因' }).click()
    await expect(page.locator('.ci__summary')).toContainText('服饰条目合计')
    await expect(page.locator('.ci__table').first()).toContainText('网格 .vab')

    await page.getByRole('tab', { name: '变体浏览' }).click()
    await expect(page.locator('.variants__card')).toHaveCount(1)
    await expect(page.locator('.variants__card')).toContainText('Red')
    await expect(page.locator('.variants__thumb img')).toHaveAttribute('src', /^data:image/)
  } finally {
    await shutdownAndCleanup(app, [userDataDir, root])
  }
})

test('O-6：服饰卡片悬停 240ms 后浮层显示名称/创建者/标签/变体', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-cloth-hover-'))
  const root = mkdtempSync(join(tmpdir(), 'vamtidy-cloth-hover-root-'))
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
  writeFileSync(
    join(root, 'AddonPackages', 'Acme.Hover.1.var'),
    makeZip([
      { name: 'meta.json', content: '{}' },
      {
        name: 'Custom/Clothing/Female/Acme/DressA/Dress.vam',
        content: JSON.stringify({
          itemType: 'ClothingFemale',
          uid: 'Acme:DressA',
          displayName: 'HoverDress',
          creatorName: 'HoverCreator',
          tags: 'dress'
        })
      },
      { name: 'Custom/Clothing/Female/Acme/DressA/Dress_Red.vap', content: '{}' },
      { name: 'Custom/Clothing/Female/Acme/DressA/tex.png', content: 'png' }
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
    await waitLibraryIndexed(page)
    await scanAllClothing(page)

    const card = page.locator('.clothing__card').filter({ hasText: 'HoverDress' })
    await expect(card).toHaveCount(1)

    // 悬停后浮层出现：名称、创建者、标签、变体数都在。
    // 卡片有 hover 上浮过渡，指针落点会在动画期间反复触发 enter/leave，
    // 直接派发 mouseenter 让 NPopover 的 hover 计时器稳定走完。
    await card.dispatchEvent('mouseenter')
    const popover = page.locator('.n-popover').filter({ hasText: 'HoverDress' })
    await expect(popover).toBeVisible({ timeout: 5000 })
    await expect(popover.locator('.clothing-card__hover-meta')).toContainText('HoverCreator')
    await expect(popover.locator('.clothing-card__hover-tags')).toContainText('Female')
    await expect(popover.locator('.clothing-card__hover-extra')).toContainText('1 个变体')

    // 移开后浮层消失，卡片本身仍在（浮层不吞点击）
    await card.dispatchEvent('mouseleave')
    await expect(popover).toBeHidden()
    await expect(card).toBeVisible()
  } finally {
    await shutdownAndCleanup(app, [userDataDir, root])
  }
})

test('散装盘点：读取 Custom/Clothing 下不在 VAR 里的 .vam 并标注来源', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-cloth-loose-'))
  const root = mkdtempSync(join(tmpdir(), 'vamtidy-cloth-loose-root-'))
  mkdirSync(join(root, 'AddonPackages'), { recursive: true })
  const looseDir = join(root, 'Custom', 'Clothing', 'Female', 'LooseAuthor', 'LooseDress')
  mkdirSync(looseDir, { recursive: true })
  writeFileSync(
    join(looseDir, 'LooseDress.vam'),
    JSON.stringify({
      itemType: 'ClothingFemale',
      uid: 'Loose:Dress',
      displayName: '散装连衣裙',
      creatorName: 'LooseAuthor'
    })
  )
  writeFileSync(join(looseDir, 'LooseDress.jpg'), 'jpg')
  // 一个坏 .vam：必须计入 invalid，而不是静默当 0 件
  const brokenDir = join(root, 'Custom', 'Clothing', 'Male', 'LooseAuthor', 'Broken')
  mkdirSync(brokenDir, { recursive: true })
  writeFileSync(join(brokenDir, 'Broken.vam'), '{ not json')

  writeFileSync(
    join(userDataDir, 'config.json'),
    JSON.stringify({
      'app.gameRoots': [root],
      'app.activeGameRoot': root,
      'ui.theme': 'dark',
      'ui.locale': 'zh-CN'
    })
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
    await page.locator('.clothing__toolbar button').filter({ hasText: '更多' }).click()
    await page.locator('.n-dropdown-option').filter({ hasText: '盘点散装服饰' }).click()

    const modal = page.locator('.n-modal').filter({ hasText: '本地散装服饰' })
    await expect(modal).toBeVisible()
    await expect(modal).toContainText('1 件散装服饰')
    await expect(modal).toContainText('1 个 .vam 解析失败')
    // 散装条目走同一个卡片组件，来源徽章是「本地」而不是 VAR
    const card = modal.locator('.clothing__card').filter({ hasText: '散装连衣裙' })
    await expect(card).toHaveCount(1)
    await expect(card.locator('.clothing__source-badge')).toContainText('本地')
  } finally {
    await shutdownAndCleanup(app, [userDataDir, root])
  }
})

test('§4.2：按 VAR 查看显示包内容速览（件数/变体/材质/体积）', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-cloth-summary-'))
  const root = mkdtempSync(join(tmpdir(), 'vamtidy-cloth-summary-root-'))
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
  writeFileSync(
    join(root, 'AddonPackages', 'Acme.Summary.1.var'),
    makeZip([
      { name: 'meta.json', content: '{}' },
      {
        name: 'Custom/Clothing/Female/Acme/DressA/Dress.vam',
        content: JSON.stringify({
          itemType: 'ClothingFemale',
          uid: 'Acme:DressA',
          displayName: 'SummaryDress',
          creatorName: 'Acme'
        })
      },
      { name: 'Custom/Clothing/Female/Acme/DressA/Dress_Red.vap', content: '{}' },
      { name: 'Custom/Clothing/Female/Acme/DressA/Dress_Blue.vap', content: '{}' },
      { name: 'Custom/Clothing/Female/Acme/Overlay/tex.png', content: 'png' }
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
    await waitLibraryIndexed(page)
    await scanAllClothing(page)

    await page.getByRole('tab', { name: '按Var查看' }).click()
    const head = page.locator('.clothing__var-head')
    await expect(head).toHaveCount(1)
    await expect(head).toContainText('Acme.Summary.1.var')
    await expect(head.locator('.clothing__var-summary')).toContainText('1 件服饰')
    await expect(head.locator('.clothing__var-summary')).toContainText('2 个变体')
    await expect(head.locator('.clothing__var-summary')).toContainText('1 个材质包')
  } finally {
    await shutdownAndCleanup(app, [userDataDir, root])
  }
})
