"""Allow `python -m script.audit` invocation."""
from script.audit.run_setup_audit import main
import sys

sys.exit(main())
