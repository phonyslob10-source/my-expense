import { db } from './db'
import type { ApprovalRequest, Budget, Category, Member, Transaction } from './types'

export interface SyncResult {
  auth_enabled?: boolean
  queued_approvals?: ApprovalRequest[]
  rejected?: { id: string; reason: string }[]
  transactions: Transaction[]
  categories: Category[]
  members: Member[]
  budgets?: Budget[]
  approvals?: ApprovalRequest[]
}

const budgetKey = (b: Pick<Budget, 'scope_type' | 'scope_key'>) => `${b.scope_type}::${b.scope_key}`

function mergeBudgetsLww(base: Budget[], overlay: Budget[]): Budget[] {
  const map = new Map<string, Budget>()
  for (const b of base) map.set(budgetKey(b), b)
  for (const b of overlay) {
    const k = budgetKey(b)
    const prev = map.get(k)
    if (!prev || b.updated_at >= prev.updated_at) map.set(k, b)
  }
  return Array.from(map.values())
}

export async function saveTransactionLocally(tx: Transaction) {
  // Keep the visible change and its upload queue entry together, including offline.
  await db.transaction('rw', [db.transactions, db.outbox], async () => {
    await db.transactions.put(tx)
    await db.outbox.add({ tx })
  })
}

export async function saveBudgetsLocally(items: Budget[]) {
  if (!items.length) return
  await db.transaction('rw', [db.budgets, db.budgetOutbox], async () => {
    const existing = await db.budgets.toArray()
    const byScope = new Map(existing.map(b => [budgetKey(b), b]))
    for (const item of items) {
      const prev = byScope.get(budgetKey(item))
      const normalized: Budget = prev ? { ...item, id: prev.id } : item
      await db.budgets.put(normalized)
      await db.budgetOutbox.add({ budget: normalized })
      byScope.set(budgetKey(normalized), normalized)
    }
  })
}

export async function applyServerSnapshot(result: SyncResult) {
  await db.transaction('rw', [db.transactions, db.categories, db.members, db.budgets, db.approvals], async () => {
    await db.transactions.clear()
    await db.categories.clear()
    await db.members.clear()
    await db.transactions.bulkPut(result.transactions)
    await db.categories.bulkPut(result.categories)
    await db.members.bulkPut(result.members)
    if (Array.isArray(result.budgets)) {
      await db.budgets.clear()
      await db.budgets.bulkPut(result.budgets)
    }
    if (Array.isArray(result.approvals)) {
      await db.approvals.clear()
      await db.approvals.bulkPut(result.approvals)
    }
  })
}

export async function syncTransactionBatch(
  send: (changes: Transaction[], budgetChanges: Budget[]) => Promise<SyncResult>
) {
  const batch = await db.outbox.toArray()
  const budgetBatch = await db.budgetOutbox.toArray()
  const result = await send(
    batch.map(item => item.tx),
    budgetBatch.map(item => item.budget)
  )
  await db.transaction('rw', [db.transactions, db.categories, db.members, db.budgets, db.approvals, db.outbox, db.budgetOutbox], async () => {
    // Only acknowledge the items sent in this flight; overlay any newer local edits.
    const ids = batch.map(item => item.id).filter((id): id is number => id !== undefined)
    await db.outbox.bulkDelete(ids)
    const budgetIds = budgetBatch.map(item => item.id).filter((id): id is number => id !== undefined)
    await db.budgetOutbox.bulkDelete(budgetIds)

    const pending = await db.outbox.toArray()
    const pendingBudgets = await db.budgetOutbox.toArray()

    await db.transactions.clear()
    await db.categories.clear()
    await db.members.clear()
    await db.transactions.bulkPut(result.transactions)
    await db.transactions.bulkPut(pending.map(item => item.tx))
    await db.categories.bulkPut(result.categories)
    await db.members.bulkPut(result.members)

    if (Array.isArray(result.budgets)) {
      const mergedBudgets = mergeBudgetsLww(
        result.budgets,
        pendingBudgets.map(item => item.budget)
      )
      await db.budgets.clear()
      await db.budgets.bulkPut(mergedBudgets)
    } else if (pendingBudgets.length) {
      const current = await db.budgets.toArray()
      const merged = mergeBudgetsLww(current, pendingBudgets.map(item => item.budget))
      await db.budgets.clear()
      await db.budgets.bulkPut(merged)
    }

    if (Array.isArray(result.approvals)) {
      await db.approvals.clear()
      await db.approvals.bulkPut(result.approvals)
    }
  })
  return batch.length + budgetBatch.length
}
