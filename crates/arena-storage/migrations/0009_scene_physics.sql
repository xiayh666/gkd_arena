ALTER TABLE arena_catalog.scene_revision
 ADD COLUMN ground_friction double precision CHECK (ground_friction BETWEEN 0 AND 100),
 ADD COLUMN ground_rolling_resistance double precision CHECK (ground_rolling_resistance BETWEEN 0 AND 1);
