// Run only inside the disposable, offline WSL fixture. The parent process owns
// initdb, shutdown and removal. No connection URLs or production credentials.
import assert from 'node:assert/strict'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { makeLabDb } from './imobLabDb.mjs'
import { runCases } from '../imobCollectiveLocal.mjs'

const host = process.env.LAB_SOCKET
const manifest = process.env.LAB_PG_MANIFEST
const database = 'swarm07_imob_lab'
assert.ok(host && /^\/tmp\/[A-Za-z0-9_./-]+$/.test(host), 'PG_SOCKET_PATH')
assert.ok(manifest && isAbsolute(manifest) && basename(manifest)==='package.json','PG_MANIFEST')
for (const dir of [host,join(host,'data')]) {
  const stat = lstatSync(dir)
  assert.ok(realpathSync(dir)===dir && stat.isDirectory() &&
    stat.uid===process.getuid() && (stat.mode & 0o077)===0, 'PG_PRIVATE_DIRECTORY')
}
const socket = lstatSync(join(host,'.s.PGSQL.5432'))
assert.ok(socket.isSocket() && socket.uid===process.getuid(), 'PG_SOCKET_OWNER')

// Resolve the existing package locally. Ignore PG* defaults in this process.
for (const key of Object.keys(process.env)) if (key.startsWith('PG')) delete process.env[key]
const require = createRequire(manifest)
const { Client } = require(JSON.parse(readFileSync(manifest,'utf8')).name==='pg' ? dirname(manifest) : 'pg')
const clients = []
let cluster
async function connect(name) {
  const c = new Client({
    host, user:'postgres', database:name, port:5432, ssl:false,
    application_name:'swarm07_imob_lab', connectionTimeoutMillis:5000,
    options:'-c search_path=public -c statement_timeout=15000 -c lock_timeout=5000',
  })
  clients.push(c)
  await c.connect()
  const {rows:[status]} = await c.query(`
    SELECT system_identifier::text AS cluster,
      current_database()=$1 AND current_user='postgres' AND session_user=current_user
      AND current_setting('is_superuser')='on'
      AND current_setting('data_directory')=$2
      AND current_setting('unix_socket_directories')=$3
      AND current_setting('listen_addresses')=''
      AND current_setting('port')='5432'
      AND inet_server_addr() IS NULL AND inet_client_addr() IS NULL
      AND current_setting('server_version_num')::int >= 120022
      AS safe FROM pg_catalog.pg_control_system()`, [name,join(host,'data'),host])
  assert.equal(status?.safe,true,'PG_CLUSTER_ISOLATION')
  if (cluster===undefined) cluster=status.cluster
  assert.equal(status.cluster,cluster,'PG_CLUSTER_CHANGED')
  return c
}

try {
  const bootstrap = await connect('postgres')
  const {rows:[state]} = await bootstrap.query(`
    SELECT NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database
      WHERE datname NOT IN ('postgres','template0','template1'))
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles
        WHERE rolname<>'postgres' AND left(rolname,3)<>'pg_')
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
        WHERE relnamespace='public'::regnamespace) AS fresh`)
  assert.equal(state?.fresh,true,'PG_FRESH_INITDB_REQUIRED')
  await bootstrap.query('CREATE DATABASE swarm07_imob_lab TEMPLATE template0')
  await bootstrap.end()
  clients.pop()

  const admin = await connect(database)
  const writer = await connect(database)
  const observer = await connect(database)
  const {db,checkAcl,inventory,wrap} = await makeLabDb(admin,writer)
  const db2 = await wrap(observer)
  assert.equal(await checkAcl(),true)
  assert.deepEqual(await inventory(), {rows:0,streams:0,parentUnchanged:true})
  console.log('PG_LOCAL=PASS | UNIX_PRIVADO | TCP_OFF | SESSOES=3 | ACL_LEDGER=PASS | RECUSAS_42501=4')

  async function healthy() {
    const {rows:[r]} = await admin.query('SELECT 1 AS probe')
    return r?.probe===1
  }
  async function disable(value) {
    assert.equal(typeof value,'boolean')
    const result = await admin.query(`
      UPDATE public.workspace_agent_assignments SET enabled=$1
      WHERE id='id-j360' AND agent_key='j360' AND agent_version='v1'
        AND tenant_id='qa-tenant' AND workspace_id='qa-space'`,[!value])
    assert.equal(result.rowCount,1,'PG_ASSIGNMENT_FIXTURE')
  }
  // Deliberate fault injection by the fixture owner, outside the writer port.
  // Keep the JSONB string and envelope well-formed so the chain check is tested.
  async function tamper(consultationId) {
    if (consultationId!==undefined) assert.match(consultationId,/^[a-f0-9]{64}$/)
    const event = consultationId===undefined ? null : 'collective.shadow.v1.'+consultationId
    const {rows:[row]} = await admin.query(`
      SELECT id, metadata FROM public.guardrail_audit_ledger
      WHERE tenant_id='qa-tenant' AND workspace_id='qa-space' AND run_id='qa-run'
        AND ($1::text IS NULL OR event_type=$1)
      ORDER BY created_at DESC, id DESC LIMIT 1`, [event])
    assert.equal(typeof row?.metadata,'string','PG_MISSING_RECEIPT')
    const envelope = JSON.parse(row.metadata)
    assert.match(envelope.seal,/^[a-f0-9]{64}$/)
    envelope.seal=(envelope.seal[0]==='0' ? '1' : '0')+envelope.seal.slice(1)
    const changed = await admin.query(`
      UPDATE public.guardrail_audit_ledger SET metadata=$1::jsonb
      WHERE id=$2 AND metadata=$3::jsonb`,
      [JSON.stringify(JSON.stringify(envelope)),row.id,JSON.stringify(row.metadata)])
    assert.equal(changed.rowCount,1,'PG_INJECTION_NOT_APPLIED')
  }
  await runCases({db,db2,inventory,tamper,disable,healthy})
  assert.equal((await inventory()).parentUnchanged,true,'PG_PARENT_CHANGED')
} finally {
  const closed = await Promise.allSettled(clients.map(c => c.end()))
  assert.ok(closed.every(x => x.status==='fulfilled'),'PG_DISCONNECT')
}
