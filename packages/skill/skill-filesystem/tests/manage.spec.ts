/** Installation publishes complete bundles and confines removal to an owner's selected copy. */
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished, vi } from 'vitest'
import { installSkillDirectory, localSkillRoots, removeLocalSkill } from '../src/index.ts'

it('keeps existing copies on conflict and rejects invalid uploads and linked roots', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-skill-install-')))
  const ctx = new Context()
  vi.stubEnv('DSH_HOME', dir)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await ctx.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  const instructions = '---\nname: local-example\ndescription: Example\n---\nInstructions\n'
  const upload = [{ path: 'SKILL.md', base64: Buffer.from(instructions).toString('base64') }]
  const results = await Promise.allSettled([installSkillDirectory(ctx, upload), installSkillDirectory(ctx, upload)])
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'SKILL_INSTALL_CONFLICT' } })
  const path = join(dir, 'skills/local-example/SKILL.md')
  for (const files of [[{ path: 'SKILL.md', base64: '!!' }], [...upload, { path: '../escape', base64: '' }]]) {
    await expect(installSkillDirectory(ctx, files)).rejects.toMatchObject({ code: 'SKILL_INVALID_DEFINITION' })
  }
  const project = join(dir, 'project')
  await mkdir(project)
  await symlink(dir, join(project, '.agents'), 'dir')
  const roots = await localSkillRoots([project])
  await expect(removeLocalSkill(ctx, join(project, '.agents/skills/local-example/SKILL.md'), 'local-example', roots, 'project-agents'))
    .rejects.toMatchObject({ code: 'SKILL_NOT_FOUND' })
  expect(await readFile(path, 'utf8')).toBe(instructions)
  const flat = join(dir, 'skills/flat.md')
  await writeFile(flat, instructions)
  await removeLocalSkill(ctx, path, 'local-example', roots, 'user-dsh')
  await expect(installSkillDirectory(ctx, upload)).rejects.toMatchObject({ code: 'SKILL_INSTALL_CONFLICT' })
  expect(await readFile(flat, 'utf8')).toBe(instructions)
  await removeLocalSkill(ctx, flat, 'local-example', roots, 'user-dsh')
  await expect(readFile(flat)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
})
