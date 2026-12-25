export type TxType = 'expense' | 'income' | 'transfer'
export type CategoryType = 'expense_category1' | 'income_category' | 'expense_category2'
export type BudgetScopeType = 'total' | 'category1' | 'member'
export type AuthMember = 'Jerry' | 'Flora'
export type ApprovalAction = 'create' | 'update' | 'delete'
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'cancelled'

export interface Transaction {
  id: string
  project: string
  date: string
  member: string
  to_member?: string | null
  type: TxType
  category1: string | null
  category2: string | null
  amount_cents: number
  note: string | null
  created_at: string
  updated_at: string
  device_id: string
  is_deleted: boolean
}

export interface Category {
  id: string
  type: CategoryType
  name: string
  sort_order: number
  is_active: boolean
  updated_at: string
}

export interface Member {
  id: string
  name: string
  sort_order: number
  is_active: boolean
  updated_at: string
}

export interface Budget {
  id: string
  scope_type: BudgetScopeType
  scope_key: string
  amount_cents: number
  updated_at: string
}

export interface MonthNote {
  month: string
  note: string
  updated_at: string
}

export interface AppSettings {
  joint_split_jerry: number
  joint_split_flora: number
  pf_monthly_jerry_cents: number
  pf_monthly_flora_cents: number
  pf_start_month_jerry: string
  pf_start_month_flora: string
  pf_auto_enabled: boolean
}

export type AssetEntryKind = 'provident_fund' | 'asset' | 'liability'

export interface AssetEntry {
  id: string
  member: string
  kind: AssetEntryKind
  name: string
  month: string | null
  amount_cents: number
  include_in_savings: boolean
  updated_at: string
}

export interface ApprovalRequest {
  id: string
  action: ApprovalAction
  target_tx_id: string
  payload: Transaction | null
  before: Transaction | null
  requested_by: string
  approver: string
  status: ApprovalStatus
  reason?: string | null
  decision_note?: string | null
  created_at: string
  decided_at?: string | null
  decided_by?: string | null
}
