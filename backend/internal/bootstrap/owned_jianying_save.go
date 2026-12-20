package bootstrap

import (
	"context"
	"os"

	"infinite-canvas/backend/internal/imagetools"
)

func (r *Runtime) WriteOwnedJianyingDraftTo(ctx context.Context, ids []string, options, dest string) error {
	dest, err := sanitizeSaveDestination(dest)
	if err != nil {
		return err
	}
	return imagetools.New().PackageDraft(ctx, options, len(ids), func(i int) (*os.File, error) {
		source, err := r.openOwnedResource(ids[i])
		if err != nil {
			return nil, err
		}
		if err := rejectSameFile(source, dest); err != nil {
			source.Close()
			return nil, err
		}
		return source, nil
	}, func(file *os.File) error {
		return writeOwnedFileAtomically(dest, file, file)
	})
}
