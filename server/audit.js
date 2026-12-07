export async function audit(db, req, { entity, entityId, action, before = null, after = null, reason = null, orgId }) {
  await db.query(
    `insert into audit_log (org_id, actor_id, actor_name, entity, entity_id, action, before, after, reason, ip)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [orgId ?? req.user?.org_id ?? null, req.user?.id ?? null, req.user?.full_name ?? 'system',
     entity, entityId != null ? String(entityId) : null, action,
     before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, reason, req.ip]
  );
}
