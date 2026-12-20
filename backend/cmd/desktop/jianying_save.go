package main

import "errors"

func (a *DesktopApp) SaveOwnedJianyingDraft(fileName string, ids []string, options string) (bool, error) {
	return a.saveToChosenPath(fileName, func(path string) error {
		runtime := a.runtime()
		if runtime == nil {
			return errors.New("本地后端尚未就绪")
		}
		ctx, err := a.dialogContext()
		if err != nil {
			return err
		}
		return runtime.WriteOwnedJianyingDraftTo(ctx, ids, options, path)
	})
}
