import { expect } from 'chai'
import WasmN2k from './wasm-n2k'
import { WasmN2kFilter } from './wasm-n2k-filter'
import {
  createMockApp,
  collectStreamOutput,
  createDebugStub
} from './test-helpers'

// ISO Address Claim from address 3: manufacturer 1580.
const CLAIM_3 =
  '2017-04-15T14:57:58.470Z,6,60928,3,255,8,d3,e5,98,c5,00,82,32,c0'
const HEADING_3 =
  '2024-01-01T00:00:00.000Z,2,127250,3,255,8,00,10,6e,01,00,ff,7f,fd'
const HEADING_4 =
  '2024-01-01T00:00:00.000Z,2,127250,4,255,8,00,10,6e,01,00,ff,7f,fd'

const run = async (options: object, lines: string[]) => {
  const stream = new WasmN2k({
    app: createMockApp(),
    createDebug: createDebugStub(),
    ...options
  })
  const output = collectStreamOutput(stream)
  for (const line of lines) {
    stream.write(line)
  }
  stream.end()
  return ((await output) as Array<{ pgn: number; src: number }>).map(
    ({ pgn, src }) => `${pgn}/${src}`
  )
}

describe('WasmN2k connection filters', () => {
  it('keeps the devices of an allowed manufacturer', async () => {
    expect(
      await run({ allowManufacturers: ['1580'] }, [
        HEADING_3,
        CLAIM_3,
        HEADING_3,
        HEADING_4
      ])
    ).to.deep.equal(['60928/3', '127250/3'])
  })

  it('drops the devices of a denied manufacturer', async () => {
    expect(
      await run({ denyManufacturers: ['1580'] }, [CLAIM_3, HEADING_3])
    ).to.deep.equal(['60928/3'])
  })

  it('drops excluded PGNs and keeps network management', async () => {
    expect(
      await run({ excludePgns: [127250, 60928] }, [CLAIM_3, HEADING_3])
    ).to.deep.equal(['60928/3'])
  })

  it('drops a frame of an excluded PGN before decoding it', async () => {
    const stream = new WasmN2k({
      app: createMockApp(),
      createDebug: createDebugStub(),
      excludePgns: '127250'
    })
    const output = collectStreamOutput(stream)
    stream.write({
      pgn: { prio: 2, pgn: 127250, src: 3, dst: 255 },
      length: 8,
      data: Buffer.from([0, 0x10, 0x6e, 1, 0, 0xff, 0x7f, 0xfd])
    })
    stream.end()
    expect(await output).to.have.length(0)
  })

  it('takes a provisional manufacturer from a proprietary PGN', () => {
    const filter = WasmN2kFilter.fromOptions({ allowManufacturers: ['1580'] })!
    const heading = { pgn: 127250, src: 7, fields: {} }
    expect(filter.passes(heading)).to.equal(false)
    filter.passes({ pgn: 65280, src: 7, fields: { manufacturerCode: 1580 } })
    expect(filter.passes(heading)).to.equal(true)
    // Another make's proprietary PGN: the address waits for its claim.
    filter.passes({ pgn: 65280, src: 7, fields: { manufacturerCode: 229 } })
    expect(filter.passes(heading)).to.equal(false)
  })

  it('needs no filter when none is asked for', () => {
    expect(WasmN2kFilter.fromOptions({})).to.equal(undefined)
  })
})
