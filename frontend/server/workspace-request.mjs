import { once } from "node:events";
import { parentPort } from "node:worker_threads";
import { createApiServer } from "./index.mjs";
import { db, replaceDb } from "./state.mjs";
import { login } from "./auth.mjs";

const [workerData] = await once(parentPort, "message");
let dirty = false;
const changed = () => {
  dirty = true;
};
const store = {
  init: async () => replaceDb(workerData.state),
  saveTable: changed,
  saveRow: changed,
  status: () => ({
    kind: "workspace",
    ok: true,
    detail: "Private clinic workspace",
  }),
};
const server = createApiServer({ store });
await server.ready;
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const authorization = "Bearer " + login(process.env.ADMIN_PASSWORD).token;
async function read(path) {
  const response = await fetch(
    "http://127.0.0.1:" + server.address().port + path,
    {
      method: workerData.method,
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        Authorization: authorization,
      },
      body:
        workerData.body === undefined
          ? undefined
          : JSON.stringify(workerData.body),
    },
  );
  const data = response.status === 204 ? null : await response.json();
  return {status: response.status, data};
}
try {
  let result;
  if (workerData.paths) {
    const entries = await Promise.all(workerData.paths.map(async path => [path, await read(path)]));
    result = {status: 200, data: Object.fromEntries(entries)};
  } else {
    result = await read(workerData.path);
  }
  parentPort.postMessage({...result, ...(dirty && {state: db})});
} finally {
  server.close();
}
