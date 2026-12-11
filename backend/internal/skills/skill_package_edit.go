package skills

import (
	"errors"
	"os"
	"path/filepath"
	"time"
	"unicode/utf8"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/repository"
)

func (s *Service) ReplaceSkillBundle(userID, skillID, expectedVersion string, data []byte) (*SkillItem, error) {
	skill, err := s.ownedSkill(userID, skillID)
	if err != nil {
		return nil, err
	}
	if skill.Source != skillSourceUser || (skill.SourceType != "markdown" && skill.SourceType != "zip") {
		return nil, kernel.Forbidden("此技能由其他来源管理，请导入为私人副本后编辑")
	}
	if expectedVersion == "" || expectedVersion != skill.CurrentVersionID {
		return nil, kernel.NewAppError(409, "技能包已更新，请重新打开编辑器")
	}
	if len(data) == 0 || len(data) > maxSkillPackageBytes {
		return nil, errSkillPackageTooLarge()
	}
	archive, err := archiveFromZip(data, "")
	if err != nil {
		return nil, err
	}
	entry := archive.Files["SKILL.md"]
	if !utf8.Valid(entry) {
		return nil, kernel.BadAuthRequest("SKILL.md 必须是 UTF-8 文本")
	}
	if archive.ContentHash == skill.ContentHash {
		return s.SkillDetail(userID, skillID)
	}
	previous, err := s.SkillPackageBundle(userID, skillID)
	if err != nil {
		return nil, err
	}
	archive.Metadata.MarketRelease = previous.MarketRelease
	id := kernel.NewID()
	key, version, files, err := s.persistSkillArchive(skillID, id, archive, "")
	if err != nil {
		return nil, err
	}
	now := time.Now()
	version.VersionLabel = now.UTC().Format("20060102-150405")
	skill.Name, skill.Description, skill.Instruction = archive.Metadata.Name, archive.Metadata.Description, string(entry)
	skill.CurrentVersionID, skill.VersionLabel, skill.ContentHash = id, version.VersionLabel, archive.ContentHash
	skill.FileCount, skill.TotalBytes = len(files), archive.TotalBytes
	skill.SyncStatus, skill.SyncError = "synced", ""
	skill.LastCheckedAt, skill.LastSyncedAt = &now, &now
	if err := s.repo.ReplacePackageVersion(skill, version, files, expectedVersion); err != nil {
		_ = os.Remove(filepath.Join(s.dataDir, "skill-packages", filepath.FromSlash(key)))
		if errors.Is(err, repository.ErrSkillPackageChanged) {
			return nil, kernel.NewAppError(409, "技能包已更新，请重新打开编辑器")
		}
		return nil, err
	}
	return s.SkillDetail(userID, skillID)
}
