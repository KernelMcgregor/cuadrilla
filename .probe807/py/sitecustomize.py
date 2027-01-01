import faulthandler, sys, time
if "agentd" in sys.orig_argv:
    print(f"probe: python up {time.time():.2f}", file=sys.stderr, flush=True)
    faulthandler.dump_traceback_later(10, repeat=True)
