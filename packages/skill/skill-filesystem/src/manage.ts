/** Owner-initiated changes to local skill installations. */
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { SkillError } from '@deepseek-ai/dsh-skill'
import { listPersonalSkillNames, uploadedSkillName } from './index.ts'

const invalid = (message: string) => new SkillError(message, 'SKILL_INVALID_DEFINITION')
const conflict = () => new SkillError('A skill already occupies this installation name.', 'SKILL_INSTALL_CONFLICT')

function exists(path: string) {
  return lstat(path).then(() => true, (error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  })
}

function portableSegment(value: string): boolean {
  return value.length > 0 && value.length <= 255 && value !== '.' && value !== '..'
    && value.toLowerCase() !== '.git' && !/[<>:"/\\|?*\u0000-\u001f]/u.test(value)
    && !/[. ]$/.test(value) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(value)
}

/**
 * Publish one validated upload in the user's DSH skill root with its assets.
 * @param ctx - diagnostics and local provider invalidation.
 * @param files - files relative to the uploaded bundle, with standard base64 bytes.
 * @returns the installed skill name.
 */
export async function installSkillDirectory(ctx: Context, files: readonly { path: string; base64: string }[]): Promise<string> {
  if (files.length === 0 || files.length > 256) throw invalid('Select a bundle with 1–256 files.')
  const decoded = new Map<string, Buffer>()
  let total = 0
  for (const file of files) {
    if (!file.path.split('/').every(portableSegment) || decoded.has(file.path)) throw invalid('Invalid or duplicate relative path.')
    total += Buffer.byteLength(file.base64, 'base64')
    if (total > 8 * 1024 * 1024) throw invalid('The skill bundle exceeds 8 MiB.')
    const bytes = Buffer.from(file.base64, 'base64')
    if (bytes.toString('base64') !== file.base64) throw invalid('Invalid file encoding.')
    decoded.set(file.path, bytes)
  }
  const instructions = decoded.get('SKILL.md')
  const name = instructions && uploadedSkillName(ctx, instructions.toString('utf8'))
  if (!name || !portableSegment(name)) throw invalid('SKILL.md requires a valid name, description, and invocation settings.')
  const home = resolveDshHome()
  const root = join(home, 'skills')
  await mkdir(root, { recursive: true })
  if ((await lstat(root)).isSymbolicLink()) throw invalid('The installation root is a symbolic link.')
  const target = join(root, name)
  const stage = await mkdtemp(join(root, '.install-'))
  const bundle = join(stage, 'bundle')
  try {
    for (const [path, bytes] of decoded) {
      const dest = join(bundle, path)
      await mkdir(dirname(dest), { recursive: true })
      await writeFile(dest, bytes, { flag: 'wx' })
    }
    await withFileLock(join(root, '.install'), async () => {
      if (await exists(target) || await exists(target + '.md') || (await listPersonalSkillNames(ctx, root)).includes(name)) throw conflict()
      await rename(bundle, target)
    })
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
  ctx.emit('skill-filesystem/changed', join(target, 'SKILL.md'))
  return name
}

/**
 * Identify a direct file or directory bundle in a known writable root.
 * @param path - provider's absolute instruction path.
 * @param roots - host-discovered roots and their source labels.
 * @param source - source that supplied the skill.
 * @returns the installation entry, or undefined for linked, external, or protected paths.
 */
export async function removableSkillEntry(path: string, roots: ReadonlyMap<string, string>, source: string): Promise<string | undefined> {
  const parent = dirname(path)
  const entry = roots.get(parent) === source && path.endsWith('.md') ? path
    : basename(path) === 'SKILL.md' && roots.get(dirname(parent)) === source ? parent : undefined
  if (entry === undefined || basename(entry).startsWith('.')) return undefined
  const root = dirname(entry)
  // A project may track .agents or its skills directory as a link into another project.
  const base = source.startsWith('project-') ? dirname(dirname(root)) : dirname(root)
  const expectedRoot = join(await realpath(base), root.slice(base.length))
  if (await realpath(root) !== expectedRoot) return undefined
  if ((await lstat(entry)).isSymbolicLink() || (await lstat(path)).isSymbolicLink()) return undefined
  return entry
}

/**
 * Remove the confirmed installation after checking its current file and frontmatter.
 * @param ctx - diagnostics and cache invalidation.
 * @param path - selected instruction file.
 * @param name - name confirmed by the user.
 * @param roots - host-discovered local roots.
 * @param source - filesystem source of the selected installation.
 */
export async function removeLocalSkill(
  ctx: Context, path: string, name: string, roots: ReadonlyMap<string, string>, source: string,
): Promise<void> {
  const entry = await removableSkillEntry(path, roots, source)
  if (entry === undefined || uploadedSkillName(ctx, await readFile(path, 'utf8')) !== name) {
    throw new SkillError('This installation has changed. Refresh the skill list.', 'SKILL_NOT_FOUND')
  }
  const stage = await mkdtemp(join(dirname(entry), '.remove-'))
  try {
    await rename(entry, join(stage, 'removed'))
    ctx.emit('skill-filesystem/changed', path)
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
