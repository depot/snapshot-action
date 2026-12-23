import * as core from '@actions/core'
import * as exec from '@actions/exec'
import {existsSync} from 'node:fs'

interface DockerResource {
  Id: string
  Name?: string
  Labels?: Record<string, string> | null
  Config?: {Labels?: Record<string, string> | null}
}

export async function cleanupDockerResources() {
  if (!core.getBooleanInput('cleanup-docker') || !existsSync('/var/run/docker.sock')) return

  // Clean the local daemon captured by the snapshot, regardless of the customer's Docker context.
  const host = ['--host', 'unix:///var/run/docker.sock']
  // Remote TLS settings can prevent Docker from initializing even with a Unix socket.
  const env = {...process.env, DOCKER_TLS: '', DOCKER_TLS_VERIFY: '', DOCKER_CERT_PATH: ''}
  for (const kind of ['container', 'network'] as const) {
    const discover = async (): Promise<DockerResource[]> => {
      const {stdout: listed} = await exec.getExecOutput(
        'docker',
        [...host, kind, 'ls', ...(kind === 'container' ? ['--all'] : []), '--quiet'],
        {env, silent: true, listeners: {stderr: (data) => process.stderr.write(data)}},
      )
      const ids = listed.trim().split(/\s+/).filter(Boolean)
      if (ids.length === 0) return []

      const {stdout} = await exec.getExecOutput('docker', [...host, kind, 'inspect', ...ids], {
        env,
        silent: true,
        listeners: {stderr: (data) => process.stderr.write(data)},
      })
      return JSON.parse(stdout)
    }
    // A container can disappear between listing and inspection; retry with fresh IDs once.
    const resources = await discover().catch(() => discover())
    for (const resource of resources) {
      const labels = resource.Labels ?? resource.Config?.Labels ?? {}
      if (!Object.keys(labels).some((label) => label.startsWith('depot-runner-'))) continue
      if (kind === 'network' && ['bridge', 'host', 'none'].includes(resource.Name ?? '')) continue

      if (kind === 'container') {
        await core.group(`Runner container logs: ${resource.Name ?? resource.Id}`, async () => {
          await exec.exec('docker', [...host, 'container', 'logs', resource.Id], {env, ignoreReturnCode: true})
        })
      }
      await exec.exec('docker', [...host, kind, 'rm', ...(kind === 'container' ? ['--force'] : []), resource.Id], {env})
    }
  }
}
