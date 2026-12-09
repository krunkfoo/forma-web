-- Team sync records and delayed purge. Existing MakeTurn records remain intact.
ALTER TABLE mt_records DROP CONSTRAINT IF EXISTS mt_records_type_check;
ALTER TABLE mt_records DROP CONSTRAINT IF EXISTS mt_records_constraint_1;
ALTER TABLE mt_records ADD CONSTRAINT mt_records_type_check CHECK (type IN ('settings','owner','property','floorPlan','unit','turn','roomDecision',
  'damagePin','checkAnswer','bid','approval','link','photo','rateSample','tag','scan','job','electricalPin'));
ALTER TABLE mt_files DROP CONSTRAINT IF EXISTS mt_files_kind_check;
ALTER TABLE mt_files DROP CONSTRAINT IF EXISTS mt_files_constraint_1;
ALTER TABLE mt_files ADD CONSTRAINT mt_files_kind_check CHECK (kind IN ('photo','scan','model','teamPhoto','teamImage'));

CREATE TABLE IF NOT EXISTS mt_team_purges (
  company_id UUID PRIMARY KEY REFERENCES mt_companies(id), requested_at TIMESTAMPTZ NOT NULL,
  purge_at TIMESTAMPTZ NOT NULL, requested_by UUID);

CREATE TABLE IF NOT EXISTS mt_property_purges (
  company_id UUID NOT NULL REFERENCES mt_companies(id), property_id UUID NOT NULL,
  purge_at TIMESTAMPTZ NOT NULL, PRIMARY KEY (company_id, property_id));
