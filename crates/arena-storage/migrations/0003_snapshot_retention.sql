SET LOCAL search_path=arena_catalog,pg_catalog;
-- Published contents cannot be edited. Only the reachability collector may delete obsolete rows.
CREATE OR REPLACE FUNCTION guard_snapshot() RETURNS trigger LANGUAGE plpgsql SET search_path=arena_catalog,pg_catalog AS $$
DECLARE parent_id bigint; parent_state text;
BEGIN
 IF TG_OP='DELETE' AND current_setting('arena_catalog.collecting',true)='on' THEN RETURN OLD; END IF;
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
CREATE OR REPLACE FUNCTION immutable_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' AND current_setting('arena_catalog.collecting',true)='on' AND TG_TABLE_NAME IN ('version_program_revision','version_program','version_program_dependency','asset','asset_mesh') THEN RETURN OLD; END IF;
 RAISE EXCEPTION 'immutable resource or device revision' USING ERRCODE='23514';
END $$;
-- Deferred validation checks the final identity row, not a superseded event image.
CREATE OR REPLACE FUNCTION validate_head() RETURNS trigger LANGUAGE plpgsql SET search_path=arena_catalog,pg_catalog AS $$
DECLARE head bigint; valid boolean;
BEGIN
 EXECUTE format('SELECT head_revision_id FROM arena_catalog.%I WHERE id=$1',TG_TABLE_NAME) INTO head USING NEW.id;
 IF head IS NULL THEN RETURN NULL; END IF;
 EXECUTE format('SELECT EXISTS(SELECT 1 FROM arena_catalog.%I WHERE id=$1 AND state=''published'')',TG_ARGV[0]) INTO valid USING head;
 IF NOT valid THEN RAISE EXCEPTION 'head requires published snapshot' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE FUNCTION collect_unused_snapshots() RETURNS jsonb LANGUAGE plpgsql SET search_path=arena_catalog,pg_catalog AS $$
DECLARE obsolete bigint[]; scenes integer; protos integer; programs integer; resources integer; previous_setting text;
BEGIN
 PERFORM pg_advisory_xact_lock(18386331105313858::bigint);
 previous_setting=current_setting('arena_catalog.collecting',true);
 PERFORM set_config('arena_catalog.collecting','on',true);
 -- Scene editing previously overwrote its JSON document; there is no scene-history UI to retain.
 SELECT COALESCE(array_agg(r.id),'{}'::bigint[]) INTO obsolete FROM scene_revision r WHERE NOT EXISTS(SELECT 1 FROM scene s WHERE s.head_revision_id=r.id);
 DELETE FROM scene_robot_program WHERE scene_revision_id=ANY(obsolete);
 DELETE FROM scene_robot WHERE scene_revision_id=ANY(obsolete);
 DELETE FROM scene_object WHERE scene_revision_id=ANY(obsolete);
 DELETE FROM scene_entity WHERE scene_revision_id=ANY(obsolete);
 DELETE FROM scene_revision WHERE id=ANY(obsolete); GET DIAGNOSTICS scenes=ROW_COUNT;
 UPDATE proto SET head_revision_id=NULL WHERE deleted_at IS NOT NULL AND head_revision_id IS NOT NULL;
 -- Preserve current configurations and only the immutable versions actually pinned by saved scenes.
 SELECT COALESCE(array_agg(r.id),'{}'::bigint[]) INTO obsolete FROM proto_revision r
 WHERE NOT EXISTS(SELECT 1 FROM proto p WHERE p.head_revision_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM scene_robot s WHERE s.proto_revision_id=r.id);
 DELETE FROM program_interface_binding WHERE proto_revision_id=ANY(obsolete);
 DELETE FROM program_dependency WHERE proto_revision_id=ANY(obsolete);
 DELETE FROM proto_program WHERE proto_revision_id=ANY(obsolete);
 DELETE FROM component_interface_binding WHERE proto_revision_id=ANY(obsolete);
 DELETE FROM proto_interface WHERE proto_revision_id=ANY(obsolete);
 DELETE FROM motor_configuration WHERE proto_revision_id=ANY(obsolete);
 DELETE FROM entry_mesh_binding WHERE proto_revision_id=ANY(obsolete);
 DELETE FROM proto_mesh_color WHERE proto_revision_id=ANY(obsolete);
 DELETE FROM proto_component WHERE proto_revision_id=ANY(obsolete);
 DELETE FROM proto_appearance WHERE proto_revision_id=ANY(obsolete);
 DELETE FROM proto_entry WHERE proto_revision_id=ANY(obsolete);
 DELETE FROM proto_attribute WHERE proto_revision_id=ANY(obsolete);
 DELETE FROM proto_model_snapshot WHERE proto_revision_id=ANY(obsolete);
 DELETE FROM proto_revision WHERE id=ANY(obsolete); GET DIAGNOSTICS protos=ROW_COUNT;
 SELECT COALESCE(array_agg(r.id),'{}'::bigint[]) INTO obsolete FROM version_program_revision r
 WHERE NOT EXISTS(SELECT 1 FROM robot_version v WHERE v.program_revision_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM proto_revision p WHERE p.program_revision_id=r.id);
 DELETE FROM version_program_dependency WHERE program_revision_id=ANY(obsolete);
 DELETE FROM version_program WHERE program_revision_id=ANY(obsolete);
 DELETE FROM version_program_revision WHERE id=ANY(obsolete); GET DIAGNOSTICS programs=ROW_COUNT;
 SELECT COALESCE(array_agg(a.id),'{}'::bigint[]) INTO obsolete FROM asset a WHERE a.kind IN ('model','proto','world')
 AND NOT EXISTS(SELECT 1 FROM proto_revision r WHERE r.model_asset_id=a.id OR r.prototype_asset_id=a.id)
 AND NOT EXISTS(SELECT 1 FROM scene_revision r WHERE r.world_asset_id=a.id)
 AND NOT EXISTS(SELECT 1 FROM robot_version v WHERE v.definition_asset_id=a.id);
 DELETE FROM asset_mesh WHERE asset_id=ANY(obsolete);
 DELETE FROM asset WHERE id=ANY(obsolete); GET DIAGNOSTICS resources=ROW_COUNT;
 PERFORM set_config('arena_catalog.collecting',COALESCE(previous_setting,''),true);
 RETURN jsonb_build_object('scene_revisions',scenes,'proto_revisions',protos,'program_revisions',programs,'asset_metadata',resources);
END $$;
