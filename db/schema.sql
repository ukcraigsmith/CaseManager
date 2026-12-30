-- Case manager schema. Every request runs as role cm_api, which owns nothing and is
-- subject to row-level security. Who is asking is carried in transaction-local settings.
do $$ begin
  if not exists (select 1 from pg_roles where rolname='cm_api') then create role cm_api nologin; end if;
end $$;

create table orgs (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  counties text[] not null default '{}',
  capacity int not null default 50 check (capacity >= 0),
  active boolean not null default true,
  accepting boolean not null default true,
  created_at timestamptz not null default now()
);
create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null, name text not null,
  role text not null check (role in ('opae_admin','opae_viewer','agency_manager','agency_staff','contractor','inspector')),
  org_id uuid references orgs(id),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  check ((role like 'opae%') = (org_id is null))
);
create unique index users_email on users (lower(email));
create table sessions (
  token_hash text primary key, user_id uuid not null references users(id),
  expires_at timestamptz not null, created_at timestamptz not null default now()
);
create table api_keys (
  id uuid primary key default gen_random_uuid(), name text not null,
  key_hash text not null unique, active boolean not null default true
);
create table program (
  id int primary key default 1 check (id = 1),
  version int not null default 1, config jsonb not null,
  updated_at timestamptz not null default now()
);

create sequence case_number_seq;
create table cases (
  id uuid primary key default gen_random_uuid(),
  number text not null unique default 'CA-' || lpad(nextval('case_number_seq')::text, 5, '0'),
  org_id uuid references orgs(id),
  stage text not null default 'application' check (stage in
    ('application','review','audit','approval','work','inspection','payment','completed','deferred','ineligible','withdrawn')),
  resume_stage text,
  stage_since timestamptz not null default now(),
  source text not null check (source in ('outreach','agency')),
  external_id text unique,
  campaign text,
  first_name text not null, last_name text not null,
  phone text, email text,
  address text not null, city text not null, zip text not null, county text not null,
  dedupe_key text not null,
  preferred_county boolean not null default false,
  contractor_id uuid references users(id),
  inspector_id uuid references users(id),
  work_due date,
  defer_reason text, defer_until date,
  completed_on date,
  created_at timestamptz not null default now()
);
create index on cases (org_id, stage);
-- One case per home, so a household is counted once. Ineligible and withdrawn cases don't block a new one.
create unique index cases_one_live on cases (dedupe_key) where stage not in ('ineligible','withdrawn');

-- Kept apart from cases so contractors never receive income data.
create table applications (
  case_id uuid primary key references cases(id),
  household_size int check (household_size between 1 and 30),
  income_band text,
  utility text, utility_account_enc text,
  property_type text, tenure text,
  for_sale boolean, in_foreclosure boolean,
  landlord_name text, landlord_contact text,
  energy_profile jsonb,
  certified_name text, certified_at timestamptz,
  submitted_at timestamptz
);
create table members (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references cases(id),
  name text not null, relationship text not null,
  annual_income int not null default 0 check (annual_income >= 0), -- cents
  income_source text,
  removed boolean not null default false
);
create index on members (case_id);
create table documents (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references cases(id),
  kind text not null, filename text not null, mime text not null, size int not null,
  content_enc bytea not null,
  status text not null default 'pending' check (status in ('pending','accepted','rejected')),
  reason text, uploaded_by text not null, reviewed_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index on documents (case_id);
create table decisions (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references cases(id),
  outcome text not null check (outcome in ('eligible','ineligible')),
  fpl_pct numeric, checks jsonb not null, program_version int not null,
  override boolean not null default false, reason text,
  decided_by uuid not null references users(id),
  created_at timestamptz not null default now()
);
create index on decisions (case_id);
create table visits (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references cases(id),
  kind text not null check (kind in ('audit','inspection')),
  scheduled_for date not null, assignee uuid references users(id),
  completed_on date, result text check (result in ('pass','fail')), notes text,
  created_at timestamptz not null default now()
);
create index on visits (case_id);
create table measures (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references cases(id),
  code text not null, label text not null, category text not null,
  estimate int not null check (estimate > 0),
  approved int check (approved > 0),
  final_cost int check (final_cost >= 0),
  status text not null default 'proposed' check (status in ('proposed','approved','rejected','installed')),
  cap_override_reason text,
  install_date date,
  proposed_by uuid not null references users(id), approved_by uuid references users(id),
  created_at timestamptz not null default now()
);
create index on measures (case_id);
-- Append-only. Open commitments = commit - release - disburse.
create table ledger (
  id bigint generated always as identity primary key,
  fund text not null check (fund in ('direct','admin')),
  kind text not null check (kind in ('commit','release','disburse')),
  amount int not null check (amount > 0),
  program_year int not null,
  org_id uuid references orgs(id), case_id uuid references cases(id), measure_id uuid references measures(id),
  memo text, created_by uuid references users(id),
  entry_date date not null,
  created_at timestamptz not null default now(),
  check ((fund = 'direct') = (case_id is not null))
);
create index on ledger (case_id);
create table notes (
  id uuid primary key default gen_random_uuid(), case_id uuid not null references cases(id),
  body text not null, author uuid not null references users(id), created_at timestamptz not null default now()
);
create index on notes (case_id);
create table apply_links (
  token_hash text primary key, case_id uuid not null references cases(id), expires_at timestamptz not null
);
create table handoffs (
  id uuid primary key default gen_random_uuid(),
  external_id text not null unique, payload jsonb not null,
  outcome text not null check (outcome in ('routed','unrouted','duplicate')),
  detail text, case_id uuid references cases(id), resolved boolean not null default false,
  received_at timestamptz not null default now()
);
create table status_events (
  id bigint generated always as identity primary key,
  case_id uuid not null references cases(id), external_id text not null,
  status text not null, detail jsonb not null default '{}',
  created_at timestamptz not null default now(), acknowledged_at timestamptz
);
create table audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(), actor text not null, actor_role text,
  tbl text not null, row_id text not null, case_id uuid, action text not null,
  before jsonb, after jsonb
);
create index on audit_log (case_id);

-- Who is asking ---------------------------------------------------------------
create function me_role() returns text language sql stable as $$ select nullif(current_setting('app.role', true),'') $$;
create function me_id()   returns uuid language sql stable as $$ select nullif(current_setting('app.user_id', true),'')::uuid $$;
create function me_org()  returns uuid language sql stable as $$ select nullif(current_setting('app.org_id', true),'')::uuid $$;
create function me_case() returns uuid language sql stable as $$ select nullif(current_setting('app.case_id', true),'')::uuid $$;
create function me_wide() returns boolean language sql stable as $$ select coalesce(me_role() in ('opae_admin','opae_viewer','system'), false) $$;
create function me_agency() returns boolean language sql stable as $$ select coalesce(me_role() in ('agency_manager','agency_staff'), false) $$;
create function me_writes() returns boolean language sql stable as $$ select coalesce(me_role() <> 'opae_viewer', false) $$;
create function me_field() returns boolean language sql stable as $$ select coalesce(me_role() in ('contractor','inspector'), false) $$;

-- Lookups needed before we know who is asking. Each returns only what sign-in needs.
create function auth_session(h text) returns table(id uuid, email text, name text, role text, org_id uuid, org_name text)
  language sql security definer set search_path = public, pg_temp as $$
  select u.id,u.email,u.name,u.role,u.org_id,o.name from sessions s join users u on u.id=s.user_id left join orgs o on o.id=u.org_id
  where s.token_hash=h and s.expires_at>now() and u.active and (o.id is null or o.active) $$;
create function auth_start(mail text, h text, hours int) returns uuid
  language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid; begin
  select u.id into uid from users u left join orgs o on o.id=u.org_id where lower(u.email)=lower(mail) and u.active and (o.id is null or o.active);
  if uid is not null then insert into sessions(token_hash,user_id,expires_at) values (h,uid,now()+make_interval(hours=>hours)); end if;
  return uid; end $$;
create function auth_end(h text) returns void language sql security definer set search_path = public, pg_temp as $$ delete from sessions where token_hash=h $$;
create function auth_api_key(h text) returns text language sql security definer set search_path = public, pg_temp as $$ select name from api_keys where key_hash=h and active $$;
create function auth_apply(h text) returns uuid language sql security definer set search_path = public, pg_temp as $$ select case_id from apply_links where token_hash=h and expires_at>now() $$;
-- Tells an agency only that a home already has a case, never whose it is.
create function home_has_case(k text) returns boolean language sql security definer set search_path = public, pg_temp as
  $$ select exists(select 1 from cases where dedupe_key=k and stage not in ('ineligible','withdrawn')) $$;
-- Ledger balance across all organizations, so an agency's approval can be checked against the whole fund.
create function direct_used() returns float8 language sql security definer set search_path = public, pg_temp as
  $$ select coalesce(sum(case kind when 'commit' then amount when 'release' then -amount else 0 end),0)::float8 from ledger where fund='direct' $$;
create function lock_fund() returns void language sql security definer set search_path = public, pg_temp as $$ select pg_advisory_xact_lock(710001) $$;

-- Audit trail -----------------------------------------------------------------
create function audit() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare o jsonb; n jsonb; r jsonb; begin
  if tg_op <> 'INSERT' then o := to_jsonb(old) - 'content_enc' - 'utility_account_enc'; end if;
  if tg_op <> 'DELETE' then n := to_jsonb(new) - 'content_enc' - 'utility_account_enc'; end if;
  if tg_op = 'UPDATE' and to_jsonb(old) = to_jsonb(new) then return null; end if;
  r := coalesce(n,o);
  insert into audit_log(actor,actor_role,tbl,row_id,case_id,action,before,after) values (
    coalesce(nullif(current_setting('app.actor',true),''),'setup'), me_role(), tg_table_name,
    coalesce(r->>'id',r->>'case_id'), case when tg_table_name='cases' then (r->>'id')::uuid else (r->>'case_id')::uuid end,
    lower(tg_op), o, n);
  return null; end $$;
create function refuse() returns trigger language plpgsql as $$ begin raise exception '% is append-only', tg_table_name; end $$;
do $$ declare t text; begin
  foreach t in array array['orgs','users','program','cases','applications','members','documents','decisions','visits','measures','ledger','notes','handoffs'] loop
    execute format('create trigger audit_%1$s after insert or update or delete on %1$s for each row execute function audit()', t);
  end loop;
  foreach t in array array['ledger','decisions','audit_log','notes'] loop
    execute format('create trigger keep_%1$s before update or delete on %1$s for each row execute function refuse()', t);
  end loop;
end $$;

-- Row-level security ----------------------------------------------------------
do $$ declare t text; begin
  foreach t in array array['orgs','users','sessions','api_keys','program','cases','applications','members','documents','decisions','visits','measures','ledger','notes','apply_links','handoffs','status_events','audit_log'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;
grant usage on schema public to cm_api;
grant usage on all sequences in schema public to cm_api;
grant select on orgs,users,program,cases,applications,members,documents,decisions,visits,measures,ledger,notes,handoffs,status_events,audit_log to cm_api;
grant insert on orgs,users,cases,applications,members,documents,decisions,visits,measures,ledger,notes,apply_links,handoffs,status_events to cm_api;
grant update on orgs,users,program,cases,applications,members,documents,visits,measures,handoffs,status_events to cm_api;

create policy p on cases using (
  me_wide() or (me_agency() and org_id = me_org()) or (me_role()='contractor' and contractor_id = me_id())
  or (me_role()='inspector' and inspector_id = me_id()) or (me_role()='applicant' and id = me_case())
) with check (me_writes() and (me_wide() or (me_agency() and org_id = me_org()) or (me_role()='contractor' and contractor_id = me_id())
  or (me_role()='inspector' and inspector_id = me_id()) or (me_role()='applicant' and id = me_case())));
-- Child rows follow their case: the subquery is itself filtered by the policy above.
do $$ declare t text; begin
  foreach t in array array['applications','members','documents'] loop
    execute format('create policy p on %1$I using (not me_field() and exists (select 1 from cases c where c.id=case_id)) with check (me_writes() and not me_field() and exists (select 1 from cases c where c.id=case_id))', t);
  end loop;
  foreach t in array array['decisions','notes'] loop
    execute format('create policy p on %1$I using (not me_field() and me_role()<>''applicant'' and exists (select 1 from cases c where c.id=case_id)) with check (me_writes() and not me_field() and me_role()<>''applicant'' and exists (select 1 from cases c where c.id=case_id))', t);
  end loop;
  foreach t in array array['visits','measures'] loop
    execute format('create policy p on %1$I using (me_role()<>''applicant'' and exists (select 1 from cases c where c.id=case_id)) with check (me_writes() and me_role()<>''applicant'' and exists (select 1 from cases c where c.id=case_id))', t);
  end loop;
end $$;
create policy p on ledger using (me_wide() or (me_agency() and org_id = me_org()))
  with check (me_role()='opae_admin' or (me_role()='agency_manager' and org_id = me_org() and fund='direct' and kind in ('commit','release')));
create policy r on orgs for select using (me_role() is not null);
create policy w on orgs for insert with check (me_role()='opae_admin');
create policy u on orgs for update using (me_role()='opae_admin');
create policy r on users for select using (me_wide() or id = me_id() or (me_agency() and org_id = me_org()));
create policy w on users for insert with check (me_role()='opae_admin' or (me_role()='agency_manager' and org_id = me_org()));
create policy u on users for update using (me_role()='opae_admin' or (me_role()='agency_manager' and org_id = me_org()));
create policy r on program for select using (me_role() is not null);
create policy u on program for update using (me_role()='opae_admin');
create policy w on apply_links for insert with check (me_role()='system' or ((me_agency() or me_role()='opae_admin') and exists (select 1 from cases c where c.id=case_id)));
create policy r on handoffs for select using (me_wide());
create policy w on handoffs for insert with check (me_role()='system');
create policy u on handoffs for update using (me_role() in ('system','opae_admin'));
create policy r on status_events for select using (me_wide());
create policy w on status_events for insert with check (me_writes() and exists (select 1 from cases c where c.id=case_id));
create policy u on status_events for update using (me_role()='system');
create policy r on audit_log for select using (me_wide() or (me_agency() and case_id is not null and exists (select 1 from cases c where c.id=case_id)));
