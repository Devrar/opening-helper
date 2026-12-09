import os
import tempfile

# Settings are read at import time: point the app at a throwaway data dir
# and a missing SCID database before anything from `app` is imported.
_tmp = tempfile.mkdtemp(prefix="oh-test-")
os.environ["OH_DATA_DIR"] = _tmp
os.environ["OH_SCID_DB"] = os.path.join(_tmp, "no-such-db")
os.environ.setdefault("OH_ENGINE_THREADS", "1")
