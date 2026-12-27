import importlib.util
import pathlib
import sys
import unittest
from unittest.mock import patch


MODULE_PATH = pathlib.Path(__file__).with_name("worldd-cloudflared-supervisor.py")
SPEC = importlib.util.spec_from_file_location("worldd_cloudflared_supervisor", MODULE_PATH)
SUPERVISOR = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(SUPERVISOR)


class CloudflaredEnvironmentTests(unittest.TestCase):
    def test_removes_provider_secrets_without_mutating_parent_environment(self):
        source = {
            "ELSEMESH_FACEBOOK_APP_SECRET": "do-not-copy",
            "TELEGRAM_BOT_TOKEN": "do-not-copy-either",
            "ELSEMESH_GOOGLE_CLIENT_ID": "public-id",
            "PATH": "/usr/bin",
        }

        child = SUPERVISOR.cloudflared_environment(source)

        self.assertNotIn("ELSEMESH_FACEBOOK_APP_SECRET", child)
        self.assertNotIn("TELEGRAM_BOT_TOKEN", child)
        self.assertEqual(child["ELSEMESH_GOOGLE_CLIENT_ID"], "public-id")
        self.assertEqual(child["PATH"], "/usr/bin")
        self.assertIn("ELSEMESH_FACEBOOK_APP_SECRET", source)


class PublicGatewayArgumentTests(unittest.TestCase):
    def parse(self, *arguments):
        with patch.object(sys, "argv", ["worldd-cloudflared-supervisor.py", *arguments]):
            return SUPERVISOR.arguments()

    def test_existing_https_gateway_does_not_require_cloudflared(self):
        arguments = self.parse(
            "--public-gateway", "https://world.example",
            "--worldd", "/usr/local/bin/worldd",
            "--", "--p2p-port", "42901",
        )
        self.assertEqual(arguments.public_gateway, "https://world.example")
        self.assertIsNone(arguments.cloudflared)
        self.assertEqual(arguments.worldd_args, ["--p2p-port", "42901"])

    def test_existing_wss_gateway_is_accepted(self):
        arguments = self.parse(
            "--public-gateway", "wss://world.example",
            "--worldd", "/usr/local/bin/worldd",
        )
        self.assertEqual(arguments.public_gateway, "wss://world.example")

    def test_fixed_gateway_rejects_non_origin_values(self):
        for gateway in (
            "http://world.example",
            "https://user:pass@world.example",
            "https://world.example/path",
            "https://world.example/?token=x",
            "https://world.example/#fragment",
        ):
            with self.subTest(gateway=gateway), self.assertRaises(SystemExit):
                self.parse("--public-gateway", gateway, "--worldd", "/usr/local/bin/worldd")

    def test_cloudflared_mode_still_requires_a_local_target(self):
        with self.assertRaises(SystemExit):
            self.parse("--cloudflared", "/usr/bin/cloudflared", "--worldd", "/usr/local/bin/worldd")

    def test_gateway_modes_are_mutually_exclusive(self):
        with self.assertRaises(SystemExit):
            self.parse(
                "--public-gateway", "https://world.example",
                "--cloudflared", "/usr/bin/cloudflared",
                "--worldd", "/usr/local/bin/worldd",
            )


if __name__ == "__main__":
    unittest.main()
