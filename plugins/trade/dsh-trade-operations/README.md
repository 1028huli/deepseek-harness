# Operations dashboard

English | [中文](README.zh.md)

The DSH web sidebar places Operations Dashboard immediately after Business Dashboard. Company and employee workbenches also mount the panel when the plugin is installed.

Quarterly goals and monthly close, procurement, and contract checklists belong to the signed-in account. DSH owner plans use a separate account scope. The plugin stores these plans in `$DSH_HOME/trade-operations/plans.sqlite`. Monthly checklists record the operator's progress.

The dashboard reads operating figures within the workbench's configured data binding and the account's read permissions. The selected month uses Asia/Shanghai time.

- Monthly Close shows orders created in the selected month and their current fulfillment status. Incoming payments, reconciliation differences, and closed periods have no data source.
- Procurement shows the current supplier register, suppliers added in the selected month, and approval statuses for purchase order documents updated that month. Procurement delivery dates, receiving, and inspection have no data source.
- Contract Review shows contracts updated during the selected month and their current approval status. Exported documents count as approved only when they have a recorded approval date.

The report uses the existing Business Dashboard email and customer metrics. The Knowledge Base and Process Handbook show recent documents within the account's existing knowledge permissions. A plan does not create financial, purchase, or contract records in other systems.
