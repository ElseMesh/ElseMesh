#!/usr/bin/env python3
"""Run cloudflared Quick Tunnel and worldd as one supervised service."""

import argparse
import asyncio
import re
import signal
import sys


QUICK_TUNNEL = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com")


def arguments():
	parser = argparse.ArgumentParser(description=__doc__)
	parser.add_argument("--cloudflared", required=True)
	parser.add_argument("--worldd", required=True)
	parser.add_argument("--target", required=True, help="local HTTP origin served by worldd")
	parser.add_argument("worldd_args", nargs=argparse.REMAINDER,
	                    help="worldd arguments, preceded by --; --public-gateway is supplied automatically")
	args = parser.parse_args()
	if args.worldd_args and args.worldd_args[0] == "--":
		args.worldd_args = args.worldd_args[1:]
	if "--public-gateway" in args.worldd_args:
		parser.error("do not set --public-gateway; the Quick Tunnel URL is supplied automatically")
	return args


async def stop_process(process):
	if process is None or process.returncode is not None:
		return
	process.terminate()
	try:
		await asyncio.wait_for(process.wait(), timeout=10)
	except asyncio.TimeoutError:
		process.kill()
		await process.wait()


async def read_tunnel_output(stream, url_ready):
	while line := await stream.readline():
		line = line.decode("utf-8", errors="replace").rstrip()
		if line:
			print(f"cloudflared: {line}", flush=True)
		match = QUICK_TUNNEL.search(line)
		if match and not url_ready.done():
			url_ready.set_result(match.group(0))


async def main():
	args = arguments()
	tunnel = await asyncio.create_subprocess_exec(
		args.cloudflared, "tunnel", "--url", args.target, "--no-autoupdate",
		stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
	loop = asyncio.get_running_loop()
	for sig in (signal.SIGINT, signal.SIGTERM):
		loop.add_signal_handler(sig, lambda: asyncio.create_task(stop_process(tunnel)))
	tunnel_exit = asyncio.create_task(tunnel.wait())
	url_ready = loop.create_future()
	reader = asyncio.create_task(read_tunnel_output(tunnel.stdout, url_ready))
	worldd = None
	try:
		done, _ = await asyncio.wait(
			(url_ready, tunnel_exit), timeout=120,
			return_when=asyncio.FIRST_COMPLETED)
		if not done:
			raise RuntimeError("timed out waiting for cloudflared Quick Tunnel URL")
		if tunnel_exit in done and not url_ready.done():
			raise RuntimeError(f"cloudflared exited before publishing a tunnel URL ({tunnel.returncode})")
		url = await url_ready

		print(f"Starting worldd with public gateway {url}", flush=True)
		worldd = await asyncio.create_subprocess_exec(
			args.worldd, *args.worldd_args, "--public-gateway", url)
		for sig in (signal.SIGINT, signal.SIGTERM):
			loop.add_signal_handler(sig, lambda: asyncio.create_task(stop_process(worldd)))
		worldd_exit = asyncio.create_task(worldd.wait())
		try:
			done, _ = await asyncio.wait(
				(tunnel_exit, worldd_exit), return_when=asyncio.FIRST_COMPLETED)
			if tunnel_exit in done:
				print("cloudflared exited; stopping worldd so systemd can restart both", flush=True)
				await stop_process(worldd)
				return 1
			await stop_process(tunnel)
			return worldd.returncode or 0
		finally:
			if not worldd_exit.done():
				await stop_process(worldd)
				worldd_exit.cancel()
	finally:
		if not reader.done():
			reader.cancel()
			await asyncio.gather(reader, return_exceptions=True)
		if not tunnel_exit.done():
			await stop_process(tunnel)
			tunnel_exit.cancel()
		if worldd is not None:
			await stop_process(worldd)


if __name__ == "__main__":
	try:
		sys.exit(asyncio.run(main()))
	except (RuntimeError, OSError) as exc:
		print(f"worldd-cloudflared-supervisor: {exc}", file=sys.stderr, flush=True)
		sys.exit(1)
