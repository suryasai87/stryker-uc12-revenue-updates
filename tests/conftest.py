import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "app"))
sys.path.insert(0, str(ROOT / "src" / "synth"))
os.environ.setdefault("UC12_SKIP_STARTUP", "1")
os.environ.setdefault("UC12_LOCAL_USER", "admin.user@example.com")
os.environ.setdefault("BOOTSTRAP_ADMINS", "admin.user@example.com")
os.environ.setdefault("UC12_WAREHOUSE_ID", "wh-test")
os.environ.setdefault("UC12_JOB_ID", "123")
os.environ.setdefault("UC12_GENIE_SPACE_ID", "space-test")
os.environ.setdefault("AGENT_SIGNING_KEY", "test-signing-key-for-offline-tests")
