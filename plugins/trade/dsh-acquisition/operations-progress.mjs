const processing = new Set(['confirmed', 'in_production', 'ready_to_ship', 'shipped', 'delivered'])

function monthBounds(month) {
  const [year, number] = month.split('-').map(Number)
  const endYear = number === 12 ? year + 1 : year
  const endMonth = number === 12 ? 1 : number + 1
  // The legacy writer and the RDS session both use Shanghai wall time for these columns.
  return [
    month + '-01 00:00:00',
    String(endYear).padStart(4, '0') + '-' + String(endMonth).padStart(2, '0') + '-01 00:00:00',
  ]
}

function orders(rows) {
  const result = { total: 0, pending: 0, processing: 0, completed: 0, cancelled: 0, other: 0 }
  for (const { status, count } of rows) {
    const amount = Number(count)
    result.total += amount
    if (processing.has(status)) result.processing += amount
    else if (['pending', 'completed', 'cancelled'].includes(status)) result[status] += amount
    else result.other += amount
  }
  return result
}

function suppliers(rows) {
  const result = { total: 0, added: 0, active: 0, evaluating: 0, paused: 0 }
  for (const { status, count, added } of rows) {
    result.total += Number(count)
    result.added += Number(added)
    if (['active', 'evaluating', 'paused'].includes(status)) result[status] += Number(count)
  }
  return result
}

function documents(rows, type) {
  const result = { total: 0, draft: 0, pending: 0, approved: 0, rejected: 0, exported: 0, other: 0 }
  for (const row of rows) {
    if (row.type !== type) continue
    const count = Number(row.count)
    result.total += count
    switch (row.status) {
      case 'draft':
      case 'ready': result.draft += count; break
      case 'pending_approval': result.pending += count; break
      case 'approved': result.approved += count; break
      case 'rejected': result.rejected += count; break
      case 'exported': {
        const approved = Number(row.approved)
        result.approved += approved
        result.exported += count - approved
        break
      }
      default: result.other += count
    }
  }
  return result
}

export const operationsPermissions = { orders: true, suppliers: true, documents: true }

/**
 * Read the actual orders, supplier register and document workflow for the bound acquisition scope.
 * @param {object} pool - Existing acquisition database pool.
 * @param {{month:string,owner:string,team:string,allow:object,onError?:(name:string,error:Error)=>void}} scope - Authorized read scope.
 * @returns Scoped progress. A missing group denotes permissions or source availability; empty tables return zeros.
 */
export async function readOperationsProgress(pool, { month, owner, team, allow, onError }) {
  const [start, end] = monthBounds(month)
  const scoped = [owner, team]
  async function read(key, sql, values) {
    if (!allow[key]) return null
    try { return (await pool.execute(sql, values))[0] }
    catch (error) { onError?.(key, error); return null }
  }
  const [orderRows, supplierRows, documentRows] = await Promise.all([
    read('orders', `SELECT order_status AS status, COUNT(*) AS count FROM orders
      WHERE owner_id=? AND team_id=? AND created_at>=? AND created_at<?
      GROUP BY order_status`, [...scoped, start, end]),
    read('suppliers', `SELECT status, COUNT(*) AS count, COUNT(CASE WHEN created_at>=? AND created_at<? THEN 1 END) AS added
      FROM suppliers WHERE owner_id=? AND team_id=? GROUP BY status`, [start, end, ...scoped]),
    read('documents', `SELECT doc_type AS type, status, COUNT(*) AS count,
        COUNT(CASE WHEN TRIM(approved_at)<>'' THEN 1 END) AS approved
      FROM trade_documents WHERE owner_id=? AND team_id=? AND updated_at>=? AND updated_at<?
      AND doc_type IN ('PO','CONTRACT') GROUP BY doc_type,status`, [...scoped, start, end]),
  ])
  return {
    month,
    orders: orderRows && orders(orderRows),
    suppliers: supplierRows && suppliers(supplierRows),
    purchaseDocuments: documentRows && documents(documentRows, 'PO'),
    contracts: documentRows && documents(documentRows, 'CONTRACT'),
  }
}
