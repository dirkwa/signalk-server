// The connection filters canboatjs applies in FromPgn (excludePgns,
// canboatjs#536, and allowManufacturers / denyManufacturers,
// canboatjs#588), for the wasm elements, whose decoder takes neither. They
// are applied to each decoded message, by the same rules: a message goes
// by the manufacturer of the device that sent it, known from its Address
// Claim or, until then, provisionally from its first proprietary PGN;
// nothing from an address passes until its manufacturer is known, except
// network management and a gateway's own pseudo PGNs.

interface CanboatjsFilters {
  parseExcludePgns(option: unknown): { pgns: number[]; ignored: string[] }
  parseManufacturers(option: unknown): number[]
  NETWORK_MANAGEMENT_PGNS: number[]
}

export interface DecodedMessage {
  pgn?: unknown
  src?: unknown
  fields?: unknown
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export interface WasmFilterOptions {
  excludePgns?: unknown
  allowManufacturers?: unknown
  denyManufacturers?: unknown
}

const ADDRESS_CLAIM = 60928
const NULL_ADDRESS = 254
// Above the 18 bits of a CAN PGN: messages a gateway makes up about itself.
const PSEUDO_PGN_MIN = 0x40000

const isProprietary = (pgn: number) =>
  pgn === 61184 ||
  (pgn >= 65280 && pgn <= 65535) ||
  pgn === 126720 ||
  (pgn >= 130816 && pgn <= 131071)

interface AddressState {
  claim?: string
  code?: number
  provisional?: boolean
}

export class WasmN2kFilter {
  private readonly excluded: Set<number>
  private readonly alwaysPass: Set<number>
  private readonly allow?: Set<number>
  private readonly deny?: Set<number>
  private readonly addresses = new Map<number, AddressState>()
  private readonly codeOfName = new Map<string, number | undefined>()

  private constructor(
    private readonly canboatjs: CanboatjsFilters,
    excluded: number[],
    allow: number[],
    deny: number[]
  ) {
    this.excluded = new Set(excluded)
    this.alwaysPass = new Set(canboatjs.NETWORK_MANAGEMENT_PGNS)
    if (allow.length > 0) {
      this.allow = new Set(allow)
    } else if (deny.length > 0) {
      this.deny = new Set(deny)
    }
  }

  /**
   * The filter the connection's options ask for, or undefined for none.
   * Throws, as canboatjs does, when a manufacturer name matches none or
   * several, or both lists are given.
   */
  static fromOptions(
    options: WasmFilterOptions,
    canboatjs: CanboatjsFilters = require('@canboat/canboatjs')
  ): WasmN2kFilter | undefined {
    const { pgns, ignored } = canboatjs.parseExcludePgns(options.excludePgns)
    if (ignored.length > 0) {
      console.warn(`wasm-n2k: excludePgns: ignoring ${ignored.join(', ')}`)
    }
    const allow = canboatjs.parseManufacturers(options.allowManufacturers)
    const deny = canboatjs.parseManufacturers(options.denyManufacturers)
    if (allow.length > 0 && deny.length > 0) {
      throw new Error('give allowManufacturers or denyManufacturers, not both')
    }
    if (pgns.length === 0 && allow.length === 0 && deny.length === 0) {
      return undefined
    }
    return new WasmN2kFilter(canboatjs, pgns, allow, deny)
  }

  /** Whether a frame of this PGN is dropped before it is decoded. */
  excludes(pgn: number): boolean {
    return this.excluded.has(pgn)
  }

  passes(message: DecodedMessage): boolean {
    const pgn = Number(message.pgn)
    if (this.excluded.has(pgn)) {
      return false
    }
    if (!this.allow && !this.deny) {
      return true
    }
    const src = typeof message.src === 'number' ? message.src : NULL_ADDRESS
    const fields = isRecord(message.fields) ? message.fields : {}
    if (pgn === ADDRESS_CLAIM) {
      this.noteClaim(src, fields)
    } else if (isProprietary(pgn)) {
      this.noteProprietary(src, fields)
    }
    if (this.alwaysPass.has(pgn) || pgn >= PSEUDO_PGN_MIN) {
      return true
    }
    const code = this.addresses.get(src)?.code
    if (code === undefined) {
      return false
    }
    return this.allow ? this.allow.has(code) : !this.deny!.has(code)
  }

  private manufacturerCode(value: unknown): number | undefined {
    if (typeof value === 'number') {
      return value
    }
    if (typeof value !== 'string' || value === '') {
      return undefined
    }
    if (!this.codeOfName.has(value)) {
      let code: number | undefined
      try {
        code = this.canboatjs.parseManufacturers([value])[0]
      } catch {
        code = undefined
      }
      this.codeOfName.set(value, code)
    }
    return this.codeOfName.get(value)
  }

  private noteClaim(src: number, fields: Record<string, unknown>): void {
    const claim = JSON.stringify(fields)
    // The device's NAME now speaks for this address only: it moved, or
    // could not claim one (from the null address).
    for (const [address, state] of this.addresses) {
      if (address !== src && state.claim === claim) {
        this.addresses.delete(address)
      }
    }
    if (src === NULL_ADDRESS) {
      return
    }
    this.addresses.set(src, {
      claim,
      code: this.manufacturerCode(fields.manufacturerCode)
    })
  }

  // A proprietary PGN's code says whose format it is, not who built the
  // sender: it stands in for the claim only until another code comes from
  // the same address.
  private noteProprietary(src: number, fields: Record<string, unknown>): void {
    const code = this.manufacturerCode(fields.manufacturerCode)
    if (src === NULL_ADDRESS || code === undefined) {
      return
    }
    const state = this.addresses.get(src)
    if (state === undefined) {
      this.addresses.set(src, { code, provisional: true })
    } else if (state.provisional && state.code !== code) {
      this.addresses.set(src, {})
    }
  }
}
