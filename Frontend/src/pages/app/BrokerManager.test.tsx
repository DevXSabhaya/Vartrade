import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '@/test/test-utils'
import BrokerManager from './BrokerManager'
import { brokerService } from '@/services/broker.service'

vi.mock('@/services/broker.service')

const ANGEL_ONE_METADATA = {
  id: 'ANGEL_ONE' as const,
  displayName: 'Angel One',
  capabilities: ['EQUITY' as const, 'FNO' as const],
  featureFlags: {
    supportsBracketOrders: false,
    supportsGtt: false,
    supportsOptionChain: true,
    supportsMarketData: true,
  },
  isImplemented: true,
  credentialFields: [
    { key: 'clientCode', label: 'Client code', type: 'text' as const },
    { key: 'password', label: 'Password / PIN', type: 'password' as const },
    { key: 'totpSecret', label: 'TOTP secret', type: 'password' as const },
  ],
  connectionInstructions: [
    'Open your Angel One SmartAPI dashboard.',
    'Copy your client code, password, and TOTP secret.',
  ],
}

const ZERODHA_METADATA = {
  id: 'ZERODHA' as const,
  displayName: 'Zerodha',
  capabilities: [],
  featureFlags: {
    supportsBracketOrders: false,
    supportsGtt: false,
    supportsOptionChain: false,
    supportsMarketData: false,
  },
  isImplemented: false,
  credentialFields: [],
  connectionInstructions: [],
}

describe('BrokerManager page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(brokerService.listBrokers).mockResolvedValue([
      ANGEL_ONE_METADATA,
      ZERODHA_METADATA,
    ])
  })

  it('shows an empty state with a call to action when no accounts are saved', async () => {
    vi.mocked(brokerService.listAccounts).mockResolvedValue([])
    renderWithProviders(<BrokerManager />, { initialEntries: ['/app/brokers'] })

    expect(await screen.findByText('No broker accounts saved yet')).toBeInTheDocument()
  })

  it('renders saved accounts with their runtime status', async () => {
    vi.mocked(brokerService.listAccounts).mockResolvedValue([
      {
        accountId: 'acc-1',
        userId: 'user-1',
        brokerId: 'ANGEL_ONE',
        displayName: 'My Angel One',
        isActive: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        lastConnectedAt: '2026-01-01T00:00:00.000Z',
        lastError: null,
        runtimeStatus: 'CONNECTED',
      },
    ])

    renderWithProviders(<BrokerManager />, { initialEntries: ['/app/brokers'] })

    expect(await screen.findByText('My Angel One')).toBeInTheDocument()
    expect(screen.getByText('Connected')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument()
  })

  it('walks through the add-broker flow: select broker, enter credentials, submit', async () => {
    vi.mocked(brokerService.listAccounts).mockResolvedValue([])
    vi.mocked(brokerService.addAccount).mockResolvedValue({
      accountId: 'acc-new',
      userId: 'user-1',
      brokerId: 'ANGEL_ONE',
      displayName: 'My Angel One',
      isActive: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      lastConnectedAt: null,
      lastError: null,
      runtimeStatus: 'NOT_CONNECTED',
    })

    const user = userEvent.setup()
    renderWithProviders(<BrokerManager />, { initialEntries: ['/app/brokers'] })

    await user.click(await screen.findByRole('button', { name: 'Add broker' }))
    await screen.findByText('Choose which broker this account is for.', { exact: false })

    await user.selectOptions(screen.getByLabelText('Broker'), 'ANGEL_ONE')
    await user.click(screen.getByRole('button', { name: 'Next' }))

    fireEvent.change(screen.getByLabelText('Client code'), { target: { value: 'CLIENT1' } })
    fireEvent.change(screen.getByLabelText('Password / PIN'), { target: { value: 'pass1234' } })
    fireEvent.change(screen.getByLabelText('TOTP secret'), {
      target: { value: 'JBSWY3DPEHPK3PXP' },
    })
    await user.click(screen.getByRole('button', { name: 'Save broker account' }))

    await waitFor(() => {
      expect(brokerService.addAccount).toHaveBeenCalledWith(
        expect.objectContaining({
          brokerId: 'ANGEL_ONE',
          credentials: {
            clientCode: 'CLIENT1',
            password: 'pass1234',
            totpSecret: 'JBSWY3DPEHPK3PXP',
          },
        }),
      )
    })
  })

  it('never offers a not-yet-implemented broker in the add-broker flow', async () => {
    vi.mocked(brokerService.listAccounts).mockResolvedValue([])

    const user = userEvent.setup()
    renderWithProviders(<BrokerManager />, { initialEntries: ['/app/brokers'] })

    await user.click(await screen.findByRole('button', { name: 'Add broker' }))

    expect(screen.getByRole('option', { name: 'Angel One' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Zerodha/ })).not.toBeInTheDocument()
  })

  it('shows a not-implemented broker in the saved list as saveable but never activatable', async () => {
    vi.mocked(brokerService.listAccounts).mockResolvedValue([
      {
        accountId: 'acc-2',
        userId: 'user-1',
        brokerId: 'ZERODHA',
        displayName: 'My Zerodha',
        isActive: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        lastConnectedAt: null,
        lastError: null,
        runtimeStatus: 'NOT_IMPLEMENTED',
      },
    ])

    renderWithProviders(<BrokerManager />, { initialEntries: ['/app/brokers'] })

    expect(await screen.findByText('My Zerodha')).toBeInTheDocument()
    expect(screen.getByText('Coming soon')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Activate' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument()
  })
})
