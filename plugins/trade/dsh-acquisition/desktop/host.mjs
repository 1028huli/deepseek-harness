import { homedir } from 'node:os'
import { join } from 'node:path'
import { applyDesktopClient } from '../admin/desktop-client.mjs'

export const inject=['webServer', 'connection', 'connection.authentication']

/** Attach the company sign-in and synchronization client to a local Harness profile. */
export function apply(ctx) {
  return applyDesktopClient(ctx,process.env.DSH_HOME || join(homedir(),'.dsh'))
}
