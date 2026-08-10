import { useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import type { AddBrokerAccountRequest, BrokerMetadata, BrokerId } from '@/types/broker'

interface AddBrokerAccountModalProps {
  readonly isOpen: boolean
  readonly onClose: () => void
  readonly brokers: readonly BrokerMetadata[]
  readonly onSubmit: (input: AddBrokerAccountRequest) => Promise<void>
  readonly isSubmitting: boolean
}

type Step = 'select-broker' | 'credentials'

/**
 * Two-step onboarding: pick a broker from the platform's catalog, then
 * supply that broker's own credentials. Only brokers with a real adapter
 * (`isImplemented`) are offered here at all — a broker with no adapter yet
 * has no working connect flow to show, so it's left off this list entirely
 * rather than shown as a non-functional "coming soon" option a user could
 * click into. The credential fields themselves are never hardcoded: they
 * come straight from the selected broker's own `credentialFields`
 * (`AddBrokerAccountDto.credentials` on the backend is a generic
 * `Record<string, string>` for exactly this reason).
 */
export function AddBrokerAccountModal({
  isOpen,
  onClose,
  brokers,
  onSubmit,
  isSubmitting,
}: AddBrokerAccountModalProps) {
  const connectableBrokers = brokers.filter((b) => b.isImplemented)

  const [step, setStep] = useState<Step>('select-broker')
  const [selectedBrokerId, setSelectedBrokerId] = useState<BrokerId | ''>('')
  const [displayName, setDisplayName] = useState('')
  const [credentials, setCredentials] = useState<Record<string, string>>({})
  const [error, setError] = useState('')

  const selectedBroker = connectableBrokers.find((b) => b.id === selectedBrokerId) ?? null

  function reset() {
    setStep('select-broker')
    setSelectedBrokerId('')
    setDisplayName('')
    setCredentials({})
    setError('')
  }

  function handleClose() {
    reset()
    onClose()
  }

  function goToCredentials() {
    if (!selectedBrokerId) return
    setDisplayName((prev) => prev || (selectedBroker?.displayName ?? ''))
    setCredentials({})
    setStep('credentials')
  }

  function updateCredential(key: string, value: string) {
    setCredentials((prev) => ({ ...prev, [key]: value }))
  }

  const canSubmit =
    !!selectedBroker &&
    displayName.trim().length > 0 &&
    selectedBroker.credentialFields.every((field) => credentials[field.key]?.trim())

  async function handleSubmit() {
    if (!selectedBrokerId || !selectedBroker) return
    setError('')
    try {
      await onSubmit({
        brokerId: selectedBrokerId,
        displayName: displayName.trim() || selectedBrokerId,
        credentials: Object.fromEntries(
          selectedBroker.credentialFields.map((field) => [
            field.key,
            credentials[field.key]?.trim() ?? '',
          ]),
        ),
      })
      reset()
      onClose()
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Could not save this broker account.')
    }
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title={step === 'select-broker' ? 'Add a broker' : `Connect ${selectedBroker?.displayName ?? ''}`}
      footer={
        step === 'select-broker' ? (
          <>
            <Button variant="secondary" onClick={handleClose}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!selectedBrokerId} onClick={goToCredentials}>
              Next
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={() => setStep('select-broker')}>
              Back
            </Button>
            <Button
              variant="primary"
              isLoading={isSubmitting}
              disabled={!canSubmit}
              onClick={() => void handleSubmit()}
            >
              Save broker account
            </Button>
          </>
        )
      }
    >
      {step === 'select-broker' ? (
        <div className="flex flex-col gap-4">
          {connectableBrokers.length === 0 ? (
            <p className="text-sm text-ink-500">
              No brokers are available to connect yet — check back once one ships.
            </p>
          ) : (
            <>
              <p className="text-sm text-ink-500">
                Choose which broker this account is for.
              </p>
              <Select
                label="Broker"
                value={selectedBrokerId}
                onChange={(e) => setSelectedBrokerId(e.target.value as BrokerId | '')}
              >
                <option value="" disabled>
                  Select a broker&hellip;
                </option>
                {connectableBrokers.map((broker) => (
                  <option key={broker.id} value={broker.id}>
                    {broker.displayName}
                  </option>
                ))}
              </Select>
            </>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {selectedBroker && selectedBroker.connectionInstructions.length > 0 && (
            <ol className="list-inside list-decimal space-y-1 rounded-md bg-ink-50 px-3 py-2 text-xs text-ink-600">
              {selectedBroker.connectionInstructions.map((step, index) => (
                <li key={index}>{step}</li>
              ))}
            </ol>
          )}
          <Input
            label="Account nickname"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="e.g. My primary account"
          />
          {selectedBroker?.credentialFields.map((field) => (
            <Input
              key={field.key}
              label={field.label}
              type={field.type}
              value={credentials[field.key] ?? ''}
              onChange={(e) => updateCredential(field.key, e.target.value)}
              placeholder={field.placeholder}
              hint={field.helpText}
            />
          ))}
          {error && (
            <p role="alert" className="text-xs font-medium text-loss-600">
              {error}
            </p>
          )}
        </div>
      )}
    </Modal>
  )
}
