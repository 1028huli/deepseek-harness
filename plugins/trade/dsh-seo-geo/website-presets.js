export const siteModes = [
  { id: 'b2b', title: 'B2B 询盘站', description: '展示产品和供货能力，让买家提交询盘。' },
  { id: 'b2c', title: 'B2C 商城站', description: '按分类销售商品，提供定价、购物车和结算。' },
]

export const websitePresets = [
  { id: 'industrial', mode: 'b2b', title: '工业供应', description: '深色品牌横幅，突出产品分类和询价。',
    layout: ['hero', 'highlights', 'products', 'about', 'inquiry'] },
  { id: 'studio', mode: 'b2b', title: '品牌展厅', description: '图文分栏，首页先介绍企业与服务。',
    layout: ['hero', 'about', 'highlights', 'products', 'inquiry'] },
  { id: 'market', mode: 'b2c', title: '商品橱窗', description: '紧凑的分类、商品卡和价格，适合多品类。',
    layout: ['hero', 'products', 'highlights', 'about'] },
  { id: 'collection', mode: 'b2c', title: '系列商城', description: '大图和宽幅商品卡，适合品牌系列与精选款。',
    layout: ['hero', 'products', 'about', 'highlights'] },
]

/**
 * Find the default or selected template for a site's current sales mode.
 * @param {string|null} mode - Stored site type.
 * @param {string} [selected] - Template identifier.
 * @returns The available template or null for an older draft.
 */
export function pickPreset(mode, selected) {
  const eligible = websitePresets.filter((preset) => preset.mode === mode)
  return eligible.find((preset) => preset.id === selected) || eligible[0] || null
}
