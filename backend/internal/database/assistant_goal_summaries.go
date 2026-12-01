package database

import "gorm.io/gorm"

func migrateAssistantGoalSummaries(tx *gorm.DB) error {
	for _, column := range []struct{ name, definition string }{
		{"summary_status", "TEXT NOT NULL DEFAULT ''"},
		{"summary_turn_id", "TEXT NOT NULL DEFAULT ''"},
		{"summary_claimed_at", "DATETIME"},
	} {
		if err := ensureSQLiteColumn(tx, "assistant_goals", column.name, column.definition); err != nil {
			return err
		}
	}
	// Before v35 the image admission's own prompt write could set the flag.
	// Keep the mark when another project has since taken over the same card.
	if err := tx.Exec(`UPDATE assistant_goal_tasks AS task SET target_changed = 0
WHERE task.target_changed = 1 AND task.status IN ('queued', 'running')
  AND EXISTS (SELECT 1 FROM assistant_goal_image_runs AS run
              WHERE run.goal_id = task.goal_id AND run.task_id = task.task_id AND run.revision = task.revision)
  AND NOT EXISTS (SELECT 1 FROM assistant_goals AS owner
                  JOIN assistant_goals AS latest ON latest.user_id = owner.user_id AND latest.canvas_id = owner.canvas_id AND latest.rowid > owner.rowid
                  JOIN assistant_goal_tasks AS replacement ON replacement.goal_id = latest.id AND replacement.target_node_id = task.target_node_id
                  WHERE owner.id = task.goal_id)`).Error; err != nil {
		return err
	}
	const targetFields = `json_array(node.value ->> '$.type',
	CASE node.value ->> '$.type'
	WHEN 'image' THEN json_array(
		node.value -> '$.metadata.prompt', node.value -> '$.metadata.composerContent',
		node.value -> '$.metadata.model', node.value -> '$.metadata.modelKey', node.value -> '$.metadata.generationModel',
		node.value -> '$.metadata.size', node.value -> '$.metadata.quality', node.value -> '$.metadata.count',
		node.value -> '$.metadata.transparentBackground', node.value -> '$.metadata.seedreamMode',
		node.value -> '$.metadata.seedreamMaxImages', node.value -> '$.metadata.providerOptions')
	WHEN 'script' THEN node.value -> '$.metadata.storyboard.rows'
	ELSE json_array(node.value -> '$.metadata.content', node.value -> '$.metadata.composerContent')
	END)`
	return replaceAssistantGoalTargetWatch(tx, targetFields)
}

func migrateAssistantGoalMediaTargets(tx *gorm.DB) error {
	// Media delivery updates content and dimensions. Only authored generation
	// inputs are part of the original-card edit fence.
	const targetFields = `json_array(node.value ->> '$.type',
	CASE WHEN node.value ->> '$.type' IN ('image', 'video', 'audio') THEN json_array(
		node.value -> '$.metadata.prompt', node.value -> '$.metadata.composerContent',
		node.value -> '$.metadata.model', node.value -> '$.metadata.modelKey', node.value -> '$.metadata.generationModel',
		node.value -> '$.metadata.size', node.value -> '$.metadata.quality', node.value -> '$.metadata.count',
		node.value -> '$.metadata.transparentBackground', node.value -> '$.metadata.seedreamMode',
		node.value -> '$.metadata.seedreamMaxImages', node.value -> '$.metadata.providerOptions',
		CASE WHEN node.value ->> '$.type' IN ('video', 'audio') THEN json_array(
			node.value -> '$.metadata.seconds', node.value -> '$.metadata.vquality',
			node.value -> '$.metadata.generateAudio', node.value -> '$.metadata.watermark',
			node.value -> '$.metadata.videoStartFrameNodeId', node.value -> '$.metadata.videoMiddleFrameNodeId',
			node.value -> '$.metadata.videoEndFrameNodeId', node.value -> '$.metadata.audioVoice',
			node.value -> '$.metadata.audioFormat', node.value -> '$.metadata.audioSpeed',
			node.value -> '$.metadata.audioPitch', node.value -> '$.metadata.audioVolume',
			node.value -> '$.metadata.audioInstructions') END)
	WHEN node.value ->> '$.type' = 'script' THEN node.value -> '$.metadata.storyboard.rows'
	ELSE json_array(node.value -> '$.metadata.content', node.value -> '$.metadata.composerContent')
	END)`
	return replaceAssistantGoalTargetWatch(tx, targetFields)
}

func replaceAssistantGoalTargetWatch(tx *gorm.DB, targetFields string) error {
	if err := tx.Exec(`DROP TRIGGER IF EXISTS assistant_goal_watch_target`).Error; err != nil {
		return err
	}
	return tx.Exec(`CREATE TRIGGER assistant_goal_watch_target
AFTER UPDATE OF payload_json ON canvas_projects
WHEN OLD.payload_json IS NOT NEW.payload_json
BEGIN
  UPDATE assistant_goal_tasks
  SET target_changed = 1
  WHERE target_changed = 0 AND target_node_id <> '' AND status IN ('queued', 'running', 'failed', 'blocked')
    AND goal_id IN (SELECT id FROM assistant_goals WHERE user_id = NEW.user_id AND canvas_id = NEW.id)
    AND (SELECT ` + targetFields + `
         FROM json_each(OLD.payload_json, '$.nodes') AS node
         WHERE CASE WHEN node.type = 'object' THEN node.value ->> '$.id' END = assistant_goal_tasks.target_node_id)
        IS NOT
        (SELECT ` + targetFields + `
         FROM json_each(NEW.payload_json, '$.nodes') AS node
         WHERE CASE WHEN node.type = 'object' THEN node.value ->> '$.id' END = assistant_goal_tasks.target_node_id);
END`).Error
}
