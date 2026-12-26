import type { WorkspaceLocation } from '../../../shared/workspace/connections.js'
import type { WorkspaceBackend } from '../workspace/types.js'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { RemoteError } from '../workspace/protocol.js'
import { withFileMutationQueue } from './file-mutation-queue.js'

const deferred = () => {
  let resolve = () => {}
  const promise = new Promise<void>((done) => {
    resolve = done
  })

  return { promise, resolve }
}

const mockBackend = (
  realpath: (location: WorkspaceLocation) => Promise<string>,
): WorkspaceBackend =>
  ({
    fs: { realpath },
  }) as unknown as WorkspaceBackend

describe('withFileMutationQueue', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pilot-mutation-queue-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('serializes concurrent mutations on the same file in arrival order', async () => {
    const file = { connectionId: 'local', path: join(dir, 'a.txt') }
    const events: string[] = []
    const firstGate = deferred()

    const first = withFileMutationQueue(file, async () => {
      events.push('first:start')
      await firstGate.promise
      events.push('first:end')
    })

    const second = withFileMutationQueue(file, async () => {
      events.push('second:start')
      events.push('second:end')
    })

    await Promise.resolve()
    await Promise.resolve()
    expect(events).toEqual(['first:start'])

    firstGate.resolve()
    await Promise.all([first, second])
    expect(events).toEqual(['first:start', 'first:end', 'second:start', 'second:end'])
  })

  it('allows concurrent mutations on different files', async () => {
    const firstFile = { connectionId: 'local', path: join(dir, 'a.txt') }
    const secondFile = { connectionId: 'local', path: join(dir, 'b.txt') }
    const events: string[] = []
    const firstGate = deferred()

    const first = withFileMutationQueue(firstFile, async () => {
      events.push('first:start')
      await firstGate.promise
      events.push('first:end')
    })

    const second = withFileMutationQueue(secondFile, async () => {
      events.push('second:start')
      events.push('second:end')
    })

    await second
    expect(events).toEqual(['first:start', 'second:start', 'second:end'])

    firstGate.resolve()
    await first
    expect(events).toEqual(['first:start', 'second:start', 'second:end', 'first:end'])
  })

  it('does not serialize identical paths across different connections', async () => {
    const sharedPath = '/home/dev/app/file.ts'
    const events: string[] = []
    const firstGate = deferred()

    const first = withFileMutationQueue({ connectionId: 'local', path: sharedPath }, async () => {
      events.push('local:start')
      await firstGate.promise
      events.push('local:end')
    })

    const second = withFileMutationQueue(
      { connectionId: 'wsl:test', path: sharedPath },
      async () => {
        events.push('remote:start')
        events.push('remote:end')
      },
    )

    await second
    expect(events).toEqual(['local:start', 'remote:start', 'remote:end'])

    firstGate.resolve()
    await first
  })

  it('serializes remote writes targeting the same symlinked parent including new files', async () => {
    const backend = mockBackend(async ({ path }) => {
      if (path === '/srv/link/new.ts' || path === '/srv/real/new.ts') {
        throw new RemoteError('not_found', 'missing')
      }

      if (path === '/srv/link') {
        return '/srv/real'
      }

      if (path === '/srv/real') {
        return '/srv/real'
      }

      throw new RemoteError('not_found', 'missing')
    })
    const events: string[] = []
    const firstStarted = deferred()
    const firstGate = deferred()

    const first = withFileMutationQueue(
      { connectionId: 'ssh:box', path: '/srv/link/new.ts' },
      async () => {
        events.push('link:start')
        firstStarted.resolve()
        await firstGate.promise
        events.push('link:end')
      },
      { backend },
    )

    const second = withFileMutationQueue(
      { connectionId: 'ssh:box', path: '/srv/real/new.ts' },
      async () => {
        events.push('real:start')
        events.push('real:end')
      },
      { backend },
    )

    await firstStarted.promise
    await new Promise((resolve) => setImmediate(resolve))
    expect(events).toEqual(['link:start'])

    firstGate.resolve()
    await Promise.all([first, second])
    expect(events).toEqual(['link:start', 'link:end', 'real:start', 'real:end'])
  })

  it('falls back to posix.normalize when remote realpath is unsupported', async () => {
    const backend = mockBackend(async () => {
      throw new RemoteError('unsupported', 'no realpath')
    })
    const events: string[] = []
    const firstStarted = deferred()
    const firstGate = deferred()

    const first = withFileMutationQueue(
      { connectionId: 'ssh:box', path: '/srv/a/../file.ts' },
      async () => {
        events.push('first:start')
        firstStarted.resolve()
        await firstGate.promise
        events.push('first:end')
      },
      { backend },
    )

    const second = withFileMutationQueue(
      { connectionId: 'ssh:box', path: '/srv/file.ts' },
      async () => {
        events.push('second:start')
      },
      { backend },
    )

    await firstStarted.promise
    await new Promise((resolve) => setImmediate(resolve))
    expect(events).toEqual(['first:start'])

    firstGate.resolve()
    await Promise.all([first, second])
    expect(events).toEqual(['first:start', 'first:end', 'second:start'])
  })

  it('serializes local writes through a symlinked parent directory when symlinks are permitted', async () => {
    const realDir = join(dir, 'real')
    const linkDir = join(dir, 'link')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(realDir)

    let canSymlink = true

    try {
      symlinkSync(realDir, linkDir, 'dir')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') {
        canSymlink = false
      } else {
        throw error
      }
    }

    if (!canSymlink) {
      return
    }

    const events: string[] = []
    const firstGate = deferred()

    const first = withFileMutationQueue(
      { connectionId: 'local', path: join(linkDir, 'created.ts') },
      async () => {
        events.push('link:start')
        await firstGate.promise
        events.push('link:end')
      },
    )

    const second = withFileMutationQueue(
      { connectionId: 'local', path: join(realDir, 'created.ts') },
      async () => {
        events.push('real:start')
      },
    )

    await Promise.resolve()
    await Promise.resolve()
    expect(events).toEqual(['link:start'])

    firstGate.resolve()
    await Promise.all([first, second])
    expect(events).toEqual(['link:start', 'link:end', 'real:start'])
  })

  it('allows reentrant calls on the same key without deadlocking', async () => {
    const file = { connectionId: 'local', path: join(dir, 'reentrant.txt') }
    const result = await withFileMutationQueue(file, () =>
      withFileMutationQueue(file, async () => 'ok'),
    )

    expect(result).toBe('ok')
  })

  it('releases the queue after a rejection', async () => {
    const file = { connectionId: 'local', path: join(dir, 'fail.txt') }

    await expect(
      withFileMutationQueue(file, async () => {
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')

    await expect(withFileMutationQueue(file, async () => 'recovered')).resolves.toBe('recovered')
  })
})
