import { expect, it } from 'vitest'
import { allocateBase, exchangeQuote, exchangeReceived, idrToTwd } from './exchange'

it('locks report cents using positive half-up rounding and exact decimal rates', () => {
  expect(['490', '500', '520'].map(rate => idrToTwd(50000, rate))).toEqual([102.04, 100, 96.15])
  expect(idrToTwd(201, '200.0')).toBe(1.01)
  expect(idrToTwd(50000, '0')).toBeNull()
  expect(idrToTwd(50000, '5e2')).toBeNull()
  expect(idrToTwd(Number.MAX_SAFE_INTEGER, '0.01')).toBeNull()
})

it('keeps both actual deliveries and the fee separate from principal', () => {
  expect(exchangeReceived('TWD', 5000, '490')).toBe(2450000)
  expect(exchangeReceived('IDR', 500000, '500')).toBe(1000)
  expect(exchangeQuote('TWD', 5000, 2450000, 30)).toMatchObject({ rate: '490', totalDebit: 5030 })
  expect(exchangeQuote('IDR', 500000, 1000, 5000)).toEqual({ rate: '500', effectiveRate: '505', totalDebit: 505000 })
  expect(exchangeQuote('IDR', 500000, 1000, -5)).toBeNull()
  expect(exchangeQuote('USD', 5, 10, 0)).toBeNull()
  expect(exchangeReceived('TWD', 10, '500.05')).toBe(5001)
})

it('assigns the last cent using remainder, then stable ID', () => {
  const parts = ['b', 'a', 'c'].map(id => ({ id, amount: 1 }))
  expect(allocateBase(1, parts)).toEqual([0.33, 0.34, 0.33])
  expect(allocateBase(102.04, [{ id: 'a', amount: 20000 }, { id: 'b', amount: 30000 }])).toEqual([40.82, 61.22])
})
