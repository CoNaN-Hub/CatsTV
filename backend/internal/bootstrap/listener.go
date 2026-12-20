package bootstrap

import (
	"net"

	"infinite-canvas/backend/internal/localcreation"
)

func (c Config) listenHTTP() (net.Listener, error) {
	if c.Profile == ProfileDesktop && c.ListenAddr == "127.0.0.1:0" {
		if addr := localcreation.PairedDesktopAddress(c.DataDir); addr != "" {
			if listener, err := net.Listen("tcp4", addr); err == nil {
				return listener, nil
			}
		}
	}
	return net.Listen("tcp", c.ListenAddr)
}
