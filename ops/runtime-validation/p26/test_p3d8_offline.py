"""Provas sintéticas. Sem escrita privilegiada, Docker ou renovação."""
import unittest
from unittest.mock import patch

import renewal
from secure_paths import PathSafetyError, component


class OfflineTests(unittest.TestCase):
    def test_component(self):
        for name in ("", ".", "..", "a/b", "/absolute", "a\0b", None, 42):
            with self.subTest(name=name), self.assertRaises(PathSafetyError):
                component(name)
        self.assertEqual(component("snapshot.json"), "snapshot.json")

    def test_age_and_boot(self):
        state = dict(proof_clock="CLOCK_BOOTTIME", proof_boot_id="boot", proof_started_boottime=6)
        with patch.object(renewal, "clock", return_value=40):
            self.assertEqual(renewal.age_valid(state, "boot"), 34)
            for boot in ("another", None):
                with self.assertRaisesRegex(RuntimeError, "PROOF_BOOT_CHANGED"):
                    renewal.age_valid(state, boot)
            for start in (5, 41):
                with self.assertRaisesRegex(RuntimeError, "KERNEL_PROOF_STALE"):
                    renewal.age_valid(dict(state, proof_started_boottime=start), "boot", 99)
            with self.assertRaisesRegex(RuntimeError, "KERNEL_PROOF_STALE"):
                renewal.age_valid(state, "boot", 34)

    def test_legacy_and_unknown_clock(self):
        with patch.object(renewal.time, "time", return_value=40):
            self.assertEqual(renewal.age_valid({"checked_epoch": 39}, "boot"), 1)
            with self.assertRaisesRegex(RuntimeError, "PROOF_CLOCK_UNAVAILABLE"):
                renewal.age_valid({"checked_epoch": 39, "proof_clock": "unknown"}, "boot")
