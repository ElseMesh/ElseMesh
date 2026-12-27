#!/usr/bin/env python3
"""Run worldd and optional accountd with an existing gateway or Quick Tunnel."""

import argparse
import asyncio
import ipaddress
import os
import re
import signal
import stat
import sys
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, build_opener


QUICK_TUNNEL = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com")
PROVIDER_SECRET_ENV = frozenset((
	"ELSEMESH_FACEBOOK_APP_SECRET", "FACEBOOK_APP_SECRET",
	"ELSEMESH_TELEGRAM_CLIENT_SECRET", "TELEGRAM_CLIENT_SECRET",
	"TELEGRAM_BOT_SECRET", "TELEGRAM_BOT_TOKEN",
	"ELSEMESH_GOOGLE_CLIENT_SECRET", "GOOGLE_CLIENT_SECRET",
))


def cloudflared_environment(environment):
	return {key: value for key, value in environment.items() if key not in PROVIDER_SECRET_ENV}


def valid_public_gateway(value):
	try:
		parsed = urlsplit(value)
		return (parsed.scheme in ("https", "wss") and bool(parsed.hostname) and
				parsed.username is None and parsed.password is None and
				parsed.path in ("", "/") and not parsed.query and not parsed.fragment and
				(parsed.port is None or 1 <= parsed.port <= 65535))
	except ValueError:
		return False


def load_private_secret(environment, variable, filenames):
	if environment.get(variable, "").strip():
		return environment[variable].strip()
	config_root = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
	secret_dir = config_root / "elsemesh" / "accountd"
	for filename in filenames:
		path = secret_dir / filename
		try:
			info = path.lstat()
		except FileNotFoundError:
			continue
		if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077:
			raise RuntimeError(f"{path} must be a regular file with permissions 0600 or stricter")
		for directory in (config_root, config_root / "elsemesh", secret_dir):
			dir_info = directory.lstat()
			if not stat.S_ISDIR(dir_info.st_mode) or dir_info.st_mode & 0o077:
				raise RuntimeError(f"{directory} must be a directory with permissions 0700 or stricter")
		value = path.read_text(encoding="utf-8").strip()
		if not value:
			raise RuntimeError(f"{path} is empty")
		return value
	return ""


def arguments():
	parser = argparse.ArgumentParser(description=__doc__)
	parser.add_argument("--cloudflared", help="cloudflared binary for a supervised Quick Tunnel")
	parser.add_argument("--public-gateway", help="existing stable HTTPS/WSS origin, such as a configured Tailscale Funnel; skips cloudflared")
	parser.add_argument("--worldd", required=True)
	parser.add_argument("--target", help="local HTTP origin served by worldd (required for cloudflared mode)")
	parser.add_argument("--accountd",
	                    help="optional accountd binary; requires its environment configuration")
	parser.add_argument("--accountd-http", default="127.0.0.1:39102", help="loopback accountd listener")
	parser.add_argument("--accountd-data", help="optional accountd private data directory")
	parser.add_argument("worldd_args", nargs=argparse.REMAINDER,
	                    help="worldd arguments, preceded by --; --public-gateway is supplied automatically")
	args = parser.parse_args()
	if args.worldd_args and args.worldd_args[0] == "--":
		args.worldd_args = args.worldd_args[1:]
	if "--public-gateway" in args.worldd_args:
		parser.error("set --public-gateway on the supervisor, not in worldd arguments")
	if args.public_gateway:
		if args.cloudflared:
			parser.error("choose either --public-gateway or --cloudflared, not both")
		if not valid_public_gateway(args.public_gateway):
			parser.error("--public-gateway must be an HTTPS/WSS origin without credentials, path, query, or fragment")
	else:
		if not args.cloudflared:
			parser.error("provide --public-gateway or --cloudflared")
		if not args.target:
			parser.error("--target is required with --cloudflared")
	if args.accountd and any(arg == "--accountd-url" or arg.startswith("--accountd-url=")
	                         for arg in args.worldd_args):
		parser.error("--accountd-url is supplied automatically when --accountd is enabled")
	return args


async def stop_process(process):
	if process is None or process.returncode is not None:
		return
	try:
		process.terminate()
	except ProcessLookupError:
		await process.wait()
		return
	try:
		await asyncio.wait_for(process.wait(), timeout=10)
	except asyncio.TimeoutError:
		try:
			process.kill()
		except ProcessLookupError:
			pass
		await process.wait()


async def stop_processes(processes):
	await asyncio.gather(*(stop_process(process) for process in reversed(processes)))


async def read_tunnel_output(stream, url_ready):
	while line := await stream.readline():
		line = line.decode("utf-8", errors="replace").rstrip()
		if line:
			print(f"cloudflared: {line}", flush=True)
		match = QUICK_TUNNEL.search(line)
		if match and not url_ready.done():
			url_ready.set_result(match.group(0))


def accountd_loopback_origin(address):
	from urllib.parse import urlsplit

	parsed = urlsplit(f"//{address}")
	try:
		host = ipaddress.ip_address(parsed.hostname or "")
		port = parsed.port
	except ValueError as exc:
		raise RuntimeError("--accountd-http must be a loopback IP and explicit port") from exc
	if (not host.is_loopback or port is None or not 1 <= port <= 65535 or
			parsed.path or parsed.query or parsed.fragment or parsed.username is not None):
		raise RuntimeError("--accountd-http must be a loopback IP and explicit port")
	return f"http://{parsed.netloc}"


async def wait_accountd_ready(process, origin, shutdown_requested):
	loop = asyncio.get_running_loop()
	deadline = loop.time() + 15
	health_opener = build_opener(ProxyHandler({}))
	while loop.time() < deadline:
		if shutdown_requested.is_set():
			return False
		if process.returncode is not None:
			raise RuntimeError(f"accountd exited before becoming ready ({process.returncode})")
		try:
			def check_health():
				with health_opener.open(origin + "/healthz", timeout=1) as response:
					return response.status == 200
			if await asyncio.to_thread(check_health):
				return True
		except (OSError, TimeoutError):
			pass
		await asyncio.sleep(0.1)
	raise RuntimeError("timed out waiting for accountd health endpoint")


async def main():
	args = arguments()
	loop = asyncio.get_running_loop()
	shutdown_requested = asyncio.Event()
	for sig in (signal.SIGINT, signal.SIGTERM):
		loop.add_signal_handler(sig, shutdown_requested.set)
	shutdown_task = asyncio.create_task(shutdown_requested.wait())
	children = []
	accountd = None
	accountd_exit = None
	tunnel = None
	tunnel_exit = None
	worldd_exit = None
	reader = None
	worldd = None
	url_ready = loop.create_future()
	try:
		accountd_origin = ""
		if args.accountd:
			accountd_environment = os.environ.copy()
			google_client_id = accountd_environment.get("ELSEMESH_GOOGLE_CLIENT_ID", "").strip()
			facebook_app_id = accountd_environment.get("ELSEMESH_FACEBOOK_APP_ID", "").strip()
			facebook_app_secret = load_private_secret(accountd_environment, "ELSEMESH_FACEBOOK_APP_SECRET", ("FACEBOOK_APP_SECRET",))
			telegram_client_id = accountd_environment.get("ELSEMESH_TELEGRAM_CLIENT_ID", "").strip()
			telegram_client_secret = accountd_environment.get("ELSEMESH_TELEGRAM_CLIENT_SECRET", "").strip()
			if telegram_client_id and not telegram_client_secret:
				telegram_client_secret = load_private_secret(accountd_environment, "ELSEMESH_TELEGRAM_CLIENT_SECRET", ("TELEGRAM_CLIENT_SECRET",))
			if facebook_app_secret:
				accountd_environment["ELSEMESH_FACEBOOK_APP_SECRET"] = facebook_app_secret
			if telegram_client_secret:
				accountd_environment["ELSEMESH_TELEGRAM_CLIENT_SECRET"] = telegram_client_secret
			facebook_configured = bool(facebook_app_id and facebook_app_secret)
			if bool(facebook_app_id) != bool(facebook_app_secret):
				raise RuntimeError("supervised accountd requires both ELSEMESH_FACEBOOK_APP_ID and ELSEMESH_FACEBOOK_APP_SECRET")
			if bool(telegram_client_id) != bool(telegram_client_secret):
				raise RuntimeError("supervised accountd requires both ELSEMESH_TELEGRAM_CLIENT_ID and its OIDC client secret")
			if (not google_client_id and not facebook_configured and not telegram_client_id) or not accountd_environment.get("ELSEMESH_ACCOUNT_ALLOWED_ORIGINS", "").strip():
				raise RuntimeError("supervised accountd requires at least one configured provider and ELSEMESH_ACCOUNT_ALLOWED_ORIGINS")
			accountd_origin = accountd_loopback_origin(args.accountd_http)
			accountd_args = [args.accountd, "--http", args.accountd_http]
			if args.accountd_data:
				accountd_args.extend(("--data", args.accountd_data))
			accountd = await asyncio.create_subprocess_exec(*accountd_args, env=accountd_environment)
			children.append(accountd)
			accountd_exit = asyncio.create_task(accountd.wait())
			if not await wait_accountd_ready(accountd, accountd_origin, shutdown_requested):
				return 0

		if shutdown_requested.is_set():
			return 0
		url = args.public_gateway
		if not url:
			tunnel = await asyncio.create_subprocess_exec(
				args.cloudflared, "tunnel", "--url", args.target, "--no-autoupdate",
				env=cloudflared_environment(os.environ),
				stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
			children.append(tunnel)
			tunnel_exit = asyncio.create_task(tunnel.wait())
			reader = asyncio.create_task(read_tunnel_output(tunnel.stdout, url_ready))
			initial_wait = [url_ready, tunnel_exit, shutdown_task]
			if accountd_exit is not None:
				initial_wait.append(accountd_exit)
			done, _ = await asyncio.wait(initial_wait, timeout=120,
							 return_when=asyncio.FIRST_COMPLETED)
			if shutdown_task in done:
				return 0
			if accountd_exit is not None and accountd_exit in done:
				raise RuntimeError(f"accountd exited while waiting for the tunnel ({accountd.returncode})")
			if not done:
				raise RuntimeError("timed out waiting for cloudflared Quick Tunnel URL")
			if tunnel_exit in done and not url_ready.done():
				raise RuntimeError(f"cloudflared exited before publishing a tunnel URL ({tunnel.returncode})")
			url = await url_ready

		print(f"Starting worldd with public gateway {url}", flush=True)
		worldd_args = list(args.worldd_args)
		if accountd_origin:
			worldd_args.extend(("--accountd-url", accountd_origin))
		worldd = await asyncio.create_subprocess_exec(
			args.worldd, *worldd_args, "--public-gateway", url,
			env={key: value for key, value in os.environ.items()
			     if key not in ("ELSEMESH_FACEBOOK_APP_SECRET", "ELSEMESH_TELEGRAM_CLIENT_SECRET")})
		children.append(worldd)
		worldd_exit = asyncio.create_task(worldd.wait())
		runtime_wait = [worldd_exit, shutdown_task]
		if tunnel_exit is not None:
			runtime_wait.append(tunnel_exit)
		if accountd_exit is not None:
			runtime_wait.append(accountd_exit)
		done, _ = await asyncio.wait(runtime_wait, return_when=asyncio.FIRST_COMPLETED)
		if shutdown_task in done:
			return 0
		if accountd_exit is not None and accountd_exit in done:
			print("accountd exited; stopping the other services so systemd can restart them", flush=True)
			await stop_process(worldd)
			return 1
		if tunnel_exit is not None and tunnel_exit in done:
			print("cloudflared exited; stopping worldd so systemd can restart both", flush=True)
			await stop_process(worldd)
			return 1
		if tunnel is not None:
			await stop_process(tunnel)
		return worldd.returncode or 0
	finally:
		if reader is not None and not reader.done():
			reader.cancel()
			await asyncio.gather(reader, return_exceptions=True)
		await stop_processes(children)
		pending_tasks = [task for task in (worldd_exit, tunnel_exit, accountd_exit, shutdown_task)
		                 if task is not None and not task.done()]
		for task in pending_tasks:
			task.cancel()
		if pending_tasks:
			await asyncio.gather(*pending_tasks, return_exceptions=True)


if __name__ == "__main__":
	try:
		sys.exit(asyncio.run(main()))
	except (RuntimeError, OSError) as exc:
		print(f"worldd-cloudflared-supervisor: {exc}", file=sys.stderr, flush=True)
		sys.exit(1)
