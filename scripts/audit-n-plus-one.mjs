import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const ts = createRequire(new URL('../unified-dashboard/package.json', import.meta.url))('typescript')
export function scan(path, source) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  const findings = []
  function visit(node, repeated = false) {
    const call = ts.isCallExpression(node)
    if (call || ts.isTaggedTemplateExpression(node)) {
      const target = (call ? node.expression : node.tag).getText(file)
      const broad = call && /(?:^|\.)use\w*Store$/.test(target) && !node.arguments.length
      const cached = target.endsWith(".listAgentProfiles") && ts.isBlock(node.parent.parent.parent) && node.parent.parent.parent.getText(file).includes("profilesByNode.set(")
      // A helper can hide the statement behind a SQL handle passed as its first argument.
      let first = call ? node.arguments[0] : undefined
      while (first && ts.isAsExpression(first)) first = first.expression
      const takesSql = ts.isAwaitExpression(node.parent) && first && ts.isIdentifier(first) && /^(sql|tx|transaction)$/.test(first.text)
      const transactionTag = !call && /(?:^|\.)(?:tx|transaction)$/.test(target)
      const query = transactionTag || takesSql
        || /(?:^|\.)(?:\w*(?:repo(?:sitory)?|sql|store|db)|query|execute|fetch|run|all)(?:\.|$)/i.test(target)
        || /(?:^|\.)(?:read|get|list|load|find|resolve|fetch)[A-Z]/.test(target)
      if (broad || (repeated && query && !cached && !["Promise.all", "sql.json"].includes(target) && !/\.(map|flatMap|filter|reduce|forEach)$/.test(target))) {
        const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1
        const key = [path, broad ? 'store' : 'loop', node.getText(file).replace(/\s+/g, ' ')].join('|')
        findings.push({ line, key })
      }
      if (call && /\.(map|flatMap|forEach|reduce)$/.test(target)) {
        visit(node.expression, repeated)
        node.arguments.forEach(arg => visit(arg, true))
        return
      }
    }
    ts.forEachChild(node, child => visit(child, repeated || ts.isIterationStatement(node, false)))
  }
  visit(file)
  return findings
}

export function regressions(findings, baseline) {
  const counts = new Map()
  for (const key of baseline) counts.set(key, (counts.get(key) ?? 0) + 1)
  return findings.filter(({ key }) => {
    if (!counts.get(key)) return true
    counts.set(key, counts.get(key) - 1)
    return false
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const roots = ['orch-server-ts/src','soul-server-ts/src','unified-dashboard/client',
    'packages/soul-ui/src','soul-app/src','soul-desktop/src','chrome-extension/src']
  const files = execFileSync('git', ['ls-files', '-z', ...roots], { encoding: 'utf8' })
    .split('\0').filter(p => /\.[cm]?[jt]sx?$/.test(p) && !/(__tests__|\.(test|spec|d)\.)/.test(p))
  const findings = files.flatMap(path => scan(path, readFileSync(path, 'utf8')))
  if (process.argv.includes('--inventory')) {
    console.log(JSON.stringify(findings.map(f => f.key), null, 2))
  } else {
    const baseline = JSON.parse(readFileSync(new URL('./audit-n-plus-one.json', import.meta.url)))
    const added = regressions(findings, baseline)
    for (const { key, line } of added) console.error(key.replace('|', ':' + line + ' '))
    console.log(files.length, 'files,', findings.length, 'candidates,', added.length, 'new')
    if (added.length) process.exitCode = 1
  }
}
