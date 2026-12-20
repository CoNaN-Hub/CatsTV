package repository

import (
	"context"
	"encoding/json"

	"infinite-canvas/backend/internal/model"
)

// The input maps resource IDs to their expected media kind. Passing it as
// one JSON value also avoids SQLite's bound parameter limit on large canvases.
func (r *Repository) ReadyCanvasMediaPage(ctx context.Context, owner string, candidates map[string]string, offset, limit int) ([]model.Resource, error) {
	if len(candidates) == 0 {
		return nil, nil
	}
	refs, err := json.Marshal(candidates)
	if err != nil {
		return nil, err
	}
	var rows []model.Resource
	err = r.db.WithContext(ctx).Model(&model.Resource{}).
		Select("resources.id, resources.created_at").
		Joins("JOIN json_each(?) AS ref ON resources.id = ref.key AND resources.kind = ref.value", string(refs)).
		Where("resources.user_id = ? AND resources.status = ?", owner, model.ResourceStatusReady).
		Order("resources.created_at DESC, resources.id DESC").Offset(offset).Limit(limit).Find(&rows).Error
	return rows, err
}
