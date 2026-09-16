--
-- PostgreSQL database dump
--

\restrict 8ur0NdeMKfZdVoceAfw0fSqlGI3gyVeZenhQYOTI2hy2ff4BDhR6GjdIj1G2tOp

-- Dumped from database version 16.15
-- Dumped by pg_dump version 18.4

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: btree_gist; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;


--
-- Name: EXTENSION btree_gist; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION btree_gist IS 'support for indexing common datatypes in GiST';


--
-- Name: pgcrypto; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;


--
-- Name: EXTENSION pgcrypto; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pgcrypto IS 'cryptographic functions';


--
-- Name: audit_log_immutable(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.audit_log_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$;


--
-- Name: requeue_stale_print_jobs(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.requeue_stale_print_jobs() RETURNS void
    LANGUAGE sql
    AS $$
  UPDATE badge_print_jobs SET status = 'queued', claimed_at = NULL
   WHERE status = 'printing' AND claimed_at < now() - interval '2 minutes';
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: announcements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.announcements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    title text NOT NULL,
    body text NOT NULL,
    link_path text,
    audience text DEFAULT 'all'::text NOT NULL,
    sent_at timestamp with time zone,
    push_sent integer DEFAULT 0 NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT announcements_audience_check CHECK ((audience = ANY (ARRAY['all'::text, 'attendees'::text, 'exhibitors'::text])))
);


--
-- Name: app_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_events (
    id bigint NOT NULL,
    event_id uuid NOT NULL,
    registrant_id uuid,
    principal text DEFAULT 'attendee'::text NOT NULL,
    kind text NOT NULL,
    name text NOT NULL,
    props jsonb,
    platform text,
    app_version text,
    occurred_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT app_events_kind_chk CHECK ((kind = ANY (ARRAY['screen'::text, 'action'::text, 'error'::text])))
);


--
-- Name: app_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.app_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: app_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.app_events_id_seq OWNED BY public.app_events.id;


--
-- Name: attendee_login_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.attendee_login_codes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email text NOT NULL,
    code_hash text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    event_id uuid,
    user_id uuid,
    action text NOT NULL,
    target_type text,
    target_id uuid,
    meta jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: badge_print_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.badge_print_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    registrant_id uuid NOT NULL,
    template_id uuid,
    status text DEFAULT 'queued'::text NOT NULL,
    via text,
    error text,
    requested_by uuid,
    printed_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    claimed_at timestamp with time zone,
    printed_at timestamp with time zone,
    CONSTRAINT badge_print_jobs_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'printing'::text, 'printed'::text, 'failed'::text])))
);


--
-- Name: badge_prints; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.badge_prints (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    registrant_id uuid,
    template_id uuid,
    method text NOT NULL,
    checked_in_too boolean DEFAULT false NOT NULL,
    printed_by uuid,
    printed_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: badge_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.badge_settings (
    event_id uuid NOT NULL,
    check_in_on_print boolean DEFAULT false NOT NULL,
    reprint_policy text DEFAULT 'allow'::text NOT NULL,
    dedupe_seconds integer DEFAULT 10 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: badge_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.badge_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    name text NOT NULL,
    media_type text DEFAULT 'pvc'::text NOT NULL,
    width_mm numeric(6,2) DEFAULT 86 NOT NULL,
    height_mm numeric(6,2) DEFAULT 54 NOT NULL,
    orientation text DEFAULT 'landscape'::text NOT NULL,
    bleed_mm numeric(5,2) DEFAULT 0 NOT NULL,
    safe_margin_mm numeric(5,2) DEFAULT 3 NOT NULL,
    mode text DEFAULT 'visual'::text NOT NULL,
    design_json jsonb DEFAULT '{"elements": []}'::jsonb NOT NULL,
    html text,
    background text DEFAULT '#ffffff'::text NOT NULL,
    is_default boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    kind text DEFAULT 'badge'::text NOT NULL,
    requires_survey_id uuid,
    published boolean DEFAULT true NOT NULL,
    requires_checkin boolean DEFAULT false NOT NULL
);


--
-- Name: check_in_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.check_in_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    registrant_id uuid NOT NULL,
    scanned_by uuid,
    method text DEFAULT 'qr'::text NOT NULL,
    checked_in_at timestamp with time zone DEFAULT now() NOT NULL,
    gate text
);


--
-- Name: checkin_scans; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checkin_scans (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    registrant_id uuid NOT NULL,
    action text NOT NULL,
    method text DEFAULT 'scan'::text NOT NULL,
    scanned_by uuid,
    gate text,
    scanned_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: communications_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.communications_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    registrant_id uuid,
    template text NOT NULL,
    subject text,
    status text NOT NULL,
    error text,
    sent_by uuid,
    sent_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: conflicts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.conflicts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    submission_id uuid NOT NULL,
    reviewer_id uuid NOT NULL,
    source text NOT NULL,
    detail jsonb,
    status text DEFAULT 'open'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved_by uuid,
    resolved_at timestamp with time zone,
    CONSTRAINT conflicts_status_chk CHECK ((status = ANY (ARRAY['open'::text, 'cleared'::text, 'enforced'::text])))
);


--
-- Name: connection_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.connection_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    connection_id uuid NOT NULL,
    sender_id uuid NOT NULL,
    body text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: connections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.connections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    from_registrant_id uuid NOT NULL,
    to_registrant_id uuid NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    responded_at timestamp with time zone,
    last_message_at timestamp with time zone,
    CONSTRAINT connections_check CHECK ((from_registrant_id <> to_registrant_id))
);


--
-- Name: decisions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.decisions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    submission_id uuid NOT NULL,
    round integer DEFAULT 1 NOT NULL,
    outcome text NOT NULL,
    presentation_format text,
    decided_by uuid,
    decided_at timestamp with time zone DEFAULT now() NOT NULL,
    letter_subject text,
    letter_body text,
    notified_at timestamp with time zone,
    author_response text DEFAULT 'pending'::text NOT NULL,
    author_responded_at timestamp with time zone,
    author_decline_reason text,
    CONSTRAINT decisions_outcome_chk CHECK ((outcome = ANY (ARRAY['accept'::text, 'revise'::text, 'reject'::text, 'withdraw'::text]))),
    CONSTRAINT decisions_response_chk CHECK ((author_response = ANY (ARRAY['pending'::text, 'accepted'::text, 'declined'::text, 'no_show'::text])))
);


--
-- Name: demo_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.demo_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    company text,
    phone text,
    message text,
    lang text DEFAULT 'en'::text NOT NULL,
    status text DEFAULT 'new'::text NOT NULL,
    note text,
    handled_by uuid,
    handled_at timestamp with time zone,
    source text,
    ip text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT demo_requests_lang_check CHECK ((lang = ANY (ARRAY['en'::text, 'ar'::text]))),
    CONSTRAINT demo_requests_status_check CHECK ((status = ANY (ARRAY['new'::text, 'contacted'::text, 'closed'::text])))
);


--
-- Name: device_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.device_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    registrant_id uuid,
    exhibitor_user_id uuid,
    token text NOT NULL,
    platform text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT device_tokens_check CHECK ((num_nonnulls(registrant_id, exhibitor_user_id) = 1))
);


--
-- Name: discount_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.discount_codes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    code text NOT NULL,
    kind text DEFAULT 'percent'::text NOT NULL,
    value numeric(12,2) NOT NULL,
    max_redemptions integer,
    redeemed_count integer DEFAULT 0 NOT NULL,
    min_subtotal numeric(12,2),
    starts_at timestamp with time zone,
    ends_at timestamp with time zone,
    active boolean DEFAULT true NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: discount_redemptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.discount_redemptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code_id uuid NOT NULL,
    order_id uuid,
    event_id uuid,
    amount numeric(12,2) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: email_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    key text,
    name text NOT NULL,
    subject text NOT NULL,
    body_html text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    lang text DEFAULT 'en'::text NOT NULL
);


--
-- Name: employees; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.employees (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email text NOT NULL,
    password_hash text NOT NULL,
    first_name text NOT NULL,
    last_name text NOT NULL,
    role text DEFAULT 'staff'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    is_active boolean DEFAULT true NOT NULL
);


--
-- Name: event_attendee_types; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_attendee_types (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    name text NOT NULL,
    description text,
    color text DEFAULT '#6c47ff'::text NOT NULL,
    price numeric(10,2),
    early_price numeric(10,2),
    early_cutoff timestamp with time zone,
    capacity integer,
    requires_approval boolean DEFAULT false NOT NULL,
    is_default boolean DEFAULT false NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    badge_template_id uuid,
    confirmation_template_id uuid,
    i18n jsonb,
    is_exhibitor boolean DEFAULT false NOT NULL
);


--
-- Name: event_booth_units; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_booth_units (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    event_package_id uuid,
    hall_id uuid,
    code text NOT NULL,
    status text DEFAULT 'available'::text NOT NULL,
    price_override numeric(12,2),
    geometry jsonb,
    reserved_until timestamp with time zone,
    notes text,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    specs jsonb DEFAULT '[]'::jsonb NOT NULL,
    CONSTRAINT event_booth_units_price_check CHECK (((price_override IS NULL) OR (price_override >= (0)::numeric))),
    CONSTRAINT event_booth_units_status_check CHECK ((status = ANY (ARRAY['available'::text, 'held'::text, 'pending_approval'::text, 'awaiting_payment'::text, 'sold'::text, 'blocked'::text])))
);


--
-- Name: event_enabled_providers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_enabled_providers (
    event_id uuid NOT NULL,
    provider_id uuid NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL
);


--
-- Name: event_form_steps; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_form_steps (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    title text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    i18n jsonb
);


--
-- Name: event_interests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_interests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    label text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: event_invitations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_invitations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    full_name text,
    email text NOT NULL,
    phone text,
    token text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    channel text,
    sent_at timestamp with time zone,
    responded_at timestamp with time zone,
    registrant_id uuid,
    error text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: event_package_phases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_package_phases (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_package_id uuid NOT NULL,
    name text NOT NULL,
    price numeric(12,2) NOT NULL,
    starts_at timestamp with time zone,
    ends_at timestamp with time zone,
    sort_order integer DEFAULT 0 NOT NULL,
    CONSTRAINT event_package_phases_price_check CHECK ((price >= (0)::numeric))
);


--
-- Name: event_packages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_packages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    package_id uuid NOT NULL,
    price numeric(12,2) DEFAULT 0 NOT NULL,
    currency text DEFAULT 'EGP'::text NOT NULL,
    sales_mode text DEFAULT 'approval_first'::text NOT NULL,
    sales_start timestamp with time zone,
    sales_end timestamp with time zone,
    visible boolean DEFAULT true NOT NULL,
    disabled boolean DEFAULT false NOT NULL,
    quantity_limit integer,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT event_packages_price_check CHECK ((price >= (0)::numeric)),
    CONSTRAINT event_packages_sales_mode_check CHECK ((sales_mode = ANY (ARRAY['instant'::text, 'approval_first'::text, 'bank_transfer'::text])))
);


--
-- Name: event_pages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_pages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    slug text NOT NULL,
    title text NOT NULL,
    is_homepage boolean DEFAULT false NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    meta_title text,
    meta_description text,
    og_image_url text,
    published_snapshot jsonb,
    published_at timestamp with time zone,
    snapshot_version smallint
);


--
-- Name: event_payment_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_payment_settings (
    event_id uuid NOT NULL,
    currency text DEFAULT 'EGP'::text NOT NULL,
    tax_enabled boolean DEFAULT false NOT NULL,
    tax_name text DEFAULT 'VAT'::text NOT NULL,
    tax_rate numeric(6,3) DEFAULT 0 NOT NULL,
    tax_inclusive boolean DEFAULT false NOT NULL,
    invoice_prefix text DEFAULT 'INV-'::text NOT NULL,
    invoice_next_seq integer DEFAULT 1 NOT NULL,
    invoice_custom_html text,
    ticket_step_position text DEFAULT 'before'::text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: event_promo_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_promo_codes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    code text NOT NULL,
    discount_type text DEFAULT 'percent'::text NOT NULL,
    discount_value numeric(10,2) NOT NULL,
    usage_limit integer,
    usage_count integer DEFAULT 0 NOT NULL,
    expires_at timestamp with time zone,
    attendee_type_ids uuid[],
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: event_real_estate_projects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_real_estate_projects (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    project_id uuid NOT NULL,
    visible boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL
);


--
-- Name: event_registration_fields; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_registration_fields (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    step_id uuid,
    label text NOT NULL,
    field_type text DEFAULT 'text'::text NOT NULL,
    required boolean DEFAULT false NOT NULL,
    placeholder text,
    helper_text text,
    options jsonb,
    validation jsonb,
    logic_rules jsonb DEFAULT '[]'::jsonb NOT NULL,
    visible_options jsonb DEFAULT '[]'::jsonb NOT NULL,
    attendee_type_ids uuid[],
    is_built_in boolean DEFAULT false NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    field_key text,
    i18n jsonb,
    attendee_editable boolean DEFAULT false NOT NULL,
    width smallint DEFAULT 12 NOT NULL,
    group_style jsonb,
    CONSTRAINT event_registration_fields_field_key_check CHECK (((field_key IS NULL) OR (field_key = ANY (ARRAY['full_name'::text, 'email'::text, 'phone'::text])))),
    CONSTRAINT event_registration_fields_width_ck CHECK ((width = ANY (ARRAY[12, 6, 4, 3])))
);


--
-- Name: event_seat_holds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_seat_holds (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    attendee_type_id uuid NOT NULL,
    session_token text NOT NULL,
    expires_at timestamp with time zone NOT NULL
);


--
-- Name: event_sections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_sections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    page_id uuid NOT NULL,
    type text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    content jsonb DEFAULT '{}'::jsonb NOT NULL,
    override_html text,
    override_css text,
    override_js text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    visible boolean DEFAULT true NOT NULL,
    revision_history jsonb DEFAULT '[]'::jsonb NOT NULL,
    bg_override jsonb,
    settings jsonb DEFAULT '{}'::jsonb NOT NULL
);


--
-- Name: events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    title text NOT NULL,
    slug text NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    starts_at timestamp with time zone,
    ends_at timestamp with time zone,
    timezone text DEFAULT 'UTC'::text NOT NULL,
    venue_name text,
    venue_city text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    landing_page jsonb DEFAULT '{"js": "", "css": "", "html": "", "mode": "advanced", "unlayer_design": null}'::jsonb NOT NULL,
    logo_url text,
    primary_color text DEFAULT '#624185'::text NOT NULL,
    accent_color text DEFAULT '#FFA345'::text NOT NULL,
    venue_address text,
    font_family text DEFAULT 'Inter'::text,
    bg_color text DEFAULT '#0f0a1a'::text,
    text_color text DEFAULT '#ffffff'::text,
    surface_color text DEFAULT '#1a1030'::text,
    description text,
    locale text DEFAULT 'en'::text NOT NULL,
    rtl boolean DEFAULT false NOT NULL,
    form_mode text DEFAULT 'single'::text NOT NULL,
    form_submit_label text DEFAULT 'Register'::text NOT NULL,
    form_success_url text,
    form_success_msg text,
    allow_reentry boolean DEFAULT true NOT NULL,
    whatsapp_enabled boolean DEFAULT false NOT NULL,
    whatsapp_number_id text,
    invitation_mode text DEFAULT 'auto_confirm'::text NOT NULL,
    floorplan_public boolean DEFAULT false NOT NULL,
    floorplan_in_apply boolean DEFAULT false NOT NULL,
    arabic_enabled boolean DEFAULT true NOT NULL,
    seating_public boolean DEFAULT false NOT NULL,
    seating_public_mode text DEFAULT 'lookup'::text NOT NULL,
    meetings_enabled boolean DEFAULT false NOT NULL,
    meetings_allow_a2a boolean DEFAULT true NOT NULL,
    meetings_allow_a2x boolean DEFAULT true NOT NULL,
    meetings_allow_x2x boolean DEFAULT true NOT NULL,
    meetings_slot_minutes integer DEFAULT 30 NOT NULL,
    meetings_force_slot_minutes boolean DEFAULT false NOT NULL,
    meetings_exhibitor_approval boolean DEFAULT true NOT NULL,
    meetings_day_start time without time zone DEFAULT '09:00:00'::time without time zone NOT NULL,
    meetings_day_end time without time zone DEFAULT '17:00:00'::time without time zone NOT NULL,
    exhibitor_signin_mode text DEFAULT 'password'::text NOT NULL,
    app_show_exhibitors boolean DEFAULT true NOT NULL,
    app_show_sessions boolean DEFAULT true NOT NULL,
    app_show_speakers boolean DEFAULT true NOT NULL,
    app_show_sponsors boolean DEFAULT true NOT NULL,
    theme jsonb,
    floorplan_3d boolean DEFAULT false NOT NULL,
    networking_enabled boolean DEFAULT false NOT NULL,
    match_weights jsonb,
    gamification_enabled boolean DEFAULT false NOT NULL,
    point_values jsonb,
    app_modules jsonb,
    app_splash_url text,
    support_phone text,
    support_email text,
    venue_map_public boolean DEFAULT false NOT NULL,
    match_ai_rerank boolean DEFAULT false NOT NULL,
    CONSTRAINT events_exhibitor_signin_mode_chk CHECK ((exhibitor_signin_mode = ANY (ARRAY['password'::text, 'otp'::text]))),
    CONSTRAINT events_meetings_slot_minutes_check CHECK (((meetings_slot_minutes >= 5) AND (meetings_slot_minutes <= 480)))
);


--
-- Name: COLUMN events.app_modules; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.events.app_modules IS 'Per-event attendee-app overrides, keyed by app-modules.js#APP_MODULES key: {"<key>":{"on":false,"label":"Connect"}}. Only ever narrows the derived feature flags.';


--
-- Name: COLUMN events.support_phone; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.events.support_phone IS 'The desk. Handed to the phone dialer by the attendee app; never called by the server.';


--
-- Name: COLUMN events.support_email; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.events.support_email IS 'Where an attendee''s problem should land. Handed to the mail client, not an inbox we run.';


--
-- Name: exhibit_packages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.exhibit_packages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    kind text DEFAULT 'booth'::text NOT NULL,
    description text,
    is_active boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT exhibit_packages_kind_check CHECK ((kind = ANY (ARRAY['booth'::text, 'sponsorship'::text, 'bundle'::text])))
);


--
-- Name: exhibitor_entitlements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.exhibitor_entitlements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    exhibitor_package_id uuid NOT NULL,
    kind text NOT NULL,
    quantity integer DEFAULT 1 NOT NULL,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    owner_user_id uuid,
    fulfilled_at timestamp with time zone,
    fulfilled_by uuid,
    note text,
    CONSTRAINT exhibitor_entitlements_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'fulfilled'::text, 'waived'::text])))
);


--
-- Name: exhibitor_form_fields; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.exhibitor_form_fields (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    label text NOT NULL,
    kind text DEFAULT 'text'::text NOT NULL,
    options jsonb DEFAULT '[]'::jsonb NOT NULL,
    required boolean DEFAULT false NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    i18n jsonb
);


--
-- Name: exhibitor_interests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.exhibitor_interests (
    exhibitor_id uuid NOT NULL,
    interest_id uuid NOT NULL,
    source text DEFAULT 'picked'::text NOT NULL
);


--
-- Name: exhibitor_order_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.exhibitor_order_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    order_id uuid NOT NULL,
    product_id uuid,
    product_name text NOT NULL,
    sku text,
    unit_price numeric(12,2) NOT NULL,
    quantity integer NOT NULL,
    line_total numeric(12,2) NOT NULL
);


--
-- Name: exhibitor_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.exhibitor_orders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    exhibitor_id uuid NOT NULL,
    event_id uuid NOT NULL,
    registrant_id uuid,
    buyer_name text,
    buyer_email text,
    buyer_phone text,
    status text DEFAULT 'pending'::text NOT NULL,
    currency text NOT NULL,
    subtotal numeric(12,2) DEFAULT 0 NOT NULL,
    total numeric(12,2) NOT NULL,
    reference text NOT NULL,
    provider text,
    provider_id uuid,
    provider_ref text,
    provider_payment_id text,
    settled_by text,
    paid_at timestamp with time zone,
    refunded_amount numeric(12,2) DEFAULT 0 NOT NULL,
    refunded_at timestamp with time zone,
    note text,
    error_message text,
    hold_expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: exhibitor_packages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.exhibitor_packages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    exhibitor_id uuid NOT NULL,
    event_package_id uuid NOT NULL,
    order_id uuid,
    event_booth_unit_id uuid,
    status text DEFAULT 'pending'::text NOT NULL,
    acquisition text DEFAULT 'paid'::text NOT NULL,
    granted_by uuid,
    grant_reason text,
    list_price numeric(12,2),
    charged_price numeric(12,2),
    currency text,
    terms_accepted_at timestamp with time zone,
    terms_version text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    stand_config jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT exhibitor_packages_acquisition_check CHECK ((acquisition = ANY (ARRAY['paid'::text, 'comp'::text, 'barter'::text, 'approved'::text]))),
    CONSTRAINT exhibitor_packages_comp_check CHECK (((acquisition = 'paid'::text) OR ((order_id IS NULL) AND (granted_by IS NOT NULL)) OR (acquisition = 'approved'::text))),
    CONSTRAINT exhibitor_packages_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'awaiting_payment'::text, 'confirmed'::text, 'cancelled'::text])))
);


--
-- Name: exhibitor_products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.exhibitor_products (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    exhibitor_id uuid NOT NULL,
    event_id uuid NOT NULL,
    name text NOT NULL,
    sku text,
    description text,
    price numeric(12,2),
    currency text,
    image_url text,
    active boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: exhibitor_submissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.exhibitor_submissions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    task_id uuid NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    value jsonb,
    file_object text,
    file_name text,
    file_meta jsonb,
    status text DEFAULT 'submitted'::text NOT NULL,
    reviewer_note text,
    reviewed_by uuid,
    submitted_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT exhibitor_submissions_status_check CHECK ((status = ANY (ARRAY['submitted'::text, 'approved'::text, 'rejected'::text])))
);


--
-- Name: exhibitor_tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.exhibitor_tasks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    exhibitor_id uuid NOT NULL,
    requirement_key text NOT NULL,
    source_package_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    due_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    reminded_at timestamp with time zone,
    CONSTRAINT exhibitor_tasks_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'submitted'::text, 'approved'::text, 'rejected'::text])))
);


--
-- Name: exhibitor_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.exhibitor_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    exhibitor_user_id uuid NOT NULL,
    token_hash text NOT NULL,
    purpose text DEFAULT 'login'::text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT exhibitor_tokens_purpose_check CHECK ((purpose = ANY (ARRAY['login'::text, 'set_password'::text, 'otp'::text, 'payment'::text])))
);


--
-- Name: exhibitor_users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.exhibitor_users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    exhibitor_id uuid NOT NULL,
    email text NOT NULL,
    name text,
    role text DEFAULT 'contact'::text NOT NULL,
    last_login_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    password_hash text,
    password_set_at timestamp with time zone,
    CONSTRAINT exhibitor_users_role_check CHECK ((role = ANY (ARRAY['primary'::text, 'staff'::text])))
);


--
-- Name: exhibitors; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.exhibitors (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    tenant_company_id uuid,
    company_name text NOT NULL,
    company_tax_id text,
    commercial_register text,
    status text DEFAULT 'active'::text NOT NULL,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    lead_capture_link_sent_at timestamp with time zone,
    logo_url text,
    description text,
    links jsonb DEFAULT '[]'::jsonb NOT NULL,
    handouts jsonb DEFAULT '[]'::jsonb NOT NULL,
    meeting_slot_minutes integer,
    meetings_opt_out boolean DEFAULT false NOT NULL,
    lead_webhook_url text,
    tagged_hash text,
    CONSTRAINT exhibitors_meeting_slot_minutes_check CHECK (((meeting_slot_minutes IS NULL) OR ((meeting_slot_minutes >= 5) AND (meeting_slot_minutes <= 480)))),
    CONSTRAINT exhibitors_status_check CHECK ((status = ANY (ARRAY['active'::text, 'cancelled'::text])))
);


--
-- Name: import_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.import_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    filename text,
    created_count integer DEFAULT 0 NOT NULL,
    updated_count integer DEFAULT 0 NOT NULL,
    skipped_count integer DEFAULT 0 NOT NULL,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    reverted_at timestamp with time zone
);


--
-- Name: judge_scores; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.judge_scores (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    judging_slot_id uuid NOT NULL,
    reviewer_id uuid NOT NULL,
    scores jsonb DEFAULT '{}'::jsonb NOT NULL,
    weighted_total numeric(6,3),
    comments text,
    submitted_at timestamp with time zone,
    scored_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: judging_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.judging_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    call_id uuid NOT NULL,
    session_id uuid,
    name text NOT NULL,
    competition_day integer DEFAULT 1 NOT NULL,
    scheduled_at timestamp with time zone,
    presentation_minutes integer DEFAULT 12 NOT NULL,
    discussion_minutes integer DEFAULT 3 NOT NULL,
    prize_count integer,
    prize_amount numeric(12,2),
    prize_currency text,
    scores_visible_to_judges boolean DEFAULT false NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT judging_sessions_status_chk CHECK ((status = ANY (ARRAY['draft'::text, 'live'::text, 'closed'::text])))
);


--
-- Name: judging_slots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.judging_slots (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    judging_session_id uuid NOT NULL,
    submission_id uuid NOT NULL,
    slot_order integer DEFAULT 0 NOT NULL,
    started_at timestamp with time zone,
    ended_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: lead_answers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lead_answers (
    lead_id uuid NOT NULL,
    qualifier_id uuid NOT NULL,
    value jsonb
);


--
-- Name: lead_capture_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lead_capture_settings (
    event_id uuid NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    share_fields jsonb,
    consent_note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: lead_qualifiers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lead_qualifiers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    exhibitor_id uuid,
    label text NOT NULL,
    kind text DEFAULT 'select'::text NOT NULL,
    options jsonb DEFAULT '[]'::jsonb NOT NULL,
    required boolean DEFAULT false NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    i18n jsonb
);


--
-- Name: leads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.leads (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    exhibitor_id uuid NOT NULL,
    registrant_id uuid NOT NULL,
    captured_by uuid,
    rating smallint DEFAULT 0 NOT NULL,
    temperature text,
    notes text,
    contact_snapshot jsonb DEFAULT '{}'::jsonb NOT NULL,
    client_ref text,
    captured_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    product_id uuid
);


--
-- Name: meeting_availability; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.meeting_availability (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    registrant_id uuid,
    exhibitor_id uuid,
    starts_at timestamp with time zone NOT NULL,
    ends_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT meeting_availability_check CHECK ((num_nonnulls(registrant_id, exhibitor_id) = 1)),
    CONSTRAINT meeting_availability_check1 CHECK ((ends_at > starts_at))
);


--
-- Name: meetings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.meetings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    from_registrant_id uuid,
    from_exhibitor_id uuid,
    to_registrant_id uuid,
    to_exhibitor_id uuid,
    starts_at timestamp with time zone NOT NULL,
    ends_at timestamp with time zone NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    location text,
    location_ref jsonb,
    note text,
    response_note text,
    proposed_starts_at timestamp with time zone,
    proposed_ends_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT meetings_check CHECK ((num_nonnulls(from_registrant_id, from_exhibitor_id) = 1)),
    CONSTRAINT meetings_check1 CHECK ((num_nonnulls(to_registrant_id, to_exhibitor_id) = 1)),
    CONSTRAINT meetings_check2 CHECK ((ends_at > starts_at)),
    CONSTRAINT meetings_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'confirmed'::text, 'proposed'::text, 'declined'::text, 'cancelled'::text])))
);


--
-- Name: meta_ads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.meta_ads (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    remote_id text NOT NULL,
    adset_id uuid,
    adset_remote_id text,
    creative_id uuid,
    creative_remote_id text,
    name text,
    status text,
    effective_status text,
    review_feedback_json jsonb,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: meta_adsets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.meta_adsets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    remote_id text NOT NULL,
    campaign_id uuid,
    campaign_remote_id text,
    name text,
    optimization_goal text,
    billing_event text,
    bid_strategy text,
    daily_budget bigint,
    lifetime_budget bigint,
    start_time timestamp with time zone,
    end_time timestamp with time zone,
    targeting_json jsonb,
    status text,
    effective_status text,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: meta_campaigns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.meta_campaigns (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    remote_id text NOT NULL,
    name text,
    objective text,
    buying_type text,
    special_ad_categories jsonb,
    daily_budget bigint,
    lifetime_budget bigint,
    status text,
    effective_status text,
    created_remote_at timestamp with time zone,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: meta_connections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.meta_connections (
    tenant_id uuid NOT NULL,
    business_id text,
    ad_account_id text,
    page_id text,
    ig_user_id text,
    system_user_id text,
    token_secret text,
    token_type text,
    scopes jsonb DEFAULT '[]'::jsonb NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    expires_at timestamp with time zone,
    connected_by uuid,
    connected_at timestamp with time zone DEFAULT now() NOT NULL,
    last_validated_at timestamp with time zone,
    error_detail text
);


--
-- Name: meta_creatives; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.meta_creatives (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    remote_id text NOT NULL,
    name text,
    page_id text,
    ig_user_id text,
    object_story_spec_json jsonb,
    image_hash text,
    image_url text,
    video_id text,
    thumbnail_url text,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: meta_insights_cache; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.meta_insights_cache (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    object_level text NOT NULL,
    object_remote_id text NOT NULL,
    range_key text NOT NULL,
    metrics_json jsonb,
    fetched_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: meta_sync_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.meta_sync_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    action text NOT NULL,
    detail jsonb,
    error_code text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: order_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    order_id uuid NOT NULL,
    ticket_id uuid,
    ticket_name text,
    unit_price numeric(12,2) NOT NULL,
    quantity integer DEFAULT 1 NOT NULL,
    line_total numeric(12,2) NOT NULL,
    item_type text DEFAULT 'ticket'::text NOT NULL,
    event_package_id uuid,
    event_booth_unit_id uuid,
    CONSTRAINT order_items_item_type_check CHECK ((item_type = ANY (ARRAY['ticket'::text, 'package'::text]))),
    CONSTRAINT order_items_target_check CHECK ((((item_type = 'ticket'::text) AND (ticket_id IS NOT NULL)) OR ((item_type = 'package'::text) AND (event_package_id IS NOT NULL))))
);


--
-- Name: orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.orders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    registrant_id uuid,
    buyer_name text,
    buyer_email text,
    status text DEFAULT 'pending'::text NOT NULL,
    currency text NOT NULL,
    subtotal numeric(12,2) DEFAULT 0 NOT NULL,
    tax_amount numeric(12,2) DEFAULT 0 NOT NULL,
    total numeric(12,2) DEFAULT 0 NOT NULL,
    provider text,
    provider_id uuid,
    provider_ref text,
    provider_payment_id text,
    idempotency_key text,
    invoice_number text,
    hold_expires_at timestamp with time zone,
    error_message text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    exhibitor_id uuid,
    payment_reference text,
    discount_code_id uuid,
    discount_amount numeric(12,2) DEFAULT 0 NOT NULL,
    refunded_amount numeric(12,2) DEFAULT 0 NOT NULL,
    submission_id uuid
);


--
-- Name: package_applications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.package_applications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    exhibitor_id uuid,
    event_package_id uuid NOT NULL,
    preferred_unit_ids uuid[],
    company_name text NOT NULL,
    contact_name text,
    contact_email text NOT NULL,
    contact_phone text,
    form_response jsonb DEFAULT '{}'::jsonb NOT NULL,
    status text DEFAULT 'submitted'::text NOT NULL,
    reviewed_by uuid,
    reviewed_at timestamp with time zone,
    review_note text,
    payment_deadline_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT package_applications_status_check CHECK ((status = ANY (ARRAY['submitted'::text, 'approved'::text, 'rejected'::text, 'withdrawn'::text, 'expired'::text])))
);


--
-- Name: package_entitlements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.package_entitlements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    package_id uuid NOT NULL,
    kind text NOT NULL,
    quantity integer DEFAULT 1 NOT NULL,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT package_entitlements_kind_check CHECK ((kind = ANY (ARRAY['booth_space'::text, 'staff_badges'::text, 'logo_placement'::text, 'session_slot'::text, 'attendee_passes'::text, 'lead_retrieval'::text, 'ad_placement'::text, 'bag_insert'::text]))),
    CONSTRAINT package_entitlements_quantity_check CHECK ((quantity > 0))
);


--
-- Name: package_requirements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.package_requirements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    package_id uuid NOT NULL,
    key text NOT NULL,
    kind text NOT NULL,
    label text NOT NULL,
    helper_text text,
    spec jsonb DEFAULT '{}'::jsonb NOT NULL,
    required boolean DEFAULT true NOT NULL,
    due_offset_days integer,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT package_requirements_key_check CHECK ((key ~ '^[a-z0-9_]{1,64}$'::text)),
    CONSTRAINT package_requirements_kind_check CHECK ((kind = ANY (ARRAY['graphic_print'::text, 'graphic_digital'::text, 'video'::text, 'logo'::text, 'document'::text, 'text'::text, 'contact'::text, 'badges'::text, 'url'::text, 'acknowledgement'::text])))
);


--
-- Name: page_views; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.page_views (
    id bigint NOT NULL,
    event_id uuid NOT NULL,
    page_slug text DEFAULT ''::text NOT NULL,
    referrer text,
    utm_source text,
    utm_medium text,
    utm_campaign text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: page_views_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.page_views ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.page_views_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: password_reset_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.password_reset_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    token_hash text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: payment_proofs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.payment_proofs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    order_id uuid NOT NULL,
    uploaded_by uuid,
    file_object text,
    file_name text,
    amount_claimed numeric(12,2),
    transfer_date date,
    reference text,
    note text,
    status text DEFAULT 'submitted'::text NOT NULL,
    reviewed_by uuid,
    reviewed_at timestamp with time zone,
    review_note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT payment_proofs_status_check CHECK ((status = ANY (ARRAY['submitted'::text, 'accepted'::text, 'rejected'::text])))
);


--
-- Name: rate_limit_counters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rate_limit_counters (
    bucket text NOT NULL,
    window_start timestamp with time zone DEFAULT now() NOT NULL,
    count integer DEFAULT 0 NOT NULL
);


--
-- Name: real_estate_projects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.real_estate_projects (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    description text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    currency text DEFAULT 'EGP'::text NOT NULL,
    panel_template text,
    payment_terms jsonb DEFAULT '[]'::jsonb NOT NULL
);


--
-- Name: real_estate_scenes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.real_estate_scenes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    name text NOT NULL,
    slug text NOT NULL,
    kind text,
    is_entry boolean DEFAULT false NOT NULL,
    model_url text,
    model_meta jsonb DEFAULT '{}'::jsonb NOT NULL,
    stops jsonb DEFAULT '[]'::jsonb NOT NULL,
    hotspots jsonb DEFAULT '[]'::jsonb NOT NULL,
    specs jsonb DEFAULT '[]'::jsonb NOT NULL,
    content jsonb DEFAULT '{}'::jsonb NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: real_estate_units; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.real_estate_units (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    project_id uuid NOT NULL,
    unit_code text NOT NULL,
    building text,
    floor text,
    price numeric,
    currency text DEFAULT 'USD'::text NOT NULL,
    status text DEFAULT 'available'::text NOT NULL,
    specs_override jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    scene_id uuid,
    CONSTRAINT real_estate_units_status_check CHECK ((status = ANY (ARRAY['available'::text, 'reserved'::text, 'sold'::text])))
);


--
-- Name: refunds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.refunds (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    order_id uuid NOT NULL,
    event_id uuid NOT NULL,
    amount numeric(12,2) NOT NULL,
    currency text,
    reason text,
    status text DEFAULT 'succeeded'::text NOT NULL,
    provider text,
    provider_refund_id text,
    error text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: registrant_interests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.registrant_interests (
    registrant_id uuid NOT NULL,
    interest_id uuid NOT NULL,
    source text DEFAULT 'picked'::text NOT NULL
);


--
-- Name: registrants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.registrants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    email text NOT NULL,
    full_name text NOT NULL,
    ticket_type text DEFAULT 'general'::text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    qr_code text DEFAULT (gen_random_uuid())::text NOT NULL,
    registered_at timestamp with time zone DEFAULT now() NOT NULL,
    attendee_type_id uuid,
    payment_status text DEFAULT 'free'::text NOT NULL,
    stripe_payment_id text,
    amount_paid numeric(10,2),
    promo_code_id uuid,
    checked_in_at timestamp with time zone,
    ip_address inet,
    consent_log jsonb DEFAULT '[]'::jsonb NOT NULL,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    notes text,
    badge_printed_at timestamp with time zone,
    checked_out_at timestamp with time zone,
    phone text,
    whatsapp_opt_in boolean DEFAULT false NOT NULL,
    order_id uuid,
    ticket_id uuid,
    exhibitor_id uuid,
    lead_opt_out boolean DEFAULT false NOT NULL,
    photo_url text,
    lang text DEFAULT 'en'::text NOT NULL,
    meeting_slot_minutes integer,
    meetings_opt_out boolean DEFAULT false NOT NULL,
    sessions_revoked_at timestamp with time zone,
    networking_opt_out boolean DEFAULT false NOT NULL,
    headline text,
    tagged_hash text,
    group_leader_id uuid,
    CONSTRAINT registrants_meeting_slot_minutes_check CHECK (((meeting_slot_minutes IS NULL) OR ((meeting_slot_minutes >= 5) AND (meeting_slot_minutes <= 480))))
);


--
-- Name: registration_responses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.registration_responses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    registrant_id uuid NOT NULL,
    field_id uuid NOT NULL,
    value text,
    file_url text
);


--
-- Name: review_assignments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.review_assignments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    submission_id uuid NOT NULL,
    reviewer_id uuid NOT NULL,
    round integer DEFAULT 1 NOT NULL,
    status text DEFAULT 'assigned'::text NOT NULL,
    assigned_at timestamp with time zone DEFAULT now() NOT NULL,
    due_at timestamp with time zone,
    responded_at timestamp with time zone,
    declined_reason text,
    reminded_at timestamp with time zone,
    reminder_count integer DEFAULT 0 NOT NULL,
    CONSTRAINT review_assignments_status_chk CHECK ((status = ANY (ARRAY['assigned'::text, 'accepted'::text, 'declined'::text, 'completed'::text, 'expired'::text])))
);


--
-- Name: reviewers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reviewers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    event_id uuid NOT NULL,
    email text NOT NULL,
    full_name text,
    affiliation text,
    country text,
    preferred_language text DEFAULT 'en'::text NOT NULL,
    expertise_tags text[] DEFAULT '{}'::text[] NOT NULL,
    track_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    max_load integer DEFAULT 20 NOT NULL,
    is_judge boolean DEFAULT false NOT NULL,
    portal_token_hash text,
    portal_token_expires_at timestamp with time zone,
    login_code_hash text,
    login_code_expires_at timestamp with time zone,
    login_code_sent_at timestamp with time zone,
    status text DEFAULT 'invited'::text NOT NULL,
    invited_at timestamp with time zone,
    last_seen_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT reviewers_status_chk CHECK ((status = ANY (ARRAY['invited'::text, 'active'::text, 'declined'::text, 'disabled'::text])))
);


--
-- Name: reviews; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reviews (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    assignment_id uuid NOT NULL,
    scores jsonb DEFAULT '{}'::jsonb NOT NULL,
    weighted_total numeric(6,3),
    normalized_total numeric(6,3),
    recommendation text,
    comments_to_author text,
    comments_to_chair text,
    confidence integer,
    submitted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT reviews_recommendation_chk CHECK (((recommendation IS NULL) OR (recommendation = ANY (ARRAY['accept_oral'::text, 'accept_poster'::text, 'accept_pub'::text, 'revise'::text, 'reject'::text]))))
);


--
-- Name: rubric_criteria; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rubric_criteria (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rubric_id uuid NOT NULL,
    label text NOT NULL,
    description text,
    i18n jsonb,
    weight numeric(6,3) DEFAULT 1 NOT NULL,
    is_required boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: rubrics; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rubrics (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    description text,
    scale_min integer DEFAULT 1 NOT NULL,
    scale_max integer DEFAULT 10 NOT NULL,
    allow_half_points boolean DEFAULT false NOT NULL,
    normalize_scores boolean DEFAULT false NOT NULL,
    decision_thresholds jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scheduled_emails; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scheduled_emails (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    template_id uuid NOT NULL,
    trigger_type text NOT NULL,
    send_at timestamp with time zone NOT NULL,
    audience jsonb DEFAULT '{}'::jsonb NOT NULL,
    status text DEFAULT 'scheduled'::text NOT NULL,
    sent_count integer DEFAULT 0 NOT NULL,
    failed_count integer DEFAULT 0 NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    processed_at timestamp with time zone,
    survey_id uuid
);


--
-- Name: schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.schema_migrations (
    filename text NOT NULL,
    checksum text NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: seating_assignments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.seating_assignments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    room_id uuid NOT NULL,
    group_id uuid NOT NULL,
    seat_no integer NOT NULL,
    registrant_id uuid NOT NULL,
    assigned_by uuid,
    assigned_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT seating_assignments_seat_no_check CHECK ((seat_no >= 1))
);


--
-- Name: seating_decor; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.seating_decor (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    room_id uuid NOT NULL,
    kind text NOT NULL,
    text text,
    color text,
    geometry jsonb NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: seating_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.seating_groups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    room_id uuid NOT NULL,
    kind text DEFAULT 'table'::text NOT NULL,
    label text NOT NULL,
    seat_count integer DEFAULT 8 NOT NULL,
    attendee_type_id uuid,
    geometry jsonb,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    style jsonb,
    seat_start integer DEFAULT 1 NOT NULL,
    CONSTRAINT seating_groups_seat_count_check CHECK (((seat_count >= 1) AND (seat_count <= 200))),
    CONSTRAINT seating_groups_seat_start_check CHECK ((seat_start >= 1))
);


--
-- Name: seating_rooms; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.seating_rooms (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    name text NOT NULL,
    kind text DEFAULT 'mixed'::text NOT NULL,
    stated_capacity integer,
    plan_image_url text,
    plan_aspect numeric DEFAULT 1.5 NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    hide_layout boolean DEFAULT false NOT NULL
);


--
-- Name: session_bookmarks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session_bookmarks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    session_id uuid NOT NULL,
    registrant_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: session_change_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session_change_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    session_id uuid NOT NULL,
    speaker_id uuid NOT NULL,
    event_id uuid NOT NULL,
    note text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved_at timestamp with time zone,
    resolved_by uuid
);


--
-- Name: session_check_ins; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session_check_ins (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    session_id uuid NOT NULL,
    registrant_id uuid NOT NULL,
    checked_in_at timestamp with time zone,
    checked_out_at timestamp with time zone,
    method text DEFAULT 'qr'::text NOT NULL,
    scanned_by uuid,
    gate text
);


--
-- Name: session_handouts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session_handouts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    session_id uuid NOT NULL,
    event_id uuid NOT NULL,
    file_name text NOT NULL,
    file_url text NOT NULL,
    mime_type text,
    size_bytes bigint,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: session_interests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session_interests (
    session_id uuid NOT NULL,
    interest_id uuid NOT NULL,
    source text DEFAULT 'picked'::text NOT NULL,
    CONSTRAINT session_interests_source_chk CHECK ((source = ANY (ARRAY['picked'::text, 'inferred'::text])))
);


--
-- Name: session_question_votes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session_question_votes (
    question_id uuid NOT NULL,
    voter_key text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: session_questions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session_questions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    session_id uuid NOT NULL,
    registrant_id uuid,
    asker_name text,
    hide_name boolean DEFAULT false NOT NULL,
    body text NOT NULL,
    status text DEFAULT 'approved'::text NOT NULL,
    vote_count integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: session_speakers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session_speakers (
    session_id uuid NOT NULL,
    speaker_id uuid NOT NULL,
    role text DEFAULT 'presenter'::text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL
);


--
-- Name: sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    track_id uuid,
    title text NOT NULL,
    description text,
    starts_at timestamp with time zone,
    ends_at timestamp with time zone,
    room text,
    session_type text DEFAULT 'talk'::text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    hidden boolean DEFAULT false NOT NULL,
    check_in_enabled boolean DEFAULT false NOT NULL,
    capacity integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    qa_enabled boolean DEFAULT true NOT NULL,
    qa_moderated boolean DEFAULT false NOT NULL,
    i18n jsonb,
    highlighted boolean DEFAULT false NOT NULL,
    submission_id uuid,
    points integer
);


--
-- Name: site_chat_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.site_chat_messages (
    id bigint NOT NULL,
    chat_id uuid NOT NULL,
    role text NOT NULL,
    content text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT site_chat_messages_role_check CHECK ((role = ANY (ARRAY['user'::text, 'assistant'::text])))
);


--
-- Name: site_chat_messages_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.site_chat_messages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: site_chat_messages_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.site_chat_messages_id_seq OWNED BY public.site_chat_messages.id;


--
-- Name: site_chats; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.site_chats (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    lang text DEFAULT 'en'::text NOT NULL,
    source text,
    ip text,
    user_agent text,
    message_count integer DEFAULT 0 NOT NULL,
    input_tokens bigint DEFAULT 0 NOT NULL,
    output_tokens bigint DEFAULT 0 NOT NULL,
    demo_request_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT site_chats_lang_check CHECK ((lang = ANY (ARRAY['en'::text, 'ar'::text])))
);


--
-- Name: speakers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.speakers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    full_name text NOT NULL,
    title text,
    organization text,
    bio text,
    photo_url text,
    sort_order integer DEFAULT 0 NOT NULL,
    hidden boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    tag text,
    i18n jsonb,
    email text,
    portal_token_hash text,
    portal_token_expires_at timestamp with time zone,
    portal_link_sent_at timestamp with time zone,
    last_seen_at timestamp with time zone
);


--
-- Name: sponsor_tiers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sponsor_tiers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    name text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: sponsors; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sponsors (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    tier_id uuid,
    name text NOT NULL,
    logo_url text,
    description text,
    link_url text,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: submission_authors; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.submission_authors (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    submission_id uuid NOT NULL,
    order_index integer DEFAULT 0 NOT NULL,
    full_name text NOT NULL,
    email text,
    affiliation text,
    department text,
    city text,
    country text,
    orcid text,
    is_presenting boolean DEFAULT false NOT NULL,
    is_corresponding boolean DEFAULT false NOT NULL,
    is_submitter boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: submission_calls; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.submission_calls (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    slug text NOT NULL,
    type_key text DEFAULT 'abstract'::text NOT NULL,
    description text,
    i18n jsonb,
    opens_at timestamp with time zone,
    closes_at timestamp with time zone,
    late_closes_at timestamp with time zone,
    max_per_submitting_author integer,
    max_per_presenting_author integer,
    blind_mode text DEFAULT 'double'::text NOT NULL,
    requires_fee boolean DEFAULT false NOT NULL,
    fee_amount numeric(12,2),
    fee_currency text,
    form_schema jsonb DEFAULT '[]'::jsonb NOT NULL,
    eligibility_schema jsonb,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    deident_mode text DEFAULT 'advisory'::text NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    reference_prefix text,
    next_reference_no integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    rubric_id uuid,
    judging_rubric_id uuid,
    poster_gallery boolean DEFAULT false NOT NULL,
    poster_gallery_audience text DEFAULT 'attendees'::text NOT NULL,
    access_mode text DEFAULT 'registered'::text NOT NULL,
    CONSTRAINT submission_calls_access_chk CHECK ((access_mode = ANY (ARRAY['registered'::text, 'public'::text]))),
    CONSTRAINT submission_calls_blind_chk CHECK ((blind_mode = ANY (ARRAY['open'::text, 'single'::text, 'double'::text]))),
    CONSTRAINT submission_calls_deident_chk CHECK ((deident_mode = ANY (ARRAY['off'::text, 'advisory'::text, 'blocking'::text]))),
    CONSTRAINT submission_calls_poster_audience_chk CHECK ((poster_gallery_audience = ANY (ARRAY['attendees'::text, 'public'::text]))),
    CONSTRAINT submission_calls_status_chk CHECK ((status = ANY (ARRAY['draft'::text, 'open'::text, 'closed'::text, 'in_review'::text, 'decided'::text, 'published'::text])))
);


--
-- Name: submission_files; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.submission_files (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    submission_id uuid NOT NULL,
    kind text DEFAULT 'figure'::text NOT NULL,
    gcs_path text NOT NULL,
    original_filename text,
    display_filename text,
    mime text,
    bytes bigint,
    sha256 text,
    caption text,
    sort_order integer DEFAULT 0 NOT NULL,
    scan_status text DEFAULT 'pending'::text NOT NULL,
    deident_status text DEFAULT 'pending'::text NOT NULL,
    deident_report jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT submission_files_kind_chk CHECK ((kind = ANY (ARRAY['figure'::text, 'table'::text, 'video'::text, 'slide_deck'::text, 'consent'::text, 'ethics_approval'::text])))
);


--
-- Name: submission_program_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.submission_program_links (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    submission_id uuid NOT NULL,
    session_id uuid,
    speaker_id uuid,
    registrant_id uuid,
    badge_attendee_type_id uuid,
    register_by timestamp with time zone,
    enforcement_status text DEFAULT 'pending'::text NOT NULL,
    reminded_at timestamp with time zone,
    synced_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT submission_program_links_enf_chk CHECK ((enforcement_status = ANY (ARRAY['pending'::text, 'registered'::text, 'overdue'::text, 'lapsed'::text, 'waived'::text])))
);


--
-- Name: submission_tracks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.submission_tracks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    call_id uuid NOT NULL,
    name text NOT NULL,
    code text,
    i18n jsonb,
    chair_user_id uuid,
    target_capacity integer,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: submission_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.submission_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    submission_id uuid NOT NULL,
    version_no integer NOT NULL,
    snapshot jsonb NOT NULL,
    files_manifest jsonb,
    created_by_principal text,
    created_by_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: submissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.submissions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    call_id uuid NOT NULL,
    track_id uuid,
    event_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    submitting_author_id uuid NOT NULL,
    reference_code text,
    title text,
    title_normalized text,
    form_data jsonb DEFAULT '{}'::jsonb NOT NULL,
    eligibility_data jsonb,
    eligibility_passed boolean,
    status text DEFAULT 'draft'::text NOT NULL,
    is_late boolean DEFAULT false NOT NULL,
    submitted_at timestamp with time zone,
    withdrawn_at timestamp with time zone,
    withdraw_reason text,
    decision text,
    presentation_format text,
    final_score numeric(6,3),
    score_rank integer,
    deident_status text DEFAULT 'pending'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    eposter_published boolean DEFAULT false NOT NULL,
    eposter_view_count integer DEFAULT 0 NOT NULL,
    fee_status text DEFAULT 'not_required'::text NOT NULL,
    fee_order_id uuid,
    fee_paid_at timestamp with time zone,
    CONSTRAINT submissions_deident_chk CHECK ((deident_status = ANY (ARRAY['pending'::text, 'flagged'::text, 'cleared'::text, 'overridden'::text]))),
    CONSTRAINT submissions_fee_status_chk CHECK ((fee_status = ANY (ARRAY['not_required'::text, 'due'::text, 'paid'::text, 'waived'::text]))),
    CONSTRAINT submissions_format_chk CHECK (((presentation_format IS NULL) OR (presentation_format = ANY (ARRAY['oral'::text, 'poster'::text, 'eposter'::text, 'publication_only'::text])))),
    CONSTRAINT submissions_status_chk CHECK ((status = ANY (ARRAY['draft'::text, 'submitted'::text, 'under_review'::text, 'decided'::text, 'withdrawn'::text])))
);


--
-- Name: submitters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.submitters (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    email text NOT NULL,
    full_name text,
    phone text,
    affiliation text,
    department text,
    country text,
    orcid text,
    preferred_language text DEFAULT 'en'::text NOT NULL,
    portal_token_hash text,
    portal_token_expires_at timestamp with time zone,
    login_code_hash text,
    login_code_expires_at timestamp with time zone,
    login_code_sent_at timestamp with time zone,
    email_verified_at timestamp with time zone,
    last_seen_at timestamp with time zone,
    status text DEFAULT 'active'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT submitters_status_chk CHECK ((status = ANY (ARRAY['active'::text, 'disabled'::text])))
);


--
-- Name: survey_answers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.survey_answers (
    response_id uuid NOT NULL,
    question_id uuid NOT NULL,
    value jsonb
);


--
-- Name: survey_questions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.survey_questions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    survey_id uuid NOT NULL,
    event_id uuid NOT NULL,
    label text NOT NULL,
    kind text DEFAULT 'select'::text NOT NULL,
    options jsonb DEFAULT '[]'::jsonb NOT NULL,
    required boolean DEFAULT false NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    active boolean DEFAULT true NOT NULL,
    i18n jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: survey_responses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.survey_responses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    survey_id uuid NOT NULL,
    event_id uuid NOT NULL,
    registrant_id uuid,
    respondent_key text,
    client_ref text,
    lang text,
    submitted_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: surveys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.surveys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    title text NOT NULL,
    description text,
    status text DEFAULT 'draft'::text NOT NULL,
    anonymous boolean DEFAULT false NOT NULL,
    opens_at timestamp with time zone,
    closes_at timestamp with time zone,
    thank_you text,
    i18n jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    session_id uuid,
    kind text DEFAULT 'survey'::text NOT NULL
);


--
-- Name: tenant_api_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenant_api_keys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    key_hash text NOT NULL,
    prefix text NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_used_at timestamp with time zone,
    revoked_at timestamp with time zone
);


--
-- Name: tenant_companies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenant_companies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    tax_id text,
    commercial_register text,
    website text,
    logo_object text,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    logo_url text,
    description text
);


--
-- Name: tenant_media; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenant_media (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    event_id uuid,
    url text NOT NULL,
    filename text NOT NULL,
    mimetype text DEFAULT 'image/jpeg'::text NOT NULL,
    size_bytes integer,
    label text,
    uploaded_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: tenant_payment_providers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenant_payment_providers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    provider text NOT NULL,
    label text,
    mode text DEFAULT 'live'::text NOT NULL,
    credentials_enc text,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    exhibitor_id uuid,
    CONSTRAINT tenant_payment_providers_provider_check CHECK ((provider = ANY (ARRAY['paymob'::text, 'paymob_legacy'::text, 'manual_transfer'::text, 'fawry'::text, 'stripe'::text, 'paypal'::text])))
);


--
-- Name: tenant_sso_connections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenant_sso_connections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    workos_connection_id text NOT NULL,
    email_domain text NOT NULL,
    enforce boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: tenant_venue_halls; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenant_venue_halls (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    venue_id uuid NOT NULL,
    name text NOT NULL,
    background_url text,
    bounds jsonb,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    plan_image_url text,
    plan_aspect numeric DEFAULT 1.5 NOT NULL,
    plan_width_m numeric DEFAULT 60 NOT NULL
);


--
-- Name: tenant_venues; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenant_venues (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    address text,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: tenant_whatsapp_connections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenant_whatsapp_connections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    label text,
    waba_id text NOT NULL,
    business_id text,
    credentials_enc text NOT NULL,
    token_type text DEFAULT 'permanent'::text NOT NULL,
    expires_at timestamp with time zone,
    source text DEFAULT 'manual'::text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    error_detail text,
    connected_by uuid,
    last_validated_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: tenant_whatsapp_numbers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenant_whatsapp_numbers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    connection_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    phone_number_id text NOT NULL,
    display_phone_number text,
    verified_name text,
    quality_rating text,
    status text,
    is_default boolean DEFAULT false NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: tenants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    slug text NOT NULL,
    plan text DEFAULT 'free'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    country text NOT NULL,
    meta_enabled boolean DEFAULT false NOT NULL,
    whatsapp_shared_number_allowed boolean DEFAULT false NOT NULL
);


--
-- Name: ticket_attendee_types; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_attendee_types (
    ticket_id uuid NOT NULL,
    attendee_type_id uuid NOT NULL
);


--
-- Name: ticket_price_phases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_price_phases (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ticket_id uuid NOT NULL,
    name text,
    price numeric(12,2) NOT NULL,
    starts_at timestamp with time zone,
    ends_at timestamp with time zone,
    sort_order integer DEFAULT 0 NOT NULL
);


--
-- Name: tickets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tickets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    public_id text NOT NULL,
    name text NOT NULL,
    description text,
    kind text DEFAULT 'paid'::text NOT NULL,
    base_price numeric(12,2) DEFAULT 0 NOT NULL,
    quantity_limit integer,
    per_order_min integer DEFAULT 1 NOT NULL,
    per_order_max integer DEFAULT 1 NOT NULL,
    group_enabled boolean DEFAULT false NOT NULL,
    sales_start timestamp with time zone,
    sales_end timestamp with time zone,
    visible boolean DEFAULT true NOT NULL,
    disabled boolean DEFAULT false NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: tracks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tracks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    name text NOT NULL,
    color_hex text,
    sort_order integer DEFAULT 0 NOT NULL,
    hidden boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    i18n jsonb
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    email text NOT NULL,
    first_name text NOT NULL,
    last_name text NOT NULL,
    role text DEFAULT 'staff'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    password_hash text DEFAULT ''::text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    invite_token text,
    invite_expires_at timestamp with time zone,
    reset_token text,
    reset_expires_at timestamp with time zone,
    totp_secret text,
    totp_enabled_at timestamp with time zone
);


--
-- Name: venue_maps; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.venue_maps (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    name text NOT NULL,
    plan_image_url text,
    plan_aspect numeric DEFAULT 1.5 NOT NULL,
    plan_width_m numeric DEFAULT 60 NOT NULL,
    hide_layout boolean DEFAULT false NOT NULL,
    hall_id uuid,
    seating_room_id uuid,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT venue_maps_one_binding CHECK (((hall_id IS NULL) OR (seating_room_id IS NULL)))
);


--
-- Name: venue_pins; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.venue_pins (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    map_id uuid NOT NULL,
    kind text NOT NULL,
    text text,
    color text,
    geometry jsonb NOT NULL,
    link jsonb,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: webhooks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.webhooks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    url text NOT NULL,
    secret text NOT NULL,
    topics text[] DEFAULT '{}'::text[] NOT NULL,
    description text,
    is_active boolean DEFAULT true NOT NULL,
    last_status integer,
    last_at timestamp with time zone,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    api_key_id uuid
);


--
-- Name: whatsapp_campaigns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.whatsapp_campaigns (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    template_id uuid,
    template_name text,
    name text NOT NULL,
    audience jsonb DEFAULT '{}'::jsonb NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    scheduled_at timestamp with time zone,
    total_recipients integer DEFAULT 0 NOT NULL,
    sent_count integer DEFAULT 0 NOT NULL,
    failed_count integer DEFAULT 0 NOT NULL,
    skipped_count integer DEFAULT 0 NOT NULL,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    error text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    survey_id uuid
);


--
-- Name: whatsapp_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.whatsapp_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    registrant_id uuid,
    to_phone text NOT NULL,
    template text NOT NULL,
    status text DEFAULT 'sent'::text NOT NULL,
    meta_message_id text,
    error text,
    sent_at timestamp with time zone DEFAULT now() NOT NULL,
    status_at timestamp with time zone,
    campaign_id uuid
);


--
-- Name: whatsapp_signup_states; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.whatsapp_signup_states (
    state text NOT NULL,
    tenant_id uuid NOT NULL,
    user_id uuid,
    return_to text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '00:15:00'::interval) NOT NULL
);


--
-- Name: whatsapp_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.whatsapp_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid,
    key text,
    name text NOT NULL,
    meta_template_name text NOT NULL,
    language_code text DEFAULT 'en'::text NOT NULL,
    category text DEFAULT 'UTILITY'::text NOT NULL,
    header_type text DEFAULT 'none'::text NOT NULL,
    body_text text NOT NULL,
    variable_map jsonb DEFAULT '[]'::jsonb NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    meta_id text,
    reject_reason text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: app_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_events ALTER COLUMN id SET DEFAULT nextval('public.app_events_id_seq'::regclass);


--
-- Name: site_chat_messages id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_chat_messages ALTER COLUMN id SET DEFAULT nextval('public.site_chat_messages_id_seq'::regclass);


--
-- Name: announcements announcements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.announcements
    ADD CONSTRAINT announcements_pkey PRIMARY KEY (id);


--
-- Name: app_events app_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_events
    ADD CONSTRAINT app_events_pkey PRIMARY KEY (id);


--
-- Name: attendee_login_codes attendee_login_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.attendee_login_codes
    ADD CONSTRAINT attendee_login_codes_pkey PRIMARY KEY (id);


--
-- Name: audit_log audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_log
    ADD CONSTRAINT audit_log_pkey PRIMARY KEY (id);


--
-- Name: badge_print_jobs badge_print_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.badge_print_jobs
    ADD CONSTRAINT badge_print_jobs_pkey PRIMARY KEY (id);


--
-- Name: badge_prints badge_prints_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.badge_prints
    ADD CONSTRAINT badge_prints_pkey PRIMARY KEY (id);


--
-- Name: badge_settings badge_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.badge_settings
    ADD CONSTRAINT badge_settings_pkey PRIMARY KEY (event_id);


--
-- Name: badge_templates badge_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.badge_templates
    ADD CONSTRAINT badge_templates_pkey PRIMARY KEY (id);


--
-- Name: check_in_log check_in_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.check_in_log
    ADD CONSTRAINT check_in_log_pkey PRIMARY KEY (id);


--
-- Name: checkin_scans checkin_scans_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checkin_scans
    ADD CONSTRAINT checkin_scans_pkey PRIMARY KEY (id);


--
-- Name: communications_log communications_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.communications_log
    ADD CONSTRAINT communications_log_pkey PRIMARY KEY (id);


--
-- Name: conflicts conflicts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conflicts
    ADD CONSTRAINT conflicts_pkey PRIMARY KEY (id);


--
-- Name: conflicts conflicts_submission_id_reviewer_id_source_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conflicts
    ADD CONSTRAINT conflicts_submission_id_reviewer_id_source_key UNIQUE (submission_id, reviewer_id, source);


--
-- Name: connection_messages connection_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.connection_messages
    ADD CONSTRAINT connection_messages_pkey PRIMARY KEY (id);


--
-- Name: connections connections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.connections
    ADD CONSTRAINT connections_pkey PRIMARY KEY (id);


--
-- Name: decisions decisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.decisions
    ADD CONSTRAINT decisions_pkey PRIMARY KEY (id);


--
-- Name: decisions decisions_submission_id_round_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.decisions
    ADD CONSTRAINT decisions_submission_id_round_key UNIQUE (submission_id, round);


--
-- Name: demo_requests demo_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.demo_requests
    ADD CONSTRAINT demo_requests_pkey PRIMARY KEY (id);


--
-- Name: device_tokens device_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.device_tokens
    ADD CONSTRAINT device_tokens_pkey PRIMARY KEY (id);


--
-- Name: device_tokens device_tokens_token_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.device_tokens
    ADD CONSTRAINT device_tokens_token_key UNIQUE (token);


--
-- Name: discount_codes discount_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.discount_codes
    ADD CONSTRAINT discount_codes_pkey PRIMARY KEY (id);


--
-- Name: discount_redemptions discount_redemptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.discount_redemptions
    ADD CONSTRAINT discount_redemptions_pkey PRIMARY KEY (id);


--
-- Name: email_templates email_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_templates
    ADD CONSTRAINT email_templates_pkey PRIMARY KEY (id);


--
-- Name: employees employees_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.employees
    ADD CONSTRAINT employees_email_key UNIQUE (email);


--
-- Name: employees employees_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.employees
    ADD CONSTRAINT employees_pkey PRIMARY KEY (id);


--
-- Name: event_attendee_types event_attendee_types_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_attendee_types
    ADD CONSTRAINT event_attendee_types_pkey PRIMARY KEY (id);


--
-- Name: event_booth_units event_booth_units_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_booth_units
    ADD CONSTRAINT event_booth_units_pkey PRIMARY KEY (id);


--
-- Name: event_enabled_providers event_enabled_providers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_enabled_providers
    ADD CONSTRAINT event_enabled_providers_pkey PRIMARY KEY (event_id, provider_id);


--
-- Name: event_form_steps event_form_steps_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_form_steps
    ADD CONSTRAINT event_form_steps_pkey PRIMARY KEY (id);


--
-- Name: event_interests event_interests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_interests
    ADD CONSTRAINT event_interests_pkey PRIMARY KEY (id);


--
-- Name: event_invitations event_invitations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_invitations
    ADD CONSTRAINT event_invitations_pkey PRIMARY KEY (id);


--
-- Name: event_invitations event_invitations_token_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_invitations
    ADD CONSTRAINT event_invitations_token_key UNIQUE (token);


--
-- Name: event_package_phases event_package_phases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_package_phases
    ADD CONSTRAINT event_package_phases_pkey PRIMARY KEY (id);


--
-- Name: event_packages event_packages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_packages
    ADD CONSTRAINT event_packages_pkey PRIMARY KEY (id);


--
-- Name: event_pages event_pages_event_id_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_pages
    ADD CONSTRAINT event_pages_event_id_slug_key UNIQUE (event_id, slug);


--
-- Name: event_pages event_pages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_pages
    ADD CONSTRAINT event_pages_pkey PRIMARY KEY (id);


--
-- Name: event_payment_settings event_payment_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_payment_settings
    ADD CONSTRAINT event_payment_settings_pkey PRIMARY KEY (event_id);


--
-- Name: event_promo_codes event_promo_codes_event_id_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_promo_codes
    ADD CONSTRAINT event_promo_codes_event_id_code_key UNIQUE (event_id, code);


--
-- Name: event_promo_codes event_promo_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_promo_codes
    ADD CONSTRAINT event_promo_codes_pkey PRIMARY KEY (id);


--
-- Name: event_real_estate_projects event_real_estate_projects_event_id_project_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_real_estate_projects
    ADD CONSTRAINT event_real_estate_projects_event_id_project_id_key UNIQUE (event_id, project_id);


--
-- Name: event_real_estate_projects event_real_estate_projects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_real_estate_projects
    ADD CONSTRAINT event_real_estate_projects_pkey PRIMARY KEY (id);


--
-- Name: event_registration_fields event_registration_fields_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_registration_fields
    ADD CONSTRAINT event_registration_fields_pkey PRIMARY KEY (id);


--
-- Name: event_seat_holds event_seat_holds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_seat_holds
    ADD CONSTRAINT event_seat_holds_pkey PRIMARY KEY (id);


--
-- Name: event_sections event_sections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_sections
    ADD CONSTRAINT event_sections_pkey PRIMARY KEY (id);


--
-- Name: events events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_pkey PRIMARY KEY (id);


--
-- Name: events events_slug_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_slug_unique UNIQUE (slug);


--
-- Name: events events_tenant_id_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_tenant_id_slug_key UNIQUE (tenant_id, slug);


--
-- Name: exhibit_packages exhibit_packages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibit_packages
    ADD CONSTRAINT exhibit_packages_pkey PRIMARY KEY (id);


--
-- Name: exhibitor_entitlements exhibitor_entitlements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_entitlements
    ADD CONSTRAINT exhibitor_entitlements_pkey PRIMARY KEY (id);


--
-- Name: exhibitor_form_fields exhibitor_form_fields_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_form_fields
    ADD CONSTRAINT exhibitor_form_fields_pkey PRIMARY KEY (id);


--
-- Name: exhibitor_interests exhibitor_interests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_interests
    ADD CONSTRAINT exhibitor_interests_pkey PRIMARY KEY (exhibitor_id, interest_id);


--
-- Name: exhibitor_order_items exhibitor_order_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_order_items
    ADD CONSTRAINT exhibitor_order_items_pkey PRIMARY KEY (id);


--
-- Name: exhibitor_orders exhibitor_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_orders
    ADD CONSTRAINT exhibitor_orders_pkey PRIMARY KEY (id);


--
-- Name: exhibitor_packages exhibitor_packages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_packages
    ADD CONSTRAINT exhibitor_packages_pkey PRIMARY KEY (id);


--
-- Name: exhibitor_products exhibitor_products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_products
    ADD CONSTRAINT exhibitor_products_pkey PRIMARY KEY (id);


--
-- Name: exhibitor_submissions exhibitor_submissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_submissions
    ADD CONSTRAINT exhibitor_submissions_pkey PRIMARY KEY (id);


--
-- Name: exhibitor_tasks exhibitor_tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_tasks
    ADD CONSTRAINT exhibitor_tasks_pkey PRIMARY KEY (id);


--
-- Name: exhibitor_tokens exhibitor_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_tokens
    ADD CONSTRAINT exhibitor_tokens_pkey PRIMARY KEY (id);


--
-- Name: exhibitor_users exhibitor_users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_users
    ADD CONSTRAINT exhibitor_users_pkey PRIMARY KEY (id);


--
-- Name: exhibitors exhibitors_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitors
    ADD CONSTRAINT exhibitors_pkey PRIMARY KEY (id);


--
-- Name: import_jobs import_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.import_jobs
    ADD CONSTRAINT import_jobs_pkey PRIMARY KEY (id);


--
-- Name: judge_scores judge_scores_judging_slot_id_reviewer_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.judge_scores
    ADD CONSTRAINT judge_scores_judging_slot_id_reviewer_id_key UNIQUE (judging_slot_id, reviewer_id);


--
-- Name: judge_scores judge_scores_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.judge_scores
    ADD CONSTRAINT judge_scores_pkey PRIMARY KEY (id);


--
-- Name: judging_sessions judging_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.judging_sessions
    ADD CONSTRAINT judging_sessions_pkey PRIMARY KEY (id);


--
-- Name: judging_slots judging_slots_judging_session_id_submission_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.judging_slots
    ADD CONSTRAINT judging_slots_judging_session_id_submission_id_key UNIQUE (judging_session_id, submission_id);


--
-- Name: judging_slots judging_slots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.judging_slots
    ADD CONSTRAINT judging_slots_pkey PRIMARY KEY (id);


--
-- Name: lead_answers lead_answers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lead_answers
    ADD CONSTRAINT lead_answers_pkey PRIMARY KEY (lead_id, qualifier_id);


--
-- Name: lead_capture_settings lead_capture_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lead_capture_settings
    ADD CONSTRAINT lead_capture_settings_pkey PRIMARY KEY (event_id);


--
-- Name: lead_qualifiers lead_qualifiers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lead_qualifiers
    ADD CONSTRAINT lead_qualifiers_pkey PRIMARY KEY (id);


--
-- Name: leads leads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_pkey PRIMARY KEY (id);


--
-- Name: meeting_availability meeting_availability_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meeting_availability
    ADD CONSTRAINT meeting_availability_pkey PRIMARY KEY (id);


--
-- Name: meetings meetings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meetings
    ADD CONSTRAINT meetings_pkey PRIMARY KEY (id);


--
-- Name: meta_ads meta_ads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_ads
    ADD CONSTRAINT meta_ads_pkey PRIMARY KEY (id);


--
-- Name: meta_ads meta_ads_tenant_id_remote_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_ads
    ADD CONSTRAINT meta_ads_tenant_id_remote_id_key UNIQUE (tenant_id, remote_id);


--
-- Name: meta_adsets meta_adsets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_adsets
    ADD CONSTRAINT meta_adsets_pkey PRIMARY KEY (id);


--
-- Name: meta_adsets meta_adsets_tenant_id_remote_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_adsets
    ADD CONSTRAINT meta_adsets_tenant_id_remote_id_key UNIQUE (tenant_id, remote_id);


--
-- Name: meta_campaigns meta_campaigns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_campaigns
    ADD CONSTRAINT meta_campaigns_pkey PRIMARY KEY (id);


--
-- Name: meta_campaigns meta_campaigns_tenant_id_remote_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_campaigns
    ADD CONSTRAINT meta_campaigns_tenant_id_remote_id_key UNIQUE (tenant_id, remote_id);


--
-- Name: meta_connections meta_connections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_connections
    ADD CONSTRAINT meta_connections_pkey PRIMARY KEY (tenant_id);


--
-- Name: meta_creatives meta_creatives_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_creatives
    ADD CONSTRAINT meta_creatives_pkey PRIMARY KEY (id);


--
-- Name: meta_creatives meta_creatives_tenant_id_remote_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_creatives
    ADD CONSTRAINT meta_creatives_tenant_id_remote_id_key UNIQUE (tenant_id, remote_id);


--
-- Name: meta_insights_cache meta_insights_cache_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_insights_cache
    ADD CONSTRAINT meta_insights_cache_pkey PRIMARY KEY (id);


--
-- Name: meta_insights_cache meta_insights_cache_tenant_id_object_level_object_remote_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_insights_cache
    ADD CONSTRAINT meta_insights_cache_tenant_id_object_level_object_remote_id_key UNIQUE (tenant_id, object_level, object_remote_id, range_key);


--
-- Name: meta_sync_log meta_sync_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_sync_log
    ADD CONSTRAINT meta_sync_log_pkey PRIMARY KEY (id);


--
-- Name: order_items order_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_items
    ADD CONSTRAINT order_items_pkey PRIMARY KEY (id);


--
-- Name: orders orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_pkey PRIMARY KEY (id);


--
-- Name: package_applications package_applications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_applications
    ADD CONSTRAINT package_applications_pkey PRIMARY KEY (id);


--
-- Name: package_entitlements package_entitlements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_entitlements
    ADD CONSTRAINT package_entitlements_pkey PRIMARY KEY (id);


--
-- Name: package_requirements package_requirements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_requirements
    ADD CONSTRAINT package_requirements_pkey PRIMARY KEY (id);


--
-- Name: page_views page_views_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.page_views
    ADD CONSTRAINT page_views_pkey PRIMARY KEY (id);


--
-- Name: password_reset_tokens password_reset_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_pkey PRIMARY KEY (id);


--
-- Name: payment_proofs payment_proofs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_proofs
    ADD CONSTRAINT payment_proofs_pkey PRIMARY KEY (id);


--
-- Name: rate_limit_counters rate_limit_counters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rate_limit_counters
    ADD CONSTRAINT rate_limit_counters_pkey PRIMARY KEY (bucket);


--
-- Name: real_estate_projects real_estate_projects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.real_estate_projects
    ADD CONSTRAINT real_estate_projects_pkey PRIMARY KEY (id);


--
-- Name: real_estate_scenes real_estate_scenes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.real_estate_scenes
    ADD CONSTRAINT real_estate_scenes_pkey PRIMARY KEY (id);


--
-- Name: real_estate_scenes real_estate_scenes_project_id_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.real_estate_scenes
    ADD CONSTRAINT real_estate_scenes_project_id_slug_key UNIQUE (project_id, slug);


--
-- Name: real_estate_units real_estate_units_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.real_estate_units
    ADD CONSTRAINT real_estate_units_pkey PRIMARY KEY (id);


--
-- Name: refunds refunds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refunds
    ADD CONSTRAINT refunds_pkey PRIMARY KEY (id);


--
-- Name: registrant_interests registrant_interests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.registrant_interests
    ADD CONSTRAINT registrant_interests_pkey PRIMARY KEY (registrant_id, interest_id);


--
-- Name: registrants registrants_event_id_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.registrants
    ADD CONSTRAINT registrants_event_id_email_key UNIQUE (event_id, email);


--
-- Name: registrants registrants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.registrants
    ADD CONSTRAINT registrants_pkey PRIMARY KEY (id);


--
-- Name: registrants registrants_qr_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.registrants
    ADD CONSTRAINT registrants_qr_code_key UNIQUE (qr_code);


--
-- Name: registration_responses registration_responses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.registration_responses
    ADD CONSTRAINT registration_responses_pkey PRIMARY KEY (id);


--
-- Name: registration_responses registration_responses_registrant_id_field_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.registration_responses
    ADD CONSTRAINT registration_responses_registrant_id_field_id_key UNIQUE (registrant_id, field_id);


--
-- Name: review_assignments review_assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.review_assignments
    ADD CONSTRAINT review_assignments_pkey PRIMARY KEY (id);


--
-- Name: review_assignments review_assignments_submission_id_reviewer_id_round_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.review_assignments
    ADD CONSTRAINT review_assignments_submission_id_reviewer_id_round_key UNIQUE (submission_id, reviewer_id, round);


--
-- Name: reviewers reviewers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reviewers
    ADD CONSTRAINT reviewers_pkey PRIMARY KEY (id);


--
-- Name: reviews reviews_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reviews
    ADD CONSTRAINT reviews_pkey PRIMARY KEY (id);


--
-- Name: rubric_criteria rubric_criteria_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rubric_criteria
    ADD CONSTRAINT rubric_criteria_pkey PRIMARY KEY (id);


--
-- Name: rubrics rubrics_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rubrics
    ADD CONSTRAINT rubrics_pkey PRIMARY KEY (id);


--
-- Name: scheduled_emails scheduled_emails_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scheduled_emails
    ADD CONSTRAINT scheduled_emails_pkey PRIMARY KEY (id);


--
-- Name: schema_migrations schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (filename);


--
-- Name: seating_assignments seating_assignments_group_id_seat_no_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seating_assignments
    ADD CONSTRAINT seating_assignments_group_id_seat_no_key UNIQUE (group_id, seat_no);


--
-- Name: seating_assignments seating_assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seating_assignments
    ADD CONSTRAINT seating_assignments_pkey PRIMARY KEY (id);


--
-- Name: seating_assignments seating_assignments_room_id_registrant_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seating_assignments
    ADD CONSTRAINT seating_assignments_room_id_registrant_id_key UNIQUE (room_id, registrant_id);


--
-- Name: seating_decor seating_decor_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seating_decor
    ADD CONSTRAINT seating_decor_pkey PRIMARY KEY (id);


--
-- Name: seating_groups seating_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seating_groups
    ADD CONSTRAINT seating_groups_pkey PRIMARY KEY (id);


--
-- Name: seating_groups seating_groups_seat_span_excl; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seating_groups
    ADD CONSTRAINT seating_groups_seat_span_excl EXCLUDE USING gist (room_id WITH =, label WITH =, int4range(seat_start, (seat_start + seat_count)) WITH &&);


--
-- Name: seating_rooms seating_rooms_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seating_rooms
    ADD CONSTRAINT seating_rooms_pkey PRIMARY KEY (id);


--
-- Name: session_bookmarks session_bookmarks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_bookmarks
    ADD CONSTRAINT session_bookmarks_pkey PRIMARY KEY (id);


--
-- Name: session_bookmarks session_bookmarks_session_id_registrant_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_bookmarks
    ADD CONSTRAINT session_bookmarks_session_id_registrant_id_key UNIQUE (session_id, registrant_id);


--
-- Name: session_change_requests session_change_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_change_requests
    ADD CONSTRAINT session_change_requests_pkey PRIMARY KEY (id);


--
-- Name: session_check_ins session_check_ins_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_check_ins
    ADD CONSTRAINT session_check_ins_pkey PRIMARY KEY (id);


--
-- Name: session_check_ins session_check_ins_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_check_ins
    ADD CONSTRAINT session_check_ins_unique UNIQUE (session_id, registrant_id);


--
-- Name: session_handouts session_handouts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_handouts
    ADD CONSTRAINT session_handouts_pkey PRIMARY KEY (id);


--
-- Name: session_interests session_interests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_interests
    ADD CONSTRAINT session_interests_pkey PRIMARY KEY (session_id, interest_id);


--
-- Name: session_question_votes session_question_votes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_question_votes
    ADD CONSTRAINT session_question_votes_pkey PRIMARY KEY (question_id, voter_key);


--
-- Name: session_questions session_questions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_questions
    ADD CONSTRAINT session_questions_pkey PRIMARY KEY (id);


--
-- Name: session_speakers session_speakers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_speakers
    ADD CONSTRAINT session_speakers_pkey PRIMARY KEY (session_id, speaker_id);


--
-- Name: sessions sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_pkey PRIMARY KEY (id);


--
-- Name: sessions sessions_points_nonneg; Type: CHECK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE public.sessions
    ADD CONSTRAINT sessions_points_nonneg CHECK (((points IS NULL) OR (points >= 0))) NOT VALID;


--
-- Name: site_chat_messages site_chat_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_chat_messages
    ADD CONSTRAINT site_chat_messages_pkey PRIMARY KEY (id);


--
-- Name: site_chats site_chats_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_chats
    ADD CONSTRAINT site_chats_pkey PRIMARY KEY (id);


--
-- Name: speakers speakers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.speakers
    ADD CONSTRAINT speakers_pkey PRIMARY KEY (id);


--
-- Name: sponsor_tiers sponsor_tiers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sponsor_tiers
    ADD CONSTRAINT sponsor_tiers_pkey PRIMARY KEY (id);


--
-- Name: sponsors sponsors_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sponsors
    ADD CONSTRAINT sponsors_pkey PRIMARY KEY (id);


--
-- Name: submission_authors submission_authors_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_authors
    ADD CONSTRAINT submission_authors_pkey PRIMARY KEY (id);


--
-- Name: submission_calls submission_calls_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_calls
    ADD CONSTRAINT submission_calls_pkey PRIMARY KEY (id);


--
-- Name: submission_files submission_files_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_files
    ADD CONSTRAINT submission_files_pkey PRIMARY KEY (id);


--
-- Name: submission_program_links submission_program_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_program_links
    ADD CONSTRAINT submission_program_links_pkey PRIMARY KEY (id);


--
-- Name: submission_program_links submission_program_links_submission_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_program_links
    ADD CONSTRAINT submission_program_links_submission_id_key UNIQUE (submission_id);


--
-- Name: submission_tracks submission_tracks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_tracks
    ADD CONSTRAINT submission_tracks_pkey PRIMARY KEY (id);


--
-- Name: submission_versions submission_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_versions
    ADD CONSTRAINT submission_versions_pkey PRIMARY KEY (id);


--
-- Name: submission_versions submission_versions_submission_id_version_no_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_versions
    ADD CONSTRAINT submission_versions_submission_id_version_no_key UNIQUE (submission_id, version_no);


--
-- Name: submissions submissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submissions
    ADD CONSTRAINT submissions_pkey PRIMARY KEY (id);


--
-- Name: submitters submitters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submitters
    ADD CONSTRAINT submitters_pkey PRIMARY KEY (id);


--
-- Name: survey_answers survey_answers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.survey_answers
    ADD CONSTRAINT survey_answers_pkey PRIMARY KEY (response_id, question_id);


--
-- Name: survey_questions survey_questions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.survey_questions
    ADD CONSTRAINT survey_questions_pkey PRIMARY KEY (id);


--
-- Name: survey_responses survey_responses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.survey_responses
    ADD CONSTRAINT survey_responses_pkey PRIMARY KEY (id);


--
-- Name: surveys surveys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.surveys
    ADD CONSTRAINT surveys_pkey PRIMARY KEY (id);


--
-- Name: tenant_api_keys tenant_api_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_api_keys
    ADD CONSTRAINT tenant_api_keys_pkey PRIMARY KEY (id);


--
-- Name: tenant_companies tenant_companies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_companies
    ADD CONSTRAINT tenant_companies_pkey PRIMARY KEY (id);


--
-- Name: tenant_media tenant_media_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_media
    ADD CONSTRAINT tenant_media_pkey PRIMARY KEY (id);


--
-- Name: tenant_payment_providers tenant_payment_providers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_payment_providers
    ADD CONSTRAINT tenant_payment_providers_pkey PRIMARY KEY (id);


--
-- Name: tenant_sso_connections tenant_sso_connections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_sso_connections
    ADD CONSTRAINT tenant_sso_connections_pkey PRIMARY KEY (id);


--
-- Name: tenant_sso_connections tenant_sso_connections_tenant_id_email_domain_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_sso_connections
    ADD CONSTRAINT tenant_sso_connections_tenant_id_email_domain_key UNIQUE (tenant_id, email_domain);


--
-- Name: tenant_sso_connections tenant_sso_connections_workos_connection_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_sso_connections
    ADD CONSTRAINT tenant_sso_connections_workos_connection_id_key UNIQUE (workos_connection_id);


--
-- Name: tenant_venue_halls tenant_venue_halls_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_venue_halls
    ADD CONSTRAINT tenant_venue_halls_pkey PRIMARY KEY (id);


--
-- Name: tenant_venues tenant_venues_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_venues
    ADD CONSTRAINT tenant_venues_pkey PRIMARY KEY (id);


--
-- Name: tenant_whatsapp_connections tenant_whatsapp_connections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_whatsapp_connections
    ADD CONSTRAINT tenant_whatsapp_connections_pkey PRIMARY KEY (id);


--
-- Name: tenant_whatsapp_numbers tenant_whatsapp_numbers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_whatsapp_numbers
    ADD CONSTRAINT tenant_whatsapp_numbers_pkey PRIMARY KEY (id);


--
-- Name: tenants tenants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenants
    ADD CONSTRAINT tenants_pkey PRIMARY KEY (id);


--
-- Name: tenants tenants_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenants
    ADD CONSTRAINT tenants_slug_key UNIQUE (slug);


--
-- Name: ticket_attendee_types ticket_attendee_types_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_attendee_types
    ADD CONSTRAINT ticket_attendee_types_pkey PRIMARY KEY (ticket_id, attendee_type_id);


--
-- Name: ticket_price_phases ticket_price_phases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_price_phases
    ADD CONSTRAINT ticket_price_phases_pkey PRIMARY KEY (id);


--
-- Name: tickets tickets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_pkey PRIMARY KEY (id);


--
-- Name: tickets tickets_public_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_public_id_unique UNIQUE (event_id, public_id);


--
-- Name: tenant_payment_providers tpp_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_payment_providers
    ADD CONSTRAINT tpp_unique UNIQUE (tenant_id, provider, mode);


--
-- Name: tracks tracks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tracks
    ADD CONSTRAINT tracks_pkey PRIMARY KEY (id);


--
-- Name: users users_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_email_key UNIQUE (email);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: venue_maps venue_maps_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.venue_maps
    ADD CONSTRAINT venue_maps_pkey PRIMARY KEY (id);


--
-- Name: venue_pins venue_pins_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.venue_pins
    ADD CONSTRAINT venue_pins_pkey PRIMARY KEY (id);


--
-- Name: webhooks webhooks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhooks
    ADD CONSTRAINT webhooks_pkey PRIMARY KEY (id);


--
-- Name: whatsapp_campaigns whatsapp_campaigns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_campaigns
    ADD CONSTRAINT whatsapp_campaigns_pkey PRIMARY KEY (id);


--
-- Name: whatsapp_messages whatsapp_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_messages
    ADD CONSTRAINT whatsapp_messages_pkey PRIMARY KEY (id);


--
-- Name: whatsapp_signup_states whatsapp_signup_states_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_signup_states
    ADD CONSTRAINT whatsapp_signup_states_pkey PRIMARY KEY (state);


--
-- Name: whatsapp_templates whatsapp_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_templates
    ADD CONSTRAINT whatsapp_templates_pkey PRIMARY KEY (id);


--
-- Name: announcements_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX announcements_event_idx ON public.announcements USING btree (event_id, sent_at DESC);


--
-- Name: app_events_event_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX app_events_event_name_idx ON public.app_events USING btree (event_id, kind, name);


--
-- Name: app_events_event_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX app_events_event_time_idx ON public.app_events USING btree (event_id, occurred_at DESC);


--
-- Name: app_events_reach_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX app_events_reach_idx ON public.app_events USING btree (event_id, registrant_id) WHERE (registrant_id IS NOT NULL);


--
-- Name: attendee_login_codes_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX attendee_login_codes_email_idx ON public.attendee_login_codes USING btree (lower(email));


--
-- Name: attendee_login_codes_expiry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX attendee_login_codes_expiry_idx ON public.attendee_login_codes USING btree (expires_at);


--
-- Name: audit_log_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_log_tenant_idx ON public.audit_log USING btree (tenant_id, created_at DESC);


--
-- Name: badge_print_jobs_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX badge_print_jobs_event_idx ON public.badge_print_jobs USING btree (event_id, created_at DESC);


--
-- Name: badge_print_jobs_queued_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX badge_print_jobs_queued_idx ON public.badge_print_jobs USING btree (event_id, created_at) WHERE (status = 'queued'::text);


--
-- Name: badge_prints_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX badge_prints_event_idx ON public.badge_prints USING btree (event_id, printed_at DESC);


--
-- Name: badge_prints_reg_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX badge_prints_reg_idx ON public.badge_prints USING btree (event_id, registrant_id, printed_at DESC);


--
-- Name: badge_templates_default_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX badge_templates_default_idx ON public.badge_templates USING btree (event_id) WHERE is_default;


--
-- Name: badge_templates_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX badge_templates_event_idx ON public.badge_templates USING btree (event_id);


--
-- Name: check_in_log_registrant_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX check_in_log_registrant_id_idx ON public.check_in_log USING btree (registrant_id);


--
-- Name: checkin_scans_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checkin_scans_event_idx ON public.checkin_scans USING btree (event_id, scanned_at DESC);


--
-- Name: checkin_scans_reg_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checkin_scans_reg_idx ON public.checkin_scans USING btree (event_id, registrant_id);


--
-- Name: conflicts_submission_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX conflicts_submission_idx ON public.conflicts USING btree (submission_id, status);


--
-- Name: connection_messages_thread_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX connection_messages_thread_idx ON public.connection_messages USING btree (connection_id, created_at);


--
-- Name: connections_from_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX connections_from_idx ON public.connections USING btree (from_registrant_id, status);


--
-- Name: connections_pair_uk; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX connections_pair_uk ON public.connections USING btree (event_id, LEAST(from_registrant_id, to_registrant_id), GREATEST(from_registrant_id, to_registrant_id));


--
-- Name: connections_to_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX connections_to_idx ON public.connections USING btree (to_registrant_id, status);


--
-- Name: demo_requests_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX demo_requests_created_idx ON public.demo_requests USING btree (created_at DESC);


--
-- Name: demo_requests_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX demo_requests_open_idx ON public.demo_requests USING btree (created_at DESC) WHERE (status <> 'closed'::text);


--
-- Name: device_tokens_exh_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX device_tokens_exh_idx ON public.device_tokens USING btree (exhibitor_user_id);


--
-- Name: device_tokens_reg_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX device_tokens_reg_idx ON public.device_tokens USING btree (registrant_id);


--
-- Name: discount_codes_event_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX discount_codes_event_code_idx ON public.discount_codes USING btree (event_id, upper(code));


--
-- Name: discount_redemptions_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX discount_redemptions_order_idx ON public.discount_redemptions USING btree (order_id) WHERE (order_id IS NOT NULL);


--
-- Name: email_templates_event_key_lang; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX email_templates_event_key_lang ON public.email_templates USING btree (event_id, key, lang) WHERE (key IS NOT NULL);


--
-- Name: event_attendee_types_event_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_attendee_types_event_id_idx ON public.event_attendee_types USING btree (event_id);


--
-- Name: event_booth_units_event_code_uniq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX event_booth_units_event_code_uniq ON public.event_booth_units USING btree (event_id, code);


--
-- Name: event_booth_units_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_booth_units_event_idx ON public.event_booth_units USING btree (event_id);


--
-- Name: event_booth_units_hold_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_booth_units_hold_idx ON public.event_booth_units USING btree (reserved_until) WHERE (status = ANY (ARRAY['held'::text, 'awaiting_payment'::text]));


--
-- Name: event_booth_units_pkg_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_booth_units_pkg_idx ON public.event_booth_units USING btree (event_package_id);


--
-- Name: event_form_steps_event_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_form_steps_event_id_idx ON public.event_form_steps USING btree (event_id);


--
-- Name: event_interests_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_interests_event_idx ON public.event_interests USING btree (event_id, sort_order);


--
-- Name: event_interests_label_uk; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX event_interests_label_uk ON public.event_interests USING btree (event_id, lower(label));


--
-- Name: event_invitations_event_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX event_invitations_event_email_idx ON public.event_invitations USING btree (event_id, lower(email));


--
-- Name: event_invitations_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_invitations_event_idx ON public.event_invitations USING btree (event_id, created_at DESC);


--
-- Name: event_invitations_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_invitations_status_idx ON public.event_invitations USING btree (event_id, status);


--
-- Name: event_package_phases_pkg_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_package_phases_pkg_idx ON public.event_package_phases USING btree (event_package_id);


--
-- Name: event_packages_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_packages_event_idx ON public.event_packages USING btree (event_id);


--
-- Name: event_packages_event_pkg_uniq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX event_packages_event_pkg_uniq ON public.event_packages USING btree (event_id, package_id);


--
-- Name: event_pages_event_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_pages_event_id_idx ON public.event_pages USING btree (event_id);


--
-- Name: event_real_estate_projects_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_real_estate_projects_event_idx ON public.event_real_estate_projects USING btree (event_id);


--
-- Name: event_reg_fields_event_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_reg_fields_event_id_idx ON public.event_registration_fields USING btree (event_id);


--
-- Name: event_reg_fields_step_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_reg_fields_step_id_idx ON public.event_registration_fields USING btree (step_id);


--
-- Name: event_registration_fields_event_key_uniq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX event_registration_fields_event_key_uniq ON public.event_registration_fields USING btree (event_id, field_key) WHERE (field_key IS NOT NULL);


--
-- Name: event_seat_holds_expiry_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_seat_holds_expiry_idx ON public.event_seat_holds USING btree (expires_at);


--
-- Name: event_seat_holds_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_seat_holds_type_idx ON public.event_seat_holds USING btree (attendee_type_id);


--
-- Name: event_sections_page_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_sections_page_id_idx ON public.event_sections USING btree (page_id);


--
-- Name: events_tenant_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX events_tenant_id_idx ON public.events USING btree (tenant_id);


--
-- Name: exhibit_packages_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exhibit_packages_tenant_idx ON public.exhibit_packages USING btree (tenant_id);


--
-- Name: exhibitor_entitlements_pkg_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exhibitor_entitlements_pkg_idx ON public.exhibitor_entitlements USING btree (exhibitor_package_id);


--
-- Name: exhibitor_form_fields_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exhibitor_form_fields_event_idx ON public.exhibitor_form_fields USING btree (event_id, sort_order);


--
-- Name: exhibitor_interests_interest_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exhibitor_interests_interest_idx ON public.exhibitor_interests USING btree (interest_id);


--
-- Name: exhibitor_order_items_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exhibitor_order_items_order_idx ON public.exhibitor_order_items USING btree (order_id);


--
-- Name: exhibitor_order_items_product_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exhibitor_order_items_product_idx ON public.exhibitor_order_items USING btree (product_id) WHERE (product_id IS NOT NULL);


--
-- Name: exhibitor_orders_booth_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exhibitor_orders_booth_idx ON public.exhibitor_orders USING btree (exhibitor_id, created_at DESC);


--
-- Name: exhibitor_orders_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exhibitor_orders_event_idx ON public.exhibitor_orders USING btree (event_id, status);


--
-- Name: exhibitor_orders_hold_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exhibitor_orders_hold_idx ON public.exhibitor_orders USING btree (hold_expires_at) WHERE (status = 'pending'::text);


--
-- Name: exhibitor_orders_provider_ref_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exhibitor_orders_provider_ref_idx ON public.exhibitor_orders USING btree (provider, provider_ref) WHERE (provider_ref IS NOT NULL);


--
-- Name: exhibitor_orders_ref_uk; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX exhibitor_orders_ref_uk ON public.exhibitor_orders USING btree (exhibitor_id, reference);


--
-- Name: exhibitor_packages_exhibitor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exhibitor_packages_exhibitor_idx ON public.exhibitor_packages USING btree (exhibitor_id);


--
-- Name: exhibitor_packages_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exhibitor_packages_order_idx ON public.exhibitor_packages USING btree (order_id);


--
-- Name: exhibitor_packages_unit_uniq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX exhibitor_packages_unit_uniq ON public.exhibitor_packages USING btree (event_booth_unit_id) WHERE ((event_booth_unit_id IS NOT NULL) AND (status <> 'cancelled'::text));


--
-- Name: exhibitor_products_booth_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exhibitor_products_booth_idx ON public.exhibitor_products USING btree (exhibitor_id, active, sort_order);


--
-- Name: exhibitor_products_sku_uk; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX exhibitor_products_sku_uk ON public.exhibitor_products USING btree (exhibitor_id, lower(sku)) WHERE (sku IS NOT NULL);


--
-- Name: exhibitor_submissions_ver_uniq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX exhibitor_submissions_ver_uniq ON public.exhibitor_submissions USING btree (task_id, version);


--
-- Name: exhibitor_tasks_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exhibitor_tasks_due_idx ON public.exhibitor_tasks USING btree (due_at) WHERE (status IS DISTINCT FROM 'approved'::text);


--
-- Name: exhibitor_tasks_key_uniq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX exhibitor_tasks_key_uniq ON public.exhibitor_tasks USING btree (exhibitor_id, requirement_key);


--
-- Name: exhibitor_tokens_hash_uniq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX exhibitor_tokens_hash_uniq ON public.exhibitor_tokens USING btree (token_hash);


--
-- Name: exhibitor_tokens_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exhibitor_tokens_user_idx ON public.exhibitor_tokens USING btree (exhibitor_user_id);


--
-- Name: exhibitor_tokens_user_purpose_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exhibitor_tokens_user_purpose_idx ON public.exhibitor_tokens USING btree (exhibitor_user_id, purpose);


--
-- Name: exhibitor_users_email_uniq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX exhibitor_users_email_uniq ON public.exhibitor_users USING btree (exhibitor_id, lower(email));


--
-- Name: exhibitors_company_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exhibitors_company_idx ON public.exhibitors USING btree (tenant_company_id);


--
-- Name: exhibitors_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exhibitors_event_idx ON public.exhibitors USING btree (event_id);


--
-- Name: idx_audit_event; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_event ON public.audit_log USING btree (event_id, created_at DESC);


--
-- Name: idx_comms_registrant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_comms_registrant ON public.communications_log USING btree (registrant_id, sent_at DESC);


--
-- Name: idx_email_tpl_event; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_tpl_event ON public.email_templates USING btree (event_id);


--
-- Name: idx_exhibitor_users_email_lower; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_exhibitor_users_email_lower ON public.exhibitor_users USING btree (lower(email));


--
-- Name: idx_handouts_session; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_handouts_session ON public.session_handouts USING btree (session_id);


--
-- Name: idx_order_items_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_order_items_order ON public.order_items USING btree (order_id);


--
-- Name: idx_orders_event; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_event ON public.orders USING btree (event_id);


--
-- Name: idx_orders_idem; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_orders_idem ON public.orders USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: idx_orders_ref; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_ref ON public.orders USING btree (provider_ref);


--
-- Name: idx_orders_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_status ON public.orders USING btree (status);


--
-- Name: idx_phases_ticket; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_phases_ticket ON public.ticket_price_phases USING btree (ticket_id);


--
-- Name: idx_pv_event_day; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_pv_event_day ON public.page_views USING btree (event_id, created_at);


--
-- Name: idx_registrants_event_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_registrants_event_email ON public.registrants USING btree (event_id, lower(email));


--
-- Name: idx_registrants_event_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_registrants_event_status ON public.registrants USING btree (event_id, status);


--
-- Name: idx_sched_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sched_due ON public.scheduled_emails USING btree (status, send_at);


--
-- Name: idx_sched_event; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sched_event ON public.scheduled_emails USING btree (event_id, created_at DESC);


--
-- Name: idx_sess_checkin_reg; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sess_checkin_reg ON public.session_check_ins USING btree (registrant_id);


--
-- Name: idx_sess_checkin_session; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sess_checkin_session ON public.session_check_ins USING btree (session_id);


--
-- Name: idx_sess_speakers_spk; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sess_speakers_spk ON public.session_speakers USING btree (speaker_id);


--
-- Name: idx_sessions_event; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sessions_event ON public.sessions USING btree (event_id);


--
-- Name: idx_sessions_highlighted; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sessions_highlighted ON public.sessions USING btree (event_id, starts_at) WHERE (highlighted AND (NOT hidden));


--
-- Name: idx_sessions_track; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sessions_track ON public.sessions USING btree (track_id);


--
-- Name: idx_speakers_event; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_speakers_event ON public.speakers USING btree (event_id);


--
-- Name: idx_tickets_event; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_event ON public.tickets USING btree (event_id);


--
-- Name: idx_tpp_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tpp_tenant ON public.tenant_payment_providers USING btree (tenant_id);


--
-- Name: idx_tracks_event; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tracks_event ON public.tracks USING btree (event_id);


--
-- Name: idx_users_invite_token; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_users_invite_token ON public.users USING btree (invite_token) WHERE (invite_token IS NOT NULL);


--
-- Name: idx_users_reset_token; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_users_reset_token ON public.users USING btree (reset_token) WHERE (reset_token IS NOT NULL);


--
-- Name: idx_wa_msg_meta; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_wa_msg_meta ON public.whatsapp_messages USING btree (meta_message_id);


--
-- Name: idx_wa_msg_reg; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_wa_msg_reg ON public.whatsapp_messages USING btree (registrant_id, sent_at DESC);


--
-- Name: idx_wa_tpl_event; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_wa_tpl_event ON public.whatsapp_templates USING btree (event_id);


--
-- Name: judge_scores_reviewer_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX judge_scores_reviewer_idx ON public.judge_scores USING btree (reviewer_id, submitted_at);


--
-- Name: judging_sessions_call_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX judging_sessions_call_idx ON public.judging_sessions USING btree (call_id, competition_day);


--
-- Name: judging_sessions_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX judging_sessions_event_idx ON public.judging_sessions USING btree (event_id, status);


--
-- Name: judging_slots_session_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX judging_slots_session_idx ON public.judging_slots USING btree (judging_session_id, slot_order);


--
-- Name: lead_qualifiers_scope_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX lead_qualifiers_scope_idx ON public.lead_qualifiers USING btree (event_id, exhibitor_id, sort_order);


--
-- Name: leads_client_ref_uk; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX leads_client_ref_uk ON public.leads USING btree (exhibitor_id, client_ref) WHERE ((client_ref IS NOT NULL) AND (deleted_at IS NULL));


--
-- Name: leads_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leads_event_idx ON public.leads USING btree (event_id) WHERE (deleted_at IS NULL);


--
-- Name: leads_exhibitor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leads_exhibitor_idx ON public.leads USING btree (exhibitor_id) WHERE (deleted_at IS NULL);


--
-- Name: leads_exhibitor_registrant_uk; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX leads_exhibitor_registrant_uk ON public.leads USING btree (exhibitor_id, registrant_id) WHERE (deleted_at IS NULL);


--
-- Name: leads_product_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX leads_product_idx ON public.leads USING btree (product_id) WHERE (product_id IS NOT NULL);


--
-- Name: meeting_availability_exh_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meeting_availability_exh_idx ON public.meeting_availability USING btree (exhibitor_id, starts_at);


--
-- Name: meeting_availability_reg_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meeting_availability_reg_idx ON public.meeting_availability USING btree (registrant_id, starts_at);


--
-- Name: meetings_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meetings_event_idx ON public.meetings USING btree (event_id, starts_at);


--
-- Name: meetings_from_exh_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meetings_from_exh_idx ON public.meetings USING btree (from_exhibitor_id, starts_at) WHERE (from_exhibitor_id IS NOT NULL);


--
-- Name: meetings_from_reg_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meetings_from_reg_idx ON public.meetings USING btree (from_registrant_id, starts_at) WHERE (from_registrant_id IS NOT NULL);


--
-- Name: meetings_to_exh_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meetings_to_exh_idx ON public.meetings USING btree (to_exhibitor_id, starts_at) WHERE (to_exhibitor_id IS NOT NULL);


--
-- Name: meetings_to_reg_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meetings_to_reg_idx ON public.meetings USING btree (to_registrant_id, starts_at) WHERE (to_registrant_id IS NOT NULL);


--
-- Name: meta_ads_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meta_ads_tenant_idx ON public.meta_ads USING btree (tenant_id);


--
-- Name: meta_adsets_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meta_adsets_tenant_idx ON public.meta_adsets USING btree (tenant_id);


--
-- Name: meta_campaigns_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meta_campaigns_tenant_idx ON public.meta_campaigns USING btree (tenant_id);


--
-- Name: meta_creatives_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meta_creatives_tenant_idx ON public.meta_creatives USING btree (tenant_id);


--
-- Name: meta_sync_log_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meta_sync_log_tenant_idx ON public.meta_sync_log USING btree (tenant_id, created_at DESC);


--
-- Name: order_items_pkg_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX order_items_pkg_idx ON public.order_items USING btree (event_package_id);


--
-- Name: orders_exhibitor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_exhibitor_idx ON public.orders USING btree (exhibitor_id);


--
-- Name: orders_payment_reference_uniq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX orders_payment_reference_uniq ON public.orders USING btree (payment_reference) WHERE (payment_reference IS NOT NULL);


--
-- Name: orders_submission_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX orders_submission_idx ON public.orders USING btree (submission_id) WHERE (submission_id IS NOT NULL);


--
-- Name: package_applications_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX package_applications_event_idx ON public.package_applications USING btree (event_id, status);


--
-- Name: package_entitlements_one_booth_space; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX package_entitlements_one_booth_space ON public.package_entitlements USING btree (package_id) WHERE (kind = 'booth_space'::text);


--
-- Name: package_entitlements_package_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX package_entitlements_package_idx ON public.package_entitlements USING btree (package_id);


--
-- Name: package_requirements_pkg_key_uniq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX package_requirements_pkg_key_uniq ON public.package_requirements USING btree (package_id, key);


--
-- Name: password_reset_tokens_hash_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX password_reset_tokens_hash_idx ON public.password_reset_tokens USING btree (token_hash);


--
-- Name: password_reset_tokens_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX password_reset_tokens_user_idx ON public.password_reset_tokens USING btree (user_id);


--
-- Name: payment_proofs_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX payment_proofs_order_idx ON public.payment_proofs USING btree (order_id, status);


--
-- Name: rate_limit_counters_window_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rate_limit_counters_window_idx ON public.rate_limit_counters USING btree (window_start);


--
-- Name: real_estate_projects_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX real_estate_projects_tenant_idx ON public.real_estate_projects USING btree (tenant_id);


--
-- Name: real_estate_scenes_project_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX real_estate_scenes_project_idx ON public.real_estate_scenes USING btree (project_id);


--
-- Name: real_estate_units_project_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX real_estate_units_project_idx ON public.real_estate_units USING btree (project_id);


--
-- Name: real_estate_units_scene_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX real_estate_units_scene_idx ON public.real_estate_units USING btree (scene_id);


--
-- Name: refunds_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX refunds_event_idx ON public.refunds USING btree (event_id, created_at DESC);


--
-- Name: refunds_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX refunds_order_idx ON public.refunds USING btree (order_id);


--
-- Name: registrant_interests_interest_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX registrant_interests_interest_idx ON public.registrant_interests USING btree (interest_id);


--
-- Name: registrants_event_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX registrants_event_email_idx ON public.registrants USING btree (event_id, lower(email));


--
-- Name: registrants_event_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX registrants_event_id_idx ON public.registrants USING btree (event_id);


--
-- Name: registrants_exhibitor_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX registrants_exhibitor_idx ON public.registrants USING btree (exhibitor_id);


--
-- Name: registrants_group_leader_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX registrants_group_leader_idx ON public.registrants USING btree (group_leader_id) WHERE (group_leader_id IS NOT NULL);


--
-- Name: registrants_qr_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX registrants_qr_code_idx ON public.registrants USING btree (qr_code);


--
-- Name: registration_responses_registrant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX registration_responses_registrant_idx ON public.registration_responses USING btree (registrant_id);


--
-- Name: review_assignments_reviewer_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX review_assignments_reviewer_idx ON public.review_assignments USING btree (reviewer_id, status, due_at);


--
-- Name: review_assignments_submission_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX review_assignments_submission_idx ON public.review_assignments USING btree (submission_id, round);


--
-- Name: reviewers_email_uk; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX reviewers_email_uk ON public.reviewers USING btree (event_id, lower(email));


--
-- Name: reviewers_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX reviewers_event_idx ON public.reviewers USING btree (event_id, status);


--
-- Name: reviewers_judge_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX reviewers_judge_idx ON public.reviewers USING btree (event_id) WHERE is_judge;


--
-- Name: reviewers_token_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX reviewers_token_idx ON public.reviewers USING btree (portal_token_hash) WHERE (portal_token_hash IS NOT NULL);


--
-- Name: reviews_assignment_uk; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX reviews_assignment_uk ON public.reviews USING btree (assignment_id);


--
-- Name: rubric_criteria_rubric_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rubric_criteria_rubric_idx ON public.rubric_criteria USING btree (rubric_id, sort_order);


--
-- Name: rubrics_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rubrics_tenant_idx ON public.rubrics USING btree (tenant_id);


--
-- Name: seating_assign_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX seating_assign_event_idx ON public.seating_assignments USING btree (event_id, room_id);


--
-- Name: seating_assign_reg_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX seating_assign_reg_idx ON public.seating_assignments USING btree (registrant_id);


--
-- Name: seating_decor_room_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX seating_decor_room_idx ON public.seating_decor USING btree (room_id, sort_order);


--
-- Name: seating_groups_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX seating_groups_event_idx ON public.seating_groups USING btree (event_id, room_id, sort_order);


--
-- Name: seating_rooms_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX seating_rooms_event_idx ON public.seating_rooms USING btree (event_id, sort_order);


--
-- Name: session_bookmarks_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX session_bookmarks_event_idx ON public.session_bookmarks USING btree (event_id, session_id);


--
-- Name: session_bookmarks_reg_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX session_bookmarks_reg_idx ON public.session_bookmarks USING btree (registrant_id);


--
-- Name: session_change_requests_open_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX session_change_requests_open_idx ON public.session_change_requests USING btree (event_id, status, created_at DESC);


--
-- Name: session_change_requests_session_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX session_change_requests_session_idx ON public.session_change_requests USING btree (session_id, speaker_id);


--
-- Name: session_interests_interest_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX session_interests_interest_idx ON public.session_interests USING btree (interest_id);


--
-- Name: session_questions_registrant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX session_questions_registrant_idx ON public.session_questions USING btree (registrant_id) WHERE (registrant_id IS NOT NULL);


--
-- Name: session_questions_session_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX session_questions_session_idx ON public.session_questions USING btree (session_id, vote_count DESC, created_at);


--
-- Name: sessions_event_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sessions_event_id_idx ON public.sessions USING btree (event_id);


--
-- Name: sessions_submission_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sessions_submission_idx ON public.sessions USING btree (submission_id) WHERE (submission_id IS NOT NULL);


--
-- Name: sessions_track_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sessions_track_id_idx ON public.sessions USING btree (track_id);


--
-- Name: site_chat_messages_chat_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX site_chat_messages_chat_idx ON public.site_chat_messages USING btree (chat_id, id);


--
-- Name: site_chats_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX site_chats_created_idx ON public.site_chats USING btree (created_at DESC);


--
-- Name: site_chats_lead_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX site_chats_lead_idx ON public.site_chats USING btree (created_at DESC) WHERE (demo_request_id IS NOT NULL);


--
-- Name: speakers_event_email_uniq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX speakers_event_email_uniq ON public.speakers USING btree (event_id, lower(email)) WHERE (email IS NOT NULL);


--
-- Name: speakers_portal_token_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX speakers_portal_token_idx ON public.speakers USING btree (portal_token_hash) WHERE (portal_token_hash IS NOT NULL);


--
-- Name: sponsor_tiers_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sponsor_tiers_event_idx ON public.sponsor_tiers USING btree (event_id, sort_order);


--
-- Name: sponsors_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sponsors_event_idx ON public.sponsors USING btree (event_id, sort_order);


--
-- Name: submission_authors_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX submission_authors_email_idx ON public.submission_authors USING btree (lower(email)) WHERE (email IS NOT NULL);


--
-- Name: submission_authors_sub_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX submission_authors_sub_idx ON public.submission_authors USING btree (submission_id, order_index);


--
-- Name: submission_calls_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX submission_calls_event_idx ON public.submission_calls USING btree (event_id, status);


--
-- Name: submission_calls_slug_uk; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX submission_calls_slug_uk ON public.submission_calls USING btree (event_id, lower(slug));


--
-- Name: submission_files_poster_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX submission_files_poster_idx ON public.submission_files USING btree (submission_id) WHERE (kind = 'poster'::text);


--
-- Name: submission_files_sub_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX submission_files_sub_idx ON public.submission_files USING btree (submission_id, kind, sort_order);


--
-- Name: submission_program_links_enforcement_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX submission_program_links_enforcement_idx ON public.submission_program_links USING btree (enforcement_status, register_by);


--
-- Name: submission_program_links_session_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX submission_program_links_session_idx ON public.submission_program_links USING btree (session_id) WHERE (session_id IS NOT NULL);


--
-- Name: submission_tracks_call_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX submission_tracks_call_idx ON public.submission_tracks USING btree (call_id, sort_order);


--
-- Name: submissions_author_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX submissions_author_idx ON public.submissions USING btree (submitting_author_id, status);


--
-- Name: submissions_call_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX submissions_call_idx ON public.submissions USING btree (call_id, status);


--
-- Name: submissions_eposter_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX submissions_eposter_idx ON public.submissions USING btree (event_id) WHERE eposter_published;


--
-- Name: submissions_fee_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX submissions_fee_due_idx ON public.submissions USING btree (call_id) WHERE (fee_status = 'due'::text);


--
-- Name: submissions_form_data_gin; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX submissions_form_data_gin ON public.submissions USING gin (form_data jsonb_path_ops);


--
-- Name: submissions_reference_uk; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX submissions_reference_uk ON public.submissions USING btree (call_id, upper(reference_code)) WHERE (reference_code IS NOT NULL);


--
-- Name: submissions_title_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX submissions_title_idx ON public.submissions USING btree (call_id, title_normalized) WHERE (title_normalized IS NOT NULL);


--
-- Name: submitters_email_uk; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX submitters_email_uk ON public.submitters USING btree (tenant_id, lower(email));


--
-- Name: submitters_token_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX submitters_token_idx ON public.submitters USING btree (portal_token_hash) WHERE (portal_token_hash IS NOT NULL);


--
-- Name: survey_questions_survey_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX survey_questions_survey_idx ON public.survey_questions USING btree (survey_id, sort_order);


--
-- Name: survey_responses_client_ref_uk; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX survey_responses_client_ref_uk ON public.survey_responses USING btree (survey_id, client_ref) WHERE (client_ref IS NOT NULL);


--
-- Name: survey_responses_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX survey_responses_event_idx ON public.survey_responses USING btree (event_id, submitted_at DESC);


--
-- Name: survey_responses_key_uk; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX survey_responses_key_uk ON public.survey_responses USING btree (survey_id, respondent_key) WHERE (respondent_key IS NOT NULL);


--
-- Name: survey_responses_registrant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX survey_responses_registrant_idx ON public.survey_responses USING btree (survey_id, registrant_id) WHERE (registrant_id IS NOT NULL);


--
-- Name: surveys_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX surveys_event_idx ON public.surveys USING btree (event_id, created_at DESC);


--
-- Name: surveys_live_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX surveys_live_idx ON public.surveys USING btree (session_id, kind, status) WHERE (session_id IS NOT NULL);


--
-- Name: surveys_session_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX surveys_session_idx ON public.surveys USING btree (session_id) WHERE (session_id IS NOT NULL);


--
-- Name: tenant_api_keys_hash_uk; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX tenant_api_keys_hash_uk ON public.tenant_api_keys USING btree (key_hash);


--
-- Name: tenant_api_keys_live_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tenant_api_keys_live_idx ON public.tenant_api_keys USING btree (tenant_id) WHERE (revoked_at IS NULL);


--
-- Name: tenant_companies_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tenant_companies_name_idx ON public.tenant_companies USING btree (tenant_id, lower(name));


--
-- Name: tenant_companies_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tenant_companies_tenant_idx ON public.tenant_companies USING btree (tenant_id);


--
-- Name: tenant_media_event_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tenant_media_event_id_idx ON public.tenant_media USING btree (event_id);


--
-- Name: tenant_media_tenant_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tenant_media_tenant_id_idx ON public.tenant_media USING btree (tenant_id);


--
-- Name: tenant_sso_domain_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tenant_sso_domain_idx ON public.tenant_sso_connections USING btree (lower(email_domain));


--
-- Name: tenant_venue_halls_venue_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tenant_venue_halls_venue_idx ON public.tenant_venue_halls USING btree (venue_id);


--
-- Name: tenant_venues_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tenant_venues_tenant_idx ON public.tenant_venues USING btree (tenant_id);


--
-- Name: tpp_exhibitor_provider_uk; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX tpp_exhibitor_provider_uk ON public.tenant_payment_providers USING btree (exhibitor_id, provider) WHERE (exhibitor_id IS NOT NULL);


--
-- Name: tpp_tenant_own_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tpp_tenant_own_idx ON public.tenant_payment_providers USING btree (tenant_id) WHERE (exhibitor_id IS NULL);


--
-- Name: twc_tenant_uk; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX twc_tenant_uk ON public.tenant_whatsapp_connections USING btree (tenant_id);


--
-- Name: twc_waba_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX twc_waba_idx ON public.tenant_whatsapp_connections USING btree (waba_id);


--
-- Name: twn_conn_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX twn_conn_idx ON public.tenant_whatsapp_numbers USING btree (connection_id);


--
-- Name: twn_phone_number_uk; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX twn_phone_number_uk ON public.tenant_whatsapp_numbers USING btree (phone_number_id);


--
-- Name: users_tenant_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX users_tenant_id_idx ON public.users USING btree (tenant_id);


--
-- Name: venue_maps_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX venue_maps_event_idx ON public.venue_maps USING btree (event_id, sort_order);


--
-- Name: venue_pins_map_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX venue_pins_map_idx ON public.venue_pins USING btree (map_id, sort_order);


--
-- Name: webhooks_api_key_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX webhooks_api_key_idx ON public.webhooks USING btree (api_key_id) WHERE (api_key_id IS NOT NULL);


--
-- Name: webhooks_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX webhooks_event_idx ON public.webhooks USING btree (event_id) WHERE is_active;


--
-- Name: whatsapp_campaigns_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX whatsapp_campaigns_due_idx ON public.whatsapp_campaigns USING btree (scheduled_at) WHERE (status = ANY (ARRAY['scheduled'::text, 'sending'::text]));


--
-- Name: whatsapp_campaigns_event_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX whatsapp_campaigns_event_idx ON public.whatsapp_campaigns USING btree (event_id, created_at DESC);


--
-- Name: whatsapp_messages_campaign_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX whatsapp_messages_campaign_idx ON public.whatsapp_messages USING btree (campaign_id);


--
-- Name: audit_log audit_log_no_rewrite; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_log_no_rewrite BEFORE DELETE OR UPDATE ON public.audit_log FOR EACH ROW EXECUTE FUNCTION public.audit_log_immutable();


--
-- Name: announcements announcements_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.announcements
    ADD CONSTRAINT announcements_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: announcements announcements_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.announcements
    ADD CONSTRAINT announcements_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: app_events app_events_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_events
    ADD CONSTRAINT app_events_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: app_events app_events_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_events
    ADD CONSTRAINT app_events_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE SET NULL;


--
-- Name: badge_print_jobs badge_print_jobs_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.badge_print_jobs
    ADD CONSTRAINT badge_print_jobs_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: badge_print_jobs badge_print_jobs_printed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.badge_print_jobs
    ADD CONSTRAINT badge_print_jobs_printed_by_fkey FOREIGN KEY (printed_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: badge_print_jobs badge_print_jobs_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.badge_print_jobs
    ADD CONSTRAINT badge_print_jobs_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE CASCADE;


--
-- Name: badge_print_jobs badge_print_jobs_requested_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.badge_print_jobs
    ADD CONSTRAINT badge_print_jobs_requested_by_fkey FOREIGN KEY (requested_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: badge_print_jobs badge_print_jobs_template_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.badge_print_jobs
    ADD CONSTRAINT badge_print_jobs_template_id_fkey FOREIGN KEY (template_id) REFERENCES public.badge_templates(id) ON DELETE SET NULL;


--
-- Name: badge_prints badge_prints_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.badge_prints
    ADD CONSTRAINT badge_prints_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE SET NULL;


--
-- Name: badge_prints badge_prints_template_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.badge_prints
    ADD CONSTRAINT badge_prints_template_id_fkey FOREIGN KEY (template_id) REFERENCES public.badge_templates(id) ON DELETE SET NULL;


--
-- Name: badge_settings badge_settings_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.badge_settings
    ADD CONSTRAINT badge_settings_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: badge_templates badge_templates_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.badge_templates
    ADD CONSTRAINT badge_templates_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: badge_templates badge_templates_requires_survey_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.badge_templates
    ADD CONSTRAINT badge_templates_requires_survey_id_fkey FOREIGN KEY (requires_survey_id) REFERENCES public.surveys(id) ON DELETE SET NULL;


--
-- Name: check_in_log check_in_log_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.check_in_log
    ADD CONSTRAINT check_in_log_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE CASCADE;


--
-- Name: check_in_log check_in_log_scanned_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.check_in_log
    ADD CONSTRAINT check_in_log_scanned_by_fkey FOREIGN KEY (scanned_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: checkin_scans checkin_scans_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checkin_scans
    ADD CONSTRAINT checkin_scans_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: checkin_scans checkin_scans_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checkin_scans
    ADD CONSTRAINT checkin_scans_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE CASCADE;


--
-- Name: communications_log communications_log_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.communications_log
    ADD CONSTRAINT communications_log_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE CASCADE;


--
-- Name: conflicts conflicts_resolved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conflicts
    ADD CONSTRAINT conflicts_resolved_by_fkey FOREIGN KEY (resolved_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: conflicts conflicts_reviewer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conflicts
    ADD CONSTRAINT conflicts_reviewer_id_fkey FOREIGN KEY (reviewer_id) REFERENCES public.reviewers(id) ON DELETE CASCADE;


--
-- Name: conflicts conflicts_submission_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conflicts
    ADD CONSTRAINT conflicts_submission_id_fkey FOREIGN KEY (submission_id) REFERENCES public.submissions(id) ON DELETE CASCADE;


--
-- Name: connection_messages connection_messages_connection_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.connection_messages
    ADD CONSTRAINT connection_messages_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES public.connections(id) ON DELETE CASCADE;


--
-- Name: connection_messages connection_messages_sender_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.connection_messages
    ADD CONSTRAINT connection_messages_sender_id_fkey FOREIGN KEY (sender_id) REFERENCES public.registrants(id) ON DELETE CASCADE;


--
-- Name: connections connections_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.connections
    ADD CONSTRAINT connections_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: connections connections_from_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.connections
    ADD CONSTRAINT connections_from_registrant_id_fkey FOREIGN KEY (from_registrant_id) REFERENCES public.registrants(id) ON DELETE CASCADE;


--
-- Name: connections connections_to_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.connections
    ADD CONSTRAINT connections_to_registrant_id_fkey FOREIGN KEY (to_registrant_id) REFERENCES public.registrants(id) ON DELETE CASCADE;


--
-- Name: decisions decisions_decided_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.decisions
    ADD CONSTRAINT decisions_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: decisions decisions_submission_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.decisions
    ADD CONSTRAINT decisions_submission_id_fkey FOREIGN KEY (submission_id) REFERENCES public.submissions(id) ON DELETE CASCADE;


--
-- Name: demo_requests demo_requests_handled_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.demo_requests
    ADD CONSTRAINT demo_requests_handled_by_fkey FOREIGN KEY (handled_by) REFERENCES public.employees(id) ON DELETE SET NULL;


--
-- Name: device_tokens device_tokens_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.device_tokens
    ADD CONSTRAINT device_tokens_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: device_tokens device_tokens_exhibitor_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.device_tokens
    ADD CONSTRAINT device_tokens_exhibitor_user_id_fkey FOREIGN KEY (exhibitor_user_id) REFERENCES public.exhibitor_users(id) ON DELETE CASCADE;


--
-- Name: device_tokens device_tokens_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.device_tokens
    ADD CONSTRAINT device_tokens_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE CASCADE;


--
-- Name: discount_codes discount_codes_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.discount_codes
    ADD CONSTRAINT discount_codes_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: discount_redemptions discount_redemptions_code_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.discount_redemptions
    ADD CONSTRAINT discount_redemptions_code_id_fkey FOREIGN KEY (code_id) REFERENCES public.discount_codes(id) ON DELETE CASCADE;


--
-- Name: discount_redemptions discount_redemptions_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.discount_redemptions
    ADD CONSTRAINT discount_redemptions_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE SET NULL;


--
-- Name: event_attendee_types event_attendee_types_badge_template_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_attendee_types
    ADD CONSTRAINT event_attendee_types_badge_template_id_fkey FOREIGN KEY (badge_template_id) REFERENCES public.badge_templates(id) ON DELETE SET NULL;


--
-- Name: event_attendee_types event_attendee_types_confirmation_template_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_attendee_types
    ADD CONSTRAINT event_attendee_types_confirmation_template_id_fkey FOREIGN KEY (confirmation_template_id) REFERENCES public.email_templates(id) ON DELETE SET NULL;


--
-- Name: event_attendee_types event_attendee_types_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_attendee_types
    ADD CONSTRAINT event_attendee_types_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: event_booth_units event_booth_units_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_booth_units
    ADD CONSTRAINT event_booth_units_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: event_booth_units event_booth_units_event_package_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_booth_units
    ADD CONSTRAINT event_booth_units_event_package_id_fkey FOREIGN KEY (event_package_id) REFERENCES public.event_packages(id) ON DELETE SET NULL;


--
-- Name: event_booth_units event_booth_units_hall_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_booth_units
    ADD CONSTRAINT event_booth_units_hall_id_fkey FOREIGN KEY (hall_id) REFERENCES public.tenant_venue_halls(id) ON DELETE SET NULL;


--
-- Name: event_enabled_providers event_enabled_providers_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_enabled_providers
    ADD CONSTRAINT event_enabled_providers_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES public.tenant_payment_providers(id) ON DELETE CASCADE;


--
-- Name: event_form_steps event_form_steps_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_form_steps
    ADD CONSTRAINT event_form_steps_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: event_interests event_interests_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_interests
    ADD CONSTRAINT event_interests_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: event_invitations event_invitations_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_invitations
    ADD CONSTRAINT event_invitations_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: event_invitations event_invitations_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_invitations
    ADD CONSTRAINT event_invitations_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE SET NULL;


--
-- Name: event_package_phases event_package_phases_event_package_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_package_phases
    ADD CONSTRAINT event_package_phases_event_package_id_fkey FOREIGN KEY (event_package_id) REFERENCES public.event_packages(id) ON DELETE CASCADE;


--
-- Name: event_packages event_packages_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_packages
    ADD CONSTRAINT event_packages_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: event_packages event_packages_package_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_packages
    ADD CONSTRAINT event_packages_package_id_fkey FOREIGN KEY (package_id) REFERENCES public.exhibit_packages(id) ON DELETE RESTRICT;


--
-- Name: event_pages event_pages_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_pages
    ADD CONSTRAINT event_pages_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: event_promo_codes event_promo_codes_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_promo_codes
    ADD CONSTRAINT event_promo_codes_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: event_real_estate_projects event_real_estate_projects_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_real_estate_projects
    ADD CONSTRAINT event_real_estate_projects_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: event_real_estate_projects event_real_estate_projects_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_real_estate_projects
    ADD CONSTRAINT event_real_estate_projects_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.real_estate_projects(id) ON DELETE CASCADE;


--
-- Name: event_registration_fields event_registration_fields_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_registration_fields
    ADD CONSTRAINT event_registration_fields_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: event_registration_fields event_registration_fields_step_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_registration_fields
    ADD CONSTRAINT event_registration_fields_step_id_fkey FOREIGN KEY (step_id) REFERENCES public.event_form_steps(id) ON DELETE SET NULL;


--
-- Name: event_seat_holds event_seat_holds_attendee_type_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_seat_holds
    ADD CONSTRAINT event_seat_holds_attendee_type_id_fkey FOREIGN KEY (attendee_type_id) REFERENCES public.event_attendee_types(id) ON DELETE CASCADE;


--
-- Name: event_sections event_sections_page_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_sections
    ADD CONSTRAINT event_sections_page_id_fkey FOREIGN KEY (page_id) REFERENCES public.event_pages(id) ON DELETE CASCADE;


--
-- Name: events events_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: exhibit_packages exhibit_packages_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibit_packages
    ADD CONSTRAINT exhibit_packages_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: exhibitor_entitlements exhibitor_entitlements_exhibitor_package_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_entitlements
    ADD CONSTRAINT exhibitor_entitlements_exhibitor_package_id_fkey FOREIGN KEY (exhibitor_package_id) REFERENCES public.exhibitor_packages(id) ON DELETE CASCADE;


--
-- Name: exhibitor_entitlements exhibitor_entitlements_fulfilled_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_entitlements
    ADD CONSTRAINT exhibitor_entitlements_fulfilled_by_fkey FOREIGN KEY (fulfilled_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: exhibitor_entitlements exhibitor_entitlements_owner_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_entitlements
    ADD CONSTRAINT exhibitor_entitlements_owner_user_id_fkey FOREIGN KEY (owner_user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: exhibitor_form_fields exhibitor_form_fields_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_form_fields
    ADD CONSTRAINT exhibitor_form_fields_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: exhibitor_interests exhibitor_interests_exhibitor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_interests
    ADD CONSTRAINT exhibitor_interests_exhibitor_id_fkey FOREIGN KEY (exhibitor_id) REFERENCES public.exhibitors(id) ON DELETE CASCADE;


--
-- Name: exhibitor_interests exhibitor_interests_interest_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_interests
    ADD CONSTRAINT exhibitor_interests_interest_id_fkey FOREIGN KEY (interest_id) REFERENCES public.event_interests(id) ON DELETE CASCADE;


--
-- Name: exhibitor_order_items exhibitor_order_items_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_order_items
    ADD CONSTRAINT exhibitor_order_items_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.exhibitor_orders(id) ON DELETE CASCADE;


--
-- Name: exhibitor_order_items exhibitor_order_items_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_order_items
    ADD CONSTRAINT exhibitor_order_items_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.exhibitor_products(id) ON DELETE SET NULL;


--
-- Name: exhibitor_orders exhibitor_orders_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_orders
    ADD CONSTRAINT exhibitor_orders_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: exhibitor_orders exhibitor_orders_exhibitor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_orders
    ADD CONSTRAINT exhibitor_orders_exhibitor_id_fkey FOREIGN KEY (exhibitor_id) REFERENCES public.exhibitors(id) ON DELETE CASCADE;


--
-- Name: exhibitor_orders exhibitor_orders_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_orders
    ADD CONSTRAINT exhibitor_orders_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES public.tenant_payment_providers(id) ON DELETE SET NULL;


--
-- Name: exhibitor_orders exhibitor_orders_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_orders
    ADD CONSTRAINT exhibitor_orders_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE SET NULL;


--
-- Name: exhibitor_packages exhibitor_packages_event_booth_unit_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_packages
    ADD CONSTRAINT exhibitor_packages_event_booth_unit_id_fkey FOREIGN KEY (event_booth_unit_id) REFERENCES public.event_booth_units(id) ON DELETE SET NULL;


--
-- Name: exhibitor_packages exhibitor_packages_event_package_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_packages
    ADD CONSTRAINT exhibitor_packages_event_package_id_fkey FOREIGN KEY (event_package_id) REFERENCES public.event_packages(id) ON DELETE RESTRICT;


--
-- Name: exhibitor_packages exhibitor_packages_exhibitor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_packages
    ADD CONSTRAINT exhibitor_packages_exhibitor_id_fkey FOREIGN KEY (exhibitor_id) REFERENCES public.exhibitors(id) ON DELETE CASCADE;


--
-- Name: exhibitor_packages exhibitor_packages_granted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_packages
    ADD CONSTRAINT exhibitor_packages_granted_by_fkey FOREIGN KEY (granted_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: exhibitor_packages exhibitor_packages_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_packages
    ADD CONSTRAINT exhibitor_packages_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE SET NULL;


--
-- Name: exhibitor_products exhibitor_products_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_products
    ADD CONSTRAINT exhibitor_products_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: exhibitor_products exhibitor_products_exhibitor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_products
    ADD CONSTRAINT exhibitor_products_exhibitor_id_fkey FOREIGN KEY (exhibitor_id) REFERENCES public.exhibitors(id) ON DELETE CASCADE;


--
-- Name: exhibitor_submissions exhibitor_submissions_reviewed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_submissions
    ADD CONSTRAINT exhibitor_submissions_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: exhibitor_submissions exhibitor_submissions_task_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_submissions
    ADD CONSTRAINT exhibitor_submissions_task_id_fkey FOREIGN KEY (task_id) REFERENCES public.exhibitor_tasks(id) ON DELETE CASCADE;


--
-- Name: exhibitor_tasks exhibitor_tasks_exhibitor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_tasks
    ADD CONSTRAINT exhibitor_tasks_exhibitor_id_fkey FOREIGN KEY (exhibitor_id) REFERENCES public.exhibitors(id) ON DELETE CASCADE;


--
-- Name: exhibitor_tokens exhibitor_tokens_exhibitor_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_tokens
    ADD CONSTRAINT exhibitor_tokens_exhibitor_user_id_fkey FOREIGN KEY (exhibitor_user_id) REFERENCES public.exhibitor_users(id) ON DELETE CASCADE;


--
-- Name: exhibitor_users exhibitor_users_exhibitor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitor_users
    ADD CONSTRAINT exhibitor_users_exhibitor_id_fkey FOREIGN KEY (exhibitor_id) REFERENCES public.exhibitors(id) ON DELETE CASCADE;


--
-- Name: exhibitors exhibitors_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitors
    ADD CONSTRAINT exhibitors_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: exhibitors exhibitors_tenant_company_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exhibitors
    ADD CONSTRAINT exhibitors_tenant_company_id_fkey FOREIGN KEY (tenant_company_id) REFERENCES public.tenant_companies(id) ON DELETE SET NULL;


--
-- Name: judge_scores judge_scores_judging_slot_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.judge_scores
    ADD CONSTRAINT judge_scores_judging_slot_id_fkey FOREIGN KEY (judging_slot_id) REFERENCES public.judging_slots(id) ON DELETE CASCADE;


--
-- Name: judge_scores judge_scores_reviewer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.judge_scores
    ADD CONSTRAINT judge_scores_reviewer_id_fkey FOREIGN KEY (reviewer_id) REFERENCES public.reviewers(id) ON DELETE CASCADE;


--
-- Name: judging_sessions judging_sessions_call_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.judging_sessions
    ADD CONSTRAINT judging_sessions_call_id_fkey FOREIGN KEY (call_id) REFERENCES public.submission_calls(id) ON DELETE CASCADE;


--
-- Name: judging_sessions judging_sessions_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.judging_sessions
    ADD CONSTRAINT judging_sessions_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: judging_sessions judging_sessions_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.judging_sessions
    ADD CONSTRAINT judging_sessions_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE SET NULL;


--
-- Name: judging_slots judging_slots_judging_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.judging_slots
    ADD CONSTRAINT judging_slots_judging_session_id_fkey FOREIGN KEY (judging_session_id) REFERENCES public.judging_sessions(id) ON DELETE CASCADE;


--
-- Name: judging_slots judging_slots_submission_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.judging_slots
    ADD CONSTRAINT judging_slots_submission_id_fkey FOREIGN KEY (submission_id) REFERENCES public.submissions(id) ON DELETE CASCADE;


--
-- Name: lead_answers lead_answers_lead_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lead_answers
    ADD CONSTRAINT lead_answers_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads(id) ON DELETE CASCADE;


--
-- Name: lead_answers lead_answers_qualifier_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lead_answers
    ADD CONSTRAINT lead_answers_qualifier_id_fkey FOREIGN KEY (qualifier_id) REFERENCES public.lead_qualifiers(id) ON DELETE CASCADE;


--
-- Name: lead_capture_settings lead_capture_settings_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lead_capture_settings
    ADD CONSTRAINT lead_capture_settings_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: lead_qualifiers lead_qualifiers_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lead_qualifiers
    ADD CONSTRAINT lead_qualifiers_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: lead_qualifiers lead_qualifiers_exhibitor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lead_qualifiers
    ADD CONSTRAINT lead_qualifiers_exhibitor_id_fkey FOREIGN KEY (exhibitor_id) REFERENCES public.exhibitors(id) ON DELETE CASCADE;


--
-- Name: leads leads_captured_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_captured_by_fkey FOREIGN KEY (captured_by) REFERENCES public.exhibitor_users(id) ON DELETE SET NULL;


--
-- Name: leads leads_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: leads leads_exhibitor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_exhibitor_id_fkey FOREIGN KEY (exhibitor_id) REFERENCES public.exhibitors(id) ON DELETE CASCADE;


--
-- Name: leads leads_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.exhibitor_products(id) ON DELETE SET NULL;


--
-- Name: leads leads_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE CASCADE;


--
-- Name: meeting_availability meeting_availability_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meeting_availability
    ADD CONSTRAINT meeting_availability_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: meeting_availability meeting_availability_exhibitor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meeting_availability
    ADD CONSTRAINT meeting_availability_exhibitor_id_fkey FOREIGN KEY (exhibitor_id) REFERENCES public.exhibitors(id) ON DELETE CASCADE;


--
-- Name: meeting_availability meeting_availability_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meeting_availability
    ADD CONSTRAINT meeting_availability_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE CASCADE;


--
-- Name: meetings meetings_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meetings
    ADD CONSTRAINT meetings_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: meetings meetings_from_exhibitor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meetings
    ADD CONSTRAINT meetings_from_exhibitor_id_fkey FOREIGN KEY (from_exhibitor_id) REFERENCES public.exhibitors(id) ON DELETE CASCADE;


--
-- Name: meetings meetings_from_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meetings
    ADD CONSTRAINT meetings_from_registrant_id_fkey FOREIGN KEY (from_registrant_id) REFERENCES public.registrants(id) ON DELETE CASCADE;


--
-- Name: meetings meetings_to_exhibitor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meetings
    ADD CONSTRAINT meetings_to_exhibitor_id_fkey FOREIGN KEY (to_exhibitor_id) REFERENCES public.exhibitors(id) ON DELETE CASCADE;


--
-- Name: meetings meetings_to_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meetings
    ADD CONSTRAINT meetings_to_registrant_id_fkey FOREIGN KEY (to_registrant_id) REFERENCES public.registrants(id) ON DELETE CASCADE;


--
-- Name: meta_ads meta_ads_adset_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_ads
    ADD CONSTRAINT meta_ads_adset_id_fkey FOREIGN KEY (adset_id) REFERENCES public.meta_adsets(id) ON DELETE CASCADE;


--
-- Name: meta_ads meta_ads_creative_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_ads
    ADD CONSTRAINT meta_ads_creative_id_fkey FOREIGN KEY (creative_id) REFERENCES public.meta_creatives(id) ON DELETE SET NULL;


--
-- Name: meta_ads meta_ads_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_ads
    ADD CONSTRAINT meta_ads_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: meta_adsets meta_adsets_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_adsets
    ADD CONSTRAINT meta_adsets_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.meta_campaigns(id) ON DELETE CASCADE;


--
-- Name: meta_adsets meta_adsets_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_adsets
    ADD CONSTRAINT meta_adsets_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: meta_campaigns meta_campaigns_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_campaigns
    ADD CONSTRAINT meta_campaigns_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: meta_connections meta_connections_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_connections
    ADD CONSTRAINT meta_connections_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: meta_creatives meta_creatives_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_creatives
    ADD CONSTRAINT meta_creatives_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: meta_insights_cache meta_insights_cache_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_insights_cache
    ADD CONSTRAINT meta_insights_cache_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: meta_sync_log meta_sync_log_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meta_sync_log
    ADD CONSTRAINT meta_sync_log_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: order_items order_items_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_items
    ADD CONSTRAINT order_items_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE CASCADE;


--
-- Name: order_items order_items_pkg_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_items
    ADD CONSTRAINT order_items_pkg_fk FOREIGN KEY (event_package_id) REFERENCES public.event_packages(id) ON DELETE SET NULL;


--
-- Name: order_items order_items_unit_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_items
    ADD CONSTRAINT order_items_unit_fk FOREIGN KEY (event_booth_unit_id) REFERENCES public.event_booth_units(id) ON DELETE SET NULL;


--
-- Name: orders orders_discount_code_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_discount_code_id_fkey FOREIGN KEY (discount_code_id) REFERENCES public.discount_codes(id) ON DELETE SET NULL;


--
-- Name: orders orders_exhibitor_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_exhibitor_fk FOREIGN KEY (exhibitor_id) REFERENCES public.exhibitors(id) ON DELETE SET NULL;


--
-- Name: orders orders_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES public.tenant_payment_providers(id);


--
-- Name: orders orders_submission_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_submission_id_fkey FOREIGN KEY (submission_id) REFERENCES public.submissions(id) ON DELETE SET NULL;


--
-- Name: package_applications package_applications_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_applications
    ADD CONSTRAINT package_applications_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: package_applications package_applications_event_package_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_applications
    ADD CONSTRAINT package_applications_event_package_id_fkey FOREIGN KEY (event_package_id) REFERENCES public.event_packages(id) ON DELETE CASCADE;


--
-- Name: package_applications package_applications_exhibitor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_applications
    ADD CONSTRAINT package_applications_exhibitor_id_fkey FOREIGN KEY (exhibitor_id) REFERENCES public.exhibitors(id) ON DELETE SET NULL;


--
-- Name: package_applications package_applications_reviewed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_applications
    ADD CONSTRAINT package_applications_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: package_entitlements package_entitlements_package_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_entitlements
    ADD CONSTRAINT package_entitlements_package_id_fkey FOREIGN KEY (package_id) REFERENCES public.exhibit_packages(id) ON DELETE CASCADE;


--
-- Name: package_requirements package_requirements_package_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.package_requirements
    ADD CONSTRAINT package_requirements_package_id_fkey FOREIGN KEY (package_id) REFERENCES public.exhibit_packages(id) ON DELETE CASCADE;


--
-- Name: password_reset_tokens password_reset_tokens_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: payment_proofs payment_proofs_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_proofs
    ADD CONSTRAINT payment_proofs_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE CASCADE;


--
-- Name: payment_proofs payment_proofs_reviewed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_proofs
    ADD CONSTRAINT payment_proofs_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: payment_proofs payment_proofs_uploaded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_proofs
    ADD CONSTRAINT payment_proofs_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES public.exhibitor_users(id) ON DELETE SET NULL;


--
-- Name: real_estate_projects real_estate_projects_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.real_estate_projects
    ADD CONSTRAINT real_estate_projects_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: real_estate_scenes real_estate_scenes_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.real_estate_scenes
    ADD CONSTRAINT real_estate_scenes_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.real_estate_projects(id) ON DELETE CASCADE;


--
-- Name: real_estate_units real_estate_units_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.real_estate_units
    ADD CONSTRAINT real_estate_units_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.real_estate_projects(id) ON DELETE CASCADE;


--
-- Name: real_estate_units real_estate_units_scene_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.real_estate_units
    ADD CONSTRAINT real_estate_units_scene_id_fkey FOREIGN KEY (scene_id) REFERENCES public.real_estate_scenes(id) ON DELETE SET NULL;


--
-- Name: refunds refunds_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refunds
    ADD CONSTRAINT refunds_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.orders(id) ON DELETE CASCADE;


--
-- Name: registrant_interests registrant_interests_interest_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.registrant_interests
    ADD CONSTRAINT registrant_interests_interest_id_fkey FOREIGN KEY (interest_id) REFERENCES public.event_interests(id) ON DELETE CASCADE;


--
-- Name: registrant_interests registrant_interests_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.registrant_interests
    ADD CONSTRAINT registrant_interests_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE CASCADE;


--
-- Name: registrants registrants_attendee_type_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.registrants
    ADD CONSTRAINT registrants_attendee_type_id_fkey FOREIGN KEY (attendee_type_id) REFERENCES public.event_attendee_types(id);


--
-- Name: registrants registrants_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.registrants
    ADD CONSTRAINT registrants_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: registrants registrants_exhibitor_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.registrants
    ADD CONSTRAINT registrants_exhibitor_fk FOREIGN KEY (exhibitor_id) REFERENCES public.exhibitors(id) ON DELETE SET NULL;


--
-- Name: registrants registrants_group_leader_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.registrants
    ADD CONSTRAINT registrants_group_leader_id_fkey FOREIGN KEY (group_leader_id) REFERENCES public.registrants(id) ON DELETE SET NULL;


--
-- Name: registrants registrants_promo_code_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.registrants
    ADD CONSTRAINT registrants_promo_code_id_fkey FOREIGN KEY (promo_code_id) REFERENCES public.event_promo_codes(id);


--
-- Name: registration_responses registration_responses_field_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.registration_responses
    ADD CONSTRAINT registration_responses_field_id_fkey FOREIGN KEY (field_id) REFERENCES public.event_registration_fields(id) ON DELETE CASCADE;


--
-- Name: registration_responses registration_responses_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.registration_responses
    ADD CONSTRAINT registration_responses_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE CASCADE;


--
-- Name: review_assignments review_assignments_reviewer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.review_assignments
    ADD CONSTRAINT review_assignments_reviewer_id_fkey FOREIGN KEY (reviewer_id) REFERENCES public.reviewers(id) ON DELETE CASCADE;


--
-- Name: review_assignments review_assignments_submission_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.review_assignments
    ADD CONSTRAINT review_assignments_submission_id_fkey FOREIGN KEY (submission_id) REFERENCES public.submissions(id) ON DELETE CASCADE;


--
-- Name: reviewers reviewers_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reviewers
    ADD CONSTRAINT reviewers_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: reviewers reviewers_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reviewers
    ADD CONSTRAINT reviewers_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: reviews reviews_assignment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reviews
    ADD CONSTRAINT reviews_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES public.review_assignments(id) ON DELETE CASCADE;


--
-- Name: rubric_criteria rubric_criteria_rubric_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rubric_criteria
    ADD CONSTRAINT rubric_criteria_rubric_id_fkey FOREIGN KEY (rubric_id) REFERENCES public.rubrics(id) ON DELETE CASCADE;


--
-- Name: rubrics rubrics_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rubrics
    ADD CONSTRAINT rubrics_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: scheduled_emails scheduled_emails_survey_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scheduled_emails
    ADD CONSTRAINT scheduled_emails_survey_id_fkey FOREIGN KEY (survey_id) REFERENCES public.surveys(id) ON DELETE CASCADE;


--
-- Name: scheduled_emails scheduled_emails_template_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scheduled_emails
    ADD CONSTRAINT scheduled_emails_template_id_fkey FOREIGN KEY (template_id) REFERENCES public.email_templates(id) ON DELETE CASCADE;


--
-- Name: seating_assignments seating_assignments_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seating_assignments
    ADD CONSTRAINT seating_assignments_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: seating_assignments seating_assignments_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seating_assignments
    ADD CONSTRAINT seating_assignments_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.seating_groups(id) ON DELETE CASCADE;


--
-- Name: seating_assignments seating_assignments_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seating_assignments
    ADD CONSTRAINT seating_assignments_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE CASCADE;


--
-- Name: seating_assignments seating_assignments_room_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seating_assignments
    ADD CONSTRAINT seating_assignments_room_id_fkey FOREIGN KEY (room_id) REFERENCES public.seating_rooms(id) ON DELETE CASCADE;


--
-- Name: seating_decor seating_decor_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seating_decor
    ADD CONSTRAINT seating_decor_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: seating_decor seating_decor_room_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seating_decor
    ADD CONSTRAINT seating_decor_room_id_fkey FOREIGN KEY (room_id) REFERENCES public.seating_rooms(id) ON DELETE CASCADE;


--
-- Name: seating_groups seating_groups_attendee_type_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seating_groups
    ADD CONSTRAINT seating_groups_attendee_type_id_fkey FOREIGN KEY (attendee_type_id) REFERENCES public.event_attendee_types(id) ON DELETE SET NULL;


--
-- Name: seating_groups seating_groups_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seating_groups
    ADD CONSTRAINT seating_groups_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: seating_groups seating_groups_room_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seating_groups
    ADD CONSTRAINT seating_groups_room_id_fkey FOREIGN KEY (room_id) REFERENCES public.seating_rooms(id) ON DELETE CASCADE;


--
-- Name: seating_rooms seating_rooms_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seating_rooms
    ADD CONSTRAINT seating_rooms_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: session_bookmarks session_bookmarks_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_bookmarks
    ADD CONSTRAINT session_bookmarks_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: session_bookmarks session_bookmarks_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_bookmarks
    ADD CONSTRAINT session_bookmarks_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE CASCADE;


--
-- Name: session_bookmarks session_bookmarks_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_bookmarks
    ADD CONSTRAINT session_bookmarks_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;


--
-- Name: session_change_requests session_change_requests_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_change_requests
    ADD CONSTRAINT session_change_requests_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: session_change_requests session_change_requests_resolved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_change_requests
    ADD CONSTRAINT session_change_requests_resolved_by_fkey FOREIGN KEY (resolved_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: session_change_requests session_change_requests_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_change_requests
    ADD CONSTRAINT session_change_requests_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;


--
-- Name: session_change_requests session_change_requests_speaker_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_change_requests
    ADD CONSTRAINT session_change_requests_speaker_id_fkey FOREIGN KEY (speaker_id) REFERENCES public.speakers(id) ON DELETE CASCADE;


--
-- Name: session_check_ins session_check_ins_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_check_ins
    ADD CONSTRAINT session_check_ins_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE CASCADE;


--
-- Name: session_check_ins session_check_ins_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_check_ins
    ADD CONSTRAINT session_check_ins_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;


--
-- Name: session_handouts session_handouts_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_handouts
    ADD CONSTRAINT session_handouts_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;


--
-- Name: session_interests session_interests_interest_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_interests
    ADD CONSTRAINT session_interests_interest_id_fkey FOREIGN KEY (interest_id) REFERENCES public.event_interests(id) ON DELETE CASCADE;


--
-- Name: session_interests session_interests_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_interests
    ADD CONSTRAINT session_interests_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;


--
-- Name: session_question_votes session_question_votes_question_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_question_votes
    ADD CONSTRAINT session_question_votes_question_id_fkey FOREIGN KEY (question_id) REFERENCES public.session_questions(id) ON DELETE CASCADE;


--
-- Name: session_questions session_questions_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_questions
    ADD CONSTRAINT session_questions_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: session_questions session_questions_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_questions
    ADD CONSTRAINT session_questions_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE SET NULL;


--
-- Name: session_questions session_questions_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_questions
    ADD CONSTRAINT session_questions_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;


--
-- Name: session_speakers session_speakers_session_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_speakers
    ADD CONSTRAINT session_speakers_session_fk FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;


--
-- Name: session_speakers session_speakers_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_speakers
    ADD CONSTRAINT session_speakers_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;


--
-- Name: session_speakers session_speakers_speaker_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_speakers
    ADD CONSTRAINT session_speakers_speaker_fk FOREIGN KEY (speaker_id) REFERENCES public.speakers(id) ON DELETE CASCADE;


--
-- Name: session_speakers session_speakers_speaker_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_speakers
    ADD CONSTRAINT session_speakers_speaker_id_fkey FOREIGN KEY (speaker_id) REFERENCES public.speakers(id) ON DELETE CASCADE;


--
-- Name: sessions sessions_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: sessions sessions_submission_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_submission_id_fkey FOREIGN KEY (submission_id) REFERENCES public.submissions(id) ON DELETE SET NULL;


--
-- Name: sessions sessions_track_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_track_id_fkey FOREIGN KEY (track_id) REFERENCES public.tracks(id) ON DELETE SET NULL;


--
-- Name: site_chat_messages site_chat_messages_chat_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_chat_messages
    ADD CONSTRAINT site_chat_messages_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES public.site_chats(id) ON DELETE CASCADE;


--
-- Name: site_chats site_chats_demo_request_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_chats
    ADD CONSTRAINT site_chats_demo_request_id_fkey FOREIGN KEY (demo_request_id) REFERENCES public.demo_requests(id) ON DELETE SET NULL;


--
-- Name: speakers speakers_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.speakers
    ADD CONSTRAINT speakers_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: sponsor_tiers sponsor_tiers_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sponsor_tiers
    ADD CONSTRAINT sponsor_tiers_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: sponsors sponsors_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sponsors
    ADD CONSTRAINT sponsors_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: sponsors sponsors_tier_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sponsors
    ADD CONSTRAINT sponsors_tier_id_fkey FOREIGN KEY (tier_id) REFERENCES public.sponsor_tiers(id) ON DELETE SET NULL;


--
-- Name: submission_authors submission_authors_submission_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_authors
    ADD CONSTRAINT submission_authors_submission_id_fkey FOREIGN KEY (submission_id) REFERENCES public.submissions(id) ON DELETE CASCADE;


--
-- Name: submission_calls submission_calls_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_calls
    ADD CONSTRAINT submission_calls_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: submission_calls submission_calls_judging_rubric_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_calls
    ADD CONSTRAINT submission_calls_judging_rubric_id_fkey FOREIGN KEY (judging_rubric_id) REFERENCES public.rubrics(id) ON DELETE SET NULL;


--
-- Name: submission_calls submission_calls_rubric_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_calls
    ADD CONSTRAINT submission_calls_rubric_id_fkey FOREIGN KEY (rubric_id) REFERENCES public.rubrics(id) ON DELETE SET NULL;


--
-- Name: submission_calls submission_calls_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_calls
    ADD CONSTRAINT submission_calls_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: submission_files submission_files_submission_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_files
    ADD CONSTRAINT submission_files_submission_id_fkey FOREIGN KEY (submission_id) REFERENCES public.submissions(id) ON DELETE CASCADE;


--
-- Name: submission_program_links submission_program_links_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_program_links
    ADD CONSTRAINT submission_program_links_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE SET NULL;


--
-- Name: submission_program_links submission_program_links_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_program_links
    ADD CONSTRAINT submission_program_links_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE SET NULL;


--
-- Name: submission_program_links submission_program_links_speaker_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_program_links
    ADD CONSTRAINT submission_program_links_speaker_id_fkey FOREIGN KEY (speaker_id) REFERENCES public.speakers(id) ON DELETE SET NULL;


--
-- Name: submission_program_links submission_program_links_submission_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_program_links
    ADD CONSTRAINT submission_program_links_submission_id_fkey FOREIGN KEY (submission_id) REFERENCES public.submissions(id) ON DELETE CASCADE;


--
-- Name: submission_tracks submission_tracks_call_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_tracks
    ADD CONSTRAINT submission_tracks_call_id_fkey FOREIGN KEY (call_id) REFERENCES public.submission_calls(id) ON DELETE CASCADE;


--
-- Name: submission_tracks submission_tracks_chair_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_tracks
    ADD CONSTRAINT submission_tracks_chair_user_id_fkey FOREIGN KEY (chair_user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: submission_versions submission_versions_submission_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submission_versions
    ADD CONSTRAINT submission_versions_submission_id_fkey FOREIGN KEY (submission_id) REFERENCES public.submissions(id) ON DELETE CASCADE;


--
-- Name: submissions submissions_call_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submissions
    ADD CONSTRAINT submissions_call_id_fkey FOREIGN KEY (call_id) REFERENCES public.submission_calls(id) ON DELETE CASCADE;


--
-- Name: submissions submissions_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submissions
    ADD CONSTRAINT submissions_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: submissions submissions_fee_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submissions
    ADD CONSTRAINT submissions_fee_order_id_fkey FOREIGN KEY (fee_order_id) REFERENCES public.orders(id) ON DELETE SET NULL;


--
-- Name: submissions submissions_submitting_author_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submissions
    ADD CONSTRAINT submissions_submitting_author_id_fkey FOREIGN KEY (submitting_author_id) REFERENCES public.submitters(id) ON DELETE CASCADE;


--
-- Name: submissions submissions_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submissions
    ADD CONSTRAINT submissions_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: submissions submissions_track_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submissions
    ADD CONSTRAINT submissions_track_id_fkey FOREIGN KEY (track_id) REFERENCES public.submission_tracks(id) ON DELETE SET NULL;


--
-- Name: submitters submitters_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.submitters
    ADD CONSTRAINT submitters_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: survey_answers survey_answers_question_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.survey_answers
    ADD CONSTRAINT survey_answers_question_id_fkey FOREIGN KEY (question_id) REFERENCES public.survey_questions(id) ON DELETE CASCADE;


--
-- Name: survey_answers survey_answers_response_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.survey_answers
    ADD CONSTRAINT survey_answers_response_id_fkey FOREIGN KEY (response_id) REFERENCES public.survey_responses(id) ON DELETE CASCADE;


--
-- Name: survey_questions survey_questions_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.survey_questions
    ADD CONSTRAINT survey_questions_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: survey_questions survey_questions_survey_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.survey_questions
    ADD CONSTRAINT survey_questions_survey_id_fkey FOREIGN KEY (survey_id) REFERENCES public.surveys(id) ON DELETE CASCADE;


--
-- Name: survey_responses survey_responses_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.survey_responses
    ADD CONSTRAINT survey_responses_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: survey_responses survey_responses_registrant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.survey_responses
    ADD CONSTRAINT survey_responses_registrant_id_fkey FOREIGN KEY (registrant_id) REFERENCES public.registrants(id) ON DELETE SET NULL;


--
-- Name: survey_responses survey_responses_survey_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.survey_responses
    ADD CONSTRAINT survey_responses_survey_id_fkey FOREIGN KEY (survey_id) REFERENCES public.surveys(id) ON DELETE CASCADE;


--
-- Name: surveys surveys_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.surveys
    ADD CONSTRAINT surveys_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: surveys surveys_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.surveys
    ADD CONSTRAINT surveys_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;


--
-- Name: tenant_api_keys tenant_api_keys_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_api_keys
    ADD CONSTRAINT tenant_api_keys_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tenant_api_keys tenant_api_keys_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_api_keys
    ADD CONSTRAINT tenant_api_keys_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: tenant_companies tenant_companies_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_companies
    ADD CONSTRAINT tenant_companies_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: tenant_media tenant_media_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_media
    ADD CONSTRAINT tenant_media_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE SET NULL;


--
-- Name: tenant_media tenant_media_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_media
    ADD CONSTRAINT tenant_media_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: tenant_payment_providers tenant_payment_providers_exhibitor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_payment_providers
    ADD CONSTRAINT tenant_payment_providers_exhibitor_id_fkey FOREIGN KEY (exhibitor_id) REFERENCES public.exhibitors(id) ON DELETE CASCADE;


--
-- Name: tenant_sso_connections tenant_sso_connections_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_sso_connections
    ADD CONSTRAINT tenant_sso_connections_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: tenant_venue_halls tenant_venue_halls_venue_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_venue_halls
    ADD CONSTRAINT tenant_venue_halls_venue_id_fkey FOREIGN KEY (venue_id) REFERENCES public.tenant_venues(id) ON DELETE CASCADE;


--
-- Name: tenant_venues tenant_venues_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_venues
    ADD CONSTRAINT tenant_venues_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: tenant_whatsapp_connections tenant_whatsapp_connections_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_whatsapp_connections
    ADD CONSTRAINT tenant_whatsapp_connections_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: tenant_whatsapp_numbers tenant_whatsapp_numbers_connection_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_whatsapp_numbers
    ADD CONSTRAINT tenant_whatsapp_numbers_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES public.tenant_whatsapp_connections(id) ON DELETE CASCADE;


--
-- Name: tenant_whatsapp_numbers tenant_whatsapp_numbers_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_whatsapp_numbers
    ADD CONSTRAINT tenant_whatsapp_numbers_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: ticket_attendee_types ticket_attendee_types_attendee_type_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_attendee_types
    ADD CONSTRAINT ticket_attendee_types_attendee_type_id_fkey FOREIGN KEY (attendee_type_id) REFERENCES public.event_attendee_types(id) ON DELETE CASCADE;


--
-- Name: ticket_attendee_types ticket_attendee_types_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_attendee_types
    ADD CONSTRAINT ticket_attendee_types_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.tickets(id) ON DELETE CASCADE;


--
-- Name: ticket_price_phases ticket_price_phases_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_price_phases
    ADD CONSTRAINT ticket_price_phases_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.tickets(id) ON DELETE CASCADE;


--
-- Name: tracks tracks_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tracks
    ADD CONSTRAINT tracks_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: users users_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: venue_maps venue_maps_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.venue_maps
    ADD CONSTRAINT venue_maps_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: venue_maps venue_maps_hall_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.venue_maps
    ADD CONSTRAINT venue_maps_hall_id_fkey FOREIGN KEY (hall_id) REFERENCES public.tenant_venue_halls(id) ON DELETE CASCADE;


--
-- Name: venue_maps venue_maps_seating_room_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.venue_maps
    ADD CONSTRAINT venue_maps_seating_room_id_fkey FOREIGN KEY (seating_room_id) REFERENCES public.seating_rooms(id) ON DELETE CASCADE;


--
-- Name: venue_pins venue_pins_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.venue_pins
    ADD CONSTRAINT venue_pins_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: venue_pins venue_pins_map_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.venue_pins
    ADD CONSTRAINT venue_pins_map_id_fkey FOREIGN KEY (map_id) REFERENCES public.venue_maps(id) ON DELETE CASCADE;


--
-- Name: webhooks webhooks_api_key_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhooks
    ADD CONSTRAINT webhooks_api_key_id_fkey FOREIGN KEY (api_key_id) REFERENCES public.tenant_api_keys(id) ON DELETE CASCADE;


--
-- Name: webhooks webhooks_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhooks
    ADD CONSTRAINT webhooks_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: whatsapp_campaigns whatsapp_campaigns_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_campaigns
    ADD CONSTRAINT whatsapp_campaigns_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events(id) ON DELETE CASCADE;


--
-- Name: whatsapp_campaigns whatsapp_campaigns_survey_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_campaigns
    ADD CONSTRAINT whatsapp_campaigns_survey_id_fkey FOREIGN KEY (survey_id) REFERENCES public.surveys(id) ON DELETE CASCADE;


--
-- Name: whatsapp_campaigns whatsapp_campaigns_template_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_campaigns
    ADD CONSTRAINT whatsapp_campaigns_template_id_fkey FOREIGN KEY (template_id) REFERENCES public.whatsapp_templates(id) ON DELETE SET NULL;


--
-- Name: whatsapp_messages whatsapp_messages_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_messages
    ADD CONSTRAINT whatsapp_messages_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.whatsapp_campaigns(id) ON DELETE SET NULL;


--
-- Name: whatsapp_signup_states whatsapp_signup_states_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_signup_states
    ADD CONSTRAINT whatsapp_signup_states_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--

\unrestrict 8ur0NdeMKfZdVoceAfw0fSqlGI3gyVeZenhQYOTI2hy2ff4BDhR6GjdIj1G2tOp

