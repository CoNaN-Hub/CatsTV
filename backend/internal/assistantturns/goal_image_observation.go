package assistantturns

import (
	"io"
	"strings"

	"infinite-canvas/backend/internal/model"
)

type GoalImageObservation struct {
	GoalImageState
	Data     []byte `json:"data,omitempty"`
	MimeType string `json:"mimeType,omitempty"`
}

func (s *Service) ObserveGoalImageAsset(userID string, lease GoalTaskLease, open func(string, string) (*model.Resource, io.ReadCloser, error)) (GoalImageObservation, error) {
	state, err := s.ObserveGoalImage(userID, lease)
	out := GoalImageObservation{GoalImageState: state}
	if err != nil || state.State != "ready" {
		return out, err
	}
	resource, stream, err := open(userID, state.ResourceID)
	if err != nil {
		return out, err
	}
	defer stream.Close()
	const maxBytes = 6 << 20
	data, err := io.ReadAll(io.LimitReader(stream, maxBytes+1))
	if err != nil {
		return out, err
	}
	if len(data) == 0 || len(data) > maxBytes || !strings.HasPrefix(resource.MimeType, "image/") {
		return out, goalError("goal_image_review_unavailable", "本地图片无法交给视觉审稿")
	}
	out.Data, out.MimeType = data, resource.MimeType
	return out, nil
}
