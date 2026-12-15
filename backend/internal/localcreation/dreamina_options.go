package localcreation

import (
	"regexp"
	"strconv"
	"strings"
)

var (
	cliRatio      = regexp.MustCompile(`[0-9]+:[0-9]+`)
	cliResolution = regexp.MustCompile(`(?i)\b[0-9]+(?:\.[0-9]+)?[pk]\b`)
	cliDuration   = regexp.MustCompile(`duration\s+([0-9]+)-([0-9]+)s`)
)

func dreaminaFields(help, model string) VideoFields {
	var fields VideoFields
	if model == "" {
		if m := dreaminaDefaultModel.FindStringSubmatch(help); len(m) > 1 {
			model = m[1]
		}
	}
	var fallback, spec string
	for line := range strings.Lines(help) {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "- ratio:") {
			fields.Ratios = cliRatio.FindAllString(line, -1)
		}
		lhs, rhs, ok := strings.Cut(strings.TrimPrefix(line, "- "), " -> ")
		if !ok {
			continue
		}
		if lhs == "all other models" {
			fallback = rhs
			continue
		}
		for _, item := range strings.Split(lhs, "/") {
			if strings.EqualFold(strings.TrimSpace(item), model) {
				spec = rhs
			}
		}
	}
	if spec == "" {
		spec = fallback
	}
	resolutionSpec, _, _ := strings.Cut(spec, ";")
	fields.Resolutions = cliResolution.FindAllString(resolutionSpec, -1)
	if m := cliDuration.FindStringSubmatch(spec); len(m) == 3 {
		a, _ := strconv.Atoi(m[1])
		b, _ := strconv.Atoi(m[2])
		for i := max(1, a); i <= min(60, b); i++ {
			fields.Durations = append(fields.Durations, i)
		}
	}
	return fields
}
