---
name: seo-entity-schema
description: 核对官网、产品页和同一企业的外部资料，生成可审阅的 Organization 与 Product JSON-LD，并标记无法验证或不一致的字段。
user-invocable: true
---

# 企业实体与产品结构化数据

输入官网企业页、目标产品页、可见的企业和产品事实、以及官方 LinkedIn 或行业平台主页。优先用用户提供或能直接验证的公开证据。需要的字段缺失时先列为待确认。

1. 建一张字段证据表，逐项核对企业名称、地址、业务及产品信息。区分品牌名、法人主体、经销商与制造商。外部平台的公司名、地址或主营业务有冲突时标明出处和差异，请用户确认。
2. 在主页或组织详情页生成适用的 Organization，官网规范地址放在 url，使用稳定的 @id。sameAs 只加入验证指向同一实体的第三方资料；相似名称、合作方、经销商及未验证链接不加入。
3. 只为真实的具体产品页生成 Product。基于可见事实放入名称、说明、图片、品牌和可验证的标识。只有页面明确提供产品价格、库存、评价等事实时才使用相应字段。按适用关系用 @id 关联实体，不编造 offers、评分、GTIN 或资质。
4. 提供可复制的 JSON-LD，检查可解析性、类型、字段和值是否符合当前官方指南，并说明应放在哪些 URL。列出被省略的字段及其原因、冲突和线下验证步骤。结构化数据用于准确表达事实，不承诺富结果或 AI 引用。交付草稿，网站发布由用户执行。

参考：[Organization](https://developers.google.com/search/docs/appearance/structured-data/organization)、[Product](https://developers.google.com/search/docs/appearance/structured-data/product)、[结构化数据政策](https://developers.google.com/search/docs/appearance/structured-data/sd-policies)。
