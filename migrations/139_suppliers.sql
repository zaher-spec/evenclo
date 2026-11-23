-- Vendor management (docs/ARCHITECTURE.md "Vendors"; Claude doc "Vendor
-- Management Module: Plan"). The code says supplier: "vendor" already means an
-- exhibitor picking a stand. The screens say vendors.
--
-- Shape: a tenant's suppliers and contacts serve many events. Per event, a
-- supplier is assigned (event_suppliers) with a snapshot of its module, so a
-- later change to the module never moves an event already running on it. The
-- supplier's people on that event (event_supplier_people) are the only
-- principal the vendor portal knows; a person is one contact in one role at one
-- supplier on one event.

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS suppliers_enabled boolean NOT NULL DEFAULT false;
-- A payment above this needs owner/admin; finance approves up to it. NULL = no limit.
ALTER TABLE events ADD COLUMN IF NOT EXISTS supplier_approval_limit numeric(12,2);

CREATE TABLE IF NOT EXISTS suppliers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name        text NOT NULL,
  type_key    text,
  email       text,
  phone       text,
  notes       text,
  archived_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS suppliers_tenant_idx ON suppliers(tenant_id);

CREATE TABLE IF NOT EXISTS supplier_contacts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email      text NOT NULL,
  name       text,
  phone      text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS supplier_contacts_email_idx ON supplier_contacts(tenant_id, lower(email));

-- A tenant's own modules (the builder). Built-in modules live in code
-- (supplier-modules.js); fields of a module are supplier_fields rows.
CREATE TABLE IF NOT EXISTS supplier_modules (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name       text NOT NULL,
  type_key   text,
  def        jsonb NOT NULL DEFAULT '{}'::jsonb,
  version    int NOT NULL DEFAULT 1,
  private    boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS supplier_modules_tenant_idx ON supplier_modules(tenant_id);

CREATE TABLE IF NOT EXISTS event_suppliers (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id       uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  supplier_id    uuid NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  module_name    text,
  module_ref     text,               -- 'builtin:<key>' | 'custom:<id>@<version>' | NULL (ad hoc)
  module_def     jsonb NOT NULL DEFAULT '{}'::jsonb,
  category       text,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  seat_cap       int,
  currency       text,
  quoted         numeric(12,2),
  contracted     numeric(12,2),
  change_orders  numeric(12,2) NOT NULL DEFAULT 0,
  field_values   jsonb NOT NULL DEFAULT '{}'::jsonb,
  checklist_done jsonb NOT NULL DEFAULT '{}'::jsonb,
  load_in_at     timestamptz,
  onsite_contact text,
  rating         int CHECK (rating BETWEEN 1 AND 5),
  rating_note    text,
  rated_at       timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, supplier_id)
);
CREATE INDEX IF NOT EXISTS event_suppliers_event_idx ON event_suppliers(event_id);

CREATE TABLE IF NOT EXISTS event_supplier_people (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id          uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  event_supplier_id uuid NOT NULL REFERENCES event_suppliers(id) ON DELETE CASCADE,
  contact_id        uuid NOT NULL REFERENCES supplier_contacts(id) ON DELETE CASCADE,
  role              text NOT NULL CHECK (role IN ('admin', 'finance', 'supervisor', 'crew')),
  digest            boolean NOT NULL DEFAULT false,
  invited_by_user   uuid REFERENCES users(id) ON DELETE SET NULL,
  invited_by_person uuid,
  invited_at        timestamptz,
  last_seen_at      timestamptz,
  checked_in_at     timestamptz,
  revoked_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_supplier_id, contact_id)
);
CREATE INDEX IF NOT EXISTS event_supplier_people_event_idx ON event_supplier_people(event_id);

-- Magic links (long-lived, re-clickable) and one-time codes (single use), as
-- exhibitor_tokens: only the sha256 is stored.
CREATE TABLE IF NOT EXISTS supplier_tokens (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id  uuid NOT NULL REFERENCES event_supplier_people(id) ON DELETE CASCADE,
  token_hash text NOT NULL,
  purpose    text NOT NULL CHECK (purpose IN ('link', 'otp')),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS supplier_tokens_hash_idx ON supplier_tokens(token_hash);

-- The Form Builder's "Vendor details" mode: a field belongs to a custom module
-- (copied on apply) or to one supplier on one event.
CREATE TABLE IF NOT EXISTS supplier_fields (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  module_id         uuid REFERENCES supplier_modules(id) ON DELETE CASCADE,
  field_key         text,               -- set on fields a module ships, so its readiness rules can name them
  event_supplier_id uuid REFERENCES event_suppliers(id) ON DELETE CASCADE,
  label             text NOT NULL,
  kind              text NOT NULL DEFAULT 'text',
  options           jsonb NOT NULL DEFAULT '[]'::jsonb,
  required          boolean NOT NULL DEFAULT false,
  sort_order        int NOT NULL DEFAULT 0,
  active            boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK ((module_id IS NULL) <> (event_supplier_id IS NULL))
);
CREATE INDEX IF NOT EXISTS supplier_fields_es_idx ON supplier_fields(event_supplier_id, sort_order);
CREATE INDEX IF NOT EXISTS supplier_fields_module_idx ON supplier_fields(module_id, sort_order);

CREATE TABLE IF NOT EXISTS supplier_tasks (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id          uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  event_supplier_id uuid NOT NULL REFERENCES event_suppliers(id) ON DELETE CASCADE,
  task_key          text,
  title             text NOT NULL,
  notes             text,
  owner             text NOT NULL DEFAULT 'admin' CHECK (owner IN ('organizer', 'admin', 'finance', 'supervisor', 'crew')),
  assignee_id       uuid REFERENCES event_supplier_people(id) ON DELETE SET NULL,
  due_at            timestamptz,
  status            text NOT NULL DEFAULT 'assigned'
                    CHECK (status IN ('assigned', 'accepted', 'working', 'blocked', 'done', 'rejected')),
  proof             text NOT NULL DEFAULT 'none' CHECK (proof IN ('none', 'file', 'photo')),
  depends_on        uuid REFERENCES supplier_tasks(id) ON DELETE SET NULL,
  accepted_at       timestamptz,
  done_at           timestamptz,
  signed_off_at     timestamptz,
  signed_off_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  return_note       text,
  alerted_at        timestamptz,
  reminded_at       timestamptz,
  sort_order        int NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS supplier_tasks_es_idx ON supplier_tasks(event_supplier_id, sort_order);
CREATE INDEX IF NOT EXISTS supplier_tasks_due_idx ON supplier_tasks(due_at) WHERE signed_off_at IS NULL;

CREATE TABLE IF NOT EXISTS supplier_documents (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id          uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  event_supplier_id uuid NOT NULL REFERENCES event_suppliers(id) ON DELETE CASCADE,
  doc_key           text NOT NULL,
  label             text NOT NULL,
  required          boolean NOT NULL DEFAULT true,
  expires           boolean NOT NULL DEFAULT false,
  status            text NOT NULL DEFAULT 'missing' CHECK (status IN ('missing', 'submitted', 'approved', 'rejected')),
  file_object       text,
  file_name         text,
  expires_at        date,
  note              text,
  reviewed_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at       timestamptz,
  uploaded_at       timestamptz,
  alerted_at        timestamptz,
  UNIQUE (event_supplier_id, doc_key)
);

CREATE TABLE IF NOT EXISTS supplier_requests (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id          uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  event_supplier_id uuid NOT NULL REFERENCES event_suppliers(id) ON DELETE CASCADE,
  task_id           uuid REFERENCES supplier_tasks(id) ON DELETE SET NULL,
  kind              text NOT NULL CHECK (kind IN ('change', 'extra_cost', 'extension', 'information', 'issue')),
  type_label        text,
  title             text NOT NULL,
  body              text,
  severity          text CHECK (severity IN ('low', 'medium', 'high')),
  amount            numeric(12,2),
  new_due_at        timestamptz,
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'rejected', 'needs_info')),
  raised_by_person  uuid REFERENCES event_supplier_people(id) ON DELETE SET NULL,
  raised_by_user    uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS supplier_requests_event_idx ON supplier_requests(event_id, status);

CREATE TABLE IF NOT EXISTS supplier_payments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id          uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  event_supplier_id uuid NOT NULL REFERENCES event_suppliers(id) ON DELETE CASCADE,
  milestone_key     text,
  label             text NOT NULL,
  amount            numeric(12,2) NOT NULL CHECK (amount > 0),
  vat_rate          numeric(5,2) NOT NULL DEFAULT 0,
  currency          text NOT NULL,
  status            text NOT NULL DEFAULT 'requested'
                    CHECK (status IN ('requested', 'approved', 'scheduled', 'paid', 'confirmed', 'disputed', 'rejected')),
  invoice_object    text,
  invoice_name      text,
  requested_by_person uuid REFERENCES event_supplier_people(id) ON DELETE SET NULL,
  requested_by_user uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_at       timestamptz,
  scheduled_for     date,
  paid_at           timestamptz,
  method            text,
  reference         text,
  proof_object      text,
  proof_name        text,
  confirmed_at      timestamptz,
  dispute_note      text,
  reminded_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS supplier_payments_event_idx ON supplier_payments(event_id, status);

-- Threads on a task, request or payment, never a general chat. A row with no
-- author is the system's own line in the decision log.
CREATE TABLE IF NOT EXISTS supplier_messages (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id          uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  event_supplier_id uuid NOT NULL REFERENCES event_suppliers(id) ON DELETE CASCADE,
  subject_type      text NOT NULL CHECK (subject_type IN ('task', 'request', 'payment')),
  subject_id        uuid NOT NULL,
  author_person     uuid REFERENCES event_supplier_people(id) ON DELETE SET NULL,
  author_user       uuid REFERENCES users(id) ON DELETE SET NULL,
  body              text,
  file_object       text,
  file_name         text,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS supplier_messages_subject_idx ON supplier_messages(subject_type, subject_id, created_at);
CREATE INDEX IF NOT EXISTS supplier_messages_event_idx ON supplier_messages(event_id, created_at);

CREATE TABLE IF NOT EXISTS supplier_budgets (
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  category text NOT NULL,
  amount   numeric(12,2) NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (event_id, category)
);
