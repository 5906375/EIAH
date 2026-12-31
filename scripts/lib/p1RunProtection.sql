-- REVIEW CONTRACT ONLY. Outside migrations. No automatic application.
-- Requires a maintenance window, reconciled historic P1 rows, dedicated non-owner
-- roles and an independently authorized writer. Do not grant the worker unrestricted
-- ledger INSERT, TRUNCATE, trigger management, schema ownership or role inheritance.
-- Existing legacy adjustments and credits are outside the debit constraint.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
LOCK TABLE public.billing_ledger, public.run_state_transitions,
 public.guardrail_audit_ledger, public.run_usage_breakdowns IN ACCESS EXCLUSIVE MODE;
-- A prior debit needs a separately reviewed backfill, never silent adoption.
DO $guard$
BEGIN
 IF EXISTS (SELECT 1 FROM public.billing_ledger b JOIN public.run_state_transitions h
   ON h.run_id=b.run_id WHERE b.type='debit') THEN
   RAISE EXCEPTION 'P1 historical debit review required';
 END IF;
END; $guard$;
-- Derived marker enforced on every insert. Cannot bypass by changing request_id.
ALTER TABLE public.billing_ledger ADD COLUMN p1_debit_run text;
CREATE UNIQUE INDEX billing_one_p1_debit ON public.billing_ledger(p1_debit_run)
 WHERE p1_debit_run IS NOT NULL;
CREATE FUNCTION public.p1_check_debit() RETURNS trigger LANGUAGE plpgsql
 SET search_path=pg_catalog AS $fn$
BEGIN
 NEW.p1_debit_run:=NULL;
 IF NEW.type='debit' AND NEW.run_id IS NOT NULL AND EXISTS
   (SELECT 1 FROM public.run_state_transitions WHERE run_id=NEW.run_id) THEN
   IF NEW.workspace_id IS NULL OR NEW.amount_cents<=0 OR NEW.id !~ '^p1fx-[0-9a-f]{64}$'
     OR NEW.request_id IS DISTINCT FROM NEW.id OR NOT EXISTS (
      SELECT 1 FROM public.run_state_transitions h JOIN public.guardrail_audit_ledger a
       ON a.run_id=h.run_id AND a.tenant_id=h.tenant_id AND a.workspace_id=h.workspace_id
      WHERE h.run_id=NEW.run_id AND h.tenant_id=NEW.tenant_id AND h.workspace_id=NEW.workspace_id
       AND h.sequence=0 AND h.producer_id='eiah.p1.foundation.v1'
       AND a.id=NEW.id||'-due' AND a.event_type='run.p1.effect.v1.due'
       AND a.metadata->>'kind'='debit' AND a.metadata->>'cents'=NEW.amount_cents::text)
   THEN RAISE EXCEPTION 'P1 debit identity or obligation invalid'; END IF;
   NEW.p1_debit_run:=NEW.run_id;
 ELSIF NEW.type='debit' AND (NEW.request_id LIKE 'p1fx-%' OR NEW.id LIKE 'p1fx-%') THEN
   RAISE EXCEPTION 'P1 origin missing';
 END IF;
 RETURN NEW;
END; $fn$;
CREATE TRIGGER p1_debit_identity BEFORE INSERT ON public.billing_ledger
 FOR EACH ROW EXECUTE FUNCTION public.p1_check_debit();
CREATE FUNCTION public.p1_require_confirmation() RETURNS trigger LANGUAGE plpgsql
 SET search_path=pg_catalog AS $fn$
BEGIN
 IF NEW.p1_debit_run IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM public.guardrail_audit_ledger a JOIN public.guardrail_audit_ledger b
    ON b.run_id=a.run_id AND b.tenant_id=a.tenant_id AND b.workspace_id=a.workspace_id
   WHERE a.id=NEW.id||'-confirmed' AND a.run_id=NEW.run_id AND a.tenant_id=NEW.tenant_id
    AND a.workspace_id=NEW.workspace_id AND a.event_type='run.p1.effect.v1.confirmed'
    AND a.metadata->>'kind'='debit' AND a.metadata->>'ref'=NEW.id
    AND b.id=NEW.id||'-settlement' AND b.event_type='run.p1.settlement.v1'
    AND b.metadata->>'ref'=NEW.id AND b.metadata->>'currency'=NEW.currency
    AND b.metadata->>'cents'=NEW.amount_cents::text)
 THEN RAISE EXCEPTION 'P1 settlement incomplete'; END IF;
 RETURN NULL;
END; $fn$;
CREATE CONSTRAINT TRIGGER p1_debit_confirmation AFTER INSERT ON public.billing_ledger
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.p1_require_confirmation();
CREATE FUNCTION public.p1_protect_receipts() RETURNS trigger LANGUAGE plpgsql
 SET search_path=pg_catalog AS $fn$
BEGIN
 IF TG_OP='TRUNCATE' THEN RAISE EXCEPTION 'P1 protected table'; END IF;
 IF OLD.event_type LIKE 'run.p1.%' OR OLD.id LIKE 'p1fx-%' OR OLD.id LIKE 'p1-init-%' THEN
   RAISE EXCEPTION 'P1 receipt immutable';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF NEW.event_type LIKE 'run.p1.%' OR NEW.id LIKE 'p1fx-%' OR NEW.id LIKE 'p1-init-%' THEN
   RAISE EXCEPTION 'P1 receipt substitution';
 END IF;
 RETURN NEW;
END; $fn$;
CREATE TRIGGER p1_protect_receipt BEFORE UPDATE OR DELETE ON public.guardrail_audit_ledger
 FOR EACH ROW EXECUTE FUNCTION public.p1_protect_receipts();
CREATE TRIGGER p1_no_truncate_receipt BEFORE TRUNCATE ON public.guardrail_audit_ledger
 FOR EACH STATEMENT EXECUTE FUNCTION public.p1_protect_receipts();
CREATE TRIGGER p1_no_truncate_billing BEFORE TRUNCATE ON public.billing_ledger
 FOR EACH STATEMENT EXECUTE FUNCTION public.p1_protect_receipts();
-- Fence later measurement changes against the same Run lock. Both identities
-- matter when a row is moved. Existing terminal data is never silently recomputed.
CREATE FUNCTION public.p1_guard_meter() RETURNS trigger LANGUAGE plpgsql
 SET search_path=pg_catalog AS $fn$
DECLARE target text; before_id text; after_id text;
BEGIN
 IF TG_OP <> 'INSERT' THEN before_id:=OLD.run_id; END IF;
 IF TG_OP <> 'DELETE' THEN after_id:=NEW.run_id; END IF;
 FOR target IN SELECT DISTINCT x FROM unnest(ARRAY[before_id,after_id]) AS ids(x)
    WHERE x IS NOT NULL ORDER BY x LOOP
   IF EXISTS (SELECT 1 FROM public.run_state_transitions h WHERE h.run_id=target) THEN
     PERFORM 1 FROM public.runs r WHERE r.id=target FOR UPDATE;
     IF EXISTS (SELECT 1 FROM public.guardrail_audit_ledger a WHERE a.run_id=target
        AND a.event_type='run.p1.settlement.v1') THEN
       RAISE EXCEPTION 'P1 settlement sealed';
     END IF;
   END IF;
 END LOOP;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END; $fn$;
CREATE TRIGGER p1_freeze_meter BEFORE INSERT OR UPDATE OR DELETE ON public.run_usage_breakdowns
 FOR EACH ROW EXECUTE FUNCTION public.p1_guard_meter();
CREATE TRIGGER p1_no_truncate_meter BEFORE TRUNCATE ON public.run_usage_breakdowns
 FOR EACH STATEMENT EXECUTE FUNCTION public.p1_protect_receipts();
-- Requires existing billing UPDATE/DELETE guards. Receipt inserts require a trusted
-- writer. No operational role names or grants inferred from backup files.
REVOKE UPDATE, DELETE, TRUNCATE ON public.guardrail_audit_ledger, public.billing_ledger FROM PUBLIC;
-- This file is a proposal, not an installation script.
ROLLBACK;
