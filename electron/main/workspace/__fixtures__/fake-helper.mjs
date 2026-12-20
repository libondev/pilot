// Minimal protocol peer for helper-client tests: enough of the helper's surface to exercise
// request/response, events, cancellation and disconnects without a remote host.

const protocol = process.argv.includes('--protocol')
  ? Number(process.argv[process.argv.indexOf('--protocol') + 1])
  : 1
const versionArg = process.argv.includes('--version')
  ? process.argv[process.argv.indexOf('--version') + 1]
  : '0.1.2'

const procs = new Map()
let nextProc = 1

const send = (message) => {
  const payload = Buffer.from(JSON.stringify(message), 'utf8')
  const header = Buffer.alloc(4)
  header.writeUInt32BE(payload.length, 0)
  process.stdout.write(Buffer.concat([header, payload]))
}

const timers = new Set()

const later = (ms, fn) => {
  const timer = setTimeout(() => {
    timers.delete(timer)
    fn()
  }, ms)
  timers.add(timer)
}

const respond = (id, result) => send({ id, ok: true, result })
const fail = (id, code, message) => send({ id, ok: false, error: { code, message } })
const emit = (event, params) => send({ event, params })

const handle = (request) => {
  const { id, method, params } = request

  if (method === 'hello') {
    if (params?.protocol && params.protocol !== protocol) {
      fail(id, 'protocol_mismatch', 'protocol mismatch')
      return
    }
    respond(id, {
      protocol,
      helperVersion: versionArg,
      os: 'linux',
      arch: 'amd64',
      home: '/home/tester',
      uid: 1000,
    })
    return
  }

  if (method === 'ping') {
    respond(id, { pong: true })
    return
  }

  if (method === 'echo') {
    respond(id, params)
    return
  }

  if (method === 'fail') {
    fail(id, params?.code ?? 'not_found', params?.message ?? 'gone')
    return
  }

  if (method === 'slow') {
    later(params?.delay ?? 50, () => respond(id, { done: true }))
    return
  }

  if (method === 'cancel') {
    respond(id, {})
    return
  }

  if (method === 'proc.start') {
    const procId = `p${nextProc++}`
    const command = params?.command ?? ''
    const proc = { id: procId, killed: false }
    procs.set(procId, proc)

    if (command === 'spam-orphan') {
      const chunk = 'x'.repeat(256 * 1024)

      for (let index = 0; index < 10; index += 1) {
        emit('proc.output', {
          procId,
          stream: 'stdout',
          data: Buffer.from(chunk).toString('base64'),
        })
      }

      respond(id, { procId, pid: 4000 + nextProc })
      later(5, () => emit('proc.exit', { procId, exitCode: 0, signal: null }))
      return
    }

    respond(id, { procId, pid: 4000 + nextProc })

    if (command === 'instant') {
      emit('proc.output', {
        procId,
        stream: 'stdout',
        data: Buffer.from('instant\n').toString('base64'),
      })
      emit('proc.exit', { procId, exitCode: 0, signal: null })
      return
    }

    if (command === 'echo-hi') {
      later(5, () =>
        emit('proc.output', {
          procId,
          stream: 'stdout',
          data: Buffer.from('hi\n').toString('base64'),
        }),
      )
      later(10, () => emit('proc.exit', { procId, exitCode: 0, signal: null }))
      return
    }

    if (command === 'both') {
      later(5, () => {
        emit('proc.output', {
          procId,
          stream: 'stdout',
          data: Buffer.from('out').toString('base64'),
        })
        emit('proc.output', {
          procId,
          stream: 'stderr',
          data: Buffer.from('err').toString('base64'),
        })
      })
      later(10, () => emit('proc.exit', { procId, exitCode: 2, signal: null }))
      return
    }

    if (command === 'sleep') {
      later(5, () =>
        emit('proc.output', {
          procId,
          stream: 'stdout',
          data: Buffer.from('started\n').toString('base64'),
        }),
      )
      return
    }

    if (command === 'fail') {
      later(5, () => emit('proc.exit', { procId, exitCode: 3, signal: null }))
      return
    }

    later(5, () => emit('proc.exit', { procId, exitCode: 0, signal: null }))
    return
  }

  if (method === 'proc.kill') {
    const proc = procs.get(params?.procId)
    respond(id, {})

    if (proc) {
      procs.delete(proc.id)
      later(5, () =>
        emit('proc.exit', {
          procId: proc.id,
          exitCode: params?.signal === 'KILL' ? null : null,
          signal: params?.signal ?? 'TERM',
        }),
      )
    }
    return
  }

  fail(id, 'unsupported', `unknown method ${method}`)
}

let pending = Buffer.alloc(0)

process.stdin.on('data', (chunk) => {
  pending = Buffer.concat([pending, chunk])
  let offset = 0

  while (pending.length - offset >= 4) {
    const length = pending.readUInt32BE(offset)

    if (pending.length - offset < 4 + length) {
      break
    }

    const payload = pending.subarray(offset + 4, offset + 4 + length)
    offset += 4 + length
    handle(JSON.parse(payload.toString('utf8')))
  }

  pending = offset > 0 ? pending.subarray(offset) : pending
})

process.stdin.on('end', () => {
  for (const timer of timers) {
    clearTimeout(timer)
  }
  process.exit(0)
})
