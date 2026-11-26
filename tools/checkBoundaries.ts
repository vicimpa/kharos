// Проверяет рабочие пакеты приложений, включая воркеры, независимо от того, дошёл ли до них конкретный тест.
import { dirname, relative, resolve, sep } from 'node:path'
import { isBuiltin } from 'node:module'
import { parseAst, Visitor, type ESTree } from 'vite'

const layers = [
  ['base', 'data', 'ecs', 'i18n'],
  ['shared'],
  ['sim-ts'],
  ['protocol'],
  ['host'],
  ['client'],
  ['server', 'web'],
]
const portable = new Set(['base', 'data', 'ecs', 'shared', 'sim-ts'])
const level = new Map(layers.flatMap((names, i) => names.map(name => [name, i] as const)))
const graph = new Map<string, Set<string>>()
const errors = new Set<string>()
const parser = new Bun.Transpiler({ loader: 'ts' })

function isModuleUrl(node: ESTree.Argument | undefined) {
  return node?.type === 'MemberExpression' && !node.computed && node.property.name === 'url' &&
    node.object.type === 'MetaProperty' && node.object.meta.name === 'import' && node.object.property.name === 'meta'
}

interface Package {
  name: string
  owner: string
  dir: string
  dependencies: Record<string, string>
}

function checkImport(pkg: Package, file: string, spec: string) {
  const reference = `${relative('.', file)} → ${spec}`
  if (spec.startsWith('.') && !resolve(dirname(file), spec).startsWith(pkg.dir + sep)) {
    errors.add(`${reference}: относительный импорт из другого пакета`)
  }
  if (portable.has(pkg.owner) && (isBuiltin(spec) || spec === 'bun' || spec.startsWith('bun:'))) {
    errors.add(`${reference}: зависимость от среды выполнения`)
  }
  if (!spec.startsWith('@kharos/')) return
  const target = spec.split('/')[1]
  if (target === pkg.owner) return
  const declared = Object.hasOwn(pkg.dependencies, '@kharos/' + target)
  const lowerLayer = (level.get(target) ?? Infinity) < (level.get(pkg.owner) ?? -1)
  const platformAllowed = !portable.has(pkg.owner) || portable.has(target)
  if (!declared || !lowerLayer || !platformAllowed) errors.add(`${reference}: нарушена граница пакета ${pkg.name}`)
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
  for (const spec of imports) checkImport(pkg, file, spec)

  const edges = new Set<string>()
  for (const spec of runtime) {
    if (spec.kind !== 'import-statement' || spec.path.includes('?')) continue
    if (spec.path.startsWith('.') || spec.path.startsWith('@kharos/')) edges.add(Bun.resolveSync(spec.path, dirname(file)))
  }
  graph.set(file, edges)
}

async function checkPackage(dir: string) {
  const { name, dependencies = {} } = await Bun.file(resolve(dir, 'package.json')).json()
  const owner = String(name).replace('@kharos/', '')
  if (owner === 'tests' || owner === 'tsconfig') return
  if (!level.has(owner)) errors.add(`Укажите слой нового пакета ${name}`)
  const pkg = { name, owner, dir, dependencies }
  for (const spec of Object.keys(dependencies)) checkImport(pkg, resolve(dir, 'package.json'), spec)
  for (const entry of new Bun.Glob('**/*.ts').scanSync(dir)) {
    if (entry.split(sep).some(part => part === 'node_modules' || part === 'dist')) continue
    await checkModule(pkg, resolve(dir, entry))
  }
}

for (const root of ['apps', 'packages']) {
  for (const manifest of new Bun.Glob('*/package.json').scanSync(root)) {
    await checkPackage(resolve(root, dirname(manifest)))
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

console.log(`Проверено модулей: ${graph.size}. Нарушений: ${errors.size}.`)
for (const message of errors) console.error(message)
if (errors.size) process.exitCode = 1
