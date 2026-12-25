-- Explicit authoring state; a blank robot never borrows a deployment resource.
ALTER TABLE arena_catalog.robot_version ADD COLUMN model_pending boolean NOT NULL DEFAULT false;
