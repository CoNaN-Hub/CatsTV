package canvas

import (
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

const (
	directorActors = "standard_male|standard_female|geometric"
	directorKinds  = directorActors + "|box|sphere|cylinder|cone|pyramid|torus"
	directorPoses  = "stand|walk|run|sit|wave|think|arms_crossed|reach|lean|bow|squat|hands_hips"
	directorLights = "directional|point|ambient|spot"
	directorRatios = "16:9|9:16|1:1|21:9|4:3|3:4"

	// DirectorPlanDescription 与下方校验共用枚举，避免把深层 JSON Schema 发给所有工具调用模型。
	DirectorPlanDescription = "仅director须填，至少1个物体/灯/相机。坐标[x,y,z]±100，Y向上，色#RRGGBB，name非空≤80字。" +
		"objects≤48[{kind:" + directorKinds + ",name,position,yaw?(度),scale?([x,y,z]各0.01~50),color?,pose?(仅前三种演员):" + directorPoses + "}]," +
		"lights≤8[{name,type:" + directorLights + ",position,intensity(0~100),color?}]," +
		"主机位camera?{position,target(异于机位),focalLength?(10~200)},附加机位cameras≤6[{name,position,target,focalLength?}]，" +
		"多机位用同一节点，对话可布置双人主镜和正反打。background?(颜色),aspectRatio?:" + directorRatios
)

var directorColor = regexp.MustCompile(`^#[a-fA-F0-9]{6}$`)

func directorEnum(options string) func(any) bool {
	values := strings.Split(options, "|")
	return func(v any) bool {
		s, ok := v.(string)
		return ok && slices.Contains(values, s)
	}
}

func directorNumber(min, max float64) func(any) bool {
	return func(v any) bool {
		n, ok := v.(float64)
		return ok && n >= min && n <= max
	}
}

func directorVector(min, max float64) func(any) bool {
	valid := directorNumber(min, max)
	return func(v any) bool {
		vec, ok := v.([]any)
		return ok && len(vec) == 3 && valid(vec[0]) && valid(vec[1]) && valid(vec[2])
	}
}

func validDirectorName(v any) bool {
	name, ok := v.(string)
	name = strings.TrimSpace(name)
	return ok && name != "" && utf8.RuneCountInString(name) <= 80
}

func validDirectorColor(v any) bool {
	color, ok := v.(string)
	return ok && directorColor.MatchString(color)
}

type directorFields map[string]func(any) bool

func (fields directorFields) check(path string, obj map[string]any, required ...string) error {
	for _, key := range required {
		if _, exists := obj[key]; !exists {
			return fmt.Errorf("%s.%s 必填", path, key)
		}
	}
	for key, value := range obj {
		if valid := fields[key]; valid == nil || !valid(value) {
			return fmt.Errorf("%s.%s 不支持或值无效", path, key)
		}
	}
	return nil
}

var (
	isDirectorActor      = directorEnum(directorActors)
	directorPosition     = directorVector(-100, 100)
	directorObjectFields = directorFields{
		"name": validDirectorName, "kind": directorEnum(directorKinds), "position": directorPosition,
		"yaw": directorNumber(-math.MaxFloat64, math.MaxFloat64), "scale": directorVector(0.01, 50),
		"color": validDirectorColor, "pose": directorEnum(directorPoses),
	}
	directorLightFields = directorFields{
		"name": validDirectorName, "type": directorEnum(directorLights), "position": directorPosition,
		"intensity": directorNumber(0, 100), "color": validDirectorColor,
	}
	directorCameraFields = directorFields{
		"name": validDirectorName, "position": directorPosition, "target": directorPosition, "focalLength": directorNumber(10, 200),
	}
	directorPlanFields = directorFields{
		"objects":    func(v any) bool { a, ok := v.([]any); return ok && len(a) <= 48 },
		"lights":     func(v any) bool { a, ok := v.([]any); return ok && len(a) <= 8 },
		"camera":     func(v any) bool { _, ok := v.(map[string]any); return ok },
		"cameras":    func(v any) bool { a, ok := v.([]any); return ok && len(a) <= 6 },
		"background": validDirectorColor, "aspectRatio": directorEnum(directorRatios),
	}
)

func validateDirectorCamera(path string, camera map[string]any, named bool) error {
	_, hasName := camera["name"]
	if named && !hasName {
		return fmt.Errorf("%s.name 必填", path)
	}
	if !named && hasName {
		return fmt.Errorf("%s 不支持 name，请在 cameras 中命名附加机位", path)
	}
	if err := directorCameraFields.check(path, camera, "position", "target"); err != nil {
		return err
	}
	if slices.Equal(camera["position"].([]any), camera["target"].([]any)) {
		return fmt.Errorf("%s 的位置与目标不能重合", path)
	}
	return nil
}

// 仅接收 JSON 场景草案。节点 ID、场景 ID、镜头 ID 等持久化字段由应用创建。
func validateDirectorPlan(plan map[string]any) error {
	if err := directorPlanFields.check("directorPlan", plan); err != nil {
		return err
	}
	objects, _ := plan["objects"].([]any)
	lights, _ := plan["lights"].([]any)
	camera, _ := plan["camera"].(map[string]any)
	cameras, _ := plan["cameras"].([]any)
	if len(objects) == 0 && len(lights) == 0 && camera == nil && len(cameras) == 0 {
		return fmt.Errorf("directorPlan 需要至少一个物体、灯或相机")
	}
	for i, value := range objects {
		object, _ := value.(map[string]any)
		if err := directorObjectFields.check(fmt.Sprintf("directorPlan.objects[%d]", i), object, "kind", "name", "position"); err != nil {
			return err
		}
		if object["pose"] != nil && !isDirectorActor(object["kind"]) {
			return fmt.Errorf("directorPlan.objects[%d].pose 只能用于演员", i)
		}
	}
	for i, value := range lights {
		light, _ := value.(map[string]any)
		if err := directorLightFields.check(fmt.Sprintf("directorPlan.lights[%d]", i), light, "type", "name", "position", "intensity"); err != nil {
			return err
		}
	}
	if camera != nil {
		if err := validateDirectorCamera("directorPlan.camera", camera, false); err != nil {
			return err
		}
	}
	for i, value := range cameras {
		view, _ := value.(map[string]any)
		if err := validateDirectorCamera(fmt.Sprintf("directorPlan.cameras[%d]", i), view, true); err != nil {
			return err
		}
	}
	return nil
}
