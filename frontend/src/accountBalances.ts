import type { Transaction } from './types'

const sortChronological = (transactions: Transaction[]) =>
  transactions
    .filter(tx => !tx.is_deleted)
    .sort((a, b) =>
      a.date.localeCompare(b.date) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)
    )

// Compute from the full ledger before display filtering or amount sorting.
// For transfers, `byTransaction` records the outgoing account's balance after the transfer.
export function balancesAfterTransactions(transactions: Transaction[]): Map<string, number> {
  const balances = new Map<string, number>()
  const byTransaction = new Map<string, number>()
  for (const tx of sortChronological(transactions)) {
    if (tx.type === 'transfer') {
      const fromNext = (balances.get(tx.member) ?? 0) - tx.amount_cents
      balances.set(tx.member, fromNext)
      if (tx.to_member) {
        balances.set(tx.to_member, (balances.get(tx.to_member) ?? 0) + tx.amount_cents)
      }
      byTransaction.set(tx.id, fromNext)
      continue
    }
    const balance = (balances.get(tx.member) ?? 0) + (tx.type === 'income' ? tx.amount_cents : -tx.amount_cents)
    balances.set(tx.member, balance)
    byTransaction.set(tx.id, balance)
  }
  return byTransaction
}

export function accountBalancesMap(transactions: Transaction[]): Map<string, number> {
  const balances = new Map<string, number>()
  for (const tx of sortChronological(transactions)) {
    if (tx.type === 'transfer') {
      balances.set(tx.member, (balances.get(tx.member) ?? 0) - tx.amount_cents)
      if (tx.to_member) {
        balances.set(tx.to_member, (balances.get(tx.to_member) ?? 0) + tx.amount_cents)
      }
    } else if (tx.type === 'income') {
      balances.set(tx.member, (balances.get(tx.member) ?? 0) + tx.amount_cents)
    } else {
      balances.set(tx.member, (balances.get(tx.member) ?? 0) - tx.amount_cents)
    }
  }
  return balances
}
