import assert from 'node:assert/strict'
import {beforeEach, mock, test} from 'node:test'

let enabled, socketPresent, resources, calls, dockerOptions, failure, disappearing
mock.module('@actions/core', {
  namedExports: {getBooleanInput: () => enabled, group: async (_name, body) => body()},
})
mock.module('node:fs', {namedExports: {existsSync: () => socketPresent}})
mock.module('@actions/exec', {
  namedExports: {
    getExecOutput: async (_command, args, options) => {
      assert.deepEqual(args.slice(0, 2), ['--host', 'unix:///var/run/docker.sock'])
      const [kind, operation] = args.slice(2)
      calls.push(args.slice(2))
      dockerOptions.push(options ?? {})
      if (failure === operation) {
        options.listeners?.stderr?.(Buffer.from('Docker diagnostic\n'))
        throw new Error('Docker unavailable')
      }
      if (operation === 'inspect') {
        resources[kind] = resources[kind].filter((resource) => resource.Id !== disappearing)
        disappearing = undefined
        if (args.slice(4).some((id) => !resources[kind].some((resource) => resource.Id === id))) {
          throw new Error('No such object')
        }
      }
      return {
        stdout:
          operation === 'ls'
            ? resources[kind].map((resource) => resource.Id).join('\n')
            : JSON.stringify(resources[kind]),
      }
    },
    exec: async (_command, args, options) => {
      const [kind, operation] = args.slice(2)
      const id = args.at(-1)
      calls.push(args.slice(2))
      dockerOptions.push(options ?? {})
      if (failure === operation) throw new Error('Docker unavailable')
      if (failure === `${kind}:${operation}`) throw new Error('network has active endpoints')
      if (operation === 'rm') resources[kind] = resources[kind].filter((resource) => resource.Id !== id)
      return 0
    },
  },
})
const {cleanupDockerResources} = await import('../src/docker-cleanup.ts')

beforeEach(() => {
  enabled = true
  socketPresent = true
  resources = {container: [], network: []}
  calls = []
  dockerOptions = []
  failure = undefined
  disappearing = undefined
})

test('removes current and inherited runner resources while preserving customer resources and default networks', async () => {
  resources.container = [
    {Id: 'current', Config: {Labels: {'depot-runner-newvm': ''}}},
    {Id: 'inherited', Config: {Labels: {'depot-runner-oldvm': ''}}},
    {Id: 'customer', Config: {Labels: {customer: 'depot-runner-oldvm'}}},
    {Id: 'unlabeled', Config: {Labels: null}},
  ]
  resources.network = [
    {Id: 'runner-network', Labels: {'depot-runner-oldvm': ''}},
    {Id: 'customer-network', Name: 'github_network_customer', Labels: {'com.docker.compose.network': 'default'}},
    {Id: 'unlabeled-network', Name: 'github_network_leftover', Labels: null},
    ...['bridge', 'host', 'none'].map((Name) => ({Id: Name, Name, Labels: {'depot-runner-newvm': ''}})),
  ]

  await cleanupDockerResources()

  assert.deepEqual(
    resources.container.map((resource) => resource.Id),
    ['customer', 'unlabeled'],
  )
  assert.deepEqual(
    resources.network.map((resource) => resource.Id),
    ['customer-network', 'unlabeled-network', 'bridge', 'host', 'none'],
  )
  for (const id of ['current', 'inherited']) {
    const log = calls.findIndex((args) => args[1] === 'logs' && args.at(-1) === id)
    const removal = calls.findIndex((args) => args[1] === 'rm' && args.at(-1) === id)
    assert.ok(log >= 0 && removal > log, 'container logs must be collected before removal')
    assert.ok(removal < calls.findIndex((args) => args[0] === 'network'), 'containers must be removed before networks')
  }
  assert.ok(
    calls.every((args) => ['container', 'network'].includes(args[0])),
    'images and volumes must not be pruned',
  )
})

test('does not contact Docker when cleanup is disabled', async () => {
  enabled = false
  await cleanupDockerResources()
  assert.deepEqual(calls, [])
})

test('ignores inherited Docker TLS settings without changing the job environment', async (t) => {
  const originalEnv = process.env
  process.env = {...originalEnv, DOCKER_TLS: '1', DOCKER_TLS_VERIFY: '1', DOCKER_CERT_PATH: '/customer/certs'}
  t.after(() => {
    process.env = originalEnv
  })
  resources.container = [{Id: 'runner', Config: {Labels: {'depot-runner-oldvm': ''}}}]
  resources.network = [{Id: 'runner-network', Labels: {'depot-runner-oldvm': ''}}]

  await cleanupDockerResources()

  assert.ok(dockerOptions.length > 0)
  for (const {env} of dockerOptions) {
    assert.ok(env)
    assert.equal(env.DOCKER_TLS, '')
    assert.equal(env.DOCKER_TLS_VERIFY, '')
    assert.equal(env.DOCKER_CERT_PATH, '')
    assert.equal(env.PATH, process.env.PATH)
  }
  assert.equal(process.env.DOCKER_TLS, '1')
  assert.equal(process.env.DOCKER_TLS_VERIFY, '1')
  assert.equal(process.env.DOCKER_CERT_PATH, '/customer/certs')
})

test('skips hosts without the local Docker socket', async () => {
  socketPresent = false
  await cleanupDockerResources()
  assert.deepEqual(calls, [])
})

test('does not inspect an empty resource list', async () => {
  await cleanupDockerResources()
  assert.equal(calls.filter((args) => args[1] === 'inspect').length, 0)
})

test('rediscovers resources when an unrelated container disappears before inspection', async () => {
  resources.container = [
    {Id: 'runner', Config: {Labels: {'depot-runner-oldvm': ''}}},
    {Id: 'temporary', Config: {Labels: null}},
  ]
  disappearing = 'temporary'

  await cleanupDockerResources()

  assert.deepEqual(resources.container, [])
  assert.deepEqual(
    calls.filter((args) => args[1] === 'inspect'),
    [
      ['container', 'inspect', 'runner', 'temporary'],
      ['container', 'inspect', 'runner'],
    ],
  )
})

for (const operation of ['ls', 'inspect']) {
  test(`reports Docker diagnostics after one retry when ${operation} keeps failing`, async (t) => {
    const stderr = t.mock.method(process.stderr, 'write', () => true)
    resources.container = [{Id: 'runner', Config: {Labels: {'depot-runner-oldvm': ''}}}]
    failure = operation
    await assert.rejects(cleanupDockerResources(), /Docker unavailable/)
    assert.equal(calls.filter((args) => args[1] === operation).length, 2)
    assert.ok(!calls.some((args) => args[1] === 'rm'))
    assert.ok(
      dockerOptions.every(({silent}) => silent === true),
      'inspection stdout must remain hidden',
    )
    assert.deepEqual(
      stderr.mock.calls.map((call) => call.arguments[0].toString()),
      ['Docker diagnostic\n', 'Docker diagnostic\n'],
    )
  })
}

test('fails before capture when a runner resource cannot be removed', async () => {
  resources.container = [{Id: 'runner', Config: {Labels: {'depot-runner-oldvm': ''}}}]
  failure = 'rm'
  await assert.rejects(cleanupDockerResources(), /Docker unavailable/)
  assert.ok(!calls.some((args) => args[0] === 'network'))
})

test('fails without removing a customer container when its runner network is still in use', async () => {
  const customer = {Id: 'customer', Config: {Labels: {'com.docker.compose.service': 'app'}}}
  const network = {Id: 'runner-network', Labels: {'depot-runner-oldvm': ''}}
  resources.container = [{Id: 'runner', Config: {Labels: {'depot-runner-oldvm': ''}}}, customer]
  resources.network = [network]
  failure = 'network:rm'

  await assert.rejects(cleanupDockerResources(), /network has active endpoints/)

  assert.deepEqual(resources.container, [customer])
  assert.deepEqual(resources.network, [network])
  assert.equal(calls.filter((args) => args[0] === 'network' && args[1] === 'rm').length, 1)
})
