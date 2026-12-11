/** Checklist items shared between the editor and the persistence layer. */
export const checklists = {
  closing: [
    ['orders', '核对本月订单'],
    ['receipts', '核对回款记录'],
    ['match', '匹配订单与回款'],
    ['differences', '记录并处理差异'],
    ['review', '确认月结表'],
    ['archive', '归档月结资料'],
  ],
  procurement: [
    ['requirement', '确认采购需求'],
    ['suppliers', '筛选供应商'],
    ['quotes', '比价与确认交期'],
    ['order', '下达采购单'],
    ['delivery', '跟踪交期'],
    ['inspection', '到货验收'],
  ],
  contracts: [
    ['parties', '核对合同主体'],
    ['scope', '核对货品与数量'],
    ['terms', '核对付款和交付条款'],
    ['risks', '记录风险及待确认项'],
    ['review', '提交人工复核'],
    ['archive', '归档确认版本'],
  ],
}

const monthText = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit' })

/**
 * Return the month and quarter in the same business time zone as Business Dashboard.
 * @param {string} [month] - Selected year and month.
 * @returns {{month: string, quarter: string}} Period keys.
 */
export function planningPeriod(month = monthText.format()) {
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw Object.assign(new Error('请选择有效的月份'), { status: 400 })
  }
  return { month, quarter: month.slice(0, 4) + '-Q' + Math.ceil(Number(month.slice(5)) / 3) }
}
