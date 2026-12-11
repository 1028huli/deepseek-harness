import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const config = JSON.parse(readFileSync(join(homedir(),'.dsh/mail-center/service/config.json'),'utf8'))
Object.assign(process.env,config.env,{APP_DATABASE_PROFILE:'production'})
const { migrateMysqlSchema } = await import(new URL('./runtime/backend/src/mysql-store.ts',import.meta.url))
await migrateMysqlSchema({ releaseId: 'dsh-mail-center-1' })
