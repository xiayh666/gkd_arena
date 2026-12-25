SET LOCAL search_path=arena_catalog,pg_catalog;
ALTER TABLE project ADD COLUMN imported boolean NOT NULL DEFAULT false;
ALTER TABLE robot_version ADD COLUMN joints text[] NOT NULL DEFAULT '{}';
ALTER TABLE robot_version ADD COLUMN camera_mounts text[] NOT NULL DEFAULT '{}';
ALTER TABLE device_model ADD COLUMN catalog_visible boolean NOT NULL DEFAULT true;
ALTER TABLE proto_revision ADD COLUMN prototype_name text NOT NULL DEFAULT '';
ALTER TABLE proto_revision ADD COLUMN visual jsonb;
ALTER TABLE proto_entry ADD COLUMN origin text NOT NULL DEFAULT 'base' CHECK(origin IN ('base','custom'));
ALTER TABLE proto_entry ADD COLUMN position integer NOT NULL DEFAULT 0;
ALTER TABLE proto_entry ADD COLUMN entry_options jsonb NOT NULL DEFAULT '{}';
ALTER TABLE proto_component ADD COLUMN model_name text NOT NULL DEFAULT '';
ALTER TABLE motor_configuration ADD COLUMN motor_name text NOT NULL DEFAULT '';
ALTER TABLE motor_configuration ADD COLUMN bus_name text NOT NULL DEFAULT '';
ALTER TABLE motor_configuration ADD COLUMN device_address smallint NOT NULL DEFAULT 1 CHECK(device_address BETWEEN 1 AND 255);
ALTER TABLE motor_configuration ADD COLUMN model_name text NOT NULL DEFAULT '';
ALTER TABLE motor_configuration ADD COLUMN calibration jsonb;
ALTER TABLE proto_interface ADD COLUMN position integer NOT NULL DEFAULT 0;
ALTER TABLE component_interface_binding ADD COLUMN explicit_binding boolean NOT NULL DEFAULT true;
ALTER TABLE proto_program ADD COLUMN position integer NOT NULL DEFAULT 0;
ALTER TABLE program_dependency ADD COLUMN position integer NOT NULL DEFAULT 0;
ALTER TABLE program_interface_binding ADD COLUMN position integer NOT NULL DEFAULT 0;
ALTER TABLE entry_mesh_binding ADD COLUMN position integer NOT NULL DEFAULT 0;
ALTER TABLE scene_revision ADD COLUMN world_key text;
ALTER TABLE scene_revision ADD COLUMN world_mesh_url text;
ALTER TABLE scene_entity ADD COLUMN position integer NOT NULL DEFAULT 0;
ALTER TABLE scene_robot ADD COLUMN template_key text NOT NULL DEFAULT '';
ALTER TABLE scene_robot ADD COLUMN model_revision text;
ALTER TABLE scene_robot_program ADD COLUMN position integer NOT NULL DEFAULT 0;
CREATE TABLE proto_attribute (
 proto_revision_id bigint NOT NULL REFERENCES proto_revision(id),
 category text NOT NULL CHECK(category IN ('color','motor_model','component_name','removed','parts','interface_program')),
 attribute_key text NOT NULL, value text NOT NULL DEFAULT '', position integer NOT NULL DEFAULT 0,
 PRIMARY KEY(proto_revision_id,category,attribute_key)
);
CREATE TRIGGER freeze_children BEFORE INSERT OR UPDATE OR DELETE ON proto_attribute FOR EACH ROW EXECUTE FUNCTION guard_snapshot('proto_revision','proto_revision_id');
CREATE TABLE proto_model_snapshot (
 proto_revision_id bigint NOT NULL REFERENCES proto_revision(id),
 device_model_revision_id bigint NOT NULL REFERENCES device_model_revision(id),
 explicit_snapshot boolean NOT NULL,position integer NOT NULL,
 PRIMARY KEY(proto_revision_id,device_model_revision_id)
);
CREATE TRIGGER freeze_children BEFORE INSERT OR UPDATE OR DELETE ON proto_model_snapshot FOR EACH ROW EXECUTE FUNCTION guard_snapshot('proto_revision','proto_revision_id');
CREATE TABLE version_program_revision (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 robot_version_id bigint NOT NULL REFERENCES robot_version(id),revision text NOT NULL,
 UNIQUE(robot_version_id,revision),UNIQUE(robot_version_id,id)
);
CREATE TABLE version_program (
 program_revision_id bigint NOT NULL REFERENCES version_program_revision(id),program_key text NOT NULL,
 purpose text NOT NULL,execution_kind text NOT NULL CHECK(execution_kind IN ('native','docker_image')),
 public_launch_options jsonb NOT NULL,critical boolean NOT NULL,startup_timeout_ms bigint NOT NULL CHECK(startup_timeout_ms>0),
 interfaces text[] NOT NULL,position integer NOT NULL,
 PRIMARY KEY(program_revision_id,program_key)
);
CREATE TABLE version_program_dependency (
 program_revision_id bigint NOT NULL,program_key text NOT NULL,depends_on_key text NOT NULL,position integer NOT NULL,
 CHECK(program_key<>depends_on_key),PRIMARY KEY(program_revision_id,program_key,depends_on_key),
 FOREIGN KEY(program_revision_id,program_key) REFERENCES version_program(program_revision_id,program_key),
 FOREIGN KEY(program_revision_id,depends_on_key) REFERENCES version_program(program_revision_id,program_key)
);
ALTER TABLE robot_version ADD COLUMN program_revision_id bigint;
ALTER TABLE robot_version ADD CONSTRAINT version_program_head_scope FOREIGN KEY(id,program_revision_id) REFERENCES version_program_revision(robot_version_id,id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX proto_model_reverse ON proto_model_snapshot(device_model_revision_id);
-- Version program records are inserted in one transaction; subsequent mutation is forbidden.
CREATE TRIGGER immutable_version_program_revision BEFORE UPDATE OR DELETE ON version_program_revision FOR EACH ROW EXECUTE FUNCTION immutable_row();
CREATE TRIGGER immutable_version_program BEFORE UPDATE OR DELETE ON version_program FOR EACH ROW EXECUTE FUNCTION immutable_row();
CREATE TRIGGER immutable_version_program_dependency BEFORE UPDATE OR DELETE ON version_program_dependency FOR EACH ROW EXECUTE FUNCTION immutable_row();
ALTER TABLE program_interface_binding ADD COLUMN declared_program boolean NOT NULL DEFAULT true;
ALTER TABLE program_interface_binding ADD COLUMN declared_interface boolean NOT NULL DEFAULT false;
ALTER TABLE program_interface_binding ADD COLUMN interface_position integer NOT NULL DEFAULT 0;
ALTER TABLE component_interface_binding ADD COLUMN binding_key text NOT NULL DEFAULT '';
ALTER TABLE component_interface_binding ADD COLUMN address_explicit boolean NOT NULL DEFAULT true;
ALTER TABLE proto_revision ADD COLUMN program_revision_id bigint REFERENCES version_program_revision(id);
ALTER TABLE proto_revision DROP CONSTRAINT proto_revision_proto_id_revision_key;
CREATE UNIQUE INDEX proto_configuration_revision ON proto_revision(proto_id,revision,COALESCE(program_revision_id,0));
DROP TRIGGER immutable_version_program_revision ON version_program_revision;
ALTER TABLE version_program_revision ADD COLUMN state text NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','published'));
CREATE TRIGGER version_revision_freeze BEFORE INSERT OR UPDATE OR DELETE ON version_program_revision FOR EACH ROW EXECUTE FUNCTION guard_snapshot();
CREATE TRIGGER version_program_freeze BEFORE INSERT ON version_program FOR EACH ROW EXECUTE FUNCTION guard_snapshot('version_program_revision','program_revision_id');
CREATE TRIGGER version_dependency_freeze BEFORE INSERT ON version_program_dependency FOR EACH ROW EXECUTE FUNCTION guard_snapshot('version_program_revision','program_revision_id');
CREATE FUNCTION validate_version_program_publication() RETURNS trigger LANGUAGE plpgsql SET search_path=arena_catalog,pg_catalog AS $$
DECLARE invalid boolean;
BEGIN
 IF NEW.state='published' THEN
  WITH RECURSIVE paths(node,path,cycle) AS (
   SELECT depends_on_key,ARRAY[program_key,depends_on_key],false FROM version_program_dependency WHERE program_revision_id=NEW.id
   UNION ALL SELECT d.depends_on_key,p.path||d.depends_on_key,d.depends_on_key=ANY(p.path) FROM paths p JOIN version_program_dependency d ON d.program_revision_id=NEW.id AND d.program_key=p.node WHERE NOT p.cycle
  ) SELECT EXISTS(SELECT 1 FROM paths WHERE cycle) INTO invalid;
  IF invalid THEN RAISE EXCEPTION 'program dependency cycle' USING ERRCODE='23514'; END IF;
 END IF; RETURN NEW;
END $$;
CREATE TRIGGER version_program_validate BEFORE UPDATE ON version_program_revision FOR EACH ROW EXECUTE FUNCTION validate_version_program_publication();
ALTER TABLE motor_configuration ADD COLUMN protocol_was_null boolean NOT NULL DEFAULT false;
ALTER TABLE robot_version ADD COLUMN has_hardware boolean NOT NULL DEFAULT false;
ALTER TABLE robot_version ADD COLUMN command_timeout_ms bigint;
ALTER TABLE robot_version ADD COLUMN sample_timeout_ms bigint;
ALTER TABLE proto_model_snapshot ADD COLUMN definition_override boolean NOT NULL DEFAULT false;
