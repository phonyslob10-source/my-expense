import Dexie, { type EntityTable } from 'dexie'
import type { ApprovalRequest, Budget, Category, Member, Transaction } from './types'

export interface OutboxItem {
  id?: number
  tx: Transaction
}

export interface BudgetOutboxItem {
  id?: number
  budget: Budget
}

class ExpenseDB extends Dexie {
  transactions!: EntityTable<Transaction, 'id'>
  categories!: EntityTable<Category, 'id'>
  members!: EntityTable<Member, 'id'>
  budgets!: EntityTable<Budget, 'id'>
  approvals!: EntityTable<ApprovalRequest, 'id'>
  outbox!: EntityTable<OutboxItem, 'id'>
  budgetOutbox!: EntityTable<BudgetOutboxItem, 'id'>

  constructor() {
    super('my-expense-db')
    this.version(1).stores({
      transactions: 'id,date,updated_at,device_id',
      categories: 'id,type,sort_order,updated_at',
      members: 'id,name,sort_order,updated_at',
      outbox: '++id,tx.id,tx.updated_at',
    })
    this.version(2).stores({
      transactions: 'id,date,updated_at,device_id',
      categories: 'id,type,sort_order,updated_at',
      members: 'id,name,sort_order,updated_at',
      budgets: 'id,scope_type,scope_key,updated_at',
      outbox: '++id,tx.id,tx.updated_at',
      budgetOutbox: '++id,budget.scope_type,budget.scope_key',
    })
    this.version(3).stores({
      transactions: 'id,date,updated_at,device_id',
      categories: 'id,type,sort_order,updated_at',
      members: 'id,name,sort_order,updated_at',
      budgets: 'id,scope_type,scope_key,updated_at',
      approvals: 'id,status,approver,requested_by,target_tx_id,created_at',
      outbox: '++id,tx.id,tx.updated_at',
      budgetOutbox: '++id,budget.scope_type,budget.scope_key',
    })
  }
}

export const db = new ExpenseDB()
