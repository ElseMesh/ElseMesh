package main

import (
	"bufio"
	"net"
	"sync"
)

type bufferedReadConn struct {
	net.Conn
	reader *bufio.Reader
}

func (c bufferedReadConn) Read(buffer []byte) (int, error) {
	return c.reader.Read(buffer)
}

func (c bufferedReadConn) AuthenticatedZeroTierNodeID() uint64 {
	if peer, ok := c.Conn.(authenticatedZeroTierConnection); ok {
		return peer.AuthenticatedZeroTierNodeID()
	}
	return 0
}

type queuedConnListener struct {
	addr    net.Addr
	conns   chan net.Conn
	done    chan struct{}
	mu      sync.Mutex
	closed  bool
	closeMu sync.Once
}

func newQueuedConnListener(addr net.Addr, capacity int) *queuedConnListener {
	if capacity < 1 {
		capacity = 1
	}
	return &queuedConnListener{addr: addr, conns: make(chan net.Conn, capacity), done: make(chan struct{})}
}

func (l *queuedConnListener) deliver(conn net.Conn) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed {
		_ = conn.Close()
		return false
	}
	select {
	case l.conns <- conn:
		return true
	default:
		_ = conn.Close()
		return false
	}
}

func (l *queuedConnListener) Accept() (net.Conn, error) {
	select {
	case <-l.done:
		return nil, net.ErrClosed
	case conn := <-l.conns:
		return conn, nil
	}
}

func (l *queuedConnListener) Close() error {
	l.closeMu.Do(func() {
		l.mu.Lock()
		l.closed = true
		close(l.done)
		for {
			select {
			case conn := <-l.conns:
				_ = conn.Close()
			default:
				l.mu.Unlock()
				return
			}
		}
	})
	return nil
}

func (l *queuedConnListener) Addr() net.Addr { return l.addr }

func isWorlddHTTPGatewayRequest(reader *bufio.Reader) (bool, error) {
	for length := 1; length <= 16; length++ {
		prefix, err := reader.Peek(length)
		if err != nil {
			return false, err
		}
		current := prefix[length-1]
		if current == ' ' {
			switch string(prefix[:length-1]) {
			case "GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS":
				return true, nil
			default:
				return false, nil
			}
		}
		if current < 'A' || current > 'Z' {
			return false, nil
		}
	}
	return false, nil
}
