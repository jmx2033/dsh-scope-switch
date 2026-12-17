// 5/5 前置复核脚本：从 app.asar 提取 standard.patch.yml、核对 sha256 与 header integrity、
// 比对解包目录已修复文件、检查 app.asar 是否被改名、并同步仓库内证据副本。
import fs from 'node:fs'
import crypto from 'node:crypto'

const RES = 'D:\\DeepSeek Harness\\resources'
const ASAR = RES + '\\app.asar'
const TARGET = RES + '\\app\\dsh\\node_modules\\@deepseek-ai\\dsh-web-app\\presets\\standard.patch.yml'
const EVCOPY = 'D:\\dsh-plugins\\dsh-scope-switch\\prototype\\evidence-standard.patch.yml'
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')
let ok = true
const check = (name, cond, detail) => { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (detail ? ' — ' + detail : '')); if (!cond) ok = false }

const fd = fs.openSync(ASAR, 'r')
const h16 = Buffer.alloc(16); fs.readSync(fd, h16, 0, 16, 0)
const headerSize = h16.readUInt32LE(4)
const hb = Buffer.alloc(headerSize); fs.readSync(fd, hb, 0, headerSize, 8)
const strLen = hb.readUInt32LE(4)
const header = JSON.parse(hb.subarray(8, 8 + strLen).toString('utf8'))
let n = header
for (const p of ['dsh', 'node_modules', '@deepseek-ai', 'dsh-web-app', 'presets', 'standard.patch.yml']) n = n.files[p]
const buf = Buffer.alloc(n.size); fs.readSync(fd, buf, 0, n.size, 8 + headerSize + Number(n.offset)); fs.closeSync(fd)
const shaAsar = sha(buf)
check('asar 内 standard.patch.yml 字节数 = 7286', buf.length === 7286, 'len=' + buf.length)
check('sha256 与 header integrity 一致', shaAsar === n.integrity.hash && shaAsar === n.integrity.blocks[0], shaAsar.slice(0, 16) + '…')
const installed = fs.readFileSync(TARGET)
check('解包目录已修复文件长度 = 7286', installed.length === 7286, 'len=' + installed.length)
check('解包目录文件 sha256 = asar 原件 sha256', sha(installed) === shaAsar, sha(installed).slice(0, 16) + '…')
try { if (fs.readFileSync(EVCOPY).length !== 7286) fs.writeFileSync(EVCOPY, buf) } catch { fs.writeFileSync(EVCOPY, buf) }
check('仓库证据副本 prototype/evidence-standard.patch.yml 与原件一致', sha(fs.readFileSync(EVCOPY)) === shaAsar)
check('app.asar 仍存在（未改名）', fs.existsSync(ASAR))
const baks = fs.readdirSync(RES).filter((f) => f.startsWith('app.asar.bak'))
check('resources 下无 app.asar.bak*（未改名/未备份件）', baks.length === 0, JSON.stringify(baks))
console.log('RESULT:', ok ? 'PASS' : 'FAIL')
process.exitCode = ok ? 0 : 1
