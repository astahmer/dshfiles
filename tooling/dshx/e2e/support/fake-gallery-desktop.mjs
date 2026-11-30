import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { release, tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'

/** Inert native-command fixture for the stock Linux file association and file-manager implementations. */
export const seedFakeGalleryDesktop = async homeRoot => {
  if (process.platform !== 'linux' || release().toLowerCase().includes('microsoft')) {
    throw new Error('The fake gallery desktop requires Linux without WSL.')
  }
  const home = await realpath(homeRoot)
  const underTemp = relative(await realpath(tmpdir()), home)
  if (underTemp === '' || underTemp.startsWith('..') || isAbsolute(underTemp)) {
    throw new Error('The fake gallery desktop requires a private scratch home.')
  }
  const bin = join(home, 'gallery-bin')
  const data = join(home, 'data')
  const source = join(home, 'gallery-source')
  const calls = join(home, 'gallery-desktop-calls.jsonl')
  const apps = join(data, 'applications')
  const id = 'dsh-gallery-fake.desktop'
  const app = join(apps, id)
  await mkdir(bin, { mode: 0o700 })
  await mkdir(apps, { recursive: true, mode: 0o700 })
  await writeFile(app, '[Desktop Entry]\nType=Application\nName=Gallery fixture viewer\nExec=false\n', { flag: 'wx', mode: 0o600 })

  const script = command => `#!${process.execPath}
const { appendFileSync } = require('node:fs')
const { join } = require('node:path')
const args = process.argv.slice(2)
const command = ${JSON.stringify(command)}
const source = ${JSON.stringify(source)}
const app = ${JSON.stringify(app)}
const id = ${JSON.stringify(id)}
const files = [join(source, 'red.png'), join(source, 'nested', 'blue.png')]
const exact = expected => JSON.stringify(args) === JSON.stringify(expected)
if (command === 'gio') {
  if (files.some(path => exact(['info', '-a', 'standard::content-type', path]))) {
    console.log('standard::content-type: image/png')
  } else if (exact(['mime', 'image/png'])) {
    console.log('Default application for “image/png”: ' + id)
    console.log('Registered applications:\\n  ' + id)
  } else if (files.some(path => exact(['launch', app, path]))) {
    appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ action: 'open', path: args[2] }) + '\\n', { mode: 0o600 })
  } else process.exitCode = 2
} else if (command === 'xdg-open') {
  if (exact([source])) {
    appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ action: 'reveal', path: args[0] }) + '\\n', { mode: 0o600 })
  } else if (files.some(path => exact([path]))) {
    appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ action: 'open', path: args[0] }) + '\\n', { mode: 0o600 })
  } else process.exitCode = 2
} else process.exitCode = 2
`
  await Promise.all(
    ['gio', 'xdg-open', 'open', 'explorer.exe', 'wslpath'].map(command => writeFile(join(bin, command), script(command), { flag: 'wx', mode: 0o700 })),
  )
  return {
    calls,
    source,
    hostPathPrefix: bin,
    hostEnv: { DISPLAY: ':gallery-fixture', WAYLAND_DISPLAY: '', WSL_DISTRO_NAME: '', WSL_INTEROP: '', XDG_DATA_HOME: data, XDG_DATA_DIRS: data },
  }
}
