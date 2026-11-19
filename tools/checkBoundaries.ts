// Проверяет рабочие пакеты приложений, включая воркеры, независимо от того, дошёл ли до них конкретный тест.
import { dirname, relative, resolve, sep } from 'node:path'
import { isBuiltin } from 'node:module'
import { parseAst } from 'vite'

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

// Статический импорт, реэкспорт, import('…') и его вариант в типе имеют поле source с литералом пути.
function collectImports(node: unknown, imports: Set<string>) {
  if (!node || typeof node !== 'object') return
  if ('source' in node) {
    const source = node.source
    if (source && typeof source === 'object' && 'value' in source && typeof source.value === 'string') imports.add(source.value)
  }
  for (const child of Object.values(node)) collectImports(child, imports)
}

for (const root of ['apps', 'packages']) {
  for (const manifest of new Bun.Glob('*/package.json').scanSync(root)) {
    const dir = resolve(root, dirname(manifest))
    const { name, dependencies = {} } = await Bun.file(resolve(dir, 'package.json')).json()
    const owner = String(name).replace('@kharos/', '')
    if (owner === 'tests' || owner === 'tsconfig') continue
    if (!level.has(owner)) errors.add(`Укажите слой нового пакета ${name}`)
    for (const entry of new Bun.Glob('**/*.ts').scanSync(dir)) {
      if (entry.split(sep).some(part => part === 'node_modules' || part === 'dist')) continue
      const file = resolve(dir, entry)
      const source = await Bun.file(file).text()
      const runtime = parser.scanImports(source)
      const imports = new Set(runtime.map(spec => spec.path))
      // Транспилятор стирает импорты типов. Для границ пакета они тоже существенны.
      collectImports(parseAst(source, { lang: 'ts' }, file).body, imports)
      for (const spec of imports) {
        if (spec.startsWith('.') && !resolve(dirname(file), spec).startsWith(dir + sep)) {
          errors.add(`${relative('.', file)} → ${spec}: относительный импорт из другого пакета`)
        }
        if (portable.has(owner) && (isBuiltin(spec) || spec === 'bun' || spec.startsWith('bun:'))) {
          errors.add(`${relative('.', file)} → ${spec}: зависимость от среды выполнения`)
        }
        if (!spec.startsWith('@kharos/')) continue
        const target = spec.split('/')[1]
        if (target === owner) continue
        if (!Object.hasOwn(dependencies, '@kharos/' + target) || (level.get(target) ?? Infinity) >= (level.get(owner) ?? -1)
            || (portable.has(owner) && !portable.has(target))) {
          errors.add(`${relative('.', file)} → ${spec}: нарушена граница пакета ${name}`)
        }
      }
      const edges = new Set<string>()
      for (const spec of runtime) {
        if (spec.kind !== 'import-statement' || spec.path.includes('?')) continue
        if (spec.path.startsWith('.') || spec.path.startsWith('@kharos/')) edges.add(Bun.resolveSync(spec.path, dirname(file)))
      }
      graph.set(file, edges)
    }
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
