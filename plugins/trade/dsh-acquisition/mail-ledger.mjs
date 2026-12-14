import { readRemoteGeeksendOpens } from './geeksend-opens.mjs'

/** Read a page of owned delivery metadata or a bound server account's confirmed history. */
export async function deliveryRows(pool,{owner,team},{after,since}={}) {
  const page=after!==undefined
  const args=[owner,team]
  if (page) args.push(after)
  else if (since) args.push(since)
  const [rows]=await pool.execute(`SELECT l.id,l.owner_id,l.team_id,l.message_id,l.request_id,l.recipient,l.entity_id,
    l.dispatch_status,l.sent_at,l.bounced_at,l.replied_at,l.sender_email,l.entity_type,l.subject,l.open_count,l.click_count,
    l.first_opened_at,l.last_opened_at,l.last_clicked_at,COALESCE(c.company,d.company,w.company) AS company,
    CASE WHEN c.id IS NOT NULL OR NULLIF(d.converted_customer_id,'') IS NOT NULL OR NULLIF(w.customer_id,'') IS NOT NULL
      THEN 'customer' WHEN d.id IS NOT NULL OR NULLIF(w.lead_id,'') IS NOT NULL THEN 'lead' END AS converted
    FROM outbound_email_logs l
    LEFT JOIN customers c ON l.entity_type='customer' AND c.id=l.entity_id AND c.owner_id=l.owner_id AND c.team_id=l.team_id
    LEFT JOIN leads d ON l.entity_type='lead' AND d.id=l.entity_id AND d.owner_id=l.owner_id AND d.team_id=l.team_id
    LEFT JOIN website_opportunities w ON l.entity_type='prospect_candidate' AND w.id=l.entity_id
      AND w.owner_id=l.owner_id AND w.team_id=l.team_id
    WHERE l.owner_id=? AND l.team_id=? ${page?'AND l.id>? ORDER BY l.id LIMIT 100':
      "AND COALESCE(l.dispatch_status,'sent')='sent' AND l.sent_at IS NOT NULL"+(since?' AND l.sent_at>=?':'')}`,args)
  return rows
}

/** Only the existing dashboard binding may request these server-owned delivery rows. */
export async function historicalDeliveries(pool,opensPool,owner,team,since) {
  const rows=await deliveryRows(pool,{owner,team},{since})
  await readRemoteGeeksendOpens(pool,opensPool || pool,owner,team,rows)
  return rows.map(row=>({
    messageId:row.message_id,recipient:row.recipient,entityId:row.entity_id,entityType:row.entity_type,
    senderEmail:row.sender_email,company:row.company,converted:row.converted,subject:row.subject,
    campaign:row.request_id?.match(/^((?:plan|batch):[^:]+):/)?.[1],sentAt:row.sent_at,
    bouncedAt:row.bounced_at,repliedAt:row.replied_at,openCount:row.open_count,clickCount:row.click_count,
    firstOpenedAt:row.first_opened_at || row.geeksend_opened_at,lastOpenedAt:row.last_opened_at || row.geeksend_opened_at,
    lastClickedAt:row.last_clicked_at,
  }))
}
