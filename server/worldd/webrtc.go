package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pion/ice/v4"
	"github.com/pion/webrtc/v4"
)

const (
	maxWebRTCOffers           = 32
	maxWebRTCOffersPerSession = 1
	maxWebRTCSDPBytes         = 64 << 10
	maxWebRTCMessageBytes     = 2 << 20
	maxWebRTCRequests         = 3
	webRTCSetupTimeout        = 15 * time.Second
)

type worldRTCSession struct {
	id                     string
	worldID                string
	signalSessionID        string
	gatewayPeerID          string
	presenceSession        string
	peer                   *webrtc.PeerConnection
	requests               chan struct{}
	requestMu              sync.Mutex
	requestIDs             map[string]struct{}
	activeRegionRequests   map[string]context.CancelFunc
	peerAssetChallenge     *peerAssetChallenge
	peerAssetAuthorization *peerAssetSessionAuthorization
	peerAssetUpload        *peerAssetUploadState
	peerAssetUploadSlot    bool
	remoteCandidateCount   int
	writeMu                sync.Mutex
	idleMu                 sync.Mutex
	idleTimer              *time.Timer
	ctx                    context.Context
	cancel                 context.CancelFunc
	closeOnce              sync.Once
}

func validateSTUNServerURLs(values []string) error {
	for _, value := range values {
		parsed, err := url.Parse(value)
		if err != nil || (parsed.Scheme != "stun" && parsed.Scheme != "stuns") || parsed.Opaque == "" && parsed.Host == "" || parsed.User != nil || strings.ContainsAny(value, " \t\r\n") {
			return fmt.Errorf("invalid --webrtc-stun-server %q: expected a stun: or stuns: URL", value)
		}
	}
	return nil
}

func validateWebRTCPortRange(minimum, maximum uint) error {
	if minimum == 0 && maximum == 0 {
		return nil
	}
	if minimum < 1 || maximum > 65535 || maximum < minimum {
		return errors.New("WebRTC UDP port range must be between 1 and 65535")
	}
	return nil
}

// Keep embedded ZeroTier ICE on a stable port separate from libp2p's
// TCP/QUIC port, so overlay rules can allow WebRTC without opening a range.
const defaultZeroTierWebRTCUDPPort uint = 42902

func defaultWebRTCPortRange(minimum, maximum uint, embeddedZeroTier, explicitlyConfigured bool) (uint, uint) {
	if embeddedZeroTier && !explicitlyConfigured {
		return defaultZeroTierWebRTCUDPPort, defaultZeroTierWebRTCUDPPort
	}
	return minimum, maximum
}

func validateWebRTCInterfaces(names []string) error {
	if len(names) == 0 {
		return nil
	}
	interfaces, err := net.Interfaces()
	if err != nil {
		return fmt.Errorf("list network interfaces for WebRTC: %w", err)
	}
	available := make(map[string]struct{}, len(interfaces))
	for _, iface := range interfaces {
		available[iface.Name] = struct{}{}
	}
	for _, name := range names {
		if strings.TrimSpace(name) != name || name == "" {
			return errors.New("WebRTC interface names must be nonempty and contain no surrounding whitespace")
		}
		if _, ok := available[name]; !ok {
			return fmt.Errorf("WebRTC interface %q does not exist", name)
		}
	}
	return nil
}

func validateWebRTCNAT1To1IPs(values []string) error {
	for _, value := range values {
		if strings.TrimSpace(value) != value || net.ParseIP(value) == nil {
			return fmt.Errorf("invalid WebRTC one-to-one NAT IP %q: expected an IP address", value)
		}
	}
	return nil
}

func (d *daemon) sharedWebRTCAPI() (*webrtc.API, error) {
	d.webrtcInitMu.Lock()
	defer d.webrtcInitMu.Unlock()
	if d.webrtcAPI != nil {
		return d.webrtcAPI, nil
	}

	settingEngine := webrtc.SettingEngine{}
	var udpMux ice.UDPMux
	var listenAddress string
	if len(d.webrtcInterfaces) > 0 {
		allowed := make(map[string]struct{}, len(d.webrtcInterfaces))
		for _, name := range d.webrtcInterfaces {
			allowed[name] = struct{}{}
		}
		interfaceFilter := func(name string) bool {
			_, ok := allowed[name]
			return ok
		}
		settingEngine.SetInterfaceFilter(interfaceFilter)
		bind := func(port int) (ice.UDPMux, error) {
			return ice.NewMultiUDPMuxFromPort(port, ice.UDPMuxFromPortWithInterfaceFilter(interfaceFilter))
		}
		minimum, maximum := int(d.webrtcUDPPortMin), int(d.webrtcUDPPortMax)
		if minimum == 0 && maximum == 0 {
			var err error
			udpMux, err = bind(0)
			if err != nil {
				return nil, fmt.Errorf("bind shared WebRTC UDP mux on interfaces %s: %w", strings.Join(d.webrtcInterfaces, ","), err)
			}
		} else {
			var err error
			for port := minimum; port <= maximum; port++ {
				udpMux, err = bind(port)
				if err == nil {
					minimum = port
					break
				}
			}
			if udpMux == nil {
				return nil, fmt.Errorf("bind shared WebRTC UDP port on interfaces %s: %w", strings.Join(d.webrtcInterfaces, ","), err)
			}
		}
		if len(udpMux.GetListenAddresses()) == 0 {
			_ = udpMux.Close()
			return nil, fmt.Errorf("WebRTC interface allowlist %s has no active addresses", strings.Join(d.webrtcInterfaces, ","))
		}
		if minimum == 0 && maximum == 0 {
			listenAddress = fmt.Sprintf("interfaces=%s port=ephemeral", strings.Join(d.webrtcInterfaces, ","))
		} else {
			listenAddress = net.JoinHostPort(strings.Join(d.webrtcInterfaces, ","), strconv.Itoa(minimum))
		}
		log.Printf("WebRTC ICE interface allowlist=%s", strings.Join(d.webrtcInterfaces, ","))
	} else {
		var packetConn net.PacketConn
		var err error
		if d.webrtcUDPPortMin == 0 && d.webrtcUDPPortMax == 0 {
			packetConn, err = net.ListenPacket("udp", ":0")
		} else {
			for port := int(d.webrtcUDPPortMin); port <= int(d.webrtcUDPPortMax); port++ {
				packetConn, err = net.ListenPacket("udp", net.JoinHostPort("", strconv.Itoa(port)))
				if err == nil {
					break
				}
			}
		}
		if err != nil {
			return nil, fmt.Errorf("bind shared WebRTC UDP port: %w", err)
		}
		udpMux = webrtc.NewICEUDPMux(nil, packetConn)
		listenAddress = packetConn.LocalAddr().String()
	}
	nat1To1IPs := append([]string(nil), d.webrtcNAT1To1IPs...)
	if d.webrtcUPnP && len(d.webrtcNAT1To1IPs) == 0 && d.zeroTierUDP == nil {
		mappingCtx, cancel := context.WithTimeout(d.ctx, webrtcUPnPDiscoveryTimeout+4*webrtcUPnPActionTimeout)
		lease, candidates, mapErr := mapWebRTCUDPPort(mappingCtx, udpMux, d.webrtcInterfaces)
		cancel()
		if mapErr != nil {
			log.Printf("WebRTC automatic UPnP mapping unavailable; continuing with ICE/STUN: %v", mapErr)
		}
		if lease != nil {
			d.webrtcUPnPLease = lease
			nat1To1IPs = append(nat1To1IPs, candidates...)
		} else if mapErr == nil {
			log.Printf("WebRTC UPnP mapping unavailable; continuing with ICE/STUN")
		}
	} else if d.webrtcUPnP && d.zeroTierUDP != nil {
		log.Printf("WebRTC UPnP mapping skipped while embedded ZeroTier is active; public ICE uses STUN and the ZeroTier candidate uses libzt")
	}
	if len(d.webrtcNAT1To1IPs) > 0 && d.zeroTierUDP != nil {
		_ = udpMux.Close()
		return nil, errors.New("--webrtc-nat-1to1-ip cannot be combined with embedded ZeroTier; use STUN for public ICE and libzt for the ZeroTier route")
	}
	if len(nat1To1IPs) > 0 {
		settingEngine.SetNAT1To1IPs(nat1To1IPs, webrtc.ICECandidateTypeHost)
	}
	if d.zeroTierUDP != nil {
		var port uint16
		for _, address := range udpMux.GetListenAddresses() {
			udpAddress, ok := address.(*net.UDPAddr)
			if ok && udpAddress.Port > 0 && udpAddress.Port <= 65535 {
				port = uint16(udpAddress.Port)
				break
			}
		}
		if port == 0 {
			_ = udpMux.Close()
			return nil, errors.New("native WebRTC UDP mux did not expose a bound port for the libzt transport")
		}
		zeroTierPacketConn, err := d.zeroTierUDP.OpenUDPPacketConn(port)
		if err != nil {
			_ = udpMux.Close()
			return nil, fmt.Errorf("bind WebRTC UDP socket inside embedded ZeroTier: %w", err)
		}
		zeroTierMux := webrtc.NewICEUDPMux(nil, zeroTierPacketConn)
		udpMux = ice.NewMultiUDPMuxDefault(udpMux, zeroTierMux)
		listenAddress += ",libzt=" + zeroTierPacketConn.LocalAddr().String()
		log.Printf("WebRTC ICE ZeroTier UDP socket active at %s", zeroTierPacketConn.LocalAddr())
	}
	settingEngine.SetICEUDPMux(udpMux)
	d.webrtcUDPMux = udpMux
	d.webrtcUDPAddr = listenAddress
	d.webrtcAPI = webrtc.NewAPI(webrtc.WithSettingEngine(settingEngine))
	log.Printf("worldd shared WebRTC ICE UDP mux listen=%s", d.webrtcUDPAddr)
	return d.webrtcAPI, nil
}

func (d *daemon) closeWebRTCTransport() {
	d.webrtcMu.Lock()
	sessions := make([]*worldRTCSession, 0, len(d.webrtcSessions))
	for _, session := range d.webrtcSessions {
		sessions = append(sessions, session)
	}
	d.webrtcMu.Unlock()
	for _, session := range sessions {
		d.closeWebRTCSession(session)
	}

	d.webrtcInitMu.Lock()
	defer d.webrtcInitMu.Unlock()
	if d.webrtcUPnPLease != nil {
		d.webrtcUPnPLease.close()
		d.webrtcUPnPLease = nil
	}
	if d.webrtcUDPMux != nil {
		_ = d.webrtcUDPMux.Close()
		d.webrtcUDPMux = nil
		d.webrtcAPI = nil
		d.webrtcUDPAddr = ""
	}
}

func (d *daemon) webrtcICEServers() []webrtc.ICEServer {
	if len(d.webrtcSTUNServers) == 0 {
		if d.rendezvous {
			return []webrtc.ICEServer{{URLs: []string{"stun:stun.cloudflare.com:3478"}}}
		}
		return nil
	}
	return []webrtc.ICEServer{{URLs: append([]string(nil), d.webrtcSTUNServers...)}}
}

func (d *daemon) acceptWebRTCOffer(request gatewayMessage) (peerResponse, error) {
	if request.gatewayPeerID == "" || request.PresenceSession == "" {
		return peerResponse{}, errors.New("webrtc_signaling_session_required")
	}
	if len(request.SDP) == 0 || len(request.SDP) > maxWebRTCSDPBytes {
		return peerResponse{}, errors.New("webrtc_offer_size_invalid")
	}
	d.webrtcMu.Lock()
	if d.webrtcSessions == nil {
		d.webrtcSessions = make(map[string]*worldRTCSession)
	}
	if len(d.webrtcSessions) >= maxWebRTCOffers {
		d.webrtcMu.Unlock()
		return peerResponse{}, errors.New("webrtc_offer_limit_reached")
	}
	peerSessions := 0
	for _, active := range d.webrtcSessions {
		if active.gatewayPeerID == request.gatewayPeerID && active.presenceSession == request.PresenceSession {
			peerSessions++
		}
	}
	if peerSessions >= maxWebRTCOffersPerSession {
		d.webrtcMu.Unlock()
		return peerResponse{}, errors.New("webrtc_session_offer_limit_reached")
	}
	var idBytes [16]byte
	if _, err := rand.Read(idBytes[:]); err != nil {
		d.webrtcMu.Unlock()
		return peerResponse{}, err
	}
	id := fmt.Sprintf("%x", idBytes[:])
	parentContext := d.ctx
	if parentContext == nil {
		parentContext = context.Background()
	}
	sessionContext, sessionCancel := context.WithCancel(parentContext)
	session := &worldRTCSession{
		id: id, worldID: request.WorldID, signalSessionID: request.SignalSessionID, gatewayPeerID: request.gatewayPeerID,
		presenceSession: request.PresenceSession, requests: make(chan struct{}, maxWebRTCRequests), requestIDs: make(map[string]struct{}),
		activeRegionRequests: make(map[string]context.CancelFunc),
		ctx:                  sessionContext, cancel: sessionCancel,
	}
	session.idleTimer = time.AfterFunc(2*time.Minute, func() { d.closeWebRTCSession(session) })
	d.webrtcSessions[id] = session
	d.webrtcMu.Unlock()

	api, err := d.sharedWebRTCAPI()
	if err != nil {
		d.closeWebRTCSession(session)
		return peerResponse{}, err
	}
	configuration := webrtc.Configuration{ICEServers: d.webrtcICEServers()}
	peerConnection, err := api.NewPeerConnection(configuration)
	if err != nil {
		d.closeWebRTCSession(session)
		return peerResponse{}, fmt.Errorf("create WebRTC peer: %w", err)
	}
	session.peer = peerConnection
	peerConnection.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		if state == webrtc.PeerConnectionStateFailed || state == webrtc.PeerConnectionStateClosed {
			d.closeWebRTCSession(session)
		}
	})
	var channelMu sync.Mutex
	channelAccepted := false
	peerConnection.OnDataChannel(func(channel *webrtc.DataChannel) {
		channelMu.Lock()
		if channelAccepted {
			channelMu.Unlock()
			_ = channel.Close()
			return
		}
		channelAccepted = true
		channelMu.Unlock()
		if channel.Label() != worldProtocolNamespace || channel.Ordered() == false {
			_ = channel.Close()
			return
		}
		channel.OnClose(func() { d.closeWebRTCSession(session) })
		channel.OnMessage(func(message webrtc.DataChannelMessage) {
			d.handleWebRTCRequest(session, channel, message.Data)
		})
	})

	setupTimer := time.AfterFunc(webRTCSetupTimeout, func() { d.closeWebRTCSession(session) })
	defer setupTimer.Stop()
	if err := peerConnection.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: request.SDP}); err != nil {
		d.closeWebRTCSession(session)
		return peerResponse{}, fmt.Errorf("apply WebRTC offer: %w", err)
	}
	answer, err := peerConnection.CreateAnswer(nil)
	if err != nil {
		d.closeWebRTCSession(session)
		return peerResponse{}, fmt.Errorf("create WebRTC answer: %w", err)
	}
	gatherComplete := webrtc.GatheringCompletePromise(peerConnection)
	if err := peerConnection.SetLocalDescription(answer); err != nil {
		d.closeWebRTCSession(session)
		return peerResponse{}, fmt.Errorf("set WebRTC answer: %w", err)
	}
	select {
	case <-gatherComplete:
	case <-time.After(webRTCSetupTimeout):
		d.closeWebRTCSession(session)
		return peerResponse{}, errors.New("WebRTC ICE gathering timed out")
	}
	local := peerConnection.LocalDescription()
	if local == nil || len(local.SDP) == 0 || len(local.SDP) > maxWebRTCSDPBytes {
		d.closeWebRTCSession(session)
		return peerResponse{}, errors.New("WebRTC answer size invalid")
	}
	return peerResponse{Type: "webrtc.answer", WorldID: request.WorldID, RequestID: request.RequestID, SDP: local.SDP}, nil
}

func (d *daemon) addWebRTCRemoteCandidate(request gatewayMessage) error {
	if request.TargetPeerID != d.host.ID().String() || request.gatewayPeerID != d.host.ID().String() || request.SignalSessionID == "" || request.Candidate == nil {
		return errors.New("webrtc_signaling_session_invalid")
	}
	candidate := *request.Candidate
	if !strings.HasPrefix(candidate.Candidate, "candidate:") || len(candidate.Candidate) > 8*1024 || candidate.UsernameFragment != nil && len(*candidate.UsernameFragment) > 256 {
		return errors.New("webrtc_candidate_invalid")
	}
	d.webrtcMu.Lock()
	var session *worldRTCSession
	for _, active := range d.webrtcSessions {
		if active.worldID == request.WorldID && active.signalSessionID == request.SignalSessionID && active.presenceSession == request.PresenceSession && active.gatewayPeerID == request.gatewayPeerID {
			session = active
			break
		}
	}
	d.webrtcMu.Unlock()
	if session == nil || session.peer == nil {
		return errors.New("webrtc_signaling_session_invalid")
	}
	session.requestMu.Lock()
	if session.remoteCandidateCount >= 64 {
		session.requestMu.Unlock()
		return errors.New("webrtc_candidate_limit_reached")
	}
	session.remoteCandidateCount++
	session.requestMu.Unlock()
	if err := session.peer.AddICECandidate(candidate); err != nil {
		return fmt.Errorf("add WebRTC candidate: %w", err)
	}
	return nil
}

func (d *daemon) handleWebRTCRequest(session *worldRTCSession, channel *webrtc.DataChannel, data []byte) {
	if len(data) == 0 || len(data) > maxWebRTCMessageBytes {
		_ = channel.Close()
		return
	}
	var request gatewayMessage
	if err := json.Unmarshal(data, &request); err != nil || request.RequestID == "" || len(request.RequestID) > 128 || request.WorldID != session.worldID {
		_ = channel.Close()
		return
	}
	session.requestMu.Lock()
	_, duplicate := session.requestIDs[request.RequestID]
	limitExceeded := len(session.requestIDs) >= 8192
	if !duplicate && !limitExceeded {
		session.requestIDs[request.RequestID] = struct{}{}
	}
	session.requestMu.Unlock()
	if duplicate || limitExceeded {
		_ = channel.Close()
		return
	}
	if request.Type == "region.cancel" {
		if request.CancelRequestID == "" || len(request.CancelRequestID) > 128 {
			_ = channel.Close()
			return
		}
		session.cancelRegionRequest(request.CancelRequestID)
		return
	}
	select {
	case session.requests <- struct{}{}:
	default:
		_ = channel.Close()
		return
	}
	var regionRequestCancel context.CancelFunc
	if request.Type == "region.get" {
		request.requestContext, regionRequestCancel = context.WithCancel(session.ctx)
		session.trackRegionRequest(request.RequestID, regionRequestCancel)
	}
	go func() {
		defer func() { <-session.requests }()
		if regionRequestCancel != nil {
			defer session.finishRegionRequest(request.RequestID, regionRequestCancel)
		}
		session.idleMu.Lock()
		if session.idleTimer != nil {
			session.idleTimer.Reset(2 * time.Minute)
		}
		session.idleMu.Unlock()
		switch request.Type {
		case "manifest.get", "role-revocations.get", "asset.get", "region.get", "visitor.challenge", "invite.admit", "portal.issue", "portal.admit", "presence.update", "presence.leave", "world.door.set", "peer-assets.grant.get", "peer-assets.upload.grant.get", "peer-assets.candidates.get", "peer-assets.challenge.get", "peer-assets.authorize", "peer-assets.asset.get", "peer-assets.asset.put":
		default:
			_ = channel.Close()
			return
		}
		bindPresenceRequest(&request, session.gatewayPeerID, session.presenceSession)
		var response peerResponse
		var err error
		switch request.Type {
		case "peer-assets.challenge.get":
			response, err = d.issuePeerAssetChallenge(session, request, time.Now())
		case "peer-assets.authorize":
			response, err = d.authorizePeerAssetSession(session, request, time.Now())
		case "peer-assets.asset.get":
			response, err = d.servePeerAssetSessionRequest(session, request, time.Now())
		case "peer-assets.asset.put":
			response, err = d.storePeerAssetSessionRequest(session, request, time.Now())
		default:
			response, err = d.localRequest(request)
		}
		if err != nil {
			response = peerResponse{Type: "error", WorldID: session.worldID, RequestID: request.RequestID, Error: err.Error()}
		}
		var negotiatedMax uint32
		if sctp := session.peer.SCTP(); sctp != nil {
			negotiatedMax = sctp.GetCapabilities().MaxMessageSize
		}
		frames, err := encodeWebRTCResponseFrames(response, negotiatedMax)
		if err != nil {
			log.Printf("worldd WebRTC response encode failed: request_id=%q type=%q error=%q", request.RequestID, response.Type, err)
			_ = channel.Close()
			return
		}
		session.writeMu.Lock()
		defer session.writeMu.Unlock()
		if channel.ReadyState() == webrtc.DataChannelStateOpen {
			for _, frame := range frames {
				if err := channel.SendText(string(frame)); err != nil {
					log.Printf("worldd WebRTC response send failed: request_id=%q type=%q frame_bytes=%d error=%q", request.RequestID, response.Type, len(frame), err)
					return
				}
			}
		}
	}()
}

func (session *worldRTCSession) trackRegionRequest(requestID string, cancel context.CancelFunc) {
	session.requestMu.Lock()
	if session.activeRegionRequests == nil {
		session.activeRegionRequests = make(map[string]context.CancelFunc)
	}
	session.activeRegionRequests[requestID] = cancel
	session.requestMu.Unlock()
}

func (session *worldRTCSession) finishRegionRequest(requestID string, cancel context.CancelFunc) {
	session.requestMu.Lock()
	delete(session.activeRegionRequests, requestID)
	session.requestMu.Unlock()
	cancel()
}

func (session *worldRTCSession) cancelRegionRequest(requestID string) {
	session.requestMu.Lock()
	cancel := session.activeRegionRequests[requestID]
	delete(session.activeRegionRequests, requestID)
	session.requestMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (d *daemon) closeWebRTCSession(session *worldRTCSession) {
	if session == nil {
		return
	}
	session.closeOnce.Do(func() {
		d.webrtcMu.Lock()
		delete(d.webrtcSessions, session.id)
		d.webrtcMu.Unlock()
		if session.cancel != nil {
			session.cancel()
		}
		d.closePeerAssetUpload(session)
		session.idleMu.Lock()
		if session.idleTimer != nil {
			session.idleTimer.Stop()
		}
		session.idleMu.Unlock()
		if session.peer != nil {
			_ = session.peer.Close()
		}
	})
}
