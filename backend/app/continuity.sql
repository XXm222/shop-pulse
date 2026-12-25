set search_path=industry,public;
create table if not exists rollout (
 name text primary key, applied timestamptz not null default now(), report jsonb not null
);
create table if not exists word_plan (
 keyword bigint primary key references keywords, rotation int not null check(rotation between 0 and 2),
 priority int not null, origin text not null
);
create table if not exists daily_work (
 id bigint generated always as identity primary key,
 day date not null, platform text not null, kind text not null,
 target bigint not null, state text not null default 'queued', message text not null default '',
 created_at timestamptz not null default now(), started_at timestamptz, ended_at timestamptz,
 unique(day,platform,kind,target)
);
create index if not exists daily_work_state on daily_work (day,platform,state);
create table if not exists review_keys (
 product bigint references products, stamp text not null, observation bigint not null references observations, primary key(product,stamp)
);
create table if not exists product_state (
 id bigint generated always as identity primary key,
 product bigint not null references products, content_hash text not null, payload jsonb not null, captured timestamptz not null, source text not null
);
create index if not exists state_idx on product_state(product,captured desc,id desc);
create table if not exists images (
 sha text primary key, mime text not null, content bytea not null, stored_at timestamptz not null default now()
);
create table if not exists picture_log (
 id bigint generated always as identity primary key,
 product bigint not null references products, purpose text not null, source text not null, sha text not null references images,
 captured timestamptz not null, unique(product,purpose,source,sha)
);
create table if not exists image_queue (
 product bigint references products, purpose text not null, source text not null, attempts int not null default 0,
 checked_at timestamptz, reason text not null default '', archived boolean not null default false,
 primary key(product,purpose,source)
);
do $$
declare rel text;
begin
 foreach rel in array array['images','picture_log','product_state','review_keys'] loop
 if not exists(select 1 from pg_trigger where tgrelid=rel::regclass and tgname='append_only') then
 execute format('create trigger append_only before update or delete or truncate on %I for each statement execute function keep_evidence()',rel);
 end if;
 end loop;
end $$;

-- One durable application schedule shared by all FastAPI workers.
create table if not exists collection_schedule (
 singleton boolean primary key default true check (singleton),
 enabled boolean not null default true,
 checked_at timestamptz,
 finished_at timestamptz,
 failure text
);
insert into collection_schedule(checked_at,finished_at)
 select max(started_at),max(ended_at) from daily_work on conflict do nothing;
