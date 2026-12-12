-- DATABASE: Store local company identity and selected profile fields. Links determine canonical reads.
CREATE TABLE IF NOT EXISTS companies (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  country_code TEXT NOT NULL,
  website TEXT,
  domain TEXT,
  industries JSON NOT NULL,
  employee_count INTEGER,
  employee_count_as_of TEXT
);

-- DEDUPLICATION: Provider plus external ID identifies a source record across repeat imports.
CREATE TABLE IF NOT EXISTS source_records (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  source_url TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  UNIQUE (source, external_id)
);
CREATE INDEX IF NOT EXISTS ix_source_records_company_id ON source_records(company_id);

-- SOURCE VALIDATION: Keep attributed observations, their original dates and the times the source was rechecked.
CREATE TABLE IF NOT EXISTS evidence (
  id INTEGER PRIMARY KEY,
  source_record_id INTEGER NOT NULL REFERENCES source_records(id),
  content_key TEXT NOT NULL,
  field TEXT NOT NULL,
  value JSON NOT NULL,
  observed_on TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  UNIQUE (source_record_id, content_key)
);

-- LIVE PROGRESS: Persist run outcomes and diagnostics independently of the polling snapshots held in memory.
CREATE TABLE IF NOT EXISTS pipeline_runs (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL,
  requested_limit INTEGER NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  company_count INTEGER NOT NULL,
  error TEXT,
  diagnostics JSON
);

-- BUYING SIGNALS: Store publication, expiry, closure and active verification as separate observations.
CREATE TABLE IF NOT EXISTS job_postings (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  external_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  location TEXT NOT NULL,
  source_url TEXT NOT NULL,
  published_at TEXT,
  expires_at TEXT,
  closed_at TEXT,
  active_verified_at TEXT,
  activity_source TEXT,
  first_seen_at TEXT,
  last_seen_at TEXT NOT NULL,
  signals JSON NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_job_postings_company_id ON job_postings(company_id);

-- BUYING SIGNALS: Keep short supporting phrases with the job so the application can explain the signal.
CREATE TABLE IF NOT EXISTS job_signal_context (
  external_id TEXT PRIMARY KEY REFERENCES job_postings(external_id) ON DELETE CASCADE,
  phrases JSON NOT NULL
);

-- DEDUPLICATION: Link an employer row to a canonical company without rewriting its source history.
CREATE TABLE IF NOT EXISTS company_links (
  employer_company_id INTEGER PRIMARY KEY REFERENCES companies(id),
  wikidata_company_id INTEGER NOT NULL REFERENCES companies(id),
  method TEXT NOT NULL DEFAULT 'manual'
);
CREATE INDEX IF NOT EXISTS ix_company_links_wikidata_company_id ON company_links(wikidata_company_id);

-- IDENTITY MATCHING: Retain a human decision that two companies must remain distinct.
CREATE TABLE IF NOT EXISTS company_distinct (
  first_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  second_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  PRIMARY KEY (first_id, second_id)
);

-- IDENTITY MATCHING: Store candidate IDs and reasons for ambiguous matches awaiting review.
CREATE TABLE IF NOT EXISTS company_dedup_reviews (
  company_id INTEGER PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  candidates JSON NOT NULL
);

-- DATABASE: Keep fictional contact fields outside the live company contact observations.
CREATE TABLE IF NOT EXISTS demo_contacts (
  company_id INTEGER PRIMARY KEY REFERENCES companies(id),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL
);

-- SOURCE VALIDATION: Associate contacts and individual check dates with the website that supplied them.
CREATE TABLE IF NOT EXISTS website_contacts (
  company_id INTEGER PRIMARY KEY REFERENCES companies(id),
  website TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  email TEXT,
  email_source_url TEXT,
  phone TEXT,
  phone_source_url TEXT,
  email_checked_at TEXT,
  phone_checked_at TEXT
);

-- HEADCOUNT: Preserve the count, original date or live check date, source and estimate flag.
CREATE TABLE IF NOT EXISTS web_headcounts (
  company_id INTEGER PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  employee_count INTEGER NOT NULL,
  observed_on TEXT,
  checked_on TEXT,
  approximate INTEGER NOT NULL DEFAULT 0,
  source_url TEXT NOT NULL
);

-- DATA ENRICHMENT: Retain independently sourced legal and operating facts with the verified website.
CREATE TABLE IF NOT EXISTS business_identities (
  company_id INTEGER PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  website TEXT NOT NULL,
  facts JSON NOT NULL,
  checked_at TEXT NOT NULL
);
-- QUALIFICATION: Store at most one backend-verified manual observation per company and field.
CREATE TABLE IF NOT EXISTS manual_evidence (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  field TEXT NOT NULL,
  evidence JSON NOT NULL,
  UNIQUE (company_id, field)
);
-- CACHE: Expiring research state is separate from the company, CSV and Close views.
CREATE TABLE IF NOT EXISTS research_cache (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (scope, key)
);
CREATE INDEX IF NOT EXISTS ix_research_cache_expiry ON research_cache(expires_at);
