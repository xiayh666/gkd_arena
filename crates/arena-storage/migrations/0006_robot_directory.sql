-- Public identities can reuse an existing host resource binding without storing private paths.
ALTER TABLE arena_catalog.robot_version ADD COLUMN deployment_source_id bigint REFERENCES arena_catalog.robot_version(id);
ALTER TABLE arena_catalog.robot_version ADD COLUMN deleted_at timestamptz;
ALTER TABLE arena_catalog.robot_version ADD CONSTRAINT no_self_deployment_source CHECK(deployment_source_id IS DISTINCT FROM id);
