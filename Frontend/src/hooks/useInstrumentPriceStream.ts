import { useCallback, useRef, useSyncExternalStore } from 'react'
import { getSocket } from '@/lib/socket-client'

export interface PricePoint {
  readonly price: number
  readonly timestamp: string
}

/**
 * The backend's full market-data connection state machine
 * (see `MarketDataConnectionState` on the backend) — CONNECTING/
 * AUTHENTICATING/CONNECTED/LIVE/RECONNECTING/DISCONNECTED for Angel One;
 * Mock only ever reaches CONNECTING/CONNECTED/RECONNECTING/DISCONNECTED.
 * `null` until the first `market-data:state` event arrives.
 */
export type MarketDataState =
  | 'DISCONNECTED'
  | 'CONNECTING'
  | 'AUTHENTICATING'
  | 'CONNECTED'
  | 'LIVE'
  | 'RECONNECTING'
  | null

interface StreamState {
  readonly latest: PricePoint | null
  readonly history: readonly PricePoint[]
  /** Socket.IO transport connectivity to THIS backend — NOT the same thing as the broker market-data feed being live. See `authenticated`. */
  readonly isConnected: boolean
  /** The backend's raw market-data connection state, as broadcast over `market-data:state`. */
  readonly marketDataState: MarketDataState
  /**
   * True only once the backend has confirmed at least one real tick was
   * parsed on its CURRENT broker connection (mirrors the backend's
   * `MarketDataHealth.authenticated`). This — never `isConnected` alone —
   * is what callers must check before treating `latest` as a genuinely
   * live price rather than a stale/cached snapshot.
   */
  readonly authenticated: boolean
  /**
   * True when `latest` was populated from the one-time cached snapshot
   * `RealtimeGateway` sends on subscribe (`isLive: false` on the wire),
   * rather than a genuine real-time broadcast. Callers must treat this
   * price as a stale reference only, never as "current".
   */
  readonly latestIsSnapshot: boolean
}

const EMPTY_STATE: StreamState = {
  latest: null,
  history: [],
  isConnected: false,
  marketDataState: null,
  authenticated: false,
  latestIsSnapshot: false,
}
const MAX_HISTORY_POINTS = 120

interface InstrumentRef {
  readonly instrumentToken: string
  readonly exchange: string
  readonly tradingSymbol: string
}

/**
 * Consumes the backend's real `/realtime` price channel — never a
 * client-side fake price engine. Built on `useSyncExternalStore`, React's
 * dedicated primitive for subscribing to an external system (the socket),
 * rather than an effect that fabricates local state from it. Joins
 * `instrument:<token>` while subscribed, leaves it on unmount/instrument
 * change. `instrument` is `null` while nothing has been resolved yet (e.g.
 * the trading-call input is still empty), in which case this never
 * subscribes to anything.
 *
 * `isConnected` (Socket.IO transport) and `authenticated` (the backend's
 * broker market-data feed genuinely delivering ticks) are deliberately
 * separate signals — a socket can be perfectly connected to this backend
 * while the backend's own Angel One connection is still authenticating or
 * has dropped. Callers must use `authenticated`, not `isConnected`, to
 * decide whether `latest` is a genuinely live price.
 */
export function useInstrumentPriceStream(instrument: InstrumentRef | null): StreamState {
  const stateRef = useRef<StreamState>(EMPTY_STATE)

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      stateRef.current = EMPTY_STATE;
      if (!instrument) return () => {}

      const socket = getSocket()

      function handleConnect() {
        stateRef.current = { ...stateRef.current, isConnected: true }
        socket.emit('subscribe:instrument', instrument)
        onStoreChange()
      }
      function handleDisconnect() {
        // A dropped Socket.IO transport also means we can no longer trust
        // whatever market-data state we last heard — never keep reporting
        // `authenticated: true` for a connection we can no longer observe.
        stateRef.current = {
          ...stateRef.current,
          isConnected: false,
          marketDataState: null,
          authenticated: false,
        }
        onStoreChange()
      }
      function handlePrice(payload: {
        instrumentToken: string
        price: number
        timestamp: string
        isLive: boolean
      }) {
        if (!instrument || payload.instrumentToken !== instrument.instrumentToken) return
        const point: PricePoint = { price: payload.price, timestamp: payload.timestamp }
        const nextHistory = payload.isLive
          ? [...stateRef.current.history, point].slice(-MAX_HISTORY_POINTS)
          : stateRef.current.history
        stateRef.current = {
          ...stateRef.current,
          latest: point,
          history: nextHistory,
          latestIsSnapshot: !payload.isLive,
        }
        onStoreChange()
      }
      function handleMarketDataState(payload: {
        state: MarketDataState
        authenticated: boolean
      }) {
        stateRef.current = {
          ...stateRef.current,
          marketDataState: payload.state,
          authenticated: payload.authenticated,
        }
        onStoreChange()
      }

      socket.on('connect', handleConnect)
      socket.on('disconnect', handleDisconnect)
      socket.on('price', handlePrice)
      socket.on('market-data:state', handleMarketDataState)
      stateRef.current = { ...stateRef.current, isConnected: socket.connected }
      if (socket.connected) {
        socket.emit('subscribe:instrument', instrument)
      }
      onStoreChange()

      return () => {
        socket.emit('unsubscribe:instrument', { instrumentToken: instrument.instrumentToken })
        socket.off('connect', handleConnect)
        socket.off('disconnect', handleDisconnect)
        socket.off('price', handlePrice)
        socket.off('market-data:state', handleMarketDataState)
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `instrument` is compared by its primitive fields, not by identity, since callers may pass a fresh object literal each render
    [instrument?.instrumentToken, instrument?.exchange, instrument?.tradingSymbol],
  )

  const getSnapshot = useCallback(() => stateRef.current, [])

  return useSyncExternalStore(subscribe, getSnapshot)
}
