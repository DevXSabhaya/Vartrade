import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { Skeleton } from '@/components/ui/Skeleton'
import { BrokerStatusBadge } from './BrokerStatusBadge'
import { useBrokerAccountSummary } from '@/hooks/useBrokerAccounts'
import { formatCurrency, formatDateTime, formatPnlClass } from '@/lib/format'
import { getErrorMessage } from '@/lib/error-message'
import type { BrokerAccount } from '@/types/broker'

interface BrokerAccountCardProps {
  readonly account: BrokerAccount
  readonly brokerDisplayName: string
  readonly onActivate: () => void
  readonly onReconnect: () => void
  readonly onDisconnect: () => void
  readonly onRemove: () => void
  readonly isBusy: boolean
}

/** One balance/margin/P&L row — `null` renders as "Not available" (supported broker, temporarily missing) or "Not supported" (broker has no adapter for this field at all), never as 0. */
function SummaryRow({
  label,
  value,
  supported,
  isPnl = false,
}: {
  readonly label: string
  readonly value: number | null
  readonly supported: boolean
  readonly isPnl?: boolean
}) {
  return (
    <div className="flex justify-between">
      <dt className="text-ink-500">{label}</dt>
      <dd
        className={`font-medium ${
          value === null
            ? 'text-ink-400'
            : isPnl
              ? formatPnlClass(value)
              : 'text-ink-900'
        }`}
      >
        {value === null
          ? supported
            ? 'Not available'
            : 'Not supported'
          : formatCurrency(value)}
      </dd>
    </div>
  )
}

/** Real balance/margin/P&L for a connected account — never rendered for an account that isn't actually connected, since the backend would only return a reauth error for one. */
function BrokerAccountSummarySection({
  account,
  brokerDisplayName,
}: {
  readonly account: BrokerAccount
  readonly brokerDisplayName: string
}) {
  const isConnected = account.runtimeStatus === 'CONNECTED'
  const summary = useBrokerAccountSummary(account.accountId, isConnected)

  if (!isConnected) return null

  return (
    <div className="mt-4 border-t border-ink-100 pt-4">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wide text-ink-500">
          Account summary
        </span>
        <button
          type="button"
          className="text-xs font-medium text-brand-600 hover:text-brand-700 disabled:cursor-not-allowed disabled:text-ink-300"
          disabled={summary.isFetching}
          onClick={() => void summary.refetch()}
        >
          {summary.isFetching ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {summary.isLoading ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-full" />
        </div>
      ) : summary.isError ? (
        <p className="text-xs text-loss-600">
          {getErrorMessage(summary.error, 'Could not load account summary.')}
        </p>
      ) : summary.data && !summary.data.supported ? (
        <p className="text-xs text-ink-400">
          {brokerDisplayName} does not support account summaries yet.
        </p>
      ) : summary.data ? (
        <>
          <dl className="flex flex-col gap-1.5 text-xs">
            <SummaryRow
              label="Available balance"
              value={summary.data.availableBalance}
              supported
            />
            <SummaryRow label="Used margin" value={summary.data.usedMargin} supported />
            <SummaryRow
              label="Available margin"
              value={summary.data.availableMargin}
              supported
            />
            <SummaryRow
              label="Today's realized P&L"
              value={summary.data.todaysRealizedPnl}
              supported
              isPnl
            />
            <SummaryRow
              label="Unrealized P&L"
              value={summary.data.unrealizedPnl}
              supported
              isPnl
            />
          </dl>
          <p className="mt-2 text-[11px] text-ink-400">
            {summary.data.lastUpdatedAt
              ? `Last updated ${formatDateTime(summary.data.lastUpdatedAt)}`
              : 'Not yet updated'}
          </p>
        </>
      ) : null}
    </div>
  )
}

/**
 * One saved broker account. Action set is driven entirely by
 * `runtimeStatus` — never by a client-side guess about what the backend
 * will allow, since `BrokerAccountService` is the actual source of truth
 * for what each action does (activate/reconnect/disconnect/remove).
 */
export function BrokerAccountCard({
  account,
  brokerDisplayName,
  onActivate,
  onReconnect,
  onDisconnect,
  onRemove,
  isBusy,
}: BrokerAccountCardProps) {
  const isImplemented = account.runtimeStatus !== 'NOT_IMPLEMENTED'
  const isConnected = account.runtimeStatus === 'CONNECTED'
  const needsReauth = account.runtimeStatus === 'REAUTH_REQUIRED'

  return (
    <Card className={account.isActive ? 'border-brand-300 ring-1 ring-brand-100' : ''}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-ink-900">{account.displayName}</p>
          <p className="text-xs text-ink-500">{brokerDisplayName}</p>
        </div>
        <BrokerStatusBadge status={account.runtimeStatus} />
      </div>

      <dl className="mt-4 flex flex-col gap-2 text-xs">
        <div className="flex justify-between">
          <dt className="text-ink-500">Active</dt>
          <dd className="font-medium text-ink-900">{account.isActive ? 'Yes' : 'No'}</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-ink-500">Last connected</dt>
          <dd className="font-medium text-ink-900">
            {account.lastConnectedAt ? formatDateTime(account.lastConnectedAt) : '—'}
          </dd>
        </div>
        {account.lastError && (
          <div className="mt-1 rounded-md bg-loss-50 px-2 py-1.5 text-loss-600">
            {account.lastError}
          </div>
        )}
      </dl>

      <BrokerAccountSummarySection account={account} brokerDisplayName={brokerDisplayName} />

      <div className="mt-4 flex flex-wrap gap-2 border-t border-ink-100 pt-4">
        {!isImplemented ? (
          <p className="text-xs text-ink-400">
            This broker&apos;s integration isn&apos;t live yet — saved for when it is.
          </p>
        ) : isConnected ? (
          <Button size="sm" variant="secondary" isLoading={isBusy} onClick={onDisconnect}>
            Disconnect
          </Button>
        ) : needsReauth ? (
          <Button size="sm" variant="primary" isLoading={isBusy} onClick={onReconnect}>
            Reconnect
          </Button>
        ) : (
          <Button size="sm" variant="primary" isLoading={isBusy} onClick={onActivate}>
            Activate
          </Button>
        )}
        <Button size="sm" variant="ghost" isLoading={isBusy} onClick={onRemove}>
          Remove
        </Button>
      </div>
    </Card>
  )
}
