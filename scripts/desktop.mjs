import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { zipSync } from 'fflate'
import * as tar from 'tar'
import { prepareNsh } from './nsh.mjs'

const { name, version } = JSON.parse(await readFile('nsh.json', 'utf8'))
const targets = process.argv.slice(2)
const [command, ...args] = targets
if (['demo', 'run', 'dev', 'check', 'build'].includes(command)) {
  const nsh = await prepareNsh()
  if (command === 'demo') nsh.run('run', '--', '--demo')
  else if (command === 'check') {
    nsh.run('check')
    const home = await mkdtemp(join(tmpdir(), 'ctyun-nsh-test-'))
    try {
      process.env.HOME = process.env.USERPROFILE = home
      process.env.CTYUN_PC_KEEPALIVE_HOME = join(home, '.ctyun-pc-keep-alive')
      nsh.run('test', ...args)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  } else nsh.run(command, ...args)
  process.exit(0)
}

const output = resolve('release')

async function archive(target, stage) {
  const windows = target === 'windows'
  const filename = `${name}-${version}-${target}-x64.${windows ? 'zip' : 'tar.gz'}`
  const file = join(output, filename)
  if (windows) {
    const entries = {}
    for (const path of await readdir(join(stage, name), { recursive: true, withFileTypes: true })) {
      if (!path.isFile()) continue
      const absolute = join(path.parentPath, path.name)
      entries[absolute.slice(stage.length + 1).replaceAll('\\', '/')] = await readFile(absolute)
    }
    await writeFile(file, zipSync(entries, { level: 6 }))
  } else {
    await tar.c({ cwd: stage, gzip: true, file, portable: true }, [name])
  }
  const sha = createHash('sha256').update(await readFile(file)).digest('hex')
  await writeFile(`${file}.sha256`, `${sha}  ${filename}\n`)
  console.log(`✓ ${file}  ${sha}`)
}

if (!targets.length || targets.some(t => !['linux', 'windows'].includes(t))) throw new Error('指定 linux 或 windows')
const nsh = await prepareNsh(targets)
nsh.run('check')
await mkdir(output, { recursive: true })

for (const target of targets) {
  const stage = resolve('.nsh/package', target)
  await rm(stage, { recursive: true, force: true })
  nsh.run('package', '--target', target, '--out', stage)
  const root = join(stage, name)
  const licenses = join(root, 'licenses')
  await mkdir(licenses, { recursive: true })
  await copyFile(nsh.license, join(licenses, 'nsh.txt'))
  await copyFile('scripts/licenses/lobehub.txt', join(licenses, 'lobehub.txt'))
  for (const pkg of ['heroicons', 'dayjs', '@noble/ciphers', '@noble/hashes', 'node-rsa', 'zod']) {
    await copyFile(`node_modules/${pkg}/LICENSE`, join(licenses, `${pkg.replace('/', '-')}.txt`))
  }
  if (target === 'windows') {
    // 用现有图标生成主题变体，Windows 渲染时无需 Direct2D ColorMatrix 特效。
    const { cssVars } = JSON.parse(await readFile('desktop/theme.json', 'utf8'))
    const assets = join(root, 'nsh/assets/node_modules')
    for (const path of await readdir(assets, { recursive: true })) {
      if (!path.endsWith('.svg')) continue
      const svg = await readFile(join(assets, path), 'utf8')
      for (const [scheme, theme] of Object.entries(cssVars)) {
        for (const color of ['primary', 'primary-content', 'subtle', 'warning', 'error']) {
          await writeFile(join(assets, `${path}.${scheme}.${color}.svg`), svg.replaceAll('currentColor', theme[color]))
        }
      }
    }
    await writeFile(join(root, 'Demo.cmd'), `@echo off\r\nstart "" "%~dp0${name}.exe" --demo\r\n`)
  } else {
    await writeFile(join(root, 'Demo.sh'), `#!/bin/sh\nexec "$(dirname "$0")/${name}" --demo\n`, { mode: 0o755 })
  }
  await archive(target, stage)
}
