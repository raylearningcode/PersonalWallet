import '@testing-library/jest-dom/vitest'
import { vi } from 'vitest'

vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Mock fetch explicitly in unit tests')))

Element.prototype.scrollIntoView = Element.prototype.scrollIntoView ?? function scrollIntoView() {}
