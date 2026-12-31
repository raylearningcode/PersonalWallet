import { describe, expect, it } from 'vitest'
import { formatNumberInput, parseNumberInput, parseCurrencyAmount } from './numberInput'

it.each([
  ['Rp50.000', 50000], ['Rp2.450.000', 2450000], ['50,000', 50000], ['50000', 50000],
  ['  Rp 50.000  ', 50000], ['-500', null], ['Rp-500', null], ['50.25', null],
  ['1.000,000', null], ['5e4', null], ['', null], ['9007199254740992', null],
  ['12,34', null], ['50 000', null], ['1x2', null],
] as const)('parses IDR %s strictly', (raw, expected) => {
  expect(parseCurrencyAmount(raw, 'IDR')).toBe(expected)
})

describe('number input helpers', () => {
  it('adds grouping while preserving decimals', () => {
    expect(formatNumberInput('1200000')).toBe('1,200,000')
    expect(formatNumberInput('1200000.55')).toBe('1,200,000.55')
  })

  it('parses formatted numbers back to plain values', () => {
    expect(parseNumberInput('1,200,000')).toBe(1200000)
  })
})
