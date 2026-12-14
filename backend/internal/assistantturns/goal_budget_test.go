package assistantturns

import (
	"reflect"
	"testing"
)

func TestGoalRequestFloors(t *testing.T) {
	tasks := make([]goalTaskState, 6)
	for i, id := range []string{"author", "review", "commit", "joint", "media", "done"} {
		tasks[i].TaskID = id
		tasks[i].Status = goalQueued
	}
	tasks[1].Status = goalRunning
	tasks[1].CheckpointJSON = `{"text":"draft"}`
	tasks[2].CheckpointJSON = `{"receipt":{"ok":true},"text":"draft"}`
	tasks[3].view.QualityGate = "joint-review"
	tasks[4].view.MediaMode = "confirm"
	tasks[4].view.SpeechText = "line"
	tasks[5].Status = "completed"
	want := map[string]int{"author": 2, "review": 1, "commit": 0, "joint": 1, "media": 0}
	if got := goalRequestFloors(tasks); !reflect.DeepEqual(got, want) {
		t.Fatalf("floors = %v", got)
	}
}
