import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import * as tar from 'tar'

const version = '0.10.0'
const sdk = resolve('.nsh/sdk', version)
const host = process.platform === 'win32' ? 'windows' : process.platform
const hashes = {
  linux: 'e3cf02629ba3efc781f76a60a29b7a85d89c5fba700dc868f346136f987e7f01',
  windows: '2afa06c3d2514c062a7b02d7acec1a3ff6bdd8a3187b9dc40cc804e23681c8d2',
}

async function install(target) {
  const windows = target === 'windows'
  const file = `nsh-${target}-x86_64.${windows ? 'zip' : 'tar.gz'}`
  const archive = join(sdk, file)
  const ready = `${archive}.ready`
  if (existsSync(ready)) return
  await mkdir(sdk, { recursive: true })
  if (!existsSync(archive)) {
    const base = process.env.NSH_RELEASE_URL || 'https://github.com/longbridge/nsh/releases/download'
    const response = await fetch(`${base}/v${version}/${file}`)
    if (!response.ok) throw new Error(`${file} HTTP ${response.status}`)
    await writeFile(archive, response.body)
  }
  const bytes = await readFile(archive)
  if (createHash('sha256').update(bytes).digest('hex') !== hashes[target]) {
    throw new Error(`SHA-256 校验失败，请移除 ${archive} 后重试`)
  }
  if (windows) {
    // Linux 交叉构建仅需 Windows runner 及其运行库，保留当前主机的 CLI。
    const files = unzipSync(bytes, { filter: ({ name }) => !name.endsWith('/') &&
      (name.startsWith('nsh/runtime/windows/') || name === 'nsh/LICENSE-APACHE' || (host === target && name === 'nsh/bin/nsh.exe')) })
    for (const [path, data] of Object.entries(files)) {
      const dest = join(sdk, path)
      await mkdir(dirname(dest), { recursive: true })
      await writeFile(dest, data)
    }
  } else {
    await tar.x({ file: archive, cwd: sdk })
  }
  await writeFile(ready, version)
}

export async function prepareNsh(targets = []) {
  if (process.arch !== 'x64' || !Object.hasOwn(hashes, host)) throw new Error('请在 Linux x64 或 Windows x64 上运行')
  if (host === 'windows' && targets.includes('linux')) throw new Error('生成 Linux 便携包请在 Linux x64 上运行')
  for (const target of new Set([host, ...targets])) await install(target)
  const bin = join(sdk, 'nsh/bin', host === 'windows' ? 'nsh.exe' : 'nsh')
  return {
    license: join(sdk, 'nsh/LICENSE-APACHE'),
    run: (...args) => execFileSync(bin, args, { stdio: 'inherit' }),
  }
}
