#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * One command from a fresh clone to a running Hive workbench.
 *
 *   npm start                 # install, build, register the plugin, start dsh web
 *   npm start -- --no-serve   # stop before launching the server
 *   npm start -- --profile desktop
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const noServe = argv.includes('--no-serve')
const profileIndex = argv.indexOf('--profile')
const profile = profileIndex === -1 ? 'web' : argv[profileIndex + 1] ?? 'web'
const delimiter = process.platform === 'win32' ? ';' : ':'
const childEnv = { ...process.env }

function capture(command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', env: childEnv })
  return result.status === 0 ? (result.stdout ?? '').trim() : ''
}

function run(command, args) {
  console.log(`\n▶ ${command} ${args.join(' ')}`)
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env: childEnv })
  if (result.status !== 0) {
    console.error(`\n✖ ${command} ${args.join(' ')} failed with exit code ${result.status}`)
    process.exit(result.status ?? 1)
  }
}

function requireNode() {
  const [major, minor] = process.versions.node.split('.').map(Number)
  const ok = major > 24 || major === 24 || (major === 22 && minor >= 19) || major === 23
  if (!ok) {
    console.error(`✖ Node 22.19+ or 24+ is required, found ${process.versions.node}`)
    process.exit(1)
  }
}

function requirePnpm() {
  if (capture('pnpm', ['--version']) !== '') return
  console.log('pnpm is not on PATH; trying a global install…')
  spawnSync('npm', ['install', '-g', 'pnpm'], { cwd: root, stdio: 'ignore' })
  if (capture('pnpm', ['--version']) !== '') return

  console.log('Global install is not permitted; installing pnpm inside the project…')
  const local = spawnSync('npm', ['install', '--no-save', '--no-audit', '--no-fund', 'pnpm'], {
    cwd: root,
    stdio: 'inherit',
  })
  const localBin = join(root, 'node_modules', '.bin')
  if (local.status !== 0 || !existsSync(join(localBin, 'pnpm'))) {
    console.error('✖ Could not install pnpm. Run `npm install -g pnpm` and try again.')
    process.exit(1)
  }
  childEnv.PATH = `${localBin}${delimiter}${process.env.PATH ?? ''}`
  if (capture('pnpm', ['--version']) === '') {
    console.error('✖ Local pnpm is not executable.')
    process.exit(1)
  }
}

function dshCommand() {
  if (profile === 'web') {
    return { command: 'npx', args: ['--yes', '@deepseek-ai/dsh'] }
  }
  // The desktop profile is owned by the Electron app, so its CLI is the only
  // supported installer. It also brings the pnpm the app uses.
  const cli = [
    '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh',
    join(homedir(), 'Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'),
  ].find(candidate => existsSync(candidate))
  if (cli === undefined) {
    console.error(`✖ The '${profile}' profile is managed by DeepSeek Harness Desktop.`)
    console.error('  Install the app, or run with --profile web.')
    process.exit(1)
  }
  const runtime = resolve(dirname(cli), '..', '..')
  childEnv.PATH = [
    join(runtime, 'pnpm'),
    join(runtime, 'bin'),
    childEnv.PATH ?? '',
  ].join(delimiter)
  return { command: cli, args: [] }
}

function pack() {
  // The Harness profile stores an absolute path to this tarball, so it must
  // survive the run and live outside the repository.
  const destination = join(homedir(), '.cache', 'dsh-hive')
  mkdirSync(destination, { recursive: true })
  // --ignore-scripts keeps the `prepare` build output out of the JSON on stdout.
  const result = spawnSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', destination], {
    cwd: root,
    encoding: 'utf8',
  })
  if (result.status !== 0) {
    process.stderr.write(result.stderr ?? '')
    console.error('✖ npm pack failed')
    process.exit(1)
  }
  const parsed = JSON.parse(result.stdout)
  const filename = parsed[0]?.filename
  if (filename === undefined) {
    console.error('✖ npm pack did not produce a tarball')
    process.exit(1)
  }
  return { directory: destination, tarball: join(destination, filename), filename }
}

requireNode()

run('npm', ['install', '--no-audit', '--no-fund'])
// The desktop CLI brings its own pnpm; only the web profile needs one on PATH.
if (profile === 'web') requirePnpm()
run('npm', ['run', 'build'])

const { tarball, filename } = pack()
console.log(`\n▶ packed ${filename}`)

const dsh = dshCommand()
run(dsh.command, [...dsh.args, 'plugin', '--profile', profile, 'add', tarball])

if (profile !== 'web' && !noServe) {
  console.log(`✔ Hive is installed into the '${profile}' profile.`)
  console.log('  Quit DeepSeek Harness Desktop completely and open it again to load Hive.')
  process.exit(0)
}

if (noServe) {
  console.log(`✔ Hive is installed into the '${profile}' profile.`)
  console.log(profile === 'web'
    ? '  Start Harness with: npx @deepseek-ai/dsh web'
    : '  Quit DeepSeek Harness Desktop completely and open it again to load Hive.')
  process.exit(0)
}

console.log(`
Next steps:
  1. Open the URL Harness prints below. Keep the ?token=… part, it authorises the page.
  2. Click "Hive" in the sidebar footer, directly above Settings. When the
     sidebar is collapsed it is the round icon next to the settings gear.
     Cannot find it? Settings → Hive → "Open workbench".
  3. In the workbench press + in the team list, pick a template, choose a
     workspace, then press "Create and start".
`)

console.log('▶ starting DeepSeek Harness…')
const serve = spawnSync('npx', ['--yes', '@deepseek-ai/dsh', 'web'], {
  cwd: root,
  stdio: 'inherit',
  env: childEnv,
})
process.exit(serve.status ?? 0)
