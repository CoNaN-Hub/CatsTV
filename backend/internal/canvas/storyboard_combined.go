package canvas

import (
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
)

// A combined video has one draft, one outgoing edge and one generation request.
// Row bindings keep shot ownership separate from the physical connector.
type storyboardClip struct {
	rows       []map[string]any
	seconds    string
	prompt     string
	references []string
}

func orderedClipRows(rows []any, ids []string) ([]string, error) {
	if len(ids) < 2 {
		return nil, fmt.Errorf("合拍需要至少两个连续镜头")
	}
	selected := make(map[string]bool, len(ids))
	for _, id := range ids {
		if id == "" || selected[id] {
			return nil, fmt.Errorf("合拍镜头 ID 为空或重复")
		}
		selected[id] = true
	}
	ordered := make([]string, 0, len(ids))
	for _, raw := range rows {
		id := rowIDOf(raw)
		if selected[id] {
			ordered = append(ordered, id)
		} else if len(ordered) > 0 {
			break
		}
	}
	if len(ordered) != len(ids) {
		return nil, fmt.Errorf("请选择表中连续的镜头，分组拍摄可分别准备视频")
	}
	return ordered, nil
}

func clipTime(ms int64) string {
	return strconv.FormatFloat(float64(ms)/1000, 'f', -1, 64)
}

func combinedStoryboardClip(rows []any, ids []string, refs map[string][]string, numberReferences bool) storyboardClip {
	var clip storyboardClip
	var elapsed int64
	var lines []string
	for _, id := range ids {
		row := findStoryboardRow(rows, id)
		clip.rows = append(clip.rows, row)
		seconds, _ := row["durationSeconds"].(float64)
		end := elapsed + int64(math.Round(seconds*1000))
		text := func(key string) string {
			s, _ := row[key].(string)
			return strings.TrimSpace(s)
		}
		parts := []string{fmt.Sprintf("[%s–%s 秒] 镜头 %d", clipTime(elapsed), clipTime(end), rowShotNumber(row))}
		inputs := refs[id]
		if frame := text("imageNodeId"); frame != "" {
			inputs = []string{frame}
		}
		for _, ref := range inputs {
			i := slices.Index(clip.references, ref)
			if i < 0 {
				i = len(clip.references)
				clip.references = append(clip.references, ref)
			}
			// Local confirmation sends only text or a single start frame.
			if numberReferences {
				parts = append(parts, fmt.Sprintf("参考图%d", i+1))
			}
		}
		for _, field := range []struct{ key, label string }{
			{"shotSize", ""}, {"plotDescription", ""}, {"videoMotionPrompt", ""},
			{"camera", "机位 "}, {"motion", "运镜 "}, {"performanceBlocking", "表演 "},
			{"dialogue", "台词 "}, {"audioEffects", "声音 "}, {"continuityOut", "衔接 "},
		} {
			if s := text(field.key); s != "" && !slices.Contains(parts, s) {
				parts = append(parts, field.label+s)
			}
		}
		lines = append(lines, strings.Join(parts, " · "))
		elapsed = end
	}
	clip.seconds = clipTime(elapsed)
	clip.prompt = fmt.Sprintf("按以下时间顺序生成一段 %s 秒的视频，保持人物、场景和动作衔接连贯。\n%s", clip.seconds, strings.Join(lines, "\n"))
	return clip
}

func clipTitle(template string, first, last map[string]any) string {
	if template == "" {
		template = "镜头 {n} · 视频"
	}
	return strings.ReplaceAll(template, "{n}", fmt.Sprintf("%d–%d", rowShotNumber(first), rowShotNumber(last)))
}

func (clip storyboardClip) bind(doc map[string]any, scriptID, videoID string, metadata map[string]any, result *StoryboardPreparationResult) {
	metadata["seconds"] = clip.seconds
	metadata["videoEditOperation"] = "text_to_video"
	if len(clip.references) > 0 {
		metadata["videoEditOperation"] = "reference_to_video"
		if len(clip.references) == 1 && clip.rows[0]["imageNodeId"] == clip.references[0] {
			metadata["videoEditOperation"] = "image_to_video"
			metadata["videoStartFrameNodeId"] = clip.references[0]
		}
	}
	ids := make([]string, 0, len(clip.rows))
	for i, row := range clip.rows {
		row["videoNodeId"] = videoID
		ids = append(ids, rowIDOf(row))
		result.Shots[i].VideoNodeID = videoID
	}
	metadata["storyboardRowIds"] = ids
	link := func(from, relation string) {
		id := newStoryboardEdgeID()
		edges, _ := doc["connections"].([]any)
		doc["connections"] = append(edges, map[string]any{"id": id, "fromNodeId": from, "toNodeId": videoID, "relation": relation})
		result.CreatedEdgeIDs = append(result.CreatedEdgeIDs, id)
	}
	link(scriptID, "storyboard-output")
	for _, ref := range clip.references {
		link(ref, "storyboard-asset-reference")
	}
}

func sharedStoryboardOutput(edge map[string]any, boardID string) bool {
	handle, _ := edge["fromHandleId"].(string)
	tag, _ := edge["storyboardRowId"].(string)
	return edge["fromNodeId"] == boardID && edge["relation"] == "storyboard-output" && handle == "" && tag == ""
}

func storyboardVideoUsed(doc map[string]any, boardID, videoID string, removed map[string]bool) bool {
	for _, item := range storyboardDocumentRows(findCanvasNode(doc, boardID)) {
		if row, ok := item.(map[string]any); ok && !removed[rowIDOf(row)] && row["videoNodeId"] == videoID {
			return true
		}
	}
	return false
}
