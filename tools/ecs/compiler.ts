import { fileURLToPath } from 'node:url'
import { MAX_PAGES } from './wasm'

async function compile() {
  const child = Bun.spawn([process.execPath, import.meta.resolveSync('assemblyscript/bin/asc.js'),
    fileURLToPath(new URL('./assembly.ts', import.meta.url)), '--runtime', 'stub', '--importMemory',
    '--sharedMemory', '--initialMemory', '1', '--maximumMemory', String(MAX_PAGES),
    '--enable', 'threads', '-O', '-o'], { stdout: 'pipe', stderr: 'inherit' })
  const bytes = await new Response(child.stdout).arrayBuffer()
  if (await child.exited !== 0) throw new Error('Не удалось собрать систему AssemblyScript')
  return bytes
}

let binary: Promise<ArrayBuffer> | undefined
export function kernelBinary() { return binary ??= compile() }
