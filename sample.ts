// 创建只保存，不启动。示例只写自己的 Thing，不向任何 Session 发消息。
export const heartbeat = `import type { Factory } from "pi-roam-daemons/scope";
import { sleep } from "@earendil-works/pi-roam/v1";

const main: Factory = (self, { config, state, log }) => {
  const ms = config.intervalMs ?? 5000;
  if (typeof ms !== "number" || !Number.isInteger(ms) || ms < 100 || ms > 86400000) {
    throw new Error("intervalMs must be an integer from 100 to 86400000");
  }
  self.onLive(async ctx => {
    log("Counting every", ms, "ms");
    for (;;) {
      await sleep(ms, ctx);
      await state.update(data => {
        data.ticks = Number(data.ticks ?? 0) + 1;
        return data;
      }, ctx);
      log("Tick", state.value.value.ticks);
    }
  });
};
export default main;
`;
