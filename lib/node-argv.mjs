// A Windows Node-based CLI that only accepts -p cannot fit a large request
// in CreateProcess. Read the argv vector from the parent once, without a shell
// or a temporary prompt file. The entry point is the configured CLI script.
import fs from 'node:fs'
import path from 'node:path'
import {runMain} from 'node:module'

const argv=JSON.parse(fs.readFileSync(0,'utf8'))
if(!Array.isArray(argv)||!argv.every(a=>typeof a==='string')||
   !path.isAbsolute(argv[0])||!/[.][cm]?js$/i.test(argv[0]))throw Error('无效的 CLI 启动参数。')
process.argv=[process.execPath,...argv]
runMain()
