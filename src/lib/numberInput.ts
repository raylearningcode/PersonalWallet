export function formatNumberInput(value: string | number) {
  const raw = String(value ?? '').replace(/[^\d.]/g, '')
  if (!raw) return ''
  const [integer = '', decimal] = raw.split('.')
  const grouped = integer.replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',') || '0'
  return decimal !== undefined ? `${grouped}.${decimal.slice(0, 2)}` : grouped
}

/** Validate the entire input before removing a grouping separator. */
export function parseCurrencyAmount(value: string, currency: string): number | null {
  const text = value.trim()
  if (currency === 'IDR') {
    const digits = text.replace(/^Rp\s*/i, '')
    if (!/^(?:\d+|\d{1,3}([.,])\d{3}(?:\1\d{3})*)$/.test(digits)) return null
    const amount = Number(digits.replace(/[.,]/g, ''))
    return Number.isSafeInteger(amount) ? amount : null
  }
  if (!/^(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{0,2})?|\.\d{1,2})$/.test(text)) return null
  const [whole, fraction = ''] = text.replace(/,/g, '').split('.')
  const cents = Number(whole + fraction.padEnd(2, '0'))
  if (!Number.isSafeInteger(cents) || Math.round((cents / 100) * 100) !== cents) return null
  return cents / 100
}

export function parseNumberInput(value: string, currency = 'TWD') {
  return parseCurrencyAmount(value, currency) ?? 0
}
