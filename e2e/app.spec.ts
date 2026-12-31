import { test, expect } from '@playwright/test'

// Guest-mode smoke flow: the whole loop works against local storage only,
// so the suite runs without Supabase or a Gemini key.

test('onboarding seeds a wallet, quick-add records an expense, history shows it', async ({ page, isMobile, context }) => {
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort())
  await page.goto('/')

  // Onboarding: welcome → auto-setup → skip first transaction → finish
  await expect(page.getByText('Welcome to FinPath')).toBeVisible()
  await page.getByRole('button', { name: /get started/i }).click()
  await expect(page.getByText('Everything is ready')).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: /continue/i }).click()
  await expect(page.getByText('Log your first transaction')).toBeVisible()
  // Skip finishes onboarding straight into the app (the tour step is only
  // reached after logging a first transaction).
  await page.getByRole('button', { name: /^skip$/i }).click()

  // Dashboard renders after onboarding
  await expect(page.getByRole('button', { name: 'All wallets' })).toBeVisible()

  // Quick add (desktop shortcut) → expense with a note
  if (isMobile) await page.getByRole('button', { name: /Add transaction/ }).tap()
  else await page.keyboard.press('n')
  const save = page.getByRole('button', { name: isMobile ? 'Save transaction' : 'Add expense' })
  await expect(save).toBeVisible()
  const amount = page.getByLabel('Amount', { exact: true })
  if (isMobile) {
    await amount.tap()
    for (const digit of '250') await page.getByRole('button', { name: digit, exact: true }).tap()
    await page.getByRole('button', { name: 'Confirm amount' }).tap()
  } else await amount.fill('250')
  await page.getByRole('button', { name: 'Choose wallet' }).click()
  await page.getByRole('button', { name: 'Cash', exact: true }).click()
  await page.getByRole('button', { name: 'Choose category' }).click()
  await page.getByRole('button', { name: /Food$/ }).click()
  await page.getByRole('button', { name: 'Details', exact: true }).click()
  await page.getByLabel('Description').fill('E2E coffee')
  await save.click()
  await expect(save).toBeHidden()
  await page.goto('/transactions')
  await expect(page.getByText('E2E coffee')).toBeVisible()
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByText('E2E coffee')).toBeVisible()
})
