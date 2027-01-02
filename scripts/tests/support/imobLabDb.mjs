// Test-only port for the existing coordinator and front door. The caller owns
// three pg.Client sessions and the disposable cluster. Never connects by itself.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'

const identity = async client => {
  const { rows: [s] } = await client.query(`
    SELECT pg_backend_pid() AS pid, system_identifier::text AS cluster,
      current_database()='swarm07_imob_lab'
      AND current_schema()='public' AND current_user=session_user
      AND current_setting('is_superuser')='on'
      AND current_setting('listen_addresses')=''
      AND inet_server_addr() IS NULL AND inet_client_addr() IS NULL
      AND NOT EXISTS (SELECT 1 FROM pg_database
        WHERE NOT datistemplate AND datname NOT IN ('postgres','swarm07_imob_lab'))
      AS isolated FROM pg_catalog.pg_control_system()`)
  assert.equal(s?.isolated, true, 'PG_DISPOSABLE_UNIX_ONLY')
  return s
}

const setup = [
  'CREATE ROLE qa_imob_writer NOLOGIN NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS',
  'REVOKE CREATE ON SCHEMA public FROM PUBLIC',
  'GRANT USAGE ON SCHEMA public TO qa_imob_writer',
  `CREATE TABLE public.tenant_memberships(
      id text PRIMARY KEY, tenant_id text NOT NULL, user_id text NOT NULL)`,
  `CREATE TABLE public.workspace_agent_assignments(
      id text PRIMARY KEY, tenant_id text NOT NULL, workspace_id text NOT NULL,
      agent_key text NOT NULL, agent_version text NOT NULL, enabled boolean NOT NULL,
      UNIQUE (tenant_id,workspace_id,agent_key,agent_version))`,
  `CREATE TABLE public.runs(
      id text PRIMARY KEY, tenant_id text NOT NULL, workspace_id text NOT NULL,
      user_id text NOT NULL, agent text NOT NULL, assignment_id text NOT NULL
        REFERENCES public.workspace_agent_assignments(id),
      agent_version text NOT NULL, status text NOT NULL, "finishedAt" timestamptz,
      UNIQUE (id,tenant_id,workspace_id))`,
  `CREATE TABLE public.guardrail_audit_ledger(
      id text PRIMARY KEY, tenant_id text NOT NULL, workspace_id text, run_id text,
      event_type text NOT NULL, severity text NOT NULL, message text NOT NULL,
      metadata jsonb, created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (run_id,tenant_id,workspace_id) REFERENCES public.runs(id,tenant_id,workspace_id))`,
  `INSERT INTO public.tenant_memberships VALUES ('qa-member','qa-tenant','qa-user')`,
  `INSERT INTO public.workspace_agent_assignments
      SELECT 'id-'||slot,'qa-tenant','qa-space',slot,'v1',true
      FROM unnest(ARRAY['imob','j360','fin-nexus','guardian']) AS slots(slot)`,
  `INSERT INTO public.runs VALUES
      ('qa-run','qa-tenant','qa-space','qa-user','imob','id-imob','v1','running',NULL)`,
  `GRANT SELECT ON public.tenant_memberships, public.workspace_agent_assignments,
      public.runs TO qa_imob_writer`,
  'GRANT SELECT,INSERT ON public.guardrail_audit_ledger TO qa_imob_writer',
]

// Allow only the exact, parameter-free SQL from the frozen source. Execute the
// original query under the restricted role, including its real catalog checks.
const normalize = sql => sql.trim().replace(/\s+/g, ' ')
const acl = normalize(`
  SELECT NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole)
  AND NOT pg_has_role(current_user,c.relowner,'MEMBER')
  AND has_table_privilege(current_user,c.oid,'SELECT')
  AND has_table_privilege(current_user,c.oid,'INSERT')
  AND NOT has_any_column_privilege(current_user,c.oid,'UPDATE')
  AND NOT has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER')
  AND NOT has_schema_privilege(current_user,'public','CREATE')
  AND to_regclass('guardrail_audit_ledger')=c.oid AS ok
  FROM pg_class c JOIN pg_roles r ON r.rolname=current_user
  WHERE c.oid='public.guardrail_audit_ledger'::regclass`)

function port(rows) {
  return Object.freeze({
    async $queryRaw(parts, ...values) {
      assert.equal(values.length, 0)
      assert.equal(parts.length, 1)
      const sql = normalize(parts[0])
      assert.ok(sql === acl || sql === 'SELECT clock_timestamp() AS at', 'PG_QUERY_OUTSIDE_LAB')
      return rows(sql)
    },
    tenantMembership: {
      findMany({where:w, take}) {
        assert.equal(take, 2)
        return rows('SELECT id FROM public.tenant_memberships WHERE tenant_id=$1 AND user_id=$2 LIMIT 2',
          [w.tenantId,w.userId])
      },
    },
    workspaceAgentAssignment: {
      async findFirst({where:w}) {
        const [a] = await rows(`SELECT id FROM public.workspace_agent_assignments
          WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3 AND agent_key=$4
          AND agent_version=$5 AND enabled=$6 LIMIT 1`,
          [w.tenantId,w.workspaceId,w.id,w.agentKey,w.agentVersion,w.enabled])
        return a ?? null
      },
    },
    run: {
      async findFirst({where:w}) {
        const [r] = await rows(`SELECT id, tenant_id AS "tenantId", workspace_id AS "workspaceId",
          user_id AS "userId", agent, assignment_id AS "assignmentId", agent_version AS "agentVersion",
          status,"finishedAt" FROM public.runs
          WHERE id=$1 AND tenant_id=$2 AND workspace_id=$3 AND user_id=$4 AND agent=$5 LIMIT 1`,
          [w.id,w.tenantId,w.workspaceId,w.userId,w.agent])
        return r ?? null
      },
    },
    guardrailAuditLedger: {
      findMany({where:w,orderBy}) {
        assert.deepEqual(orderBy, {id:'asc'})
        return rows(`SELECT id,metadata FROM public.guardrail_audit_ledger
          WHERE tenant_id=$1 AND workspace_id=$2 AND run_id=$3 AND event_type=$4 ORDER BY id ASC`,
          [w.tenantId,w.workspaceId,w.runId,w.eventType])
      },
      async create({data:d}) {
        assert.equal(typeof d.metadata, 'string')
        const [row] = await rows(`INSERT INTO public.guardrail_audit_ledger
          (id,tenant_id,workspace_id,run_id,event_type,severity,message,metadata)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb) RETURNING id,metadata`,
          [d.id,d.tenantId,d.workspaceId,d.runId,d.eventType,d.severity,d.message,JSON.stringify(d.metadata)])
        assert.equal(row.metadata, d.metadata, 'PG_JSONB_STRING_ROUNDTRIP')
        return row
      },
    },
  })
}

const limits = {isolationLevel:'Serializable', maxWait:5000, timeout:5000}
function session(client) {
  // One transaction at a time per physical session. Separate clients can race.
  let tail = Promise.resolve()
  function run(fn, {isolationLevel,maxWait,timeout}) {
    assert.equal(isolationLevel, 'Serializable')
    for (const n of [maxWait,timeout]) assert.ok(Number.isSafeInteger(n) && n > 0 && n <= 60000)
    const queued = performance.now()
    const job = tail.then(async () => {
      assert.ok(performance.now()-queued < maxWait, 'PG_WAIT')
      const end = performance.now()+timeout
      let active = true
      const rows = async (sql,params) => {
        assert.ok(active && performance.now() < end, 'PG_TRANSACTION_CLOSED')
        return (await client.query(sql,params)).rows
      }
      await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE')
      try {
        await client.query('SET LOCAL ROLE qa_imob_writer')
        await client.query('SET LOCAL search_path TO public')
        await client.query("SELECT set_config('statement_timeout',$1,true), set_config('lock_timeout',$1,true)",
          [String(timeout)])
        const result = await fn(rows)
        active = false
        assert.ok(performance.now() < end, 'PG_TIMEOUT')
        const commit = await client.query('COMMIT')
        assert.equal(commit.command, 'COMMIT')
        return result
      } catch (error) {
        active = false
        await client.query('ROLLBACK')
        throw error
      }
    })
    tail = job.catch(() => {})
    return job
  }
  const db = Object.freeze({$transaction:(fn,opts=limits) => run(rows => fn(port(rows)),opts)})
  async function checkAcl() {
    const [r] = await run(rows => rows(acl),limits)
    assert.equal(r?.ok,true,'PG_LEDGER_ACL')
    // No ANALYZE and no target rows. SQLSTATE must come from PostgreSQL itself.
    for (const statement of [
      'EXPLAIN UPDATE public.guardrail_audit_ledger SET message=message WHERE false',
      'EXPLAIN DELETE FROM public.guardrail_audit_ledger WHERE false',
      'EXPLAIN UPDATE public.runs SET status=status WHERE false',
      'EXPLAIN UPDATE public.workspace_agent_assignments SET enabled=enabled WHERE false',
    ]) {
      await assert.rejects(run(rows => rows(statement),limits), {code:'42501'})
    }
    return true
  }
  return {db,checkAcl}
}

export async function makeLabDb(admin,client) {
  const a = await identity(admin)
  const pids = new Set([a.pid])
  async function newSession(raw) {
    const s = await identity(raw)
    assert.equal(s.cluster,a.cluster,'PG_WRONG_CLUSTER')
    assert.ok(!pids.has(s.pid),'PG_REUSED_SESSION')
    pids.add(s.pid)
    return session(raw)
  }
  const writer = await newSession(client)
  await admin.query('BEGIN')
  try {
    const {rows:[state]} = await admin.query(`
      SELECT NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class
        WHERE relnamespace='public'::regnamespace)
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='qa_imob_writer')
        AS empty`)
    assert.equal(state.empty,true,'PG_FIXTURE_NOT_EMPTY')
    for (const sql of setup) await admin.query(sql)
    await admin.query('COMMIT')
  } catch (error) {
    await admin.query('ROLLBACK')
    throw error
  }
  async function inventory() {
    const {rows:[state]} = await admin.query(`
      SELECT count(*)::int AS rows, count(DISTINCT event_type)::int AS streams,
        (SELECT count(*)=1 AND bool_and(id='qa-run' AND tenant_id='qa-tenant' AND
          workspace_id='qa-space' AND user_id='qa-user' AND agent='imob' AND
          assignment_id='id-imob' AND agent_version='v1' AND status='running' AND
          "finishedAt" IS NULL) FROM public.runs) AS "parentUnchanged"
        FROM public.guardrail_audit_ledger`)
    return state
  }
  return {...writer, inventory, wrap:async raw => (await newSession(raw)).db}
}
