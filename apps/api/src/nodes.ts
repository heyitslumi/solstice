// Only the seeded node may use the Unix socket. Older local instances predate node_id.
export const LOCAL_NODE = `name = 'local-incus' AND fqdn = 'localhost' AND ip_address = '127.0.0.1'`
export const LOCAL_INSTANCE = `(i.node_id IS NULL OR i.node_id IN (SELECT id FROM nodes WHERE ${LOCAL_NODE}))`
export const LOCAL_BY_ID = `SELECT i.* FROM instances i WHERE i.id = $1 AND ${LOCAL_INSTANCE}`
