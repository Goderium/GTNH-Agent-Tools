"""One silent Windows refresh using the configured source. No browser or scheduled task."""
import sys

sys.dont_write_bytecode = True

from background import main

if __name__ == "__main__":
    raise SystemExit(main())
