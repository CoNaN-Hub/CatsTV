package handler

import (
	"encoding/json"
	"github.com/gin-gonic/gin"
	"infinite-canvas/backend/internal/localcreation"
	"net/http"
	"regexp"
	"strings"
	"sync"
)

var desktopSkills struct {
	sync.Mutex
	receive func(string) bool
}

func RegisterDesktopSkills(f func(string) bool) {
	desktopSkills.Lock()
	desktopSkills.receive = f
	desktopSkills.Unlock()
}

var flovaSkill = regexp.MustCompile(`^https://flova\.tv/en/skill/\?id=[a-fA-F0-9]{32}$`)

func validBrowserSkill(value string) bool {
	if flovaSkill.MatchString(value) {
		return true
	}
	raw, found := strings.CutPrefix(value, "CATSTV-SKILL/1\n")
	var skill struct {
		Provider, Name string
		Files          []json.RawMessage
	}
	return found && len(value) <= 2000000 && json.Unmarshal([]byte(raw), &skill) == nil && (skill.Provider == "Lovart" || skill.Provider == "即梦") && strings.TrimSpace(skill.Name) != "" && skill.Files != nil
}

func receiveBrowserSkill(b *localcreation.BrowserBridge) gin.HandlerFunc {
	return func(c *gin.Context) {
		if !b.Paired(browserCreationSecret(c)) {
			respondBrowserCreation(c, nil, localcreation.ErrBrowserUnauthorized)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4<<20)
		var input struct {
			Payload string `json:"payload"`
		}
		if c.ShouldBindJSON(&input) != nil || !validBrowserSkill(input.Payload) {
			respondBrowserCreation(c, nil, localcreation.ErrInvalidRequest)
			return
		}
		desktopSkills.Lock()
		receive := desktopSkills.receive
		desktopSkills.Unlock()
		if receive == nil {
			c.Status(http.StatusServiceUnavailable)
			return
		}
		if !receive(input.Payload) {
			c.Status(http.StatusConflict)
			return
		}
		ok(c, gin.H{"received": true})
	}
}
