// Transaction tags management
const tagsKey = (owner: string) => owner + ':finpath_transaction_tags'
const linksKey = (owner: string) => owner + ':finpath_tx_tags'

export interface Tag {
  id: string
  name: string
  color: string
  createdAt: number
}

export interface TransactionTag {
  transactionId: string
  tagId: string
}

const TAG_COLORS = [
  '#FF6B6B', '#FF8E72', '#FFD93D', '#6BCF7F', '#4D96FF',
  '#B19CD9', '#FF69B4', '#20B2AA', '#FF6347', '#FFD700',
]

export function getTags(owner: string): Tag[] {
  try {
    const stored = localStorage.getItem(tagsKey(owner))
    return stored ? JSON.parse(stored) : []
  } catch {
    return []
  }
}

export function addTag(owner: string, name: string, color?: string): Tag {
  const tags = getTags(owner)
  const tag: Tag = {
    id: crypto.randomUUID(),
    name,
    color: color || TAG_COLORS[Math.floor(Math.random() * TAG_COLORS.length)],
    createdAt: Date.now(),
  }
  tags.push(tag)
  localStorage.setItem(tagsKey(owner), JSON.stringify(tags))
  return tag
}

export function updateTag(owner: string, id: string, name: string, color: string): boolean {
  const tags = getTags(owner)
  const tag = tags.find(t => t.id === id)
  if (!tag) return false
  tag.name = name
  tag.color = color
  try {
    localStorage.setItem(tagsKey(owner), JSON.stringify(tags))
    return true
  } catch {
    return false
  }
}

export function deleteTag(owner: string, id: string): boolean {
  const tags = getTags(owner).filter(t => t.id !== id)
  try {
    localStorage.setItem(tagsKey(owner), JSON.stringify(tags))
    removeTagFromAllTransactions(owner, id)
    return true
  } catch {
    return false
  }
}

export function indexTransactionTags(owner: string): Map<string, Tag[]> {
  const index = new Map<string, Tag[]>()
  try {
    const stored = localStorage.getItem(linksKey(owner))
    const txTags: TransactionTag[] = stored ? JSON.parse(stored) : []
    const tags = new Map(getTags(owner).map(t => [t.id, t]))
    for (const { transactionId, tagId } of txTags) {
      const tag = tags.get(tagId)
      if (!tag) continue
      const list = index.get(transactionId) ?? []
      list.push(tag)
      index.set(transactionId, list)
    }
  } catch {
    return new Map()
  }
  return index
}

export function getTransactionTags(owner: string, transactionId: string): Tag[] {
  return indexTransactionTags(owner).get(transactionId) ?? []
}

export function addTagToTransaction(owner: string, transactionId: string, tagId: string): boolean {
  try {
    const stored = localStorage.getItem(linksKey(owner))
    const txTags: TransactionTag[] = stored ? JSON.parse(stored) : []

    // Avoid duplicates
    if (txTags.some(t => t.transactionId === transactionId && t.tagId === tagId)) {
      return true
    }

    txTags.push({ transactionId, tagId })
    localStorage.setItem(linksKey(owner), JSON.stringify(txTags))
    return true
  } catch {
    return false
  }
}

export function removeTagFromTransaction(owner: string, transactionId: string, tagId: string): boolean {
  try {
    const stored = localStorage.getItem(linksKey(owner))
    const txTags: TransactionTag[] = stored ? JSON.parse(stored) : []
    const filtered = txTags.filter(t => !(t.transactionId === transactionId && t.tagId === tagId))
    localStorage.setItem(linksKey(owner), JSON.stringify(filtered))
    return true
  } catch {
    return false
  }
}

export function removeTagFromAllTransactions(owner: string, tagId: string): boolean {
  try {
    const stored = localStorage.getItem(linksKey(owner))
    const txTags: TransactionTag[] = stored ? JSON.parse(stored) : []
    const filtered = txTags.filter(t => t.tagId !== tagId)
    localStorage.setItem(linksKey(owner), JSON.stringify(filtered))
    return true
  } catch {
    return false
  }
}

export function getDefaultTagColors(): string[] {
  return TAG_COLORS
}
