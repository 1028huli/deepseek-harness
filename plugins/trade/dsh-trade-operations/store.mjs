import { checklists, planningPeriod } from './sections.js'

const bad = (status, message) => Object.assign(new Error(message), { status })
const sections = ['goal', ...Object.keys(checklists)]

function goal(value) {
  const title = typeof value?.title === 'string' ? value.title.trim() : ''
  const unit = typeof value?.unit === 'string' ? value.unit.trim() : ''
  const { target, actual } = value || {}
  if (!title || title.length > 160 || unit.length > 24 || !Number.isFinite(target) || target < 0.000001 ||
      target > 1e12 || !Number.isFinite(actual) || actual < 0 || actual > 1e12) {
    throw bad(400, '请填写目标名称、大于零的目标值和有效的当前进度')
  }
  return { title, unit, target, actual }
}

/**
 * Read and update each account's plans. Period and section determine the versioned row.
 * @param {import('node:sqlite').DatabaseSync} db - Private operations database.
 * @returns Versioned plan reads and edits.
 */
export function operationsStore(db) {
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS operations_plan (
      scope TEXT NOT NULL, period TEXT NOT NULL, section TEXT NOT NULL,
      revision INTEGER NOT NULL, value TEXT NOT NULL,
      PRIMARY KEY (scope, period, section)
    );
  `)
  const lookup = db.prepare('SELECT revision,value FROM operations_plan WHERE scope=? AND period=? AND section=?')
  const upsert = db.prepare(`INSERT INTO operations_plan(scope,period,section,revision,value) VALUES(?,?,?,?,?)
    ON CONFLICT(scope,period,section) DO UPDATE SET revision=excluded.revision,value=excluded.value`)
  function readSection(scope, period, section) {
    const row = lookup.get(scope, period, section)
    return row ? { revision: row.revision, value: JSON.parse(row.value) } : { revision: 0, value: section === 'goal' ? null : [] }
  }
  function read(scope, selectedMonth) {
    const { month, quarter } = planningPeriod(selectedMonth)
    return { month, quarter, sections: Object.fromEntries(sections.map((section) =>
      [section, readSection(scope, section === 'goal' ? quarter : month, section)])) }
  }
  function edit(scope, input) {
    const { month, quarter } = planningPeriod(input?.month)
    const section = input?.section
    if (!sections.includes(section) || !Number.isSafeInteger(input.revision) || input.revision < 0) {
      throw bad(400, '经营看板更新参数无效')
    }
    const period = section === 'goal' ? quarter : month
    let nextGoal
    if (section === 'goal') nextGoal = goal(input.goal)
    else if (!checklists[section].some(([id]) => id === input.item) || typeof input.checked !== 'boolean') {
      throw bad(400, '清单条目无效')
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      const current = readSection(scope, period, section)
      if (current.revision !== input.revision) throw bad(409, '记录已更新，请刷新后重试')
      const value = section === 'goal' ? nextGoal : input.checked
        ? [...new Set([...current.value, input.item])] : current.value.filter((item) => item !== input.item)
      upsert.run(scope, period, section, current.revision + 1, JSON.stringify(value))
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    return read(scope, month)
  }
  return { read, edit }
}
