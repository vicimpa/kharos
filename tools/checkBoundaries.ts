// Проверяет рабочие пакеты приложений, включая воркеры, независимо от того, дошёл ли до них конкретный тест.
import { dirname, relative, resolve, sep } from 'node:path'
import { isBuiltin } from 'node:module'
import { parseAst, Visitor, type ESTree } from 'vite'

const packages = new Map<string, Package>()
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
  if (!pkg.app && (isBuiltin(spec) || spec === 'bun' || spec.startsWith('bun:'))) {
    errors.add(`${reference}: зависимость библиотеки от среды выполнения`)
    return false
  }
  if (!spec.startsWith('@kharos/')) return true
  const name = spec.split('/', 2).join('/')
  if (name === pkg.name) return true
  const target = packages.get(name)
  if (target && !target.app && Object.hasOwn(pkg.dependencies, name)) return true
  errors.add(`${reference}: нарушена граница пакета ${pkg.name}`)
  return false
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
  const allowed = new Set([...imports].filter(spec => checkImport(pkg, file, spec)))

  const edges = new Set<string>()
  for (const spec of runtime) {
    if (spec.kind !== 'import-statement' || spec.path.includes('?') || !allowed.has(spec.path)) continue
    if (spec.path.startsWith('.') || spec.path.startsWith('@kharos/')) edges.add(Bun.resolveSync(spec.path, dirname(file)))
  }
  graph.set(file, edges)
}

for (const manifest of new Bun.Glob('{apps,packages}/*/package.json').scanSync('.')) {
  const { name, dependencies = {} } = await Bun.file(manifest).json()
  const dir = resolve(dirname(manifest))
  packages.set(name, { name, dir, dependencies, app: dirname(dir) === resolve('apps') })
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
  for (const entry of new Bun.Glob('**/*.ts').scanSync(pkg.dir)) {
    if (entry.split(sep).some(part => part === 'node_modules' || part === 'dist')) continue
    await checkModule(pkg, resolve(pkg.dir, entry))
  }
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
