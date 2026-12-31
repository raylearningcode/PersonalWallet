import { test, expect } from '@playwright/test'

test('guest exchange and count survive restart with separate native legs', async ({ page, context }, testInfo) => {
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort())
  await page.addInitScript(() => {
    if (localStorage.getItem('finpath_onboarding_complete')) return
    localStorage.setItem('finpath_onboarding_complete','1')
    localStorage.setItem('finpath_guest_settings', JSON.stringify({id:'guest',base_currency:'TWD',currency:'TWD'}))
    localStorage.setItem('finpath_rate_idr:guest','500')
    localStorage.setItem('finpath_guest_wallets', JSON.stringify([
      {id:'tw',name:'Bank',currency:'TWD',type:'bank',balance:10000,group_name:'Taiwan'},
      {id:'id',name:'Rupiah',currency:'IDR',type:'bank',balance:1000000,group_name:'Indonesia'},
      {id:'b',name:'Cash',currency:'TWD',type:'cash',balance:1000,cash_role:'notes',default_change_wallet_id:'c'},
      {id:'c',name:'Coins',currency:'TWD',type:'cash',balance:80,cash_role:'coins'},
    ]))
  })
  await page.goto('/settings?section=wallets')
  await page.getByRole('button',{name:/Rates, exchange/}).click()
  await page.getByText('Exchange money',{exact:true}).click()
  await page.getByLabel('Source wallet').selectOption('tw')
  await page.getByLabel('Destination wallet').selectOption('id')
  await page.getByLabel('Pay · TWD').fill('5000')
  await page.getByLabel('Actual receipt · IDR').fill('2.450.000')
  await page.getByLabel(/Extra fee/).fill('30')
  await expect(page.getByText(/Rate 490/)).toBeVisible()
  await page.getByRole('button',{name:'Save exchange'}).click()
  await expect(page.getByText('Exchange saved on device')).toBeVisible()
  await page.getByText('Count wallet',{exact:true}).click()
  await page.getByLabel('Cash wallet',{exact:true}).selectOption('b')
  await page.getByLabel('Bills',{exact:true}).fill('900')
  await page.getByLabel('Coins',{exact:true}).fill('160')
  await expect(page.getByText(/Difference -20/)).toBeVisible()
  await page.getByRole('button',{name:'Record difference'}).click()
  await expect(page.getByText('Count recorded')).toBeVisible()
  await page.goto('/')
  await expect(page.getByRole('button',{name:'All wallets'})).toBeVisible()
  await page.reload()
  await expect(page.getByText('Exchange',{exact:true}).first()).toBeVisible()
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('finpath_guest_transactions')!))
  expect(saved).toHaveLength(4)
  expect(saved.filter((t:{type:string})=>t.type==='expense')).toMatchObject([{amount:30}])
  expect(saved[0]).toMatchObject({original_amount:5000,destination_amount:2450000})
  expect(saved[3].adjustment_delta).toBe(-20)
  await page.screenshot({ path:testInfo.outputPath('home.png'), fullPage:true })
})
