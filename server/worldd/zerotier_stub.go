//go:build !zerotier || !cgo

package main

import "errors"

const defaultZeroTierNetworkID = ""
const embeddedZeroTierAvailable = false
const daemonName = "worldd"

func startZeroTier(string, string, []string, uint16) (zeroTierRuntime, error) {
	return nil, errors.New("embedded ZeroTier support is not included in this binary; rebuild without the --without-zerotier option to include it")
}
