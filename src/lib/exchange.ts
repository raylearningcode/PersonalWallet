// Rates are IDR per TWD. Never convert through a floating point approximation.
function decimalRate(raw: string) {
  const text = raw.trim()
  if (!/^\d{1,16}(\.\d{1,12})?$/.test(text)) return null
  const n = BigInt(text.replace('.', ''))
  const d = 10n ** BigInt(text.split('.')[1]?.length ?? 0)
  return n > 0n ? { n, d } : null
}

function rounded(n: bigint, d: bigint) {
  return (n * 2n + d) / (2n * d)
}

function positiveUnits(value: number) {
  return Number.isSafeInteger(value) && value > 0
}

export function idrToTwd(idr: number, rate: string): number | null {
  const ratio = decimalRate(rate)
  if (!ratio || !Number.isSafeInteger(idr) || idr < 0) return null
  const cents = Number(rounded(BigInt(idr) * 100n * ratio.d, ratio.n))
  return Number.isSafeInteger(cents) ? cents / 100 : null
}

export function exchangeReceived(source: string, principal: number, rate: string): number | null {
  const ratio = decimalRate(rate)
  if (!ratio || !positiveUnits(principal) || !['TWD', 'IDR'].includes(source)) return null
  const { n, d } = ratio
  const received = Number(source === 'TWD' ? rounded(BigInt(principal) * n, d) : rounded(BigInt(principal) * d, n))
  return positiveUnits(received) ? received : null
}

// Actual source and destination units remain authoritative for nonterminating ratios.
function rateText(idr: number, twd: number) {
  const digits = String(rounded(BigInt(idr) * 10n ** 12n, BigInt(twd))).padStart(13, '0')
  return (digits.slice(0, -12) + '.' + digits.slice(-12)).replace(/\.?0+$/, '')
}

export function exchangeQuote(source: string, principal: number, received: number, fee: number) {
  const totalDebit = principal + fee
  if (!['TWD', 'IDR'].includes(source) || ![principal, received, totalDebit].every(positiveUnits)
    || !Number.isSafeInteger(fee) || fee < 0) return null
  const quote = (debit: number) => source === 'TWD' ? rateText(received, debit) : rateText(debit, received)
  const rate = quote(principal)
  const effectiveRate = quote(totalDebit)
  return rate === '0' || effectiveRate === '0' ? null : { rate, effectiveRate, totalDebit }
}

export function cents(amount: number) {
  if (Number.isInteger(amount)) return amount * 100
  const [whole, digits = ''] = Math.abs(amount).toString().split('.')
  const fraction = digits.padEnd(3, '0')
  return Math.sign(amount) * (Number(whole) * 100 + Number(fraction.slice(0, 2)) + Number(fraction[2] >= '5'))
}

export function allocateBase(total: number, parts: { id: string; amount: number }[]): number[] {
  const weights = parts.map(p => BigInt(cents(p.amount)))
  const denominator = weights.reduce((sum, weight) => sum + weight, 0n)
  if (denominator <= 0n || weights.some(w => w < 0n)) throw new RangeError('Invalid split amounts')
  const units = BigInt(cents(total))
  const result = weights.map(w => Number(units * w / denominator))
  const missing = Number(units) - result.reduce((a, b) => a + b, 0)
  const order = parts.map(({ id }, i) => ({ id, i, remainder: units * weights[i] % denominator }))
  order.sort((a, b) => Number(b.remainder - a.remainder) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  for (const { i } of order.slice(0, missing)) result[i]++
  return result.map(value => value / 100)
}
