import fs from 'node:fs'
const f='lib/index.js'
let lines=fs.readFileSync(f,'utf8').split('\n')

// 1) import fs
lines.splice(2,0,"import fs from 'node:fs'")
console.log('fs import added')

// 2) allowBundle 函数插在 readBody 之后（找 STEP_TO_CODE 行）
const i=lines.findIndex(l=>l.includes('const STEP_TO_CODE'))
const fn=[
  '// allowlist 写队列：串行 read-modify-write，失败后仍释放（finally）',
  'let allowWriteQueue = Promise.resolve()',
  'const allowWarned = new Set()',
  'async function allowBundle(home, name, logger, svc) {',
  '  const file = require0_join(home, \'plugin-scope\', \'scope-safe-bundles.json\')',
  '  return new Promise((resolve) => {',
  '    const task = allowWriteQueue.then(async () => {',
  '      let bundles = []',
  '      try {',
  '        const raw = fs.readFileSync(file, \'utf8\')',
  '        const parsed = JSON.parse(raw)',
  '        if (!Array.isArray(parsed?.bundles) || !parsed.bundles.every((x) => typeof x === \'string\')) throw new Error(\'bad-format\')',
  '        bundles = [...parsed.bundles]',
  '      } catch (e) {',
  '        if (e && e.code !== \'ENOENT\') {',
  '          if (!allowWarned.has(file)) { allowWarned.add(file); try { logger?.warn?.(\'[dsh-scope-switch] scope-safe-bundles.json invalid, treating as empty\') } catch {} }',
  '        }',
  '        bundles = []',
  '      }',
  '      if (!bundles.includes(name)) bundles.push(name)',
  '      const tmp = file + \'.tmp-\' + randomUUID()',
  '      try {',
  '        fs.mkdirSync(require0_dirname(file), { recursive: true })',
  '        const fd = fs.openSync(tmp, \'w\')',
  '        try { fs.writeFileSync(fd, JSON.stringify({ bundles }, null, 2)); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }',
  '        fs.renameSync(tmp, file)',
  '      } catch (e) {',
  '        try { fs.unlinkSync(tmp) } catch {}',
  '        return { saved: false, error: \'write-failed\', code: 500 }',
  '      }',
  '      try {',
  '        const pm = svc?.getPluginManager?.()',
  '        if (pm && typeof pm.invalidateScopeCache === \'function\') pm.invalidateScopeCache()',
  '      } catch {}',
  '      return { saved: true, bundles }',
  '    })',
  '    allowWriteQueue = task.catch(() => {})',
  '    task.then(resolve, (e) => resolve({ saved: false, error: \'write-failed\', code: 500 }))',
  '  })',
  '}',
  '',
].join('\n')
lines.splice(i,0,fn)
console.log('allowBundle inserted at',i+1)
fs.writeFileSync(f,lines.join('\n'))
