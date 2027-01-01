// Temporary (#807): starts the service through the real supervisor again and again.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ServiceSupervisor } from "../apps/desktop/src/main/service";
import { homeDigest, systemDeps } from "../apps/desktop/src/main/system";

const until = Date.now() + Number(process.argv[2]) * 1000;
const agentd = process.argv[3];
const freePort = () => new Promise<number>((done) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => done(p)); });
});
async function worker(id: number) {
  let n = 0, worst = 0;
  while (Date.now() < until) {
    const dir = mkdtempSync(join(tmpdir(), "p807-")), home = join(dir, "home"), port = await freePort();
    const t = Date.now(), trace: string[] = [];
    const say = (x: string) => trace.push(`${Date.now() - t}ms ${x}`);
    const sup = new ServiceSupervisor({
      ...systemDeps,
      spawn: (s) => { const c = systemDeps.spawn(s); say(`spawn ${c.pid}`); c.onExit(() => say(`exit ${c.pid}`)); return c; },
      getJson: async (u) => { const a = Date.now(); try { const r = await systemDeps.getJson(u); say(`ping ${Date.now() - a}ms ${JSON.stringify(r)}`); return r; }
        catch (e) { const x = e as Error & { cause?: Error }; say(`ping ${Date.now() - a}ms ${x.name} ${x.message} / ${x.cause?.message}`); throw e; } },
    }, { port, home, homeDigest: homeDigest(home), serviceDir: agentd, env: { ...process.env } });
    sup.onStatus((s) => say(`status ${s.state} ${s.error ?? ""}`));
    sup.start();
    while (sup.current.state !== "running" && Date.now() - t < 60_000) await new Promise((r) => setTimeout(r, 50));
    const took = Date.now() - t; worst = Math.max(worst, took); n++;
    const spawns = trace.filter((x) => x.includes("spawn")).length;
    if (took > 9000 || spawns > 1) console.log(`FOUND worker ${id} port ${port} took ${took} spawns ${spawns}\n${trace.length > 80 ? [...trace.slice(0, 40), "…", ...trace.slice(-40)].join("\n") : trace.join("\n")}`);
    await sup.stop();
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(`worker ${id}: ${n} starts, worst ${worst}ms`);
}
void Promise.all(Array.from({ length: Number(process.argv[4]) }, (_, i) => worker(i))).then(() => process.exit(0));
