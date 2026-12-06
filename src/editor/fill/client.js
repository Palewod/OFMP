import { fillSnapshot } from "./snapshot.js";
export class FillClient {
  constructor({ generation = false } = {}) {
    this.generation = generation;
    this.generator = null;
    this.plans = new Map();
    this.worker = null;
    this.pending = new Map();
    this.serial = 0;
    this.version = "";
    this.snapshotCache = null;
    this.pointTransition = null;
  }
  request(project, revision, payload, scale = 1, onPlan = null) {
    const started=performance.now();
    if (!this.generation && payload.mode === "building" && !payload.previewOnly) {
      this.generator ||= new FillClient({ generation: true });
      if (this.snapshotCache?.project === project) this.generator.snapshotCache = this.snapshotCache;
      const cached = this.plans.get(payload.selectionToken);
      const plan = cached?.project === project && cached.revision === revision && cached.scale === scale ? cached.plan : null;
      return this.generator.request(project, revision, {
        ...payload,
        ...(plan ? { selectionPlan: plan, selectionToken: null } : {}),
      }, scale, onPlan);
    }
    // Loading another document object with the same ID/revision must also
    // replace the calculator's geometry, even if a previous job was idle.
    if (this.snapshotCache && this.snapshotCache.project !== project)
      this.version = "";
    if (!this.worker) {
      const worker = new Worker(new URL("./worker-entry.js", import.meta.url), {
        type: "module",
      });
      this.worker = worker;
      worker.onmessage = ({ data }) => {
        if (this.worker !== worker) return;
        const job = this.pending.get(data.id);
        if (!job) return;
        if (data.plan) {
          job.onPlan?.(data.plan);
          return;
        }
        this.pending.delete(data.id);
        if(data.timings) {
          const timings=globalThis.__ofmpFillTimings ||= [];
          timings.push({...data.timings,total:performance.now()-job.started,snapshotMs:job.snapshotMs});
          if(timings.length>64)timings.shift();
        }
        if (data.error) {
          const error = Error(data.error);
          if (data.stack) error.stack = data.stack;
          job.reject(error);
        } else {
          if (data.result?.selectionToken && data.result.selectionPlan) {
            this.plans.set(data.result.selectionToken, { project: job.project, revision: job.revision, scale: job.scale, plan: data.result.selectionPlan });
            while (this.plans.size > 16) this.plans.delete(this.plans.keys().next().value);
          }
          job.resolve(data.result);
        }
      };
      worker.onerror = (event) => {
        if (this.worker !== worker) return;
        for (const job of this.pending.values())
          job.reject(Error("填充计算器启动失败：" + event.message));
        this.pending.clear();
        this.close();
      };
    }
    const version =
        project.id +
        ":" +
        revision +
        ":" +
        scale +
        ":" +
        [...(payload.excludeIds || [])].sort().join(","),
      id = ++this.serial,
      message = { ...payload, id, revision: version };
    if(globalThis.__ofmpFillPerformanceProbe)message.profile=true;
    if (payload.type !== "prepare" && this.version !== version) {
      const cached = this.snapshotCache;
      const reuse =
        this.worker &&
        this.version &&
        this.pointTransition?.project === project &&
        this.pointTransition.revision === revision &&
        this.pointTransition.scale === scale &&
        !(payload.excludeIds || []).length;
      if (reuse) {
        message.reuseSnapshotFrom = this.version;
        this.snapshotCache = { ...cached, version };
      } else {
        if (!cached || cached.project !== project || cached.version !== version)
          this.snapshotCache = {
            project,
            version,
            snapshot: fillSnapshot(
              project,
              revision,
              scale,
              payload.excludeIds,
            ),
          };
        message.snapshot = this.snapshotCache.snapshot;
      }
      this.version = version;
      this.lastScale = scale;
      this.lastExcluded = (payload.excludeIds || []).length;
      this.pointTransition = null;
    }
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve,
        reject,
        onPlan,
        project,
        revision,
        scale,
        started,
        snapshotMs:performance.now()-started,
        preview: payload.previewOnly === true,
      });
      this.worker.postMessage(message);
    });
  }
  prepareStyle(project, revision, options, scale = 1) {
    this.generator ||= new FillClient({ generation: true });
    if (this.preparedProject === project && this.preparedStyle === options.style) return;
    this.preparedProject = project;
    this.preparedStyle = options.style;
    this.generator.request(project, revision, { type: "prepare", mode: "building", options }, scale).catch(() => {
      this.preparedStyle = null;
    });
  }
  cancelPreview() {
    if (
      !this.pending.size ||
      [...this.pending.values()].some((job) => !job.preview)
    )
      return false;
    // Range geometry is synchronous inside the worker. A cancel message would
    // wait behind that work, so terminate it rather than merely ignore its reply.
    this.close({ keepSnapshot: true });
    return true;
  }
  reuseAfterPointEdit(project, revision) {
    this.generator?.reuseAfterPointEdit(project, revision);
    if (
      this.snapshotCache?.project === project &&
      this.worker &&
      this.version &&
      !this.lastExcluded
    )
      this.pointTransition = { project, revision, scale: this.lastScale };
  }
  reuseAfterAppend(project, previousRevision, revision, scale, ids) {
    const previousVersion=project.id+':'+previousRevision+':'+scale+':',
      cached=[this.snapshotCache,this.generator?.snapshotCache].find(value=>value?.project===project&&value.version===previousVersion);
    if(!cached)return false;
    const addedIds=new Set(ids),features=project.features.filter(feature=>addedIds.has(feature.id));
    if(features.some(feature=>feature.geometry==='line'||feature.extensions?.svgSource||feature.extensions?.smartPart||feature.extensions?.smartMember))return false;
    const added=fillSnapshot({...project,features},revision,scale);
    this.snapshotCache={project,version:project.id+':'+revision+':'+scale+':',snapshot:{
      ...cached.snapshot,features:[...cached.snapshot.features,...added.features],facilities:[...cached.snapshot.facilities,...added.facilities],
    }};
    this.pointTransition=null;
    return true;
  }
  close({ keepSnapshot = false } = {}) {
    if (!keepSnapshot) {
      this.generator?.close();
      this.generator = null;
      this.plans.clear();
      this.preparedProject = null;
      this.preparedStyle = null;
    }
    this.worker?.terminate();
    this.worker = null;
    this.version = "";
    this.pointTransition = null;
    if (!keepSnapshot) this.snapshotCache = null;
    for (const job of this.pending.values()) job.reject(Error("填充已关闭"));
    this.pending.clear();
  }
}
