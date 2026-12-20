import type { SshConnection } from '../../../../shared/workspace/connections.js'
import { describe, expect, it } from 'vite-plus/test'
import {
  buildSshArgs,
  buildSshPortForwardArgs,
  classifySshFailure,
  parseHostKeyLines,
  sshKnownHostsSpec,
  sshSpawnEnv,
} from './ssh.js'

const connection = (
  auth: SshConnection['auth'],
  extra: Partial<SshConnection> = {},
): SshConnection => ({
  id: 'ssh:test',
  kind: 'ssh',
  name: 'test',
  host: 'example.com',
  port: 22,
  user: 'deploy',
  auth,
  ...extra,
})

describe('buildSshArgs', () => {
  it('uses strict host key checking and batch mode for agent auth', () => {
    const args = buildSshArgs(connection({ kind: 'agent' }))

    expect(args).toContain('StrictHostKeyChecking=yes')
    expect(args).toContain('BatchMode=yes')
    expect(args).not.toContain('ProxyCommand=')
    expect(args).not.toContain('secret')
  })

  it('adds key path, identity-only and proxy command', () => {
    const args = buildSshArgs(
      connection(
        { kind: 'key', keyPath: 'C:\\keys\\id_ed25519' },
        { port: 2222, proxyCommand: 'ssh -W %h:%p bastion' },
      ),
    )

    expect(args).toContain('-i')
    expect(args).toContain('C:\\keys\\id_ed25519')
    expect(args).toContain('IdentitiesOnly=yes')
    expect(args).toContain('ProxyCommand=ssh -W %h:%p bastion')
    expect(args.slice(args.indexOf('-p'), args.indexOf('-p') + 2)).toEqual(['-p', '2222'])
    expect(args).toContain('BatchMode=yes')
  })

  it('allows askpass interactions for password and passphrase key auth', () => {
    const password = buildSshArgs(
      connection({ kind: 'password', credentialId: 'ssh:test:password' }),
    )
    const key = buildSshArgs(
      connection({ kind: 'key', keyPath: '/keys/id', credentialId: 'ssh:test:passphrase' }),
    )

    expect(password).toContain('BatchMode=no')
    expect(password).toContain('PubkeyAuthentication=no')
    expect(key).toContain('BatchMode=no')
    expect(key).toContain('IdentitiesOnly=yes')
  })
})

describe('buildSshPortForwardArgs', () => {
  it('adds a loopback -N tunnel before the destination host', () => {
    const args = buildSshPortForwardArgs(connection({ kind: 'agent' }), 41000, 3000)

    expect(args).toContain('-N')
    expect(args[args.indexOf('-L') + 1]).toBe('127.0.0.1:41000:127.0.0.1:3000')
    expect(args).toContain('ExitOnForwardFailure=yes')
    expect(args.at(-1)).toBe('example.com')
  })
})

describe('classifySshFailure', () => {
  it('classifies host key, auth and network errors', () => {
    expect(classifySshFailure({ code: 255, stderr: 'Host key verification failed.' }).code).toBe(
      'host_key',
    )
    expect(
      classifySshFailure({
        code: 255,
        stderr: 'WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!',
      }).code,
    ).toBe('host_key')
    expect(
      classifySshFailure({
        code: 255,
        stderr: 'deploy@example.com: Permission denied (publickey).',
      }).code,
    ).toBe('auth_failed')
    expect(
      classifySshFailure({
        code: 255,
        stderr: 'ssh: connect to host example.com port 22: Connection timed out',
      }).code,
    ).toBe('unreachable')
    expect(
      classifySshFailure({
        code: 255,
        stderr: 'banner exchange: Connection to UNKNOWN port -1: Connection refused',
      }).code,
    ).toBe('unreachable')
    expect(
      classifySshFailure({
        stderr: '',
        error: Object.assign(new Error('spawn ssh ENOENT'), { code: 'ENOENT' }),
      }).code,
    ).toBe('not_installed')
  })
})

describe('host key parsing', () => {
  it('computes OpenSSH SHA256 fingerprints from known_hosts lines', () => {
    const keys = parseHostKeyLines(
      'example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPlB3f8fZA7p\n# comment\n',
    )

    expect(keys).toHaveLength(1)
    expect(keys[0]?.type).toBe('ssh-ed25519')
    expect(keys[0]?.fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/)
  })

  it('formats non-default ports and IPv6 hosts for known_hosts', () => {
    expect(sshKnownHostsSpec('example.com', 22)).toBe('example.com')
    expect(sshKnownHostsSpec('example.com', 2222)).toBe('[example.com]:2222')
    expect(sshKnownHostsSpec('2001:db8::1', 22)).toBe('[2001:db8::1]:22')
  })

  it('keeps secrets only in the askpass environment', () => {
    const env = sshSpawnEnv('p@ss word', '/tmp/askpass')

    expect(env.SSH_ASKPASS).toBe('/tmp/askpass')
    expect(env.SSH_ASKPASS_REQUIRE).toBe('force')
    expect(env.PILOT_SSH_SECRET).toBe('p@ss word')
  })
})
