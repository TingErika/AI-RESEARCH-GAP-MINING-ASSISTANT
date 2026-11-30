/* 一条命令跑完开发自测：先跑单元自测（node --test），再拿 58 篇样本跑一遍。
   用法：node tools/selfcheck/run.js      或在 tools/ 目录下 npm run selfcheck */

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TOOLS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const node = process.execPath;

console.log("==== 1/2 单元自测（node --test selfcheck/*.test.js）====");
const t1 = spawnSync(node, ["--test", "--test-reporter=spec", "selfcheck/*.test.js"], { cwd: TOOLS_DIR, stdio: "inherit" });
if (t1.status !== 0) {
  console.log("单元自测没有全部通过（退出码 " + t1.status + "），不再跑样本。");
  process.exit(t1.status ?? 1);
}

console.log("\n==== 2/2 58 篇样本（node selfcheck/samples.js）====");
const t2 = spawnSync(node, ["selfcheck/samples.js"], { cwd: TOOLS_DIR, stdio: "inherit" });
process.exit(t2.status ?? 1);
