package localcreation

import (
	"context"
	"sync"
	"time"
)

// Starting a private Codex bridge can cost several seconds per progress
// read. Only keep a fixed read operation for the same persisted receipt.
// Nothing here can generate, confirm, switch tasks or poll in the background.
type lovartReceiptKey struct{ owner, dir, kind, id string }

type lovartReceiptConn struct {
	read  func(context.Context) (Result, error)
	close func()
	until time.Time
}

type idleLovartReceipt struct {
	lovartReceiptConn
	timer *time.Timer
}

type lovartReceiptReaders struct {
	mu   sync.Mutex
	idle map[lovartReceiptKey]idleLovartReceipt
}

func (pool *lovartReceiptReaders) lookup(ctx context.Context, key lovartReceiptKey) (Result, error, bool) {
	pool.mu.Lock()
	c, ok := pool.idle[key]
	// Once the timer has fired its callback owns the close, even when
	// the callback is still waiting for the mutex.
	if !ok || !c.timer.Stop() {
		pool.mu.Unlock()
		return Result{}, nil, false
	}
	delete(pool.idle, key)
	pool.mu.Unlock()
	if ctx.Err() != nil || !time.Now().Before(c.until) {
		c.close()
		return Result{}, nil, false
	}
	result, err := c.read(ctx)
	pool.finish(ctx, key, c.lovartReceiptConn, result, err)
	return result, err, true
}

func (pool *lovartReceiptReaders) finish(ctx context.Context, key lovartReceiptKey, conn lovartReceiptConn, result Result, err error) {
	idle := min(6*time.Second, time.Until(conn.until))
	if err != nil || ctx.Err() != nil || !result.Pending || result.NeedsApproval || result.ConfirmationCredits != nil ||
		key.id == "" || key.id != result.JobID || key.dir == "" || key.owner == "" || idle <= 0 ||
		result.NextQueryAt > time.Now().Add(idle).UnixMilli() {
		conn.close()
		return
	}
	pool.mu.Lock()
	if _, busy := pool.idle[key]; busy || len(pool.idle) >= 3 {
		pool.mu.Unlock()
		conn.close()
		return
	}
	if pool.idle == nil {
		pool.idle = make(map[lovartReceiptKey]idleLovartReceipt)
	}
	timer := time.AfterFunc(idle, func() {
		pool.mu.Lock()
		delete(pool.idle, key)
		pool.mu.Unlock()
		conn.close()
	})
	pool.idle[key] = idleLovartReceipt{conn, timer}
	pool.mu.Unlock()
}
