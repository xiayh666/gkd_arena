-- Older revisions remain untouched. NULL represents the identity component.
ALTER TABLE arena_catalog.scene_entity
 ADD COLUMN roll_rad double precision CHECK (roll_rad > '-Infinity'::float8 AND roll_rad < 'Infinity'::float8),
 ADD COLUMN pitch_rad double precision CHECK (pitch_rad > '-Infinity'::float8 AND pitch_rad < 'Infinity'::float8),
 ADD COLUMN scale_x double precision CHECK (scale_x BETWEEN 0.01 AND 100),
 ADD COLUMN scale_y double precision CHECK (scale_y BETWEEN 0.01 AND 100),
 ADD COLUMN scale_z double precision CHECK (scale_z BETWEEN 0.01 AND 100),
 ADD CONSTRAINT scene_scale_complete CHECK (num_nonnulls(scale_x, scale_y, scale_z) IN (0, 3)),
 ADD CONSTRAINT scene_robot_scale_uniform CHECK (kind <> 'robot' OR (scale_x = scale_y AND scale_y = scale_z));
