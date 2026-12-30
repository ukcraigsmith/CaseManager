-- Every request runs as role cm_api, which owns nothing and is subject to row-level security.
-- Who is asking is carried in transaction-local settings. A workspace is one customer.
do $$ begin
  if not exists (select 1 from pg_roles where rolname='cm_api') then create role cm_api nologin; end if;
end $$;

create table workspaces (
  id uuid primary key default gen_random_uuid(), name text not null, slug text not null unique,
  roles jsonb not null, active boolean not null default true, created_at timestamptz not null default now()
);
create table orgs (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null references workspaces(id),
  name text not null, serves text[] not null default '{}', capacity int not null default 50 check (capacity >= 0),
  active boolean not null default true, accepting boolean not null default true, created_at timestamptz not null default now(),
  unique (workspace_id, name), unique (id, workspace_id)
);
create table users (
  id uuid primary key default gen_random_uuid(), workspace_id uuid references workspaces(id), -- null: platform operator
  email text not null, name text not null, role text not null, org_id uuid, active boolean not null default true,
  created_at timestamptz not null default now(),
  foreign key (org_id, workspace_id) references orgs(id, workspace_id), check (workspace_id is not null or (role = 'operator' and org_id is null))
);
create unique index users_email on users (lower(email));
create table sessions (token_hash text primary key, user_id uuid not null references users(id), expires_at timestamptz not null);
create table api_keys (id uuid primary key default gen_random_uuid(), workspace_id uuid not null references workspaces(id), name text not null, key_hash text not null unique, active boolean not null default true, created_at timestamptz not null default now());

create table case_types (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null references workspaces(id),
  template text, draft jsonb not null, draft_rev int not null default 1,
  published jsonb, version int not null default 0, active boolean not null default true, next_number int not null default 1,
  created_at timestamptz not null default now(), unique (id, workspace_id)
);
create table case_type_versions (
  case_type_id uuid not null references case_types(id), version int not null, config jsonb not null,
  published_by uuid references users(id), note text, published_at timestamptz not null default now(), primary key (case_type_id, version)
);
create table cases (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null, type_id uuid not null,
  number text not null, org_id uuid, stage text not null, stage_kind text not null default 'open' check (stage_kind in ('open','waiting','done','closed')),
  resume_stage text, stage_since timestamptz not null default now(), priority boolean not null default false,
  title text not null, subtitle text not null default '', unique_key text,
  source text not null check (source in ('staff','partner')), external_id text,
  finished_on date, created_at timestamptz not null default now(),
  foreign key (type_id, workspace_id) references case_types(id, workspace_id), foreign key (org_id, workspace_id) references orgs(id, workspace_id),
  unique (workspace_id, number), unique (workspace_id, external_id)
);
create index on cases (workspace_id, type_id, stage);
create unique index cases_unique on cases (type_id, unique_key) where stage_kind <> 'closed';
-- One row per form. "shared" forms are the only ones people with assigned-only access can read.
create table case_sections (
  case_id uuid not null references cases(id), section text not null, shared boolean not null, data jsonb not null default '{}', primary key (case_id, section)
);
create table documents (
  id uuid primary key default gen_random_uuid(), case_id uuid not null references cases(id),
  kind text not null, filename text not null, mime text not null, size int not null, content_enc bytea not null,
  status text not null default 'pending' check (status in ('pending','accepted','rejected')), reason text,
  uploaded_by text not null, reviewed_by uuid references users(id), created_at timestamptz not null default now()
);
create index on documents (case_id);
create table tasks (
  id uuid primary key default gen_random_uuid(), case_id uuid not null references cases(id),
  key text not null, label text not null, assignee uuid references users(id), due date,
  data jsonb not null default '{}', done_by uuid references users(id), done_at timestamptz, created_at timestamptz not null default now()
);
create index on tasks (case_id); create index on tasks (assignee);
create table records (
  id uuid primary key default gen_random_uuid(), case_id uuid not null references cases(id), kind text not null, shared boolean not null,
  data jsonb not null, author uuid references users(id), created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index on records (case_id);
create table items (
  id uuid primary key default gen_random_uuid(), case_id uuid not null references cases(id),
  code text not null, label text not null, category text not null, estimate bigint not null check (estimate > 0), approved bigint check (approved > 0), final_cost bigint check (final_cost >= 0),
  status text not null default 'proposed' check (status in ('proposed','approved','declined','completed','paid')), over_limit_reason text,
  completed_on date, proposed_by uuid references users(id), approved_by uuid references users(id), created_at timestamptz not null default now()
);
create index on items (case_id);
-- Append-only. Open commitments = commit - release - pay.
create table ledger (
  id bigint generated always as identity primary key, workspace_id uuid not null, type_id uuid not null,
  fund text not null check (fund in ('main','overhead')), kind text not null check (kind in ('commit','release','pay')), amount bigint not null check (amount > 0),
  period int not null, org_id uuid, case_id uuid references cases(id), item_id uuid references items(id), memo text,
  created_by uuid references users(id), entry_date date not null, created_at timestamptz not null default now(),
  foreign key (type_id, workspace_id) references case_types(id, workspace_id), foreign key (org_id, workspace_id) references orgs(id, workspace_id), check ((fund = 'main') = (case_id is not null))
);
create index on ledger (type_id); create index on ledger (case_id);
-- Every step a case takes, with the rules as they stood. Append-only.
create table actions (
  id uuid primary key default gen_random_uuid(), case_id uuid not null references cases(id), key text not null, label text not null,
  from_stage text not null, to_stage text not null, version int not null, checks jsonb, answers jsonb not null default '{}',
  exception_reason text, by_user uuid references users(id), by_name text not null, created_at timestamptz not null default now()
);
create index on actions (case_id);
create table notes (id uuid primary key default gen_random_uuid(), case_id uuid not null references cases(id), body text not null, author uuid references users(id), created_at timestamptz not null default now());
create index on notes (case_id);
create table apply_links (token_hash text primary key, case_id uuid not null references cases(id), expires_at timestamptz not null);
create table intake (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null references workspaces(id), external_id text not null, payload_keys text[] not null,
  outcome text not null check (outcome in ('assigned','waiting','duplicate')), detail text, case_id uuid references cases(id), resolved boolean not null default false,
  received_at timestamptz not null default now(), unique (workspace_id, external_id)
);
create table status_events (
  id bigint generated always as identity primary key, workspace_id uuid not null references workspaces(id), case_id uuid not null references cases(id),
  external_id text not null, status text not null, created_at timestamptz not null default now(), acknowledged_at timestamptz
);
create table audit_log (
  id bigint generated always as identity primary key, at timestamptz not null default now(), workspace_id uuid, actor text not null, actor_role text,
  tbl text not null, row_id text not null, case_id uuid, shared boolean not null default false, action text not null, before jsonb, after jsonb
);
create index on audit_log (case_id);

-- Who is asking ------------------------------------------------------------------
create function me_ws() returns uuid language sql stable as $$ select nullif(current_setting('app.ws', true),'')::uuid $$;
create function me_scope() returns text language sql stable as $$ select coalesce(current_setting('app.scope', true),'') $$; -- all, org, assigned, applicant, system, operator
create function me_id() returns uuid language sql stable as $$ select nullif(current_setting('app.user_id', true),'')::uuid $$;
create function me_org() returns uuid language sql stable as $$ select nullif(current_setting('app.org_id', true),'')::uuid $$;
create function me_case() returns uuid language sql stable as $$ select nullif(current_setting('app.case_id', true),'')::uuid $$;
create function me_admin() returns boolean language sql stable as $$ select coalesce(current_setting('app.admin', true),'') = 'yes' $$;
create function me_writes() returns boolean language sql stable as $$ select coalesce(current_setting('app.readonly', true),'') <> 'yes' $$;
create function me_people() returns boolean language sql stable as $$ select coalesce(current_setting('app.people', true),'') = 'yes' $$;
create function me_wide() returns boolean language sql stable as $$ select me_scope() in ('all','system') $$;
create function me_staff() returns boolean language sql stable as $$ select me_scope() in ('all','system','org') $$;
create function assigned_to_me(c uuid) returns boolean language sql stable security definer set search_path = public, pg_temp as $$ select exists (select 1 from tasks where case_id=c and assignee=me_id()) $$;

-- Lookups needed before we know who is asking.
create function auth_session(h text) returns table(id uuid, email text, name text, role text, org_id uuid, org_name text, workspace_id uuid, workspace_name text, roles jsonb)
  language sql security definer set search_path = public, pg_temp as $$
  select u.id,u.email,u.name,u.role,u.org_id,o.name,u.workspace_id,w.name,w.roles from sessions s join users u on u.id=s.user_id left join orgs o on o.id=u.org_id left join workspaces w on w.id=u.workspace_id
  where s.token_hash=h and s.expires_at>now() and u.active and coalesce(o.active,true) and coalesce(w.active,true) $$;
create function auth_start(mail text, h text, hours int) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare uid uuid; begin
  select u.id into uid from users u left join orgs o on o.id=u.org_id left join workspaces w on w.id=u.workspace_id where lower(u.email)=lower(mail) and u.active and coalesce(o.active,true) and coalesce(w.active,true);
  if uid is not null then insert into sessions values (h,uid,now()+make_interval(hours=>hours)); end if;
  return uid; end $$;
create function auth_end(h text) returns void language sql security definer set search_path = public, pg_temp as $$ delete from sessions where token_hash=h $$;
create function auth_api_key(h text) returns table(workspace_id uuid, name text) language sql security definer set search_path = public, pg_temp as $$ select k.workspace_id,k.name from api_keys k join workspaces w on w.id=k.workspace_id where key_hash=h and k.active and w.active $$;
create function auth_apply(h text) returns table(case_id uuid, workspace_id uuid) language sql security definer set search_path = public, pg_temp as $$ select c.id,c.workspace_id from apply_links l join cases c on c.id=l.case_id join workspaces w on w.id=c.workspace_id where token_hash=h and expires_at>now() and w.active $$;
create function next_number(t uuid) returns int language sql security definer set search_path = public, pg_temp as $$ update case_types set next_number=next_number+1 where id=t and workspace_id=me_ws() returning next_number-1 $$;
-- Tells someone only that a match exists, never whose it is.
create function already_exists(t uuid, k text) returns boolean language sql security definer set search_path = public, pg_temp as $$ select exists(select 1 from cases where type_id=t and workspace_id=me_ws() and unique_key=k and stage_kind<>'closed') $$;
create function fund_used(t uuid, f text) returns float8 language sql security definer set search_path = public, pg_temp as $$ select coalesce(sum(case when f='overhead' then amount when kind='commit' then amount when kind='release' then -amount else 0 end),0)::float8 from ledger where type_id=t and workspace_id=me_ws() and fund=f $$;
create function lock_fund(t uuid) returns void language sql security definer set search_path = public, pg_temp as $$ select pg_advisory_xact_lock(hashtextextended(t::text,1)) $$;
create function stages_in_use(t uuid) returns table(stage text, n int) language sql security definer set search_path = public, pg_temp as $$ select stage, count(*)::int from cases where type_id=t and workspace_id=me_ws() group by stage union all select resume_stage, count(*)::int from cases where type_id=t and workspace_id=me_ws() and resume_stage is not null group by resume_stage $$;

-- Audit trail ----------------------------------------------------------------------
create function audit() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare o jsonb; n jsonb; r jsonb; cid uuid; begin
  if tg_op <> 'INSERT' then o := to_jsonb(old) - 'content_enc'; end if;
  if tg_op <> 'DELETE' then n := to_jsonb(new) - 'content_enc'; end if;
  if o = n then return null; end if;
  r := coalesce(n,o); cid := case when tg_table_name='cases' then (r->>'id')::uuid else (r->>'case_id')::uuid end;
  insert into audit_log(workspace_id,actor,actor_role,tbl,row_id,case_id,action,before,after) values (
    coalesce(me_ws(), (r->>'workspace_id')::uuid), coalesce(nullif(current_setting('app.actor',true),''),'setup'), me_scope(), tg_table_name,
    coalesce(r->>'id', concat_ws(':', r->>'case_id', r->>'section', r->>'case_type_id', r->>'version')), cid, lower(tg_op), o, n);
  return null; end $$;
create function refuse() returns trigger language plpgsql as $$ begin raise exception '% is append-only', tg_table_name; end $$;
do $$ declare t text; begin
  foreach t in array array['workspaces','orgs','users','api_keys','case_types','cases','case_sections','documents','tasks','records','items','ledger','actions','notes','intake'] loop
    execute format('create trigger audit_%1$s after insert or update or delete on %1$s for each row execute function audit()', t);
  end loop;
  foreach t in array array['ledger','actions','audit_log','notes','case_type_versions'] loop
    execute format('create trigger keep_%1$s before update or delete on %1$s for each row execute function refuse()', t);
  end loop;
  foreach t in array array['workspaces','orgs','users','sessions','api_keys','case_types','case_type_versions','cases','case_sections','documents','tasks','records','items','ledger','actions','notes','apply_links','intake','status_events','audit_log'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- Row-level security ---------------------------------------------------------------
grant usage on schema public to cm_api; grant usage on all sequences in schema public to cm_api;
grant select on workspaces,orgs,users,case_types,case_type_versions,cases,case_sections,documents,tasks,records,items,ledger,actions,notes,intake,status_events,audit_log to cm_api;
grant select (id,workspace_id,name,active,created_at) on api_keys to cm_api;
grant insert on workspaces,orgs,users,api_keys,case_types,case_type_versions,cases,case_sections,documents,tasks,records,items,ledger,actions,notes,apply_links,intake,status_events to cm_api;
grant update on orgs,users,cases,case_sections,documents,tasks,records,items,intake,status_events to cm_api;
grant update (name,roles,active) on workspaces to cm_api; grant update (active) on api_keys to cm_api;
grant update (draft,draft_rev,published,version,active) on case_types to cm_api;

-- An operator can create workspaces and their first administrator, and never sees a case.
create policy r on workspaces for select using (id = me_ws() or me_scope()='operator');
create policy w on workspaces for insert with check (me_scope()='operator');
create policy u on workspaces for update using ((id = me_ws() and me_admin()) or me_scope()='operator');
create policy r on orgs for select using (workspace_id = me_ws());
create policy w on orgs for insert with check (workspace_id = me_ws() and me_admin());
create policy u on orgs for update using (workspace_id = me_ws() and me_admin());
create policy r on users for select using (workspace_id = me_ws() and (me_wide() or id = me_id() or (me_scope()='org' and org_id = me_org())));
create policy w on users for insert with check ((workspace_id = me_ws() and (me_admin() or (me_people() and org_id = me_org()))) or (me_scope()='operator' and workspace_id is not null and org_id is null));
create policy u on users for update using (workspace_id = me_ws() and (me_admin() or (me_people() and org_id = me_org())));
create policy r on api_keys for select using (workspace_id = me_ws() and me_admin());
create policy w on api_keys for insert with check (workspace_id = me_ws() and me_admin());
create policy u on api_keys for update using (workspace_id = me_ws() and me_admin());
create policy r on case_types for select using (workspace_id = me_ws());
create policy w on case_types for insert with check (workspace_id = me_ws() and me_admin());
create policy u on case_types for update using (workspace_id = me_ws() and me_admin());
create policy r on case_type_versions for select using (exists (select 1 from case_types t where t.id=case_type_id));
create policy w on case_type_versions for insert with check (me_admin() and exists (select 1 from case_types t where t.id=case_type_id));

create policy p on cases using (workspace_id = me_ws() and (me_wide() or (me_scope()='org' and org_id = me_org()) or (me_scope()='assigned' and assigned_to_me(id)) or (me_scope()='applicant' and id = me_case())))
  with check (me_writes() and workspace_id = me_ws() and (me_wide() or (me_scope()='org' and org_id = me_org()) or (me_scope()='assigned' and assigned_to_me(id)) or (me_scope()='applicant' and id = me_case())));
-- Child rows follow their case: each subquery is itself filtered by the policy above.
do $$ declare t text; see text; begin
  foreach t in array array['case_sections','records'] loop
    see := '(me_scope()<>''assigned'' or shared) and exists (select 1 from cases c where c.id=case_id)';
    if t='records' then see := see || ' and me_scope()<>''applicant'''; end if;
    execute format('create policy p on %I using (%s) with check (me_writes() and %s)', t, see, see);
  end loop;
  see := 'me_scope()<>''assigned'' and exists (select 1 from cases c where c.id=case_id)';
  execute format('create policy p on documents using (%s) with check (me_writes() and %s)', see, see);
  foreach t in array array['tasks','items'] loop
    see := 'me_scope()<>''applicant'' and exists (select 1 from cases c where c.id=case_id)';
    execute format('create policy p on %I using (%s) with check (me_writes() and %s)', t, see, see);
  end loop;
  see := 'me_staff() and exists (select 1 from cases c where c.id=case_id)';
  execute format('create policy p on notes using (%s) with check (me_writes() and %s)', see, see);
  execute format('create policy r on actions for select using (%s)', see);
  execute 'create policy w on actions for insert with check (me_writes() and exists (select 1 from cases c where c.id=case_id))';
end $$;
create policy r on ledger for select using (workspace_id = me_ws() and (me_wide() or (me_scope()='org' and org_id = me_org())));
create policy w on ledger for insert with check (workspace_id = me_ws() and me_writes() and me_staff() and ((fund='overhead' and me_admin()) or exists (select 1 from cases c where c.id=case_id and c.type_id=ledger.type_id and c.org_id is not distinct from ledger.org_id)));
create policy w on apply_links for insert with check (me_writes() and me_staff() and exists (select 1 from cases c where c.id=case_id));
create policy r on intake for select using (workspace_id = me_ws() and me_wide());
create policy w on intake for insert with check (workspace_id = me_ws() and me_scope()='system');
create policy u on intake for update using (workspace_id = me_ws() and me_wide() and me_writes());
create policy r on status_events for select using (workspace_id = me_ws() and me_wide());
create policy w on status_events for insert with check (me_writes() and workspace_id = me_ws() and exists (select 1 from cases c where c.id=case_id));
create policy u on status_events for update using (workspace_id = me_ws() and me_scope()='system');
create policy r on audit_log for select using (workspace_id = me_ws() and (me_wide() or (me_scope()='org' and case_id is not null and exists (select 1 from cases c where c.id=case_id))));
