SET LOCAL search_path=arena_catalog,pg_catalog;
ALTER TABLE project ADD COLUMN active_scene text;
ALTER TABLE project ADD CONSTRAINT project_active_scene_scope FOREIGN KEY(id,active_scene) REFERENCES scene(project_id,scene_key) DEFERRABLE INITIALLY DEFERRED;
-- A single saved scene has an unambiguous default. Multi-scene upgrades must choose explicitly.
UPDATE project p SET active_scene=(SELECT min(s.scene_key) FROM scene s WHERE s.project_id=p.id AND s.head_revision_id IS NOT NULL HAVING count(*)=1);
-- A mounted library can contain versions that no scene or robot alias currently uses.
CREATE TABLE project_library (
 project_id bigint NOT NULL REFERENCES project(id),
 library_id bigint NOT NULL REFERENCES robot_library(id),
 PRIMARY KEY(project_id,library_id)
);
INSERT INTO project_library SELECT DISTINCT d.project_id,r.library_id FROM project_robot_dependency d JOIN robot_version v ON v.id=d.robot_version_id JOIN robot r ON r.id=v.robot_id;
