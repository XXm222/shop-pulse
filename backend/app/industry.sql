CREATE SCHEMA IF NOT EXISTS industry;
SET search_path TO industry, public;
CREATE TABLE IF NOT EXISTS categories (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 name text NOT NULL UNIQUE CHECK (btrim(name)<>''),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS keywords (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 category bigint NOT NULL REFERENCES categories,
 platform text NOT NULL,
 term text NOT NULL CHECK (btrim(term)<>''),
 tier text NOT NULL CHECK (tier IN ('L1','L2')),
 status text NOT NULL CHECK (status IN ('active','paused','pending')),
 version int NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(category,platform,term)
);
CREATE TABLE IF NOT EXISTS products (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 category bigint NOT NULL REFERENCES categories,
 platform text NOT NULL,
 identity_key text NOT NULL,
 goods_id text, shop_id text, sku text NOT NULL DEFAULT '',
 title text NOT NULL, shop text NOT NULL DEFAULT '', url text NOT NULL DEFAULT '',
 image text NOT NULL DEFAULT '', specs jsonb NOT NULL DEFAULT '[]',
 following boolean NOT NULL DEFAULT false, note text NOT NULL DEFAULT '',
 resolved_id bigint REFERENCES products(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 version int NOT NULL DEFAULT 1,
 UNIQUE(platform,identity_key),
 CHECK(resolved_id IS NULL OR (goods_id IS NULL AND id<>resolved_id))
);
CREATE TABLE IF NOT EXISTS changes (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 entity text NOT NULL, ref bigint NOT NULL, recorded timestamptz NOT NULL DEFAULT clock_timestamp(),
 before_data jsonb, after_data jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS snapshots (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 source_key text NOT NULL, content_hash text NOT NULL, platform text NOT NULL,
 day date, observed_at timestamptz NOT NULL, raw jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(source_key,content_hash)
);
CREATE TABLE IF NOT EXISTS observations (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 snapshot bigint NOT NULL REFERENCES snapshots,
 product bigint REFERENCES products, keyword bigint REFERENCES keywords,
 kind text NOT NULL, scope text NOT NULL, label text NOT NULL,
 price text, metric text, ranking integer, raw jsonb NOT NULL,
 CHECK(product IS NOT NULL OR keyword IS NOT NULL),
 UNIQUE(snapshot,kind,scope,label)
);
CREATE INDEX IF NOT EXISTS observations_products ON observations(product,snapshot);
CREATE INDEX IF NOT EXISTS observations_words ON observations(keyword,snapshot);
CREATE INDEX IF NOT EXISTS snapshots_days ON snapshots(day,observed_at);
CREATE INDEX IF NOT EXISTS changes_index ON changes(entity,ref);
CREATE TABLE IF NOT EXISTS runs (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 day date NOT NULL, platform text NOT NULL, status text NOT NULL,
 keyword bigint REFERENCES keywords, term text, detail text NOT NULL,
 started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS runs_by_day ON runs(day DESC,platform);
CREATE OR REPLACE FUNCTION keep_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'Historical evidence is append only';
END $$;
CREATE OR REPLACE FUNCTION record_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO changes(entity,ref,before_data,after_data) VALUES (TG_TABLE_NAME,NEW.id,to_jsonb(OLD),to_jsonb(NEW));
 RETURN NEW;
END $$;
DO $$
DECLARE rel text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['observations','snapshots','changes'] LOOP
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=rel::regclass AND tgname='append_only') THEN
 EXECUTE format('CREATE TRIGGER append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION keep_evidence()',rel);
 END IF;
 END LOOP;
 FOREACH rel IN ARRAY ARRAY['keywords','products'] LOOP
 IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=rel::regclass AND tgname='record_change') THEN
 EXECUTE format('CREATE TRIGGER record_change AFTER INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION record_change()',rel);
 END IF;
 END LOOP;
END $$;
