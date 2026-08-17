import { parseAngelOneBinaryTick } from './angelone-tick-binary.parser';

function buildMode1Packet(
  token: string,
  lastPriceRupees: number,
  options: { exchangeType?: number; sequenceNumber?: number } = {},
): ArrayBuffer {
  const buffer = new ArrayBuffer(51);
  const view = new DataView(buffer);
  view.setUint8(0, 1); // mode
  view.setUint8(1, options.exchangeType ?? 1); // exchangeType
  const tokenBytes = new TextEncoder().encode(token);
  new Uint8Array(buffer, 2, 25).set(tokenBytes.slice(0, 25));
  view.setBigInt64(27, BigInt(options.sequenceNumber ?? 1), true);
  view.setBigInt64(35, BigInt(Date.now()), true);
  view.setBigInt64(43, BigInt(Math.round(lastPriceRupees * 100)), true);
  return buffer;
}

describe('parseAngelOneBinaryTick', () => {
  it('parses a well-formed Mode-1 (LTP) packet', () => {
    const buffer = buildMode1Packet('99926000', 123.45, { exchangeType: 1 });

    const result = parseAngelOneBinaryTick(buffer);

    expect(result.isSuccess).toBe(true);
    expect(result.value.token).toBe('99926000');
    expect(result.value.exchangeType).toBe(1);
    expect(result.value.subscriptionMode).toBe(1);
    expect(result.value.lastTradedPrice).toBeCloseTo(123.45, 2);
  });

  it('divides the raw paise value by 100 to produce rupees', () => {
    const buffer = buildMode1Packet('12345', 250);

    const result = parseAngelOneBinaryTick(buffer);

    expect(result.value.lastTradedPrice).toBe(250);
  });

  it('fails on a buffer shorter than the fixed Mode-1 packet length', () => {
    const buffer = new ArrayBuffer(10);

    const result = parseAngelOneBinaryTick(buffer);

    expect(result.isFailure).toBe(true);
  });

  it('fails on an empty (null-only) token field', () => {
    const buffer = new ArrayBuffer(51);
    // mode/exchangeType/token all left as zero bytes.

    const result = parseAngelOneBinaryTick(buffer);

    expect(result.isFailure).toBe(true);
  });

  it('correctly reads a token shorter than the full 25-byte field (null-terminated)', () => {
    const buffer = buildMode1Packet('99926009', 100);

    const result = parseAngelOneBinaryTick(buffer);

    expect(result.value.token).toBe('99926009');
  });
});
