import { test, expect, _electron as electron } from '@playwright/test'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeZip } from './zip-fixture'
import { shutdownAndCleanup } from './helpers'

test('清理页按类型整理：服装出方案，场景留在原地', async () => {
  test.setTimeout(90_000)
  const userDataDir = mkdtempSync(join(tmpdir(), 'vamtidy-e2e-'))
  const fakeRoot = mkdtempSync(join(tmpdir(), 'vamtidy-root-'))
  const addonDir = join(fakeRoot, 'AddonPackages')
  const posix = (value: string) => value.replace(/\\/g, '/')
  mkdirSync(addonDir, { recursive: true })
  writeFileSync(
    join(addonDir, 'Acme.Cloth.1.var'),
    makeZip([
      { name: 'meta.json', content: '{"packageName":"Cloth"}' },
      { name: 'Custom/Clothing/Female/Acme/Dress/A.vam', content: '{"uid":"A"}' },
      { name: 'Custom/Clothing/Female/Acme/Dress/B.vam', content: '{"uid":"B"}' }
    ])
  )
  writeFileSync(
    join(addonDir, 'Acme.Scene.1.var'),
    makeZip([
      { name: 'meta.json', content: '{"packageName":"Scene"}' },
      { name: 'Saves/Scene/Acme/Show.json', content: '{}' }
    ])
  )
  writeFileSync(
    join(userDataDir, 'config.json'),
    JSON.stringify({
      'app.gameRoots': [fakeRoot],
      'app.activeGameRoot': fakeRoot,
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
    await expect(page.locator('.app-bottom__count')).toHaveText('2', { timeout: 15_000 })
    await page.evaluate(() => {
      window.location.hash = '#/resources/sweep'
    })
    await page.getByText('按类型整理', { exact: true }).click()
    await page.getByText('开始分析', { exact: true }).click()
    await expect(page.getByText('服装', { exact: true })).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText('场景 1', { exact: true })).toBeVisible()
    await expect(page.getByText('按分类移动', { exact: true })).toHaveCount(0)
    await page.getByText('作者 → 类型', { exact: true }).click()
    await page.getByText('查看', { exact: true }).first().click()
    await expect(
      page.getByText(posix(join(addonDir, 'Acme', 'Clothing', 'Acme.Cloth.1.var')), { exact: true })
    ).toBeVisible()
    await page.getByText('执行移动', { exact: true }).click()
    await page.getByText('开始移动', { exact: true }).click()
    await expect(page.getByText(/库索引已刷新/)).toBeVisible({ timeout: 20_000 })
    expect(existsSync(join(addonDir, 'Acme', 'Clothing', 'Acme.Cloth.1.var'))).toBe(true)
    expect(existsSync(join(addonDir, 'Acme.Cloth.1.var'))).toBe(false)
    expect(existsSync(join(addonDir, 'Acme.Scene.1.var'))).toBe(true)
    const ledgerPath = join(addonDir, '_VaMTidy', 'categories.json')
    expect(existsSync(ledgerPath)).toBe(true)
    const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'))
    expect(ledger).toMatchObject({ version: 1, layout: 'authorFirst' })
    expect(ledger.moves).toHaveLength(1)
    expect(ledger.moves[0]).toMatchObject({
      from: join(addonDir, 'Acme.Cloth.1.var'),
      to: join(addonDir, 'Acme', 'Clothing', 'Acme.Cloth.1.var'),
      category: 'clothing'
    })
    await page.getByText('撤销本次整理（1）', { exact: true }).click()
    await page.getByText('撤销移动', { exact: true }).click()
    await expect(page.getByText(/已撤销 1 个包/)).toBeVisible({ timeout: 20_000 })
    expect(existsSync(join(addonDir, 'Acme.Cloth.1.var'))).toBe(true)
    expect(existsSync(join(addonDir, 'Acme', 'Clothing', 'Acme.Cloth.1.var'))).toBe(false)
    expect(existsSync(ledgerPath)).toBe(false)
  } finally {
    await shutdownAndCleanup(app, [userDataDir, fakeRoot])
  }
})
