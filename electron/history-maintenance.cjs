const fs = require("node:fs/promises"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  { gunzip } = require("node:zlib"),
  { promisify } = require("node:util");
const { atomicWrite } = require("./storage.cjs");
const { referencedAssetIds: refs } = require("./history-assets.cjs");
const {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} = require("node:worker_threads");
const unpack = promisify(gunzip),
  HASH = /^[a-f0-9]{64}$/,
  DAY = 86400000;
const digest = (bytes) =>
  crypto.createHash("sha256").update(bytes).digest("hex");
async function regular(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink())
    throw Error("历史目录包含非普通文件，停止回收");
  return stat;
}
async function folderFor(directory, id) {
  if (typeof id !== "string" || !/^[-\w]{1,100}$/.test(id))
    throw Error("项目标识无效");
  const root = await fs.realpath(directory),
    folder = path.resolve(root, id);
  if (path.dirname(folder) !== root) throw Error("历史目录越界");
  const real = await fs.realpath(folder);
  if (real.toLowerCase() !== folder.toLowerCase())
    throw Error("历史目录为链接，停止回收");
  for (const kind of ["states", "blobs"])
    if (
      (await fs.realpath(path.join(folder, kind))).toLowerCase() !==
      path.join(folder, kind).toLowerCase()
    )
      throw Error("历史目录为链接，停止回收");
  return folder;
}
async function readMetadata(folder) {
  const raw = {};
  for (const name of ["history.json", "snapshots.json", "assets.json"])
    try {
      await regular(path.join(folder, name));
      raw[name] = await fs.readFile(path.join(folder, name), "utf8");
    } catch (e) {
      if (e.code === "ENOENT" && name !== "history.json") raw[name] = null;
      else throw e;
    }
  return raw;
}
function metadataKey(raw) {
  return digest(JSON.stringify(raw));
}
async function auditHistoryCollection(
  directory,
  id,
  {
    now = Date.now(),
    graceMs = DAY,
    protectedAssets = [],
    protectedStates = [],
  } = {},
) {
  const folder = await folderFor(directory, id),
    metadata = await readMetadata(folder),
    history = JSON.parse(metadata["history.json"]),
    snapshots = JSON.parse(metadata["snapshots.json"] || "[]"),
    assets = JSON.parse(metadata["assets.json"] || "{}");
  if (
    history?.version !== 1 ||
    !Array.isArray(history.past) ||
    !Array.isArray(history.future) ||
    !Array.isArray(snapshots) ||
    !assets ||
    typeof assets !== "object" ||
    Array.isArray(assets)
  )
    throw Error("历史索引损坏，停止回收");
  const states = new Set([
      history.current,
      ...history.past,
      ...history.future,
      ...snapshots.map((s) => s.hash),
      ...protectedStates,
    ]),
    blobs = new Set(),
    assetIds = new Set(protectedAssets),
    files = [],
    cutoff = now - Math.max(DAY, graceMs);
  for (const kind of ["states", "blobs"]) {
    const names = await fs.readdir(path.join(folder, kind));
    for (let i = 0; i < names.length; i += 32)
      for (const item of await Promise.all(
        names
          .slice(i, i + 32)
          .filter((n) => HASH.test(n.slice(0, -3)) && n.endsWith(".gz"))
          .map(async (name) => {
            const file = path.join(folder, kind, name),
              stat = await regular(file);
            return {
              file,
              kind,
              hash: name.slice(0, -3),
              bytes: stat.size,
              modified: stat.mtimeMs,
            };
          }),
      )) {
        files.push(item);
        if (kind === "states" && item.modified >= cutoff) states.add(item.hash);
      }
  }
  const readBlob = async (hash) => {
    if (!HASH.test(hash)) throw Error("历史素材引用损坏，停止回收");
    const file = path.join(folder, "blobs", hash + ".gz");
    await regular(file);
    const text = (await unpack(await fs.readFile(file))).toString();
    if (digest(text) !== hash) throw Error("历史素材校验失败，停止回收");
    return text;
  };
  const scannedBlobs = new Set();
  const visitBlob = async (hash) => {
    blobs.add(hash);
    if (scannedBlobs.has(hash)) return null;
    scannedBlobs.add(hash);
    const text = await readBlob(hash);
    for (const key of refs(text)) assetIds.add(key);
    return text;
  };
  for (const hash of states) {
    if (!HASH.test(hash)) throw Error("历史状态引用损坏，停止回收");
    const file = path.join(folder, "states", hash + ".gz");
    await regular(file);
    const packed = JSON.parse(
      (await unpack(await fs.readFile(file))).toString(),
    );
    if (
      !packed.document ||
      packed.document.id !== id ||
      !Array.isArray(packed.blobs)
    )
      throw Error("历史状态损坏，停止回收");
    for (const key of refs(JSON.stringify(packed.document))) assetIds.add(key);
    for (const blob of packed.blobs) await visitBlob(blob.hash);
  }
  // Config and SVG blobs can themselves refer to other compact assets.
  const queue = [...assetIds],
    queued = new Set(queue);
  for (let i = 0; i < queue.length; i++) {
    const key = queue[i],
      hash = assets[key];
    if (!HASH.test(hash))
      throw Error("历史状态缺少素材：" + key + "，停止回收");
    const before = assetIds.size;
    await visitBlob(hash);
    if (assetIds.size !== before)
      for (const value of assetIds)
        if (!queued.has(value)) {
          queued.add(value);
          queue.push(value);
        }
  }
  const candidates = files.filter(
    (f) =>
      f.modified < cutoff &&
      !(f.kind === "states" ? states : blobs).has(f.hash),
  );
  const keptIndex = Object.fromEntries(
    Object.entries(assets).filter(([key]) => assetIds.has(key)),
  );
  return {
    folder,
    metadataKey: metadataKey(metadata),
    metadata,
    assets: keptIndex,
    live: {
      states: states.size,
      blobs: blobs.size,
      assets: assetIds.size,
      snapshots: snapshots.length,
    },
    graceMs: Math.max(DAY, graceMs),
    candidates,
    bytes: candidates.reduce((s, f) => s + f.bytes, 0),
  };
}
async function collectHistory(directory, id, options = {}) {
  const folder = await folderFor(directory, id),
    lock = path.join(folder, "maintenance.lock");
  let handle;
  try {
    handle = await fs.open(lock, "wx");
    const plan =
      options.preparedPlan ||
      (await prepareHistoryCollection(directory, id, options));
    if (plan.folder.toLowerCase() !== folder.toLowerCase())
      throw Error("历史审计目录不一致");
    if (options.beforeCommit) await options.beforeCommit(plan);
    if (metadataKey(await readMetadata(folder)) !== plan.metadataKey)
      throw Error("历史记录在审计后改变，停止回收");
    const maxFiles = options.maxFiles ?? Infinity,
      candidates = plan.candidates.slice(0, maxFiles);
    // Publish the complete reachable index before removing unreachable blobs.
    // On ENOSPC/rename failure no history file has been deleted.
    const nextIndex = JSON.stringify(plan.assets);
    if (nextIndex !== plan.metadata["assets.json"])
      await atomicWrite(path.join(folder, "assets.json"), nextIndex);
    const deleted = [],
      errors = [];
    let bytes = 0;
    for (const item of candidates) {
      try {
        if (
          !["states", "blobs"].includes(item.kind) ||
          !HASH.test(item.hash) ||
          path.basename(item.file) !== item.hash + ".gz" ||
          path.dirname(item.file) !== path.join(folder, item.kind)
        )
          throw Error("历史文件路径越界");
        const stat = await regular(item.file);
        if (stat.mtimeMs !== item.modified || stat.size !== item.bytes)
          throw Error("待回收文件已改变");
        await fs.unlink(item.file);
        deleted.push(item.file);
        bytes += item.bytes;
      } catch (e) {
        errors.push({ file: item.file, error: e.message });
        break;
      }
    }
    return {
      directory: folder,
      live: plan.live,
      deletedFiles: deleted.length,
      deletedBytes: bytes,
      remainingCandidates: plan.candidates.length - deleted.length,
      deleted,
      errors,
      assets: plan.assets,
    };
  } finally {
    if (handle) {
      await handle.close();
      await fs.unlink(lock).catch(() => {});
    }
  }
}
const prepareHistoryCollection = (directory, id, options = {}) =>
  options.background
    ? auditInWorker(directory, id, options)
    : auditHistoryCollection(directory, id, options);
module.exports = {
  auditHistoryCollection,
  collectHistory,
  prepareHistoryCollection,
};
function auditInWorker(directory, id, options) {
  const settings = Object.fromEntries(
    ["now", "graceMs", "protectedAssets", "protectedStates"]
      .filter((k) => options[k] !== undefined)
      .map((k) => [k, options[k]]),
  );
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, {
      workerData: { ofmpHistoryAudit: true, directory, id, options: settings },
    });
    worker.once("message", (message) =>
      message.error ? reject(Error(message.error)) : resolve(message.plan),
    );
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code) reject(Error("历史审计进程异常退出：" + code));
    });
  });
}
if (!isMainThread && workerData?.ofmpHistoryAudit)
  auditHistoryCollection(
    workerData.directory,
    workerData.id,
    workerData.options,
  ).then(
    (plan) => parentPort.postMessage({ plan }),
    (error) => parentPort.postMessage({ error: error.message }),
  );
