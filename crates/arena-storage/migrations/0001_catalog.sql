-- Design baseline; not wired to the live application. Execute on an empty DB.
CREATE SCHEMA arena_catalog;
SET LOCAL search_path = arena_catalog, pg_catalog;

CREATE TABLE asset (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 kind text NOT NULL CHECK (kind IN ('model','proto','world','collision','program','configuration','texture')),
 uri text NOT NULL CHECK (uri LIKE 'asset://%' OR uri LIKE '/assets/%'),
 fingerprint_algorithm text NOT NULL CHECK (fingerprint_algorithm IN ('fnv1a64','sha256')),
 fingerprint text NOT NULL,
 CHECK ((fingerprint_algorithm='fnv1a64' AND fingerprint ~ '^[0-9a-f]{16}$') OR
        (fingerprint_algorithm='sha256' AND fingerprint ~ '^[0-9a-f]{64}$')),
 UNIQUE(kind,fingerprint_algorithm,fingerprint)
);
CREATE TABLE asset_mesh (
 asset_id bigint NOT NULL REFERENCES asset(id),
 mesh_key text NOT NULL CHECK (length(mesh_key) BETWEEN 1 AND 256),
 PRIMARY KEY(asset_id,mesh_key)
);
CREATE TABLE robot_library (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, library_key text NOT NULL UNIQUE CHECK(length(library_key) BETWEEN 1 AND 128));
CREATE TABLE robot (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 library_id bigint NOT NULL REFERENCES robot_library(id),
 robot_key text NOT NULL CHECK(length(robot_key) BETWEEN 1 AND 64),
 UNIQUE(library_id,robot_key)
);
CREATE TABLE robot_version (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 robot_id bigint NOT NULL REFERENCES robot(id),
 -- Empty version preserves the existing optional version, without inventing a label.
 version text NOT NULL CHECK(length(version)<=64),
 definition_asset_id bigint REFERENCES asset(id),
 UNIQUE(robot_id,version)
);
CREATE TABLE project (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, project_key text NOT NULL UNIQUE CHECK(length(project_key) BETWEEN 1 AND 128));
CREATE TABLE project_robot_dependency (
 project_id bigint NOT NULL REFERENCES project(id),
 alias text NOT NULL CHECK(length(alias) BETWEEN 1 AND 64),
 robot_version_id bigint NOT NULL REFERENCES robot_version(id),
 PRIMARY KEY(project_id,alias)
);
CREATE TABLE device_model (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 model_key text NOT NULL UNIQUE CHECK(length(model_key) BETWEEN 1 AND 64),
 builtin boolean NOT NULL DEFAULT false,
 deleted_at timestamptz,
 CHECK (NOT builtin OR deleted_at IS NULL),
 head_revision_id bigint
);
CREATE TABLE device_model_revision (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 device_model_id bigint NOT NULL REFERENCES device_model(id),
 revision text NOT NULL CHECK(length(revision) BETWEEN 1 AND 128),
 driver_key text NOT NULL CHECK(length(driver_key)>0),
 command_mode text NOT NULL CHECK(command_mode IN ('torque','velocity')),
 command_limit double precision NOT NULL CHECK(command_limit>0 AND command_limit<'Infinity'::float8),
 reduction double precision NOT NULL CHECK(reduction>0 AND reduction<'Infinity'::float8),
 torque_nm_at_limit double precision CHECK(torque_nm_at_limit>0 AND torque_nm_at_limit<'Infinity'::float8),
 CHECK(command_mode<>'torque' OR torque_nm_at_limit IS NOT NULL),
 parameters jsonb NOT NULL CHECK(jsonb_typeof(parameters)='object'),
 parameter_source text NOT NULL DEFAULT '',
 UNIQUE(device_model_id,revision), UNIQUE(device_model_id,id)
);
ALTER TABLE device_model ADD CONSTRAINT device_head_scope FOREIGN KEY(id,head_revision_id) REFERENCES device_model_revision(device_model_id,id) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE proto (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 robot_version_id bigint NOT NULL REFERENCES robot_version(id),
 proto_key text NOT NULL CHECK(length(proto_key) BETWEEN 1 AND 64),
 head_revision_id bigint,
 deleted_at timestamptz,
 CHECK(proto_key<>'default' OR deleted_at IS NULL),
 UNIQUE(robot_version_id,proto_key)
);
CREATE TABLE proto_revision (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 proto_id bigint NOT NULL REFERENCES proto(id),
 revision text NOT NULL CHECK(length(revision) BETWEEN 1 AND 128),
 display_name text NOT NULL CHECK(length(display_name) BETWEEN 1 AND 128),
 model_asset_id bigint NOT NULL REFERENCES asset(id),
 prototype_asset_id bigint NOT NULL REFERENCES asset(id),
 program_policy text NOT NULL CHECK(program_policy IN ('inherit','override')),
 interface_policy text NOT NULL CHECK(interface_policy IN ('inherit','override')),
 state text NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','published')),
 created_at timestamptz NOT NULL DEFAULT current_timestamp,
 UNIQUE(proto_id,revision), UNIQUE(proto_id,id), UNIQUE(id,model_asset_id)
);
ALTER TABLE proto ADD CONSTRAINT proto_head_scope FOREIGN KEY(id,head_revision_id) REFERENCES proto_revision(proto_id,id) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE proto_entry (
 proto_revision_id bigint NOT NULL REFERENCES proto_revision(id),
 entry_key text NOT NULL CHECK(length(entry_key) BETWEEN 1 AND 128),
 entry_kind text NOT NULL CHECK(entry_kind IN ('component','appearance')),
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 128),
 PRIMARY KEY(proto_revision_id,entry_key), UNIQUE(proto_revision_id,entry_key,entry_kind)
);
CREATE TABLE proto_component (
 proto_revision_id bigint NOT NULL,
 entry_key text NOT NULL,
 entry_kind text NOT NULL DEFAULT 'component' CHECK(entry_kind='component'),
 component_type text NOT NULL CHECK(component_type IN ('motor','imu','remote','camera','lidar','video','custom')),
 device_model_revision_id bigint REFERENCES device_model_revision(id),
 description text NOT NULL DEFAULT '',
 parameters jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(parameters)='object'),
 PRIMARY KEY(proto_revision_id,entry_key), UNIQUE(proto_revision_id,entry_key,component_type),
 FOREIGN KEY(proto_revision_id,entry_key,entry_kind) REFERENCES proto_entry(proto_revision_id,entry_key,entry_kind)
);
CREATE TABLE motor_configuration (
 proto_revision_id bigint NOT NULL, entry_key text NOT NULL,
 component_type text NOT NULL DEFAULT 'motor' CHECK(component_type='motor'),
 ratio double precision NOT NULL DEFAULT 1 CHECK(ratio>0 AND ratio<'Infinity'::float8),
 direction smallint NOT NULL DEFAULT 1 CHECK(direction IN (-1,1)),
 joint_key text NOT NULL CHECK(length(joint_key)>0),
 encoder_offset_rad double precision NOT NULL DEFAULT 0 CHECK(encoder_offset_rad>'-Infinity'::float8 AND encoder_offset_rad<'Infinity'::float8),
 protocol_options jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(protocol_options)='object'),
 PRIMARY KEY(proto_revision_id,entry_key),
 FOREIGN KEY(proto_revision_id,entry_key,component_type) REFERENCES proto_component(proto_revision_id,entry_key,component_type)
);
CREATE TABLE proto_appearance (
 proto_revision_id bigint NOT NULL,entry_key text NOT NULL,
 entry_kind text NOT NULL DEFAULT 'appearance' CHECK(entry_kind='appearance'),
 color text NOT NULL CHECK(color ~ '^#[0-9a-fA-F]{6}$'),
 PRIMARY KEY(proto_revision_id,entry_key),
 FOREIGN KEY(proto_revision_id,entry_key,entry_kind) REFERENCES proto_entry(proto_revision_id,entry_key,entry_kind)
);
CREATE TABLE entry_mesh_binding (
 proto_revision_id bigint NOT NULL, entry_key text NOT NULL, asset_id bigint NOT NULL, mesh_key text NOT NULL,
 PRIMARY KEY(proto_revision_id,entry_key,asset_id,mesh_key),
 FOREIGN KEY(proto_revision_id,entry_key) REFERENCES proto_entry(proto_revision_id,entry_key),
 FOREIGN KEY(proto_revision_id,asset_id) REFERENCES proto_revision(id,model_asset_id),
 FOREIGN KEY(asset_id,mesh_key) REFERENCES asset_mesh(asset_id,mesh_key)
);
CREATE TABLE proto_mesh_color (
 proto_revision_id bigint NOT NULL,asset_id bigint NOT NULL,mesh_key text NOT NULL,
 color text NOT NULL CHECK(color ~ '^#[0-9a-fA-F]{6}$'),
 PRIMARY KEY(proto_revision_id,asset_id,mesh_key),
 FOREIGN KEY(proto_revision_id,asset_id) REFERENCES proto_revision(id,model_asset_id),
 FOREIGN KEY(asset_id,mesh_key) REFERENCES asset_mesh(asset_id,mesh_key)
);
CREATE TABLE proto_interface (
 proto_revision_id bigint NOT NULL REFERENCES proto_revision(id),
 interface_key text NOT NULL CHECK(interface_key ~ '^[a-zA-Z0-9_]{1,32}$'),
 kind text NOT NULL CHECK(kind IN ('can','serial','network')),
 bitrate integer,baud_rate integer,data_bits smallint,stop_bits smallint,parity text,protocol text,address text,port integer,
 PRIMARY KEY(proto_revision_id,interface_key),UNIQUE(proto_revision_id,interface_key,kind),
 CHECK(CASE kind
 WHEN 'can' THEN bitrate IS NOT NULL AND bitrate BETWEEN 1000 AND 10000000 AND length(interface_key)<16 AND interface_key<>'lo' AND baud_rate IS NULL AND data_bits IS NULL AND stop_bits IS NULL AND parity IS NULL AND protocol IS NULL AND address IS NULL AND port IS NULL
 WHEN 'serial' THEN bitrate IS NULL AND baud_rate IS NOT NULL AND baud_rate BETWEEN 300 AND 4000000 AND data_bits IS NOT NULL AND data_bits BETWEEN 5 AND 8 AND stop_bits IS NOT NULL AND stop_bits IN (1,2) AND parity IS NOT NULL AND parity IN ('none','even','odd') AND protocol IS NULL AND address IS NULL AND port IS NULL
 WHEN 'network' THEN bitrate IS NULL AND baud_rate IS NULL AND data_bits IS NULL AND stop_bits IS NULL AND parity IS NULL AND protocol IS NOT NULL AND protocol IN ('tcp','udp') AND address IS NOT NULL AND address IN ('127.0.0.1','::1') AND port IS NOT NULL AND port BETWEEN 1 AND 65535
 ELSE false END)
);
CREATE UNIQUE INDEX proto_socket_unique ON proto_interface(proto_revision_id,protocol,address,port) WHERE kind='network';
CREATE TABLE component_interface_binding (
 proto_revision_id bigint NOT NULL,entry_key text NOT NULL,interface_key text NOT NULL,
 component_type text NOT NULL,
 interface_kind text NOT NULL,
 device_address smallint,
 PRIMARY KEY(proto_revision_id,entry_key),
 FOREIGN KEY(proto_revision_id,entry_key,component_type) REFERENCES proto_component(proto_revision_id,entry_key,component_type),
 FOREIGN KEY(proto_revision_id,interface_key,interface_kind) REFERENCES proto_interface(proto_revision_id,interface_key,kind),
 CHECK((component_type='motor' AND interface_kind='can' AND device_address IS NOT NULL AND device_address BETWEEN 1 AND 255) OR
 (component_type IN ('imu','remote') AND interface_kind='serial' AND device_address IS NULL) OR
 (component_type IN ('camera','lidar','video','custom') AND interface_kind='network' AND device_address IS NULL))
);
-- Driver-specific CAN address/command-group conflicts still use the existing driver validator.
CREATE TABLE proto_program (
 proto_revision_id bigint NOT NULL REFERENCES proto_revision(id),
 program_key text NOT NULL CHECK(length(program_key) BETWEEN 1 AND 64),
 purpose text NOT NULL,
 execution_kind text NOT NULL CHECK(execution_kind IN ('native','docker_image')),
 public_launch_options jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(public_launch_options)='object'),
 critical boolean NOT NULL DEFAULT false,
 startup_timeout_ms bigint NOT NULL CHECK(startup_timeout_ms BETWEEN 1 AND 3600000),
 PRIMARY KEY(proto_revision_id,program_key)
);
CREATE TABLE program_dependency (
 proto_revision_id bigint NOT NULL,program_key text NOT NULL,depends_on_key text NOT NULL,
 CHECK(program_key<>depends_on_key),
 PRIMARY KEY(proto_revision_id,program_key,depends_on_key),
 FOREIGN KEY(proto_revision_id,program_key) REFERENCES proto_program(proto_revision_id,program_key),
 FOREIGN KEY(proto_revision_id,depends_on_key) REFERENCES proto_program(proto_revision_id,program_key)
);
CREATE TABLE program_interface_binding (
 proto_revision_id bigint NOT NULL,program_key text NOT NULL,interface_key text NOT NULL,
 PRIMARY KEY(proto_revision_id,program_key,interface_key),
 FOREIGN KEY(proto_revision_id,program_key) REFERENCES proto_program(proto_revision_id,program_key),
 FOREIGN KEY(proto_revision_id,interface_key) REFERENCES proto_interface(proto_revision_id,interface_key)
);
CREATE TABLE scene (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 project_id bigint NOT NULL REFERENCES project(id),
 scene_key text NOT NULL CHECK(length(scene_key) BETWEEN 1 AND 128),
 head_revision_id bigint,
 UNIQUE(project_id,scene_key)
);
CREATE TABLE scene_revision (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 scene_id bigint NOT NULL REFERENCES scene(id),
 revision text NOT NULL CHECK(length(revision) BETWEEN 1 AND 128),
 display_name text NOT NULL CHECK(length(display_name) BETWEEN 1 AND 128),
 world_asset_id bigint REFERENCES asset(id),
 state text NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','published')),
 created_at timestamptz NOT NULL DEFAULT current_timestamp,
 UNIQUE(scene_id,revision), UNIQUE(scene_id,id)
);
ALTER TABLE scene ADD CONSTRAINT scene_head_scope FOREIGN KEY(id,head_revision_id) REFERENCES scene_revision(scene_id,id) DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE scene_entity (
 scene_revision_id bigint NOT NULL REFERENCES scene_revision(id),
 entity_key text NOT NULL CHECK(length(entity_key) BETWEEN 1 AND 64),
 kind text NOT NULL CHECK(kind IN ('robot','object')),
 x_m double precision NOT NULL CHECK(x_m BETWEEN -10000 AND 10000),
 y_m double precision NOT NULL CHECK(y_m BETWEEN -10000 AND 10000),
 z_m double precision NOT NULL CHECK(z_m BETWEEN -10000 AND 10000),
 yaw_rad double precision NOT NULL CHECK(yaw_rad>'-Infinity'::float8 AND yaw_rad<'Infinity'::float8),
 PRIMARY KEY(scene_revision_id,entity_key),UNIQUE(scene_revision_id,entity_key,kind)
);
CREATE TABLE scene_robot (
 scene_revision_id bigint NOT NULL,entity_key text NOT NULL,
 kind text NOT NULL DEFAULT 'robot' CHECK(kind='robot'),
 proto_revision_id bigint NOT NULL REFERENCES proto_revision(id),
 program_selection text NOT NULL CHECK(program_selection IN ('inherit','selected')),
 PRIMARY KEY(scene_revision_id,entity_key),
 UNIQUE(scene_revision_id,entity_key,proto_revision_id,program_selection),
 FOREIGN KEY(scene_revision_id,entity_key,kind) REFERENCES scene_entity(scene_revision_id,entity_key,kind)
);
CREATE TABLE scene_robot_program (
 scene_revision_id bigint NOT NULL,entity_key text NOT NULL,proto_revision_id bigint NOT NULL,
 selection text NOT NULL DEFAULT 'selected' CHECK(selection='selected'),
 program_key text NOT NULL,
 PRIMARY KEY(scene_revision_id,entity_key,program_key),
 FOREIGN KEY(scene_revision_id,entity_key,proto_revision_id,selection) REFERENCES scene_robot(scene_revision_id,entity_key,proto_revision_id,program_selection),
 FOREIGN KEY(proto_revision_id,program_key) REFERENCES proto_program(proto_revision_id,program_key)
);
CREATE TABLE scene_object (
 scene_revision_id bigint NOT NULL,entity_key text NOT NULL,
 kind text NOT NULL DEFAULT 'object' CHECK(kind='object'),
 geometry text NOT NULL CHECK(geometry IN ('box','sphere','cylinder')),
 size_x_m double precision,size_y_m double precision,size_z_m double precision,radius_m double precision,height_m double precision,
 color text NOT NULL CHECK(color ~ '^#[0-9a-fA-F]{6}$'),
 mass_kg double precision CHECK(mass_kg>0 AND mass_kg<=1000000),
 PRIMARY KEY(scene_revision_id,entity_key),
 FOREIGN KEY(scene_revision_id,entity_key,kind) REFERENCES scene_entity(scene_revision_id,entity_key,kind),
 CHECK(CASE geometry
 WHEN 'box' THEN size_x_m IS NOT NULL AND size_x_m>0 AND size_x_m<=1000 AND size_y_m IS NOT NULL AND size_y_m>0 AND size_y_m<=1000 AND size_z_m IS NOT NULL AND size_z_m>0 AND size_z_m<=1000 AND radius_m IS NULL AND height_m IS NULL
 WHEN 'sphere' THEN radius_m IS NOT NULL AND radius_m>0 AND radius_m<=1000 AND size_x_m IS NULL AND size_y_m IS NULL AND size_z_m IS NULL AND height_m IS NULL
 WHEN 'cylinder' THEN radius_m IS NOT NULL AND radius_m>0 AND radius_m<=1000 AND height_m IS NOT NULL AND height_m>0 AND height_m<=1000 AND size_x_m IS NULL AND size_y_m IS NULL AND size_z_m IS NULL
 ELSE false END)
);

CREATE INDEX component_device_reverse ON proto_component(device_model_revision_id);
CREATE INDEX component_interface_reverse ON component_interface_binding(proto_revision_id,interface_key);
CREATE INDEX program_interface_reverse ON program_interface_binding(proto_revision_id,interface_key);
CREATE INDEX dependency_reverse ON program_dependency(proto_revision_id,depends_on_key);
CREATE INDEX scene_proto_reverse ON scene_robot(proto_revision_id);
CREATE INDEX project_version_reverse ON project_robot_dependency(robot_version_id);
CREATE INDEX proto_current_list ON proto(robot_version_id) WHERE deleted_at IS NULL;

-- Parent-row lock serializes publishing against concurrent child writes.
CREATE FUNCTION guard_snapshot() RETURNS trigger LANGUAGE plpgsql SET search_path=arena_catalog,pg_catalog AS $$
DECLARE parent_id bigint; parent_state text;
BEGIN
 IF TG_NARGS=0 THEN
  IF TG_OP='INSERT' THEN
   IF NEW.state<>'draft' THEN RAISE EXCEPTION 'snapshot must start as draft' USING ERRCODE='23514'; END IF;
   RETURN NEW;
  END IF;
  IF OLD.state='published' THEN RAISE EXCEPTION 'published snapshot is immutable' USING ERRCODE='23514'; END IF;
 ELSE
  IF TG_OP='UPDATE' AND (to_jsonb(OLD)->>TG_ARGV[1]) IS DISTINCT FROM (to_jsonb(NEW)->>TG_ARGV[1]) THEN RAISE EXCEPTION 'cannot move snapshot child' USING ERRCODE='23514'; END IF;
  parent_id=CASE WHEN TG_OP='DELETE' THEN (to_jsonb(OLD)->>TG_ARGV[1])::bigint ELSE (to_jsonb(NEW)->>TG_ARGV[1])::bigint END;
  EXECUTE format('SELECT state FROM arena_catalog.%I WHERE id=$1 FOR UPDATE',TG_ARGV[0]) INTO parent_state USING parent_id;
  IF parent_state='published' THEN RAISE EXCEPTION 'published snapshot child is immutable' USING ERRCODE='23514'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
CREATE TRIGGER proto_revision_freeze BEFORE INSERT OR UPDATE OR DELETE ON proto_revision FOR EACH ROW EXECUTE FUNCTION guard_snapshot();
CREATE TRIGGER scene_revision_freeze BEFORE INSERT OR UPDATE OR DELETE ON scene_revision FOR EACH ROW EXECUTE FUNCTION guard_snapshot();
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['proto_entry','proto_component','motor_configuration','proto_appearance','entry_mesh_binding','proto_mesh_color','proto_interface','component_interface_binding','proto_program','program_dependency','program_interface_binding'] LOOP
  EXECUTE format('CREATE TRIGGER freeze_children BEFORE INSERT OR UPDATE OR DELETE ON arena_catalog.%I FOR EACH ROW EXECUTE FUNCTION arena_catalog.guard_snapshot(''proto_revision'',''proto_revision_id'')',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['scene_entity','scene_robot','scene_robot_program','scene_object'] LOOP
  EXECUTE format('CREATE TRIGGER freeze_children BEFORE INSERT OR UPDATE OR DELETE ON arena_catalog.%I FOR EACH ROW EXECUTE FUNCTION arena_catalog.guard_snapshot(''scene_revision'',''scene_revision_id'')',t);
 END LOOP;
END $$;
CREATE FUNCTION validate_publication() RETURNS trigger LANGUAGE plpgsql SET search_path=arena_catalog,pg_catalog AS $$
DECLARE invalid boolean;
BEGIN
 IF NEW.state<>'published' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='proto_revision' THEN
  IF EXISTS(SELECT 1 FROM proto_entry e WHERE e.proto_revision_id=NEW.id AND
    ((e.entry_kind='component' AND NOT EXISTS(SELECT 1 FROM proto_component c WHERE (c.proto_revision_id,c.entry_key)=(e.proto_revision_id,e.entry_key))) OR
     (e.entry_kind='appearance' AND NOT EXISTS(SELECT 1 FROM proto_appearance a WHERE (a.proto_revision_id,a.entry_key)=(e.proto_revision_id,e.entry_key))))) THEN RAISE EXCEPTION 'entry subtype missing' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM proto_component c WHERE c.proto_revision_id=NEW.id AND c.component_type='motor' AND NOT EXISTS(SELECT 1 FROM motor_configuration m WHERE (m.proto_revision_id,m.entry_key)=(c.proto_revision_id,c.entry_key))) THEN RAISE EXCEPTION 'motor configuration missing' USING ERRCODE='23514'; END IF;
  WITH RECURSIVE paths(node,path,cycle) AS (
   SELECT depends_on_key,ARRAY[program_key,depends_on_key],program_key=depends_on_key FROM program_dependency WHERE proto_revision_id=NEW.id
   UNION ALL SELECT d.depends_on_key,p.path||d.depends_on_key,d.depends_on_key=ANY(p.path) FROM paths p JOIN program_dependency d ON d.proto_revision_id=NEW.id AND d.program_key=p.node WHERE NOT p.cycle
  ) SELECT EXISTS(SELECT 1 FROM paths WHERE cycle) INTO invalid;
  IF invalid THEN RAISE EXCEPTION 'program dependency cycle' USING ERRCODE='23514'; END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM scene_entity e WHERE e.scene_revision_id=NEW.id AND
   ((e.kind='robot' AND NOT EXISTS(SELECT 1 FROM scene_robot r WHERE (r.scene_revision_id,r.entity_key)=(e.scene_revision_id,e.entity_key))) OR
    (e.kind='object' AND NOT EXISTS(SELECT 1 FROM scene_object o WHERE (o.scene_revision_id,o.entity_key)=(e.scene_revision_id,e.entity_key))))) THEN RAISE EXCEPTION 'scene entity subtype missing' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM scene_robot r JOIN proto_revision p ON p.id=r.proto_revision_id WHERE r.scene_revision_id=NEW.id AND p.state<>'published') THEN RAISE EXCEPTION 'scene requires published PROTO' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER proto_revision_validate BEFORE UPDATE ON proto_revision FOR EACH ROW EXECUTE FUNCTION validate_publication();
CREATE TRIGGER scene_revision_validate BEFORE UPDATE ON scene_revision FOR EACH ROW EXECUTE FUNCTION validate_publication();
CREATE FUNCTION validate_head() RETURNS trigger LANGUAGE plpgsql SET search_path=arena_catalog,pg_catalog AS $$
DECLARE valid boolean;
BEGIN
 IF NEW.head_revision_id IS NULL THEN RETURN NULL; END IF;
 EXECUTE format('SELECT EXISTS(SELECT 1 FROM arena_catalog.%I WHERE id=$1 AND state=''published'')',TG_ARGV[0]) INTO valid USING NEW.head_revision_id;
 IF NOT valid THEN RAISE EXCEPTION 'head requires published snapshot' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER proto_head_published AFTER INSERT OR UPDATE ON proto DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_head('proto_revision');
CREATE CONSTRAINT TRIGGER scene_head_published AFTER INSERT OR UPDATE ON scene DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_head('scene_revision');
CREATE FUNCTION immutable_row() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'immutable resource or device revision' USING ERRCODE='23514'; END $$;
CREATE TRIGGER immutable_asset BEFORE UPDATE OR DELETE ON asset FOR EACH ROW EXECUTE FUNCTION immutable_row();
CREATE TRIGGER immutable_mesh BEFORE UPDATE OR DELETE ON asset_mesh FOR EACH ROW EXECUTE FUNCTION immutable_row();
CREATE TRIGGER immutable_device_revision BEFORE UPDATE OR DELETE ON device_model_revision FOR EACH ROW EXECUTE FUNCTION immutable_row();
CREATE FUNCTION guard_builtin_model() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' AND OLD.builtin THEN RAISE EXCEPTION 'built-in model is read-only' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' AND (OLD.builtin OR NEW.builtin IS DISTINCT FROM OLD.builtin) THEN RAISE EXCEPTION 'built-in model is read-only' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
CREATE TRIGGER builtin_model_guard BEFORE UPDATE OR DELETE ON device_model FOR EACH ROW EXECUTE FUNCTION guard_builtin_model();
-- Built-in initial import sets its head at INSERT using a deferred FK; later changes are forbidden.
CREATE VIEW scene_summary AS SELECT s.id,s.project_id,s.scene_key,r.revision,r.display_name,count(e.entity_key) FILTER(WHERE e.kind='robot') AS robot_count
 FROM scene s LEFT JOIN scene_revision r ON r.id=s.head_revision_id LEFT JOIN scene_entity e ON e.scene_revision_id=r.id GROUP BY s.id,r.id;
CREATE VIEW robot_configuration_catalog AS SELECT l.library_key,r.robot_key,v.version,p.proto_key,pr.revision,pr.display_name,
 (SELECT count(*) FROM proto_component c WHERE c.proto_revision_id=pr.id) AS component_count,
 (SELECT count(*) FROM proto_program g WHERE g.proto_revision_id=pr.id) AS program_count
 FROM proto p JOIN robot_version v ON v.id=p.robot_version_id JOIN robot r ON r.id=v.robot_id JOIN robot_library l ON l.id=r.library_id JOIN proto_revision pr ON pr.id=p.head_revision_id WHERE p.deleted_at IS NULL;
