# For each app log: when each ping was made and how it ended; prints the slow or odd launches.
import pathlib, re, sys, collections
kinds = collections.Counter(); launches = 0; starts = []
for log in pathlib.Path(sys.argv[1]).rglob("app*.log"):
    text = log.read_text(errors="replace"); launches += 1
    pings = re.findall(r"probe: (\d+) ping (\d+)ms (.*)", text)
    if not pings: continue
    for _, ms, how in pings: kinds[(how[:90], "slow" if int(ms) > 500 else "fast")] += 1
    first = int(pings[0][0]); ok = next((int(a) for a, _, h in pings if h == "ok"), None)
    took = (ok - first) if ok else None; starts.append(took or 99999)
    spawned = text.count("web UI:")
    if took is None or took > 6000 or any(int(ms) > 1000 for _, ms, _ in pings) or (spawned > 1 and "restarts the service" not in str(log) and "smoke-shows" not in str(log)):
        print(f"ODD {log} first ok {took} ups {spawned}"); print("\n".join(l for l in text.splitlines() if "dbus" not in l)[:7000])
print("mended", sum("mending it" in p.read_text(errors="replace") for p in pathlib.Path(sys.argv[1]).rglob("app*.log")), "launches", launches, "worst starts", sorted(starts)[-5:])
for k, n in kinds.most_common(): print(n, k)
