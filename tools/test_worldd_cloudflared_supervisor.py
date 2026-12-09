import importlib.util
import pathlib
import unittest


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


if __name__ == "__main__":
    unittest.main()
