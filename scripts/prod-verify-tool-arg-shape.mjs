/**
 * 生产 dist 行为断言（只读）：验证 set_video_prompt_preset 的 camera 形态归一已上线。
 * 用法：node scripts/prod-verify-tool-arg-shape.mjs
 *
 * 判据打在生产 dist 文件上（非源码）：pi-runtime 是 Helm/k8s 独立镜像，
 * dist 在 pod 内 /app/services/pi-runtime/dist（不是 lnkpi-api 容器）。
 * 探测三件事：归一标记、留痕文案、工具侧 prepareArguments 接线。
 * 部署前跑留基线（预期 FAIL），部署后同一脚本 0 FAIL。
 *
 * ⚠️ 全程只读（kubectl exec + grep/cat），不改任何生产数据。
 */
import { execFileSync } from "node:child_process";

const SSH = "deploy-cvm";
const NS = "pi-lnk-runtime";
const DIST = "/app/services/pi-runtime/dist";

const DIST_HINTS = [
  ["归一标记", "__cameraShapeNormalized"],
  ["留痕文案", "camera 参数已由平台自动归一为嵌套对象"],
  // 示例 JSON 在 dist 里被转义成 camera\":{\"body（反斜杠+引号），
  // 必须用同样的转义形态匹配；'Sony Venice' 不唯一（catalog 里也有）会假绿，
  // '"camera":{' 无转义会假红。JS 字符串里 \\ 表示一个字面反斜杠。
  ["正确示例", 'camera\\":{\\"body'],
];

function ssh(cmd) {
  return execFileSync("ssh", [
    "-o", "BatchMode=yes", "-o", "ConnectTimeout=20", SSH, cmd,
  ], { encoding: "utf8", timeout: 60000 });
}

function podName() {
  return ssh(`kubectl get pods -n ${NS} -o jsonpath='{.items[0].metadata.name}'`).trim().replace(/'/g, "");
}

function readDist(pod) {
  // 部署前 preset-shape-guard.js 不存在 ⇒ cat 会非零 ⇒ 用 `|| true` 容错，
  // 保证探针本身能跑完并给出 0 PASS/3 FAIL 的干净基线（而非 probe execution FAIL）。
  return ssh(
    `kubectl exec -n ${NS} ${pod} -- sh -c 'cat ${DIST}/tools/canvas-write.js 2>/dev/null; cat ${DIST}/tools/preset-shape-guard.js 2>/dev/null; true'`,
  );
}

let fail = 0;
let pass = 0;
function check(label, ok, detail = "") {
  if (ok) { pass++; console.log(`PASS ${label}`); }
  else { fail++; console.log(`FAIL ${label} ${detail}`); }
}

try {
  const pod = podName();
  console.log("pi-runtime pod:", pod || "(none)");
  if (!pod) throw new Error("no pi-runtime pod found");
  const sources = readDist(pod);
  console.log("dist bytes read:", sources.length);
  for (const [label, needle] of DIST_HINTS) {
    check(label, sources.includes(needle), `missing needle: ${needle}`);
  }
} catch (err) {
  fail++;
  console.log(`FAIL probe execution: ${String(err).slice(0, 300)}`);
}
console.log(`\n=== ${pass} PASS / ${fail} FAIL ===`);
process.exit(fail === 0 ? 0 : 1);
