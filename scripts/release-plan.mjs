import { readFileSync, appendFileSync } from 'node:fs'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
const tag = process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : null

if (
  lock.version !== version ||
  lock.packages[''].version !== version ||
  (tag && tag !== `v${version}`)
) {
  throw new Error('Release tag, package.json and package-lock.json must have the same version')
}

const stable = /^\d+\.\d+\.\d+$/.test(version)
const beta = /^\d+\.\d+\.\d+-beta\.(0|[1-9]\d*)$/.test(version)
const testing = /^\d+\.\d+\.\d+-beta\.(0|[1-9]\d*)-testing$/.test(version)
if (!stable && !beta && !testing) throw new Error('Unsupported release version')

const outputs = {
  channel: stable ? 'latest' : 'beta',
  prerelease: !stable,
  latest: stable,
  publish: Boolean(tag && process.env.GITHUB_EVENT_NAME === 'push' && !testing)
}

for (const [key, value] of Object.entries(outputs)) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`)
  else console.log(`${key}=${value}`)
}
