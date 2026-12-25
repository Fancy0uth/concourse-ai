// Loopback-only integration harness. No production configuration or public listener.
package main

import (
	"bufio"
	"fmt"
	"net"
	"os"
	"sync/atomic"

	"github.com/pion/turn/v5"
)

func main() {
	input := bufio.NewScanner(os.Stdin)
	if !input.Scan() || len(input.Text()) != 64 {
		panic("one-time test secret required")
	}
	key := input.Text()
	host := "127.0.0.1"
	ip := net.ParseIP(host)
	listener, err := net.ListenPacket("udp4", host+":0")
	if err != nil {
		panic(err)
	}
	defer listener.Close()
	var approved atomic.Int32
	server, err := turn.NewServer(turn.ServerConfig{
		Realm:       "local.livex.test",
		AuthHandler: turn.LongTermTURNRESTAuthHandler(key, nil),
		PacketConnConfigs: []turn.PacketConnConfig{{
			PacketConn: listener,
			PermissionHandler: func(_ net.Addr, peer net.IP) bool {
				if !ip.Equal(peer) {
					return false
				}
				approved.Add(1)
				return true
			},
			RelayAddressGenerator: &turn.RelayAddressGeneratorPortRange{
				RelayAddress: ip, Address: host, MinPort: 40100, MaxPort: 40599,
			},
		}},
	})
	if err != nil {
		panic(err)
	}
	defer server.Close()
	fmt.Println("ready", listener.LocalAddr().(*net.UDPAddr).Port)
	for input.Scan() {
		if input.Text() != "stats" {
			return
		}
		fmt.Println("stats", server.AllocationCount(), approved.Load())
	}
}
