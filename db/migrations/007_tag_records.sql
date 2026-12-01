-- Allow the 'tag' record type. Safe to re-run: the old constraint is dropped by name if present.
-- mt_records_type_check is Postgres's default name for the inline CHECK in 005; pg-mem (the tests) names it differently.
ALTER TABLE mt_records DROP CONSTRAINT IF EXISTS mt_records_type_check;
ALTER TABLE mt_records DROP CONSTRAINT IF EXISTS mt_records_constraint_1;
ALTER TABLE mt_records ADD CONSTRAINT mt_records_type_check CHECK (type IN ('settings','owner','property','floorPlan','unit','turn','roomDecision',
  'damagePin','checkAnswer','bid','approval','link','photo','rateSample','tag'));
