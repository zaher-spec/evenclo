-- 051_demo_requests.sql — inbound demo requests from evenclo's own marketing site.
--
-- This is the one table in the schema that deliberately carries NO event_id and
-- no tenant_id. Everything else here belongs to a tenant; these rows belong to
-- evenclo. Someone filling in "get a demo" on evenclo.com is not a tenant yet —
-- that's the whole point of the form — so there is nothing to scope them to.
-- Read them from /admin/api (employees), never from /dashboard/api.
--
-- `lang` is not decoration. The site is bilingual and the request may come from
-- an Arabic reader; whoever picks the lead up needs to know which language to
-- reply in.
--
-- Three statuses, not a CRM. Widening to qualified/won/lost is a DROP CONSTRAINT
-- + re-add when someone actually works this queue daily.

CREATE TABLE IF NOT EXISTS demo_requests (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL,
  email        text NOT NULL,
  company      text,
  phone        text,
  message      text,
  lang         text NOT NULL DEFAULT 'en' CHECK (lang IN ('en','ar')),
  status       text NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','closed')),
  note         text,
  handled_by   uuid REFERENCES employees(id) ON DELETE SET NULL,
  handled_at   timestamptz,
  source       text,          -- 'nav' | 'footer' — which CTA converts
  ip           text,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- The dashboard's default view: everything still open, newest first. Partial,
-- because closed rows accumulate forever and are never the thing you're looking
-- at when you open the page.
CREATE INDEX IF NOT EXISTS demo_requests_open_idx
  ON demo_requests (created_at DESC) WHERE status <> 'closed';

CREATE INDEX IF NOT EXISTS demo_requests_created_idx
  ON demo_requests (created_at DESC);
