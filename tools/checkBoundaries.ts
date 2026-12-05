// Проверяет рабочие пакеты приложений, включая воркеры, независимо от того, дошёл ли до них конкретный тест.
import { dirname, relative, resolve, sep } from 'node:path'
import { isBuiltin } from 'node:module'
import { parseAst, Visitor, type ESTree } from 'vite'

const root = Bun.file('package.json')
const buildTools = (await root.exists() ? (await root.json()).devDependencies : undefined) ?? {}
const packages = new Map<string, Package>()
const entries = new Map<string, string>()
const graph = new Map<string, Set<string>>()
const errors = new Set<string>()
const parser = new Bun.Transpiler({ loader: 'ts' })

function isModuleUrl(node: ESTree.Argument | undefined) {
  return node?.type === 'MemberExpression' && !node.computed && node.property.name === 'url' &&
    node.object.type === 'MetaProperty' && node.object.meta.name === 'import' && node.object.property.name === 'meta'
}

interface Package {
  name: string
  app: boolean
  dir: string
  dependencies: Record<string, string>
}

function checkImport(pkg: Package, file: string, spec: string) {
  const reference = `${relative('.', file)} → ${spec}`
  if (spec.startsWith('.') && !resolve(dirname(file), spec).startsWith(pkg.dir + sep)) {
    errors.add(`${reference}: относительный импорт из другого пакета`)
    return false
  }
  if (spec.startsWith('.')) return true
  const config = file === resolve(pkg.dir, 'vite.config.ts') && pkg.name === '@kharos/web'
  if (isBuiltin(spec) || spec === 'bun' || spec.startsWith('bun:')) {
    if (pkg.name === '@kharos/server' || config) return true
    errors.add(`${reference}: зависимость от серверной среды выполнения`)
    return false
  }
  const name = spec.split('/', spec.startsWith('@') ? 2 : 1).join('/')
  if (!name.startsWith('@kharos/')) {
    if (Object.hasOwn(pkg.dependencies, name) || (config && Object.hasOwn(buildTools, name))) return true
    errors.add(`${reference}: пакет ${name} не объявлен в зависимостях ${pkg.name}`)
    return false
  }
  if (name === pkg.name) return true
  const target = packages.get(name)
  if (target && !target.app && Object.hasOwn(pkg.dependencies, name)) return true
  errors.add(`${reference}: нарушена граница пакета ${pkg.name}`)
  return false
}

function resolveLocal(path: string, file: string) {
  try {
    return Bun.resolveSync(path, dirname(file))
  } catch {
    return undefined
  }
}

function sourceFiles(dir: string, pattern: string) {
  return [...new Bun.Glob(pattern).scanSync(dir)].filter(path =>
    !path.split(sep).some(part => part === 'node_modules' || part === 'dist'))
}

async function checkModule(pkg: Package, file: string) {
  const source = await Bun.file(file).text()
  const runtime = parser.scanImports(source)
  const imports = new Set(runtime.map(spec => spec.path))
  // Типы стираются при исполнении, а URL воркера начинает отдельный граф Vite.
  // Оба пути обязаны соблюдать границы пакета, но не образуют синхронного цикла.
  const addSource = (node: { source: ESTree.Expression | null }) => {
    if (node.source?.type === 'Literal' && typeof node.source.value === 'string') imports.add(node.source.value)
  }
  new Visitor({
    ImportDeclaration: addSource, ExportAllDeclaration: addSource, ExportNamedDeclaration: addSource,
    ImportExpression: addSource, TSImportType: addSource,
    NewExpression({ callee, arguments: [url] }) {
      if (callee.type !== 'Identifier' || (callee.name !== 'Worker' && callee.name !== 'SharedWorker')) return
      if (url?.type !== 'NewExpression' || url.callee.type !== 'Identifier' || url.callee.name !== 'URL') return
      const [path, base] = url.arguments
      if (isModuleUrl(base) && path?.type === 'Literal' && typeof path.value === 'string' && path.value.startsWith('.')) imports.add(path.value)
    },
  }).visit(parseAst(source, { lang: 'ts' }, file))
  const synchronous = new Set(runtime.filter(spec => spec.kind === 'import-statement').map(spec => spec.path))
  const edges = new Set<string>()
  for (const spec of imports) {
    if (!checkImport(pkg, file, spec)) continue
    const [path] = spec.split('?')
    if (!path.startsWith('.') && !path.startsWith('@kharos/')) continue
    const target = path.startsWith('.') ? resolveLocal(path, file) : entries.get(path)
    if (!target) errors.add(`${relative('.', file)} → ${spec}: модуль не найден среди доступных импортов`)
    else if (synchronous.has(spec) && path === spec) edges.add(target)
  }
  graph.set(file, edges)
}

for (const manifest of new Bun.Glob('{apps,packages}/*/package.json').scanSync('.')) {
  const { name, dependencies = {}, exports = {} } = await Bun.file(manifest).json()
  const dir = resolve(dirname(manifest))
  packages.set(name, { name, dir, dependencies, app: dirname(dir) === resolve('apps') })

  // Публичный вход может не встречаться в графе импортов текущей сборки.
  for (const [key, target] of Object.entries<string>(exports)) {
    const entry = name + key.slice(1)
    if (!target.startsWith('./') || target.split('/').includes('..')) {
      errors.add(`${entry} → ${target}: путь за пределами пакета`)
      continue
    }
    if (!target.includes('*')) {
      const file = resolve(dir, target)
      if (await Bun.file(file).exists()) entries.set(entry, file)
      else errors.add(`${entry} → ${target}: файл экспорта не найден`)
      continue
    }
    const pattern = target.slice(2)
    const [prefix, suffix] = pattern.split('*')
    // В exports звёздочка включает вложенные каталоги.
    const paths = sourceFiles(dir, pattern.replace('*', '**/*'))
    if (!paths.length) errors.add(`${entry} → ${target}: файл экспорта не найден`)
    for (const path of paths) {
      const value = path.slice(prefix.length, path.length - suffix.length)
      entries.set(entry.replace('*', value), resolve(dir, path))
    }
  }
}

// Даже две зависимости только по типам не должны замыкать цикл между пакетами.
for (const pkg of packages.values()) {
  const manifest = resolve(pkg.dir, 'package.json')
  const dependencies = new Set<string>()
  for (const spec of Object.keys(pkg.dependencies)) {
    checkImport(pkg, manifest, spec)
    const target = packages.get(spec)
    if (target) dependencies.add(resolve(target.dir, 'package.json'))
  }
  graph.set(manifest, dependencies)
  for (const entry of sourceFiles(pkg.dir, '**/*.ts')) await checkModule(pkg, resolve(pkg.dir, entry))
}

const done = new Set<string>()
const visiting = new Set<string>()
const path: string[] = []
function checkCycles(file: string) {
  if (done.has(file) || !graph.has(file)) return
  if (visiting.has(file)) {
    errors.add('Цикл: ' + [...path.slice(path.indexOf(file)), file].map(name => relative('.', name)).join(' → '))
    return
  }
  visiting.add(file)
  path.push(file)
  for (const next of graph.get(file)!) checkCycles(next)
  path.pop()
  visiting.delete(file)
  done.add(file)
}
for (const file of graph.keys()) checkCycles(file)

console.log(`Проверено модулей: ${graph.size - packages.size}. Нарушений: ${errors.size}.`)
for (const message of errors) console.error(message)
if (errors.size) process.exitCode = 1
