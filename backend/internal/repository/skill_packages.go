package repository

import (
	"errors"
	"infinite-canvas/backend/internal/model"

	"gorm.io/gorm"
)

var ErrSkillPackageChanged = errors.New("skill package version changed")

func (r *Repository) CreateSkillWithPackage(skill *model.Skill, version *model.SkillVersion, files []model.SkillFile, ownerState *model.UserSkillState) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(skill).Error; err != nil {
			return err
		}
		if err := tx.Create(version).Error; err != nil {
			return err
		}
		if len(files) > 0 {
			if err := tx.Create(&files).Error; err != nil {
				return err
			}
		}
		return tx.Create(ownerState).Error
	})
}

func (r *Repository) AddSkillVersion(skill *model.Skill, version *model.SkillVersion, files []model.SkillFile) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(version).Error; err != nil {
			return err
		}
		if len(files) > 0 {
			if err := tx.Create(&files).Error; err != nil {
				return err
			}
		}
		return tx.Save(skill).Error
	})
}

// ReplacePackageVersion moves the current pointer only if the edited version
// still matches, and keeps every older version available to pinned sessions.
func (r *Repository) ReplacePackageVersion(skill *model.Skill, version *model.SkillVersion, files []model.SkillFile, expected string) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&model.Skill{}).Where("id = ? AND owner_id = ? AND current_version_id = ?", skill.ID, skill.OwnerID, expected).
			Select("Name", "Description", "Instruction", "SourceType", "CurrentVersionID", "VersionLabel", "ContentHash", "FileCount", "TotalBytes", "LastCheckedAt", "LastSyncedAt", "SyncStatus", "SyncError", "UpdatedAt").
			Updates(skill)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrSkillPackageChanged
		}
		if err := tx.Create(version).Error; err != nil {
			return err
		}
		return tx.Create(&files).Error
	})
}

func (r *Repository) SkillVersion(id string) (*model.SkillVersion, error) {
	var version model.SkillVersion
	if err := r.db.First(&version, "id = ?", id).Error; err != nil {
		return nil, err
	}
	return &version, nil
}

func (r *Repository) SkillFiles(versionID string) ([]model.SkillFile, error) {
	var files []model.SkillFile
	err := r.db.Where("skill_version_id = ?", versionID).Order("path asc").Find(&files).Error
	return files, err
}

func (r *Repository) SkillsForPackageEnsure(userSource int) ([]model.Skill, error) {
	var skills []model.Skill
	err := r.db.Where("status = ? AND (current_version_id = '' OR source <> ?)", 1, userSource).Find(&skills).Error
	return skills, err
}

func (r *Repository) SkillsForDisplayNameEnsure(userSource int) ([]model.Skill, error) {
	var skills []model.Skill
	err := r.db.Where("source = ? AND (source_type IS NULL OR source_type IN ?)", userSource, []string{"markdown", "zip", "github", ""}).Find(&skills).Error
	return skills, err
}

func (r *Repository) AutoUpdatingGitHubSkills() ([]model.Skill, error) {
	var skills []model.Skill
	err := r.db.Where("status = ? AND source_type = ? AND auto_update = ?", 1, "github", true).
		Where("NOT EXISTS (SELECT 1 FROM user_skill_states us WHERE us.skill_id = skills.id AND us.user_id = skills.owner_id AND us.added = ? AND us.installed_version_id = ?)", false, "").Find(&skills).Error
	return skills, err
}

func (r *Repository) SaveSkill(skill *model.Skill) error {
	return r.db.Save(skill).Error
}
